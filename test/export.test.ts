import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { formatTraceExport, runBloodScenario } from "../core/index.ts";

const execFileAsync = promisify(execFile);
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI_PATH = join(ROOT, "cli", "blood-explorer.ts");
const TOKEN_GATE_DIR = join(ROOT, "examples", "token-gate");
const BLOOD_BIN = process.env.BLOOD_BIN || "blood";

async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
	try {
		const res = await execFileAsync(process.execPath, [CLI_PATH, ...args], {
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

test("formatTraceExport generates JSON, TypeScript, Rust, and Go replay harnesses", async () => {
	const res = await runBloodScenario({
		packageDir: TOKEN_GATE_DIR,
		scenarioId: "token_gate_race",
		bloodBin: BLOOD_BIN,
	});
	assert.equal(res.verdict, "VIOLATED");
	assert.ok(res.trace.length >= 2);

	const jsonOut = JSON.parse(formatTraceExport(res, "json"));
	assert.equal(jsonOut.schemaVersion, 1);
	assert.equal(jsonOut.scenarioId, "token_gate_race");
	assert.equal(jsonOut.steps.length, res.trace.length - 1);
	assert.ok(typeof jsonOut.steps[0].action === "string");

	const tsOut = formatTraceExport(res, "ts");
	assert.ok(tsOut.includes('import test from "node:test";'));
	assert.ok(tsOut.includes("const STEPS: TraceStep[]"));
	assert.ok(tsOut.includes("applyAction"));

	const rustOut = formatTraceExport(res, "rust");
	assert.ok(rustOut.includes("#[test]"));
	assert.ok(rustOut.includes("fn replay_token_gate_race()"));

	const goOut = formatTraceExport(res, "go");
	assert.ok(goOut.includes("func TestReplay_token_gate_race(t *testing.T)"));
	assert.ok(goOut.includes("type traceStep struct"));
});

test("CLI export writes JSON and TypeScript replay files from a package dir", async () => {
	const tmp = mkdtempSync(join(tmpdir(), "blood-explorer-export-"));
	try {
		const outTs = join(tmp, "replay.test.ts");
		const r1 = await runCli([
			"export",
			TOKEN_GATE_DIR,
			"--scenario",
			"token_gate_race",
			"--format",
			"ts",
			"--out",
			outTs,
			"--blood",
			BLOOD_BIN,
		]);
		assert.equal(r1.code, 0, r1.stderr);
		assert.ok(existsSync(outTs));
		const content = readFileSync(outTs, "utf8");
		assert.ok(content.includes("replay token_gate_race"));

		const r2 = await runCli(["export", TOKEN_GATE_DIR, "--format", "json", "--blood", BLOOD_BIN]);
		assert.equal(r2.code, 0, r2.stderr);
		const parsed = JSON.parse(r2.stdout);
		assert.equal(parsed.scenarioId, "token_gate_race");
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});
