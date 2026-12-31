import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runBloodBundle } from "../core/index.ts";
import { embedBundleInHtml } from "../viewer/embed.ts";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TOKEN_GATE_DIR = join(ROOT, "examples", "token-gate");
const BLOOD_BIN = process.env.BLOOD_BIN || "blood";
const CHROME_BIN =
	process.env.CHROME_BIN ||
	["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => existsSync(p)) ||
	"google-chrome";

interface CdpClient {
	send: (method: string, params?: Record<string, unknown>) => Promise<any>;
	close: () => void;
	errors: string[];
}

async function stopChrome(proc: ChildProcess, userDataDir: string): Promise<void> {
	if (proc.exitCode === null && proc.signalCode === null) {
		const exited = new Promise<void>((resolveExit) => {
			proc.once("exit", () => resolveExit());
		});
		proc.kill("SIGKILL");
		await exited;
	}
	rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

async function openHeadlessChrome(url: string): Promise<{ client: CdpClient; kill: () => Promise<void> }> {
	const userDataDir = mkdtempSync(join(tmpdir(), "blood-explorer-chrome-"));
	const proc = spawn(
		CHROME_BIN,
		[
			"--headless=new",
			"--no-sandbox",
			"--disable-gpu",
			"--disable-dev-shm-usage",
			"--remote-debugging-port=0",
			`--user-data-dir=${userDataDir}`,
			"--window-size=1440,900",
			url,
		],
		{ stdio: ["ignore", "pipe", "pipe"] },
	);

	const wsEndpoint = await new Promise<string>((resolveUrl, rejectUrl) => {
		let stderrBuf = "";
		const timer = setTimeout(() => rejectUrl(new Error("Timed out waiting for Chrome DevTools URL: " + stderrBuf)), 15_000);
		proc.stderr.on("data", (chunk: Buffer) => {
			stderrBuf += chunk.toString("utf8");
			const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
			if (m) {
				clearTimeout(timer);
				resolveUrl(m[1]);
			}
		});
		proc.on("exit", (code) => {
			clearTimeout(timer);
			rejectUrl(new Error(`Chrome exited early with code ${code}: ${stderrBuf}`));
		});
	});

	// Fetch page target WebSocket URL (poll briefly while Chrome registers the tab)
	const httpBase = wsEndpoint.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.+$/, "");
	let pageTarget: { type: string; webSocketDebuggerUrl?: string } | undefined;
	for (let attempt = 0; attempt < 20; attempt++) {
		const targets = (await (await fetch(`${httpBase}/json/list`)).json()) as Array<{ type: string; webSocketDebuggerUrl?: string }>;
		pageTarget = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
		if (pageTarget) break;
		await new Promise((r) => setTimeout(r, 100));
	}
	if (!pageTarget?.webSocketDebuggerUrl) {
		await stopChrome(proc, userDataDir);
		throw new Error("Could not find Chrome page target");
	}

	const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
	await new Promise<void>((res, rej) => {
		ws.addEventListener("open", () => res());
		ws.addEventListener("error", (e) => rej(new Error(String(e))));
	});

	let msgId = 0;
	const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
	const errors: string[] = [];

	ws.addEventListener("message", (ev) => {
		const msg = JSON.parse(String(ev.data));
		if (msg.id && pending.has(msg.id)) {
			const p = pending.get(msg.id)!;
			pending.delete(msg.id);
			if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
			else p.resolve(msg.result);
		} else if (msg.method === "Runtime.exceptionThrown") {
			errors.push(JSON.stringify(msg.params));
		} else if (msg.method === "Console.messageAdded" && msg.params?.message?.level === "error") {
			errors.push(String(msg.params.message.text));
		}
	});

	const send = (method: string, params: Record<string, unknown> = {}) =>
		new Promise<any>((resolveCmd, rejectCmd) => {
			const id = ++msgId;
			pending.set(id, { resolve: resolveCmd, reject: rejectCmd });
			ws.send(JSON.stringify({ id, method, params }));
		});

	await send("Runtime.enable");
	await send("Console.enable");
	await send("Page.enable");
	await send("Emulation.setDeviceMetricsOverride", {
		width: 1440,
		height: 900,
		deviceScaleFactor: 1,
		mobile: false,
	});

	// Wait for DOM ready
	await new Promise((r) => setTimeout(r, 400));

	return {
		client: {
			send,
			errors,
			close: () => ws.close(),
		},
		kill: async () => {
			try {
				ws.close();
			} catch {}
			await stopChrome(proc, userDataDir);
		},
	};
}

test("standalone HTML viewer renders 3 panes, steps counterexample, toggles Trace Only, and switches scenarios offline", async () => {
	const bundle = await runBloodBundle({ packageDir: TOKEN_GATE_DIR, bloodBin: BLOOD_BIN });
	const html = embedBundleInHtml(bundle);
	const tmp = mkdtempSync(join(tmpdir(), "blood-explorer-viewer-"));
	const htmlFile = join(tmp, "token-gate.html");
	writeFileSync(htmlFile, html, "utf8");

	const { client, kill } = await openHeadlessChrome(`file://${htmlFile}`);
	try {
		const evalJs = async (expression: string) => {
			const r = await client.send("Runtime.evaluate", { expression, returnByValue: true });
			if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
			return r.result.value;
		};

		// 1. Initial load auto-selects VIOLATED scenario
		const initial = await evalJs(`({
			scenarios: document.querySelectorAll("[data-blood-scenario]").length,
			verdict: document.querySelector("[data-blood-verdict-badge]")?.getAttribute("data-blood-verdict-badge"),
			nodes: document.querySelectorAll("#graph-viewport g[data-node-id]").length,
			steps: document.querySelectorAll("#step-list button[data-trace-step]").length,
			diffRows: document.querySelectorAll("#field-tbody tr.field-changed").length,
		})`);
		assert.equal(initial.scenarios, 2);
		assert.equal(initial.verdict, "VIOLATED");
		assert.ok(initial.nodes >= 4);
		assert.ok(initial.steps >= 3);
		assert.ok(initial.diffRows >= 1);

		// 2. Click Trace Only toggle and verify node count drops to trace nodes
		await evalJs('document.getElementById("trace-only-btn").click()');
		const traceOnlyCount = await evalJs('document.querySelectorAll("#graph-viewport g[data-node-id]").length');
		assert.ok(traceOnlyCount <= initial.steps);
		await evalJs('document.getElementById("trace-only-btn").click()');

		// 3. Step Prev and verify step indicator updates
		await evalJs('document.getElementById("step-prev").click()');
		const stepText = await evalJs('document.getElementById("step-pos").textContent');
		assert.match(stepText, /^Step \d+ \/ \d+$/);

		// 4. Switch to PROVED scenario
		await evalJs("document.querySelector('[data-blood-scenario=token_gate_atomic]').click()");
		const provedState = await evalJs(`({
			verdict: document.querySelector("[data-blood-verdict-badge]")?.getAttribute("data-blood-verdict-badge"),
			traceVisible: getComputedStyle(document.getElementById("trace-section")).display !== "none",
			nodes: document.querySelectorAll("#graph-viewport g[data-node-id]").length,
		})`);
		assert.equal(provedState.verdict, "PROVED");
		assert.equal(provedState.traceVisible, false);
		assert.ok(provedState.nodes >= 5);

				// 5. Keyboard navigation on graph nodes (tabindex=0 + Enter)
		const kbResult = await evalJs(`(() => {
			const nodes = document.querySelectorAll("#graph-viewport g[data-node-id]");
			const target = nodes[1];
			if (!target) return null;
			const tabIndex = target.getAttribute("tabindex");
			target.focus();
			target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
			return {
				tabIndex,
				inspector: document.getElementById("inspector-node")?.textContent,
				expected: "S" + target.dataset.nodeId,
			};
		})()`);
		assert.equal(kbResult.tabIndex, "0");
		assert.equal(kbResult.inspector, kbResult.expected);

		// 6. Empty bundle load resets selection and verdict badge cleanly
		await evalJs(`window.__BLOOD_EXPLORER__.loadBundle({
			schemaVersion: 1,
			generatedAt: new Date().toISOString(),
			packageName: "empty_pkg",
			bloodVersion: "test",
			scenarios: [],
			results: {},
		})`);
		const emptyState = await evalJs(`({
			badgeAttr: document.querySelector("[data-blood-verdict-badge]")?.getAttribute("data-blood-verdict-badge") ?? null,
			emptyVisible: getComputedStyle(document.getElementById("canvas-empty")).display !== "none",
		})`);
		assert.equal(emptyState.badgeAttr, null);
		assert.equal(emptyState.emptyVisible, true);

		// 7. Reload original bundle and verify mobile (390px) layout keeps graph pane visible
		await evalJs(`window.__BLOOD_EXPLORER__.loadBundle(${JSON.stringify(bundle)})`);
		await client.send("Emulation.setDeviceMetricsOverride", {
			width: 390,
			height: 844,
			deviceScaleFactor: 1,
			mobile: true,
		});
		const mobileRect = await evalJs(`(() => {
			const r = document.querySelector(".canvas-wrap").getBoundingClientRect();
			return { width: r.width, height: r.height };
		})()`);
		assert.ok(mobileRect.width >= 300, `expected mobile graph width >= 300, got ${mobileRect.width}`);
		assert.ok(mobileRect.height >= 300, `expected mobile graph height >= 300, got ${mobileRect.height}`);

		assert.deepEqual(client.errors, []);
	} finally {
		try {
			await kill();
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	}
});

test("embedBundleInHtml escapes </script> breakout payloads and preserves $$ / $& / $` / $' verbatim", () => {
	const tricky = "</script><script>window.__XSS__=1</script> $$ $& $` $' <tag>&</tag>\u2028\u2029";
	const fakeBundle = {
		schemaVersion: 1 as const,
		generatedAt: "2026-12-30T00:00:00.000Z",
		packageName: tricky,
		bloodVersion: "test",
		scenarios: [
			{
				id: "s1",
				label: tricky,
				specType: "S",
				verdict: "PROVED" as const,
				totalStates: 1,
				totalEdges: 0,
				durationMs: 1,
				detail: tricky,
				failureId: "",
				traceLen: 0,
			},
		],
		results: {
			s1: {
				schemaVersion: 1 as const,
				packageName: tricky,
				scenarioId: "s1",
				scenarioLabel: tricky,
				specType: "S",
				stateType: "St",
				actionType: "A",
				bloodVersion: "test",
				verdict: "PROVED" as const,
				detail: tricky,
				failureId: "",
				stats: {
					totalStates: 1,
					totalEdges: 0,
					renderedNodes: 1,
					renderedEdges: 0,
					maxDepth: 0,
					exhausted: true,
					durationMs: 1,
				},
				nodes: [
					{
						id: 0,
						label: "S0",
						fields: { payload: tricky },
						depth: 0,
						isInitial: true,
						isViolation: false,
						onTrace: false,
						traceSteps: [],
					},
				],
				edges: [],
				trace: [],
			},
		},
	};

	const html = embedBundleInHtml(fakeBundle);
	assert.ok(html.includes('http-equiv="Content-Security-Policy"'));
	const m = html.match(/<script id="blood-explorer-data" type="application\/json">([\s\S]*?)<\/script>/);
	assert.ok(m, "expected embedded data script tag");
	assert.ok(!m[1].includes("</script>"), "data script tag must not contain raw </script>");
	assert.ok(m[1].includes("\\u003c/script\\u003e"), "expected escaped \\u003c/script\\u003e");
	const roundTripped = JSON.parse(m[1]);
	assert.equal(roundTripped.packageName, tricky);
	assert.equal(roundTripped.results.s1.nodes[0].fields.payload, tricky);
});

test("viewer supports manual stepping, safe predicate filter, action search, SVG/MD/replay export, and URL hash deep links", async () => {
	const bundle = await runBloodBundle({ packageDir: TOKEN_GATE_DIR, bloodBin: BLOOD_BIN });
	const html = embedBundleInHtml(bundle);
	const tmp = mkdtempSync(join(tmpdir(), "blood-explorer-viewer-features-"));
	const htmlFile = join(tmp, "token-gate.html");
	writeFileSync(htmlFile, html, "utf8");

	// Open directly with a URL hash deep link to a specific scenario and step
	const { client, kill } = await openHeadlessChrome(`file://${htmlFile}#scenario=token_gate_race&step=1`);
	try {
		const evalJs = async (expression: string) => {
			const r = await client.send("Runtime.evaluate", { expression, returnByValue: true });
			if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
			return r.result.value;
		};

		// 1. Deep link restored scenario=token_gate_race and step=1
		const deep = await evalJs(`({
			scenario: window.__BLOOD_EXPLORER__.getState().selectedScenarioId,
			step: window.__BLOOD_EXPLORER__.getState().activeStep,
			hash: window.location.hash,
		})`);
		assert.equal(deep.scenario, "token_gate_race");
		assert.equal(deep.step, 1);
		assert.ok(deep.hash.includes("scenario=token_gate_race"));
		assert.ok(deep.hash.includes("step=1"));

		// 2. Test safe field-predicate filter (no eval)
		const filtered = await evalJs(`(() => {
			const inp = document.getElementById("predicate-input");
			inp.value = "sessions_minted > 0 && token_revoked == true";
			inp.dispatchEvent(new Event("input", { bubbles: true }));
			const matched = document.querySelectorAll("#graph-viewport g[data-node-id]").length;
			const status = document.getElementById("filter-status").textContent;
			// Invalid syntax shows error without throwing
			inp.value = "sessions_minted ==";
			inp.dispatchEvent(new Event("input", { bubbles: true }));
			const errStatus = document.getElementById("filter-status").textContent;
			document.getElementById("filter-clear-btn").click();
			return { matched, status, errStatus };
		})()`);
		assert.ok(filtered.matched >= 1, "expected at least 1 state matching predicate");
		assert.match(filtered.status, /Matched \d+ states/);
		assert.match(filtered.errStatus, /Filter error:/);

		// 3. Test action/invariant search
		const searchRes = await evalJs(`(() => {
			const inp = document.getElementById("search-input");
			inp.value = "Revoke";
			inp.dispatchEvent(new Event("input", { bubbles: true }));
			const edges = document.querySelectorAll("#graph-viewport path[marker-end]").length;
			const status = document.getElementById("filter-status").textContent;
			document.getElementById("filter-clear-btn").click();
			return { edges, status };
		})()`);
		assert.ok(searchRes.edges >= 1);
		assert.match(searchRes.status, /Matched/);

		// 4. Test SVG, Markdown, and Counterexample Replay exports (JSON/TS/Rust/Go)
		const exportsRes = await evalJs(`({
			svg: window.__BLOOD_EXPLORER__.buildSvgExport(),
			md: window.__BLOOD_EXPLORER__.buildMarkdownExport(),
			json: window.__BLOOD_EXPLORER__.buildReplayExport("json", false),
			ts: window.__BLOOD_EXPLORER__.buildReplayExport("ts", false),
			rust: window.__BLOOD_EXPLORER__.buildReplayExport("rust", false),
			go: window.__BLOOD_EXPLORER__.buildReplayExport("go", false),
		})`);
		assert.ok(exportsRes.svg.startsWith("<?xml"));
		assert.ok(exportsRes.svg.includes("<svg"));
		assert.ok(exportsRes.md.includes("stateDiagram-v2"));
		assert.ok(JSON.parse(exportsRes.json).steps.length >= 1);
		assert.ok(exportsRes.ts.includes("applyAction"));
		assert.ok(exportsRes.rust.includes("#[test]"));
		assert.ok(exportsRes.go.includes("func TestReplay_"));

		// 5. Switch to PROVED scenario and manually step through an outgoing transition
		const manual = await evalJs(`(() => {
			document.querySelector('[data-blood-scenario=token_gate_atomic]').click();
			const firstOut = document.querySelector("#outgoing-list button.outgoing-btn");
			if (!firstOut) return null;
			const expectedTo = Number(firstOut.dataset.stepTo);
			firstOut.click();
			return {
				selectedNode: window.__BLOOD_EXPLORER__.getState().selectedNodeId,
				expectedTo,
				pathLen: window.__BLOOD_EXPLORER__.getState().manualPath.length,
				manualJson: window.__BLOOD_EXPLORER__.buildReplayExport("json", true),
				hash: window.location.hash,
			};
		})()`);
		assert.ok(manual, "expected outgoing transition button on initial state");
		assert.equal(manual.selectedNode, manual.expectedTo);
		assert.equal(manual.pathLen, 2);
		assert.equal(JSON.parse(manual.manualJson).steps.length, 1);
		assert.ok(manual.hash.includes("scenario=token_gate_atomic"));
		assert.ok(manual.hash.includes("node=" + manual.expectedTo));

		assert.deepEqual(client.errors, []);
	} finally {
		try {
			await kill();
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	}
});
