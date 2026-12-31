// The explorer kind on a real Pi Roam test server: Editor runs the workbench, Viewer and Participant cannot.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { ExplorerKind } from "../contract.ts";
import { bloodExplorerPlugin } from "../plugin.ts";
import explorerServer from "../server.ts";
import type { CompareRecord, Pin, Proposal } from "../workbench.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const EXAMPLES = fileURLToPath(new URL("../../examples/", import.meta.url));

let k: KindServer<typeof ExplorerKind>;
beforeEach(async () => {
	k = await kindServer({ name: bloodExplorerPlugin.name, root: ROOT, server: explorerServer }, ExplorerKind, context);
});
afterEach(() => k.close());

function copyExample(): string {
	const dir = mkdtempSync(join(tmpdir(), "blood-roam-srv-"));
	cpSync(join(EXAMPLES, "token-gate"), dir, { recursive: true });
	return dir;
}

it("lets an Editor propose, apply, pin, and compare", async () => {
	const dir = copyExample();
	const ann = await k.person("Ann");
	const ex = await k.thingIn(k.pi);
	await k.role(k.pi, ex, { kind: "person", person: ann.person }, "editor");
	await k.holding(ann, k.pi, ex, async (ref, ctx) => {
		await ref.scanPackage!({ dir }, ctx);
		await until(ref.status!, (s) => s === "ready", within("scan", ctx));

		await ref.listSources!({ dir: "" }, ctx);
		await until(ref.sourcesJson!, (s) => s.includes("token_gate.blood"), within("sources", ctx));

		await ref.proposeEdit!(
			{ dir: "", file: "token_gate.blood", oldText: "pub atomic_consume: bool", newText: "pub atomic_consume: bool // note", summary: "annotate" },
			ctx,
		);
		const proposals = await until(ref.proposalsJson!, (s) => s.includes("prop_"), within("proposal", ctx));
		const [p] = JSON.parse(proposals) as Proposal[];
		assert.equal(p!.status, "pending");
		assert.equal(p!.author, "Ann");
		assert.ok(!readFileSync(join(dir, "token_gate.blood"), "utf8").includes("// note"));

		await ref.applyProposal!({ id: p!.id }, ctx);
		await until(ref.proposalsJson!, (s) => s.includes('"applied"'), within("apply", ctx));
		assert.ok(readFileSync(join(dir, "token_gate.blood"), "utf8").includes("// note"));

		await ref.runScenario!({ dir, scenarioId: "token_gate_race", maxRenderNodes: 64 }, ctx);
		await until(ref.resultJson!, (s) => s.includes("token_gate_race"), within("run", ctx));
		await ref.pinStep!({ dir: "", scenarioId: "token_gate_race", step: 1, note: "check step" }, ctx);
		const pins = JSON.parse(await until(ref.pinsJson!, (s) => s.includes("pin_"), within("pin", ctx))) as Pin[];
		assert.equal(pins[0]!.step, 1);
		assert.equal(pins[0]!.scenarioId, "token_gate_race");
		assert.equal(pins[0]!.note, "check step");

		await ref.pinStep!({ dir: "", scenarioId: "token_gate_race", step: 99, note: "" }, ctx);
		await until(ref.errorMessage!, (s) => s.includes("out of range"), within("bad pin", ctx));

		await ref.compareMachines!(
			{ leftDir: "", leftScenario: "token_gate_atomic", rightDir: "", rightScenario: "token_gate_race" },
			ctx,
		);
		const cmp = JSON.parse(await until(ref.compareJson!, (s) => s.includes("left"), within("compare", ctx))) as CompareRecord;
		assert.equal(cmp.left.result?.verdict, "PROVED");
		assert.equal(cmp.right.result?.verdict, "VIOLATED");
		assert.equal(cmp.diff?.sameVerdict, false);
	});
});

for (const role of ["viewer", "participant"] as const) {
	it(`gives a ${role} read access but no workbench or run methods`, async () => {
		const bob = await k.person("Bob");
		const ex = await k.thingIn(k.pi);
		await k.role(k.pi, ex, { kind: "person", person: bob.person }, role);
		await k.holding(bob, k.pi, ex, async (ref) => {
			assert.equal(ref.scanPackage, undefined);
			assert.equal(ref.runScenario, undefined);
			assert.equal(ref.runAllVerdicts, undefined);
			assert.equal(ref.listSources, undefined);
			assert.equal(ref.proposeEdit, undefined);
			assert.equal(ref.applyProposal, undefined);
			assert.equal(ref.rejectProposal, undefined);
			assert.equal(ref.pinStep, undefined);
			assert.equal(ref.compareMachines, undefined);
			await until(ref.pinsJson!, (s) => s === "[]", within("pins readable", context));
		});
	});
}
