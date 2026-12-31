// The explorer's agent tools through a real session worker on the faux model.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const EXAMPLES = fileURLToPath(new URL("../../examples/", import.meta.url));

let t: TestServer;
let h: TestHarness;
beforeEach(async () => {
	t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	h = await testHarness(t, { plugins: [ROOT] }, context);
});
afterEach(async () => {
	try {
		await h?.close(context);
	} finally {
		await t?.close(context);
	}
});

function script(code: string) {
	return [
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	];
}

it("installs the workbench tools on the explorer kind", async () => {
	h.respond(
		script(
			'const names = Object.keys(tools).filter((n) => n.startsWith("beardthelion__blood_explorer__explorer__")).sort(); return names;',
		),
	);
	assert.equal((await h.ask("List tools.", context)).status, "done");
	const text = h.results()[0]!.text;
	for (const verb of ["sources", "propose_edit", "proposals", "apply_proposal", "reject_proposal", "verify", "pin_step", "pins", "unpin_step", "compare"]) {
		assert.ok(text.includes(`beardthelion__blood_explorer__explorer__${verb}`), `${verb} missing in ${text}`);
	}
});

it("lets the session's agents, Editors of their session, propose, verify, pin, and compare", async () => {
	const dir = mkdtempSync(join(tmpdir(), "blood-roam-agent-"));
	cpSync(join(EXAMPLES, "token-gate"), dir, { recursive: true });
	const code = [
		'const { explorer } = await tools.beardthelion__blood_explorer__explorer__make({ name: "Gate" });',
		`const dir = ${JSON.stringify(dir)};`,
		"const T = tools;",
		"const src = await T.beardthelion__blood_explorer__explorer__sources({ explorer, dir });",
		'const p = await T.beardthelion__blood_explorer__explorer__propose_edit({ explorer, dir, file: "token_gate.blood", oldText: "pub atomic_consume: bool", newText: "pub atomic_consume: bool // agent", summary: "annotate" });',
		"const id = JSON.parse(p.proposals).at(-1).id;",
		"const applied = await T.beardthelion__blood_explorer__explorer__apply_proposal({ explorer, proposal: id });",
		'const v = await T.beardthelion__blood_explorer__explorer__verify({ explorer, dir, scenario: "token_gate_race" });',
		'const pin = await T.beardthelion__blood_explorer__explorer__pin_step({ explorer, dir, scenario: "token_gate_race", step: 2, note: "second step" });',
		'const cmp = await T.beardthelion__blood_explorer__explorer__compare({ explorer, leftScenario: "token_gate_atomic", rightScenario: "token_gate_race", leftDir: dir, rightDir: dir });',
		"return { files: JSON.parse(src.files).map((f) => f.file), applied: JSON.parse(applied.proposals), pin: JSON.parse(pin.pins), verdicts: JSON.parse(v.verdicts), left: JSON.parse(cmp.left), right: JSON.parse(cmp.right), diff: JSON.parse(cmp.diff) };",
	].join("\n");
	h.respond(script(code));
	assert.equal((await h.ask("Work on the gate model.", context)).status, "done");
	const text = h.results()[0]!.text;
	const out = JSON.parse(text.slice(text.indexOf("{")));
	assert.deepEqual(out.files, ["package.blood", "token_gate.blood", "token_gate_tests.blood"]);
	assert.equal(out.applied[0].status, "applied");
	assert.equal(out.applied[0].author, "agent");
	assert.ok(readFileSync(join(dir, "token_gate.blood"), "utf8").includes("// agent"));
	assert.equal(out.pin[0].step, 2);
	assert.equal(out.pin[0].note, "second step");
	assert.equal(out.left.verdict, "PROVED");
	assert.equal(out.right.verdict, "VIOLATED");
	assert.equal(out.diff.sameVerdict, false);
});
