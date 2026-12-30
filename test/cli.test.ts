import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI_PATH = join(ROOT, "cli", "blood-explorer.ts");
const TOKEN_GATE_DIR = join(ROOT, "examples", "token-gate");
const LOCK_COUNTER_DIR = join(ROOT, "examples", "lock-counter");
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

test("CLI --help exits 0 and prints usage", async () => {
	const r = await runCli(["--help"]);
	assert.equal(r.code, 0);
	assert.match(r.stdout, /Usage: blood-explorer/);
});

test("CLI --list exits 0 and lists discovered scenarios", async () => {
	const r = await runCli([LOCK_COUNTER_DIR, "--list", "--blood", BLOOD_BIN]);
	assert.equal(r.code, 0);
	assert.match(r.stdout, /mutex_guarded/);
	assert.match(r.stdout, /unlocked_mutant/);
});

test("CLI exits 0 when all explored scenarios are PROVED and writes --out JSON", async () => {
	const tmp = mkdtempSync(join(tmpdir(), "blood-explorer-cli-0-"));
	const outJson = join(tmp, "proved.json");
	try {
		const r = await runCli([TOKEN_GATE_DIR, "--scenario", "token_gate_atomic", "--out", outJson, "--blood", BLOOD_BIN]);
		assert.equal(r.code, 0, r.stderr);
		assert.ok(existsSync(outJson));
		const parsed = JSON.parse(readFileSync(outJson, "utf8"));
		assert.equal(parsed.schemaVersion, 1);
		assert.equal(parsed.scenarios.length, 1);
		assert.equal(parsed.scenarios[0].verdict, "PROVED");
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("CLI exits 1 when any scenario is VIOLATED and writes --html standalone viewer", async () => {
	const tmp = mkdtempSync(join(tmpdir(), "blood-explorer-cli-1-"));
	const outJson = join(tmp, "all.json");
	const outHtml = join(tmp, "all.html");
	try {
		const r = await runCli([TOKEN_GATE_DIR, "--all", "--out", outJson, "--html", outHtml, "--blood", BLOOD_BIN]);
		assert.equal(r.code, 1, r.stderr);
		assert.ok(existsSync(outJson));
		assert.ok(existsSync(outHtml));
		const html = readFileSync(outHtml, "utf8");
		assert.ok(html.includes('<script id="blood-explorer-data" type="application/json">{'));
		assert.match(html, /token_gate_race/);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("CLI exits 2 on unknown scenario, missing dir, or bad option", async () => {
	const r1 = await runCli([TOKEN_GATE_DIR, "--scenario", "missing_id", "--blood", BLOOD_BIN]);
	assert.equal(r1.code, 2);
	assert.match(r1.stderr, /not found/i);

	const r2 = await runCli(["/nonexistent-blood-pkg-xyz", "--blood", BLOOD_BIN]);
	assert.equal(r2.code, 2);

	const r3 = await runCli(["--unknown-flag"]);
	assert.equal(r3.code, 2);
});

test("CLI rejects --max-depth 0 and --max-states 0 with exit code 2", async () => {
	const r1 = await runCli([TOKEN_GATE_DIR, "--max-depth", "0", "--blood", BLOOD_BIN]);
	assert.equal(r1.code, 2);
	assert.match(r1.stderr, /positive integer/i);

	const r2 = await runCli([TOKEN_GATE_DIR, "--max-states", "0", "--blood", BLOOD_BIN]);
	assert.equal(r2.code, 2);
	assert.match(r2.stderr, /positive integer/i);
});

test("CLI resolves relative --blood path before running in staging directory", async () => {
	if (!BLOOD_BIN.startsWith("/")) return;
	const { relative } = await import("node:path");
	const relBlood = relative(process.cwd(), BLOOD_BIN);
	const r = await runCli([TOKEN_GATE_DIR, "--scenario", "token_gate_atomic", "--blood", relBlood]);
	assert.equal(r.code, 0, r.stderr);
	const parsed = JSON.parse(r.stdout);
	assert.equal(parsed.scenarios[0].verdict, "PROVED");
});
