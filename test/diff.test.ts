import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
	diffBundles,
	formatDiffMarkdown,
	formatDiffTerminal,
	SCHEMA_VERSION,
	type ExploreBundle,
	type ExploreRunResult,
} from "../core/index.ts";

const execFileAsync = promisify(execFile);
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI_PATH = join(ROOT, "cli", "blood-explorer.ts");
const BLOOD_BIN = process.env.BLOOD_BIN || "blood";

function makeResult(
	id: string,
	verdict: "PROVED" | "VIOLATED",
	nodes: Array<{ id: number; fields: Record<string, unknown> }>,
	edges: Array<{ from: number; to: number; action: string }>,
	failureId = "",
): ExploreRunResult {
	return {
		schemaVersion: SCHEMA_VERSION,
		packageName: "demo",
		scenarioId: id,
		scenarioLabel: id,
		specType: "Spec",
		stateType: "State",
		actionType: "Act",
		bloodVersion: "test",
		verdict,
		hasDeadlock: false,
		detail: verdict,
		failureId,
		stats: {
			totalStates: nodes.length,
			totalEdges: edges.length,
			renderedNodes: nodes.length,
			renderedEdges: edges.length,
			deadlockStates: 0,
			maxDepth: 1,
			exhausted: true,
			durationMs: 1,
		},
		nodes: nodes.map((n, i) => ({
			id: n.id,
			label: "S" + n.id,
			fields: n.fields,
			depth: i,
			isInitial: i === 0,
			isViolation: verdict === "VIOLATED" && i === nodes.length - 1,
			isDeadlock: false,
			onTrace: false,
			traceSteps: [],
		})),
		edges: edges.map((e) => ({ ...e, onTrace: false })),
		trace: [],
	};
}

function makeBundle(results: ExploreRunResult[]): ExploreBundle {
	const map: Record<string, ExploreRunResult> = {};
	for (const r of results) map[r.scenarioId] = r;
	return {
		schemaVersion: SCHEMA_VERSION,
		generatedAt: "2026-12-30T00:00:00.000Z",
		packageName: "demo",
		bloodVersion: "test",
		scenarios: results.map((r) => ({
			id: r.scenarioId,
			label: r.scenarioLabel,
			specType: r.specType,
			verdict: r.verdict,
			hasDeadlock: r.hasDeadlock,
			deadlockStates: r.stats.deadlockStates,
			totalStates: r.stats.totalStates,
			totalEdges: r.stats.totalEdges,
			durationMs: r.stats.durationMs,
			detail: r.detail,
			failureId: r.failureId,
			traceLen: r.trace.length,
		})),
		results: map,
	};
}

async function runCli(args: string[], cwd?: string): Promise<{ code: number; stdout: string; stderr: string }> {
	try {
		const res = await execFileAsync(process.execPath, [CLI_PATH, ...args], {
			cwd,
			timeout: 120_000,
			maxBuffer: 16 * 1024 * 1024,
		});
		return { code: 0, stdout: res.stdout, stderr: res.stderr };
	} catch (err: any) {
		return {
			code: typeof err?.code === "number" ? err.code : 2,
			stdout: String(err?.stdout ?? ""),
			stderr: String(err?.stderr ?? ""),
		};
	}
}

test("diffBundles detects regressions, fixes, and added/removed states and edges", () => {
	const before = makeBundle([
		makeResult(
			"auth_check",
			"PROVED",
			[{ id: 0, fields: { ok: true } }],
			[],
		),
		makeResult(
			"race_fix",
			"VIOLATED",
			[
				{ id: 0, fields: { step: 0 } },
				{ id: 1, fields: { step: 1 } },
			],
			[{ from: 0, to: 1, action: "Race" }],
			"race-inv",
		),
	]);
	const after = makeBundle([
		makeResult(
			"auth_check",
			"VIOLATED",
			[
				{ id: 0, fields: { ok: true } },
				{ id: 1, fields: { ok: false } },
			],
			[{ from: 0, to: 1, action: "Bypass" }],
			"auth-bypass",
		),
		makeResult(
			"race_fix",
			"PROVED",
			[{ id: 0, fields: { step: 0 } }],
			[],
		),
	]);

	const diff = diffBundles(before, after, { beforeLabel: "base", afterLabel: "pr" });
	assert.equal(diff.hasRegression, true);
	assert.equal(diff.summary.regressions, 1);
	assert.equal(diff.summary.newViolations, 1);
	assert.equal(diff.summary.fixed, 1);

	const auth = diff.scenarios.find((s) => s.id === "auth_check")!;
	assert.equal(auth.status, "regression");
	assert.equal(auth.addedStates.length, 1);
	assert.equal(auth.addedEdges.length, 1);

	const race = diff.scenarios.find((s) => s.id === "race_fix")!;
	assert.equal(race.status, "fixed");
	assert.equal(race.removedStates.length, 1);
	assert.equal(race.removedEdges.length, 1);

	const term = formatDiffTerminal(diff);
	assert.match(term, /REGRESSION/);
	assert.match(term, /FIXED/);
	assert.match(term, /auth-bypass/);

	const md = formatDiffMarkdown(diff);
	assert.ok(md.includes("<!-- blood-explorer-diff -->"));
	assert.match(md, /REGRESSION DETECTED/);
	assert.match(md, /\| `auth_check` \| regression \|/);
});

test("CLI diff compares JSON bundles, returns exit 1 on regression, exit 0 on pass, and writes HTML diff overlay", async () => {
	const tmp = mkdtempSync(join(tmpdir(), "blood-explorer-diff-cli-"));
	try {
		const b1 = makeBundle([makeResult("s1", "PROVED", [{ id: 0, fields: { x: 0 } }], [])]);
		const b2 = makeBundle([
			makeResult(
				"s1",
				"VIOLATED",
				[
					{ id: 0, fields: { x: 0 } },
					{ id: 1, fields: { x: 1 } },
				],
				[{ from: 0, to: 1, action: "Break" }],
				"x-zero",
			),
		]);
		const f1 = join(tmp, "b1.json");
		const f2 = join(tmp, "b2.json");
		const htmlOut = join(tmp, "diff.html");
		writeFileSync(f1, JSON.stringify(b1));
		writeFileSync(f2, JSON.stringify(b2));

		const regRun = await runCli(["diff", f1, f2, "--format", "markdown", "--html", htmlOut]);
		assert.equal(regRun.code, 1, regRun.stderr);
		assert.ok(regRun.stdout.includes("<!-- blood-explorer-diff -->"));
		assert.ok(existsSync(htmlOut));
		const html = readFileSync(htmlOut, "utf8");
		assert.ok(html.includes('"hasRegression":true'));

		// Reverse direction (VIOLATED -> PROVED) is a fix, so exit 0
		const fixRun = await runCli(["diff", f2, f1]);
		assert.equal(fixRun.code, 0, fixRun.stderr);
		assert.match(fixRun.stdout, /FIXED/);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("CLI diff compares two git refs with --dir against live Blood", async () => {
	const r = await runCli([
		"diff",
		"HEAD",
		"HEAD",
		"--dir",
		"examples/token-gate",
		"--format",
		"json",
		"--blood",
		BLOOD_BIN,
	], ROOT);
	assert.equal(r.code, 0, r.stderr);
	const parsed = JSON.parse(r.stdout);
	assert.equal(parsed.hasRegression, false);
	assert.equal(parsed.summary.unchanged, 2);
});
