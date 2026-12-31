import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parseBloodPackageSources } from "../core/index.ts";

const execFileAsync = promisify(execFile);
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI_PATH = join(ROOT, "cli", "blood-explorer.ts");
const SELF_MODEL_DIR = join(ROOT, "examples", "self-model");
const BLOOD_BIN = process.env.BLOOD_BIN || "blood";

const EXPECTED: Record<string, { verdict: string; failure?: string }> = {
	viewer_session_fixed: { verdict: "PROVED" },
	viewer_session_stale_mutant: { verdict: "VIOLATED", failure: "no-stale-result" },
	viewer_session_participant_mutant: { verdict: "VIOLATED", failure: "editor-only-run" },
	staging_pipeline_fixed: { verdict: "PROVED" },
	staging_pipeline_leak_mutant: { verdict: "VIOLATED", failure: "no-staging-leak" },
	staging_pipeline_edges_mutant: { verdict: "VIOLATED", failure: "edges-within-explored" },
};

async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
	try {
		const res = await execFileAsync(process.execPath, [CLI_PATH, ...args], {
			timeout: 180_000,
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

test("self-model discovers both dogfood state machines and all six scenarios", async () => {
	const parsed = parseBloodPackageSources(SELF_MODEL_DIR);
	assert.equal(parsed.packageName, "self_model");
	assert.deepEqual(
		parsed.models.map((m) => m.specType).sort(),
		["PipelineSpec", "SessionSpec"],
	);
	const r = await runCli([SELF_MODEL_DIR, "--list", "--blood", BLOOD_BIN]);
	assert.equal(r.code, 0, r.stderr);
	for (const id of Object.keys(EXPECTED)) {
		assert.match(r.stdout, new RegExp("\\b" + id + "\\b"));
	}
});

test("self-model scenarios produce the expected PROVED and VIOLATED verdicts and clean HTML", async () => {
	const tmp = mkdtempSync(join(tmpdir(), "blood-explorer-self-model-"));
	const outJson = join(tmp, "self-model.json");
	const outHtml = join(tmp, "self-model.html");
	try {
		const r = await runCli([SELF_MODEL_DIR, "--all", "--out", outJson, "--html", outHtml, "--blood", BLOOD_BIN]);
		assert.equal(r.code, 1, r.stderr);
		assert.ok(existsSync(outJson));
		assert.ok(existsSync(outHtml));
		const bundle = JSON.parse(readFileSync(outJson, "utf8"));
		assert.deepEqual(
			bundle.scenarios.map((s: { id: string }) => s.id).sort(),
			Object.keys(EXPECTED).sort(),
		);
		for (const [id, exp] of Object.entries(EXPECTED)) {
			const result = bundle.results[id];
			assert.ok(result, "missing result " + id);
			assert.equal(result.verdict, exp.verdict, id);
			if (exp.failure) {
				assert.match(String(result.failureId), new RegExp(exp.failure));
				assert.ok(result.trace.length >= 2, id + " should include a counterexample trace");
			}
			assert.equal(result.stats.renderedNodes, result.nodes.length, id);
			assert.equal(result.stats.renderedEdges, result.edges.length, id);
			assert.ok(result.stats.renderedEdges <= result.stats.totalEdges, id + ": renderedEdges must not exceed totalEdges");
			assert.ok(result.nodes.length > 0, id);
			assert.ok(result.nodes.length <= 16, id + " state space should stay compact");
		}
		const html = readFileSync(outHtml, "utf8");
		assert.ok(html.includes('<script id="blood-explorer-data" type="application/json">{'));
		assert.match(html, /viewer_session_fixed/);
		assert.match(html, /staging_pipeline_leak_mutant/);
		assert.equal(html.includes("</script><script"), false);
		const data = html.match(/<script id="blood-explorer-data" type="application\/json">([\s\S]*?)<\/script>/);
		assert.ok(data, "embedded JSON script tag");
		assert.equal(data![1].includes("<"), false);
		const embedded = JSON.parse(data![1].replace(/\\u003c/g, "<").replace(/\\u003e/g, ">").replace(/\\u0026/g, "&"));
		assert.equal(embedded.scenarios.length, 6);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});
