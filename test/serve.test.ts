import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI_PATH = join(ROOT, "cli", "blood-explorer.ts");
const TOKEN_GATE_DIR = join(ROOT, "examples", "token-gate");
const BLOOD_BIN = process.env.BLOOD_BIN || "blood";
const CHROME_BIN =
	process.env.CHROME_BIN ||
	["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => existsSync(p)) ||
	"google-chrome";

interface SseEvent {
	event: string;
	data: string;
}

function parseSse(buffer: string): { events: SseEvent[]; rest: string } {
	const events: SseEvent[] = [];
	const parts = buffer.split("\n\n");
	const rest = parts.pop() ?? "";
	for (const part of parts) {
		let event = "message";
		const data: string[] = [];
		for (const line of part.split("\n")) {
			if (line.startsWith("event:")) event = line.slice(6).trim();
			else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
		}
		if (data.length > 0) events.push({ event, data: data.join("\n") });
	}
	return { events, rest };
}

async function waitFor(predicate: () => boolean, timeoutMs: number, label: string): Promise<void> {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 50));
	}
	throw new Error("Timed out waiting for " + label);
}

function startCli(args: string[]): { proc: ChildProcess; stdout: () => string; stderr: () => string } {
	const proc = spawn(process.execPath, [CLI_PATH, ...args], {
		stdio: ["ignore", "pipe", "pipe"],
	});
	let stdout = "";
	let stderr = "";
	proc.stdout?.on("data", (chunk: Buffer) => {
		stdout += chunk.toString("utf8");
	});
	proc.stderr?.on("data", (chunk: Buffer) => {
		stderr += chunk.toString("utf8");
	});
	return {
		proc,
		stdout: () => stdout,
		stderr: () => stderr,
	};
}

async function stopCli(proc: ChildProcess): Promise<number | null> {
	if (proc.exitCode !== null) return proc.exitCode;
	proc.kill("SIGTERM");
	return await new Promise((resolveExit) => {
		const timer = setTimeout(() => {
			proc.kill("SIGKILL");
		}, 5000);
		proc.on("exit", (code) => {
			clearTimeout(timer);
			resolveExit(code);
		});
	});
}

test("--serve --watch --port 0 serves the viewer, rebuilds on save, and survives a syntax error", async () => {
	const tmp = mkdtempSync(join(tmpdir(), "blood-explorer-serve-"));
	const pkg = join(tmp, "token-gate");
	cpSync(TOKEN_GATE_DIR, pkg, { recursive: true });
	const cli = startCli([pkg, "--all", "--serve", "--watch", "--port", "0", "--blood", BLOOD_BIN]);
	let sseAbort: AbortController | null = null;
	try {
		await waitFor(() => /Serving http:\/\/127\.0\.0\.1:\d+/.test(cli.stdout()), 60_000, "server URL");
		const urlMatch = cli.stdout().match(/Serving (http:\/\/127\.0\.0\.1:\d+)/);
		assert.ok(urlMatch, cli.stdout() + cli.stderr());
		const base = urlMatch[1];

		const page = await fetch(base + "/");
		assert.equal(page.status, 200);
		const html = await page.text();
		assert.match(html, /<meta name="blood-explorer-live" content="1"/);
		assert.match(html, /connect-src 'self'/);
		assert.doesNotMatch(html, /connect-src 'none'/);
		assert.match(html, /token_gate_atomic/);
		const csp = page.headers.get("content-security-policy") || "";
		assert.match(csp, /connect-src 'self'/);

		const bundleRes = await fetch(base + "/bundle.json");
		assert.equal(bundleRes.status, 200);
		const bundle = await bundleRes.json();
		assert.equal(bundle.schemaVersion, 1);
		assert.equal(bundle.scenarios.find((s: { id: string }) => s.id === "token_gate_atomic").verdict, "PROVED");

		sseAbort = new AbortController();
		const sseRes = await fetch(base + "/events", { signal: sseAbort.signal });
		assert.equal(sseRes.status, 200);
		assert.match(sseRes.headers.get("content-type") || "", /text\/event-stream/);
		assert.ok(sseRes.body);
		const reader = sseRes.body.getReader();
		const decoder = new TextDecoder();
		let sseBuf = "";
		const events: SseEvent[] = [];
		const pump = (async () => {
			try {
				while (true) {
					const { done, value } = await reader.read();
					if (done) break;
					sseBuf += decoder.decode(value, { stream: true });
					const parsed = parseSse(sseBuf);
					events.push(...parsed.events);
					sseBuf = parsed.rest;
				}
			} catch {
				// aborted on shutdown
			}
		})();

		await waitFor(() => events.some((e) => e.event === "bundle") && events.some((e) => e.event === "status"), 10_000, "initial SSE events");
		const initialStatus = events.find((e) => e.event === "status");
		assert.equal(JSON.parse(initialStatus!.data).state, "ready");

		const modelPath = join(pkg, "token_gate.blood");
		const original = readFileSync(modelPath, "utf8");
		const brokenInvariant = original.replace("sessions_minted: 0u8,", "sessions_minted: 2u8,");
		assert.notEqual(brokenInvariant, original);
		const beforeEdit = events.length;
		writeFileSync(modelPath, brokenInvariant, "utf8");

		await waitFor(() => {
			return events.slice(beforeEdit).some((e) => {
				if (e.event !== "bundle") return false;
				const next = JSON.parse(e.data);
				const atomic = next.scenarios.find((s: { id: string }) => s.id === "token_gate_atomic");
				return atomic && atomic.verdict === "VIOLATED";
			});
		}, 60_000, "rebuilt bundle after invariant edit");

		const afterInvariant = await (await fetch(base + "/bundle.json")).json();
		assert.equal(afterInvariant.scenarios.find((s: { id: string }) => s.id === "token_gate_atomic").verdict, "VIOLATED");

		const beforeSyntax = events.length;
		writeFileSync(modelPath, brokenInvariant.replace("pub token_active: bool", "pub token_active: bool +++"), "utf8");
		await waitFor(() => {
			return events.slice(beforeSyntax).some((e) => e.event === "status" && JSON.parse(e.data).state === "error");
		}, 60_000, "syntax error status");
		const errorEvent = events.slice(beforeSyntax).find((e) => e.event === "status" && JSON.parse(e.data).state === "error");
		const errorPayload = JSON.parse(errorEvent!.data);
		assert.match(String(errorPayload.message), /syntax_error|expected comma/i);
		assert.equal(cli.proc.exitCode, null, "server should stay up after a syntax error");

		const kept = await (await fetch(base + "/bundle.json")).json();
		assert.equal(kept.scenarios.find((s: { id: string }) => s.id === "token_gate_atomic").verdict, "VIOLATED");

		const beforeFix = events.length;
		writeFileSync(modelPath, original, "utf8");
		await waitFor(() => {
			const later = events.slice(beforeFix);
			const recovered = later.some((e) => e.event === "status" && JSON.parse(e.data).state === "ready");
			const restored = later.some((e) => {
				if (e.event !== "bundle") return false;
				const next = JSON.parse(e.data);
				const atomic = next.scenarios.find((s: { id: string }) => s.id === "token_gate_atomic");
				return atomic && atomic.verdict === "PROVED";
			});
			return recovered && restored;
		}, 60_000, "recovery after fixing syntax error");

		const restored = await (await fetch(base + "/bundle.json")).json();
		assert.equal(restored.scenarios.find((s: { id: string }) => s.id === "token_gate_atomic").verdict, "PROVED");
		assert.equal(cli.proc.exitCode, null);

		sseAbort.abort();
		await pump;
		const code = await stopCli(cli.proc);
		assert.equal(code, 0);
	} finally {
		sseAbort?.abort();
		if (cli.proc.exitCode === null) await stopCli(cli.proc);
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("standalone --html export stays offline and makes no network requests", async () => {
	const tmp = mkdtempSync(join(tmpdir(), "blood-explorer-offline-"));
	const htmlFile = join(tmp, "token-gate.html");
	const cli = startCli([TOKEN_GATE_DIR, "--scenario", "token_gate_atomic", "--html", htmlFile, "--blood", BLOOD_BIN]);
	const exitCode = await new Promise<number | null>((resolveExit) => {
		cli.proc.on("exit", (code) => resolveExit(code));
	});
	assert.equal(exitCode, 0, cli.stderr());
	const html = readFileSync(htmlFile, "utf8");
	assert.match(html, /connect-src 'none'/);
	assert.doesNotMatch(html, /<meta name="blood-explorer-live"/);

	const userDataDir = mkdtempSync(join(tmpdir(), "blood-explorer-chrome-offline-"));
	const proc = spawn(
		CHROME_BIN,
		[
			"--headless=new",
			"--no-sandbox",
			"--disable-gpu",
			"--disable-dev-shm-usage",
			"--remote-debugging-port=0",
			`--user-data-dir=${userDataDir}`,
			"--window-size=1200,800",
			`file://${htmlFile}`,
		],
		{ stdio: ["ignore", "pipe", "pipe"] },
	);
	try {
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
		const httpBase = wsEndpoint.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.+$/, "");
		let pageTarget: { type: string; webSocketDebuggerUrl?: string } | undefined;
		for (let attempt = 0; attempt < 20 && !pageTarget; attempt++) {
			const targets = (await (await fetch(`${httpBase}/json/list`)).json()) as Array<{ type: string; webSocketDebuggerUrl?: string }>;
			pageTarget = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
			if (!pageTarget) await new Promise((r) => setTimeout(r, 150));
		}
		assert.ok(pageTarget?.webSocketDebuggerUrl, "Chrome page target missing at " + httpBase);
		const ws = new WebSocket(pageTarget!.webSocketDebuggerUrl!);
		await new Promise<void>((res, rej) => {
			ws.addEventListener("open", () => res());
			ws.addEventListener("error", (e) => rej(new Error(String(e))));
		});
		let msgId = 0;
		const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
		const requests: Array<{ url: string; type?: string }> = [];
		ws.addEventListener("message", (ev) => {
			const msg = JSON.parse(String(ev.data));
			if (msg.id && pending.has(msg.id)) {
				const p = pending.get(msg.id)!;
				pending.delete(msg.id);
				if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
				else p.resolve(msg.result);
			} else if (msg.method === "Network.requestWillBeSent") {
				requests.push({ url: String(msg.params?.request?.url || ""), type: msg.params?.type });
			}
		});
		const send = (method: string, params: Record<string, unknown> = {}) =>
			new Promise<any>((resolveCmd, rejectCmd) => {
				const id = ++msgId;
				pending.set(id, { resolve: resolveCmd, reject: rejectCmd });
				ws.send(JSON.stringify({ id, method, params }));
			});
		await send("Network.enable");
		await send("Page.enable");
		await send("Page.reload", { ignoreCache: true });
		await new Promise((r) => setTimeout(r, 1200));
		const evaluated = await send("Runtime.evaluate", {
			expression: "Boolean(window.__BLOOD_EXPLORER__ && window.__BLOOD_EXPLORER__.getState().bundle)",
			returnByValue: true,
		});
		assert.equal(evaluated.result?.value, true);
		const liveFlag = await send("Runtime.evaluate", {
			expression: "document.querySelector('meta[name=\"blood-explorer-live\"]') ? document.querySelector('meta[name=\"blood-explorer-live\"]').content : ''",
			returnByValue: true,
		});
		assert.equal(liveFlag.result?.value, "");
		const extra = requests.filter((req) => {
			if (req.url.startsWith("file://") && req.url.includes("token-gate.html")) return false;
			if (req.url.startsWith("data:")) return false;
			return true;
		});
		assert.deepEqual(extra, [], "offline HTML made network requests: " + JSON.stringify(requests));
		ws.close();
	} finally {
		try {
			if (proc.exitCode === null && proc.signalCode === null) {
				const exited = new Promise<void>((resolveExit) => {
					proc.once("exit", () => resolveExit());
				});
				proc.kill("SIGKILL");
				await exited;
			}
			rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	}
});
