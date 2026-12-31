import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runBloodBundle } from "../core/index.ts";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const BLOOD_BIN = process.env.BLOOD_BIN || "blood";

test("showcase gallery examples produce expected PROVED and VIOLATED verdicts", async () => {
	const cases = [
		{
			dir: "checkout-idempotency",
			proved: "checkout_idempotent",
			violated: "checkout_retry_mutant",
			failure: "no-double-charge",
		},
		{
			dir: "lease-failover",
			proved: "lease_fenced",
			violated: "lease_split_brain_mutant",
			failure: "no-stale-leader-write",
		},
		{
			dir: "game-round-loop",
			proved: "game_loop_guarded",
			violated: "game_loop_rescore_mutant",
			failure: "single-score-per-round",
		},
	];

	for (const c of cases) {
		const bundle = await runBloodBundle({
			packageDir: join(ROOT, "examples", c.dir),
			bloodBin: BLOOD_BIN,
		});
		assert.equal(bundle.results[c.proved]?.verdict, "PROVED", c.proved);
		assert.equal(bundle.results[c.violated]?.verdict, "VIOLATED", c.violated);
		assert.match(bundle.results[c.violated].failureId, new RegExp(c.failure));
		assert.ok(bundle.results[c.violated].trace.length >= 2);
		assert.ok(bundle.results[c.violated].stats.renderedEdges <= bundle.results[c.violated].stats.totalEdges);
	}
});
