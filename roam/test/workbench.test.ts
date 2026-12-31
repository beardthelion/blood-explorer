import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { runBloodScenario } from "../../core/index.ts";
import {
	applyProposal,
	applyReplacement,
	diffResults,
	listSources,
	makePin,
	makeProposal,
	rejectProposal,
	resolveBloodFile,
} from "../workbench.ts";

const EXAMPLES = fileURLToPath(new URL("../../examples/", import.meta.url));

function copyExample(name: string): string {
	const dir = mkdtempSync(join(tmpdir(), "blood-roam-"));
	cpSync(join(EXAMPLES, name), dir, { recursive: true });
	return dir;
}

it("lists only the package's top-level .blood files", () => {
	const dir = copyExample("token-gate");
	const listed = listSources(dir);
	assert.deepEqual(
		listed.files.map((f) => f.file),
		["package.blood", "token_gate.blood", "token_gate_tests.blood"],
	);
	assert.ok(listed.files.every((f) => f.sha256.length === 64));
});

it("refuses paths outside the package, non-.blood files, and symlinks", () => {
	const dir = copyExample("token-gate");
	for (const bad of ["../token-gate/token_gate.blood", "/etc/passwd", "sub/x.blood", "notes.txt", ".hidden.blood", "__blood_explorer_driver.blood", ""]) {
		assert.throws(() => resolveBloodFile(dir, bad), Error, bad);
	}
	const outside = join(mkdtempSync(join(tmpdir(), "blood-roam-out-")), "outside.blood");
	writeFileSync(outside, "fn x() {}\n");
	symlinkSync(outside, join(dir, "linked.blood"));
	assert.throws(() => resolveBloodFile(dir, "linked.blood"), /symlink/);
	assert.ok(!listSources(dir).files.some((f) => f.file === "linked.blood"));
});

it("requires oldText to occur exactly once", () => {
	assert.equal(applyReplacement("a b c", "b", "B"), "a B c");
	assert.throws(() => applyReplacement("a b b", "b", "B"), /2 times/);
	assert.throws(() => applyReplacement("a", "z", "B"), /does not occur/);
	assert.throws(() => applyReplacement("a", "", "B"), /must not be empty/);
});

it("proposes without writing, then applies the edit to the file", () => {
	const dir = copyExample("token-gate");
	const before = readFileSync(join(dir, "token_gate.blood"), "utf8");
	const p = makeProposal(
		{ dir, file: "token_gate.blood", oldText: "pub atomic_consume: bool", newText: "pub atomic_consume: bool // proposed", summary: "annotate" },
		"agent",
		[],
	);
	assert.equal(p.status, "pending");
	assert.equal(readFileSync(join(dir, "token_gate.blood"), "utf8"), before);
	const { proposal, written } = applyProposal(p, "Ann");
	assert.equal(written, true);
	assert.equal(proposal.status, "applied");
	assert.equal(proposal.decidedBy, "Ann");
	assert.ok(readFileSync(join(dir, "token_gate.blood"), "utf8").includes("pub atomic_consume: bool // proposed"));
	assert.throws(() => applyProposal(proposal, "Ann"), /not pending/);
});

it("marks a proposal stale and writes nothing when the file changed underneath", () => {
	const dir = copyExample("token-gate");
	const p = makeProposal(
		{ dir, file: "token_gate.blood", oldText: "pub atomic_consume: bool", newText: "pub atomic_consume: bool // x", summary: "" },
		"agent",
		[],
	);
	const changed = readFileSync(join(dir, "token_gate.blood"), "utf8").replace("pub atomic_consume: bool", "pub renamed_consume: bool");
	writeFileSync(join(dir, "token_gate.blood"), changed);
	const { proposal, written } = applyProposal(p, "Ann");
	assert.equal(written, false);
	assert.equal(proposal.status, "stale");
	assert.equal(readFileSync(join(dir, "token_gate.blood"), "utf8"), changed);
});

it("rejects a proposal without touching the file", () => {
	const dir = copyExample("token-gate");
	const before = readFileSync(join(dir, "token_gate.blood"), "utf8");
	const p = makeProposal({ dir, file: "token_gate.blood", oldText: "pub atomic_consume: bool", newText: "x", summary: "" }, "agent", []);
	assert.equal(rejectProposal(p, "Ann").status, "rejected");
	assert.equal(readFileSync(join(dir, "token_gate.blood"), "utf8"), before);
});

it("pins a counterexample step and refuses steps out of range", async () => {
	const dir = copyExample("token-gate");
	const r = await runBloodScenario({ packageDir: dir, scenarioId: "token_gate_race", maxRenderNodes: 64 });
	assert.equal(r.verdict, "VIOLATED");
	const pin = makePin(r, dir, 1, "checked before consume", "agent", []);
	assert.equal(pin.step, 1);
	assert.equal(pin.action, r.trace[1]!.action);
	assert.deepEqual(pin.fields, r.trace[1]!.fields);
	assert.equal(pin.traceLen, r.trace.length);
	assert.throws(() => makePin(r, dir, r.trace.length, "", "agent", []), /out of range/);
	assert.throws(() => makePin(r, dir, -1, "", "agent", []), /out of range/);
	const proved = await runBloodScenario({ packageDir: dir, scenarioId: "token_gate_atomic", maxRenderNodes: 64 });
	if (proved.trace.length === 0) assert.throws(() => makePin(proved, dir, 0, "", "agent", []), /no counterexample/);
});

it("diffs two competing scenarios", async () => {
	const dir = copyExample("token-gate");
	const left = await runBloodScenario({ packageDir: dir, scenarioId: "token_gate_atomic", maxRenderNodes: 64 });
	const right = await runBloodScenario({ packageDir: dir, scenarioId: "token_gate_race", maxRenderNodes: 64 });
	const d = diffResults(left, right);
	assert.equal(left.verdict, "PROVED");
	assert.equal(right.verdict, "VIOLATED");
	assert.equal(d.sameVerdict, false);
	assert.equal(d.statesDelta, right.stats.totalStates - left.stats.totalStates);
	assert.equal(d.traceLenDelta, right.trace.length - left.trace.length);
});
