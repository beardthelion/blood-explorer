import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
	BloodBuildError,
	BloodUsageError,
	parseBloodPackageSources,
	parseStructFields,
	runBloodBundle,
	runBloodScenario,
	SCHEMA_VERSION,
	scanBloodPackage,
} from "../core/index.ts";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TOKEN_GATE_DIR = join(ROOT, "examples", "token-gate");
const LOCK_COUNTER_DIR = join(ROOT, "examples", "lock-counter");
const BLOOD_BIN = process.env.BLOOD_BIN || "blood";

test("parser discovers models, fields, wrapper scenarios, and direct test scenarios", () => {
	const tg = parseBloodPackageSources(TOKEN_GATE_DIR);
	assert.equal(tg.packageName, "token_gate");
	assert.equal(tg.models.length, 1);
	assert.equal(tg.models[0].specType, "GateSpec");
	assert.equal(tg.models[0].stateType, "GateState");
	assert.equal(tg.models[0].actionType, "GateAction");
	assert.equal(tg.models[0].hasNamed, true);
	assert.deepEqual(
		tg.models[0].fields.map((f) => [f.name, f.kind]),
		[
			["token_active", "bool"],
			["token_revoked", "bool"],
			["client_a_checked", "bool"],
			["client_b_checked", "bool"],
			["sessions_minted", "int"],
			["minted_after_revoke", "bool"],
		],
	);
	assert.deepEqual(
		tg.scenarios.map((s) => s.id),
		["token_gate_atomic", "token_gate_race"],
	);
});

test("parser merges blood-explorer.json manifest with discovered scenarios", () => {
	const lc = parseBloodPackageSources(LOCK_COUNTER_DIR);
	assert.equal(lc.packageName, "lock_counter");
	assert.ok(lc.manifestPath?.endsWith("blood-explorer.json"));
	const ids = lc.scenarios.map((s) => s.id);
	assert.ok(ids.includes("mutex_guarded"));
	assert.ok(ids.includes("unlocked_mutant"));
	const unlocked = lc.scenarios.find((s) => s.id === "unlocked_mutant")!;
	assert.equal(unlocked.source, "manifest");
	assert.equal(unlocked.modelExpr, "CounterSpec { enforce_lock: false }");
});

test("parser rejects invalid manifest JSON with BloodUsageError", () => {
	const tmp = mkdtempSync(join(tmpdir(), "blood-explorer-bad-manifest-"));
	try {
		writeFileSync(join(tmp, "package.blood"), 'Package { name: "bad" version: "0.1.0" }\n');
		writeFileSync(join(tmp, "blood-explorer.json"), "{ invalid json");
		assert.throws(() => parseBloodPackageSources(tmp), BloodUsageError);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("runBloodBundle produces valid schema v1 JSON for token-gate (PROVED + VIOLATED)", async () => {
	const bundle = await runBloodBundle({ packageDir: TOKEN_GATE_DIR, bloodBin: BLOOD_BIN });
	assert.equal(bundle.schemaVersion, SCHEMA_VERSION);
	assert.equal(bundle.packageName, "token_gate");
	assert.equal(bundle.scenarios.length, 2);

	const proved = bundle.results.token_gate_atomic;
	assert.equal(proved.schemaVersion, 1);
	assert.equal(proved.verdict, "PROVED");
	assert.equal(proved.trace.length, 0);
	assert.ok(proved.stats.totalStates > 0);
	assert.ok(proved.nodes.length > 0);
	assert.equal(typeof proved.nodes[0].fields.token_active, "boolean");

	const violated = bundle.results.token_gate_race;
	assert.equal(violated.verdict, "VIOLATED");
	assert.ok(violated.failureId.includes("token_gate"));
	assert.ok(violated.trace.length >= 2);
	assert.equal(violated.trace[0].step, 0);
	assert.equal(violated.trace[0].action, null);
	assert.ok(violated.trace.slice(1).every((t) => typeof t.action === "string" && t.action.length > 0));
	assert.ok(violated.trace.slice(1).some((t) => t.changedFields.length > 0));
	assert.ok(violated.nodes.some((n) => n.isViolation));
});

test("runBloodScenario throws BloodBuildError with compiler output on broken model", async () => {
	const tmp = mkdtempSync(join(tmpdir(), "blood-explorer-broken-"));
	try {
		writeFileSync(
			join(tmp, "package.blood"),
			`Package {
    name: "broken_pkg"
    version: "0.1.0"
    deps: [Dep { name: "verify", source: .Blood }]
}
`,
		);
		writeFileSync(
			join(tmp, "broken.blood"),
			`namespace broken_pkg
pub struct S { pub x: u8 }
pub enum A { Go }
pub struct M {}
impl verify.Model<S, A> for M {
    fn init(m: M, mut out: Vec<S>) { let _ = m; out.push(S { x: "not_a_u8" }) }
    fn actions(m: M, s: S, mut out: Vec<A>) { let _ = m; let _ = s; let _ = out }
    fn step(m: M, s: S, a: A) -> Option<S> { let _ = m; let _ = s; let _ = a; Option.None }
}
`,
		);
		writeFileSync(
			join(tmp, "blood-explorer.json"),
			JSON.stringify({ scenarios: [{ id: "broken_sc", specType: "M", modelExpr: "M {}" }] }),
		);
		await assert.rejects(
			() => runBloodScenario({ packageDir: tmp, scenarioId: "broken_sc", bloodBin: BLOOD_BIN }),
			(err: unknown) => {
				assert.ok(err instanceof BloodBuildError);
				assert.match(err.message, /failed to build|rejected|type_mismatch/i);
				return true;
			},
		);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("scanBloodPackage rejects missing directory with BloodUsageError", async () => {
	await assert.rejects(
		() => scanBloodPackage(join(ROOT, "does-not-exist"), BLOOD_BIN),
		BloodUsageError,
	);
});

test("parser rejects null, array, or primitive blood-explorer.json with BloodUsageError", () => {
	for (const payload of ["null", "[]", '"hello"', "42"]) {
		const tmp = mkdtempSync(join(tmpdir(), "blood-explorer-nonobj-manifest-"));
		try {
			writeFileSync(join(tmp, "package.blood"), 'Package { name: "bad" version: "0.1.0" }\n');
			writeFileSync(join(tmp, "blood-explorer.json"), payload);
			assert.throws(() => parseBloodPackageSources(tmp), BloodUsageError);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	}
});

test("driver escapes UTF-8 non-ASCII strings, quotes, backslashes, and control chars cleanly", async () => {
	const tmp = mkdtempSync(join(tmpdir(), "blood-explorer-utf8-"));
	try {
		writeFileSync(
			join(tmp, "package.blood"),
			`Package {
    name: "utf8_pkg"
    version: "0.1.0"
    deps: []
    test_deps: [Dep { name: "verify", source: .Blood }]
}
`,
		);
		writeFileSync(
			join(tmp, "utf8_model.blood"),
			String.raw`namespace utf8_pkg

@derive(Eq, Hash)
pub struct Utf8State {
    pub step: u8
    pub note: str
}

@derive(Copy, Eq, Hash)
pub enum Utf8Act {
    Cafe
}

@derive(Copy, Eq)
pub struct Utf8Spec {}

impl verify.Model<Utf8State, Utf8Act> for Utf8Spec {
    fn init(m: Utf8Spec, mut out: Vec<Utf8State>) {
        let _ = m
        out.push(Utf8State { step: 0u8, note: "start" })
        // Duplicate initial state to verify isInitial deduplication
        out.push(Utf8State { step: 0u8, note: "start" })
    }
    fn actions(m: Utf8Spec, s: Utf8State, mut out: Vec<Utf8Act>) {
        let _ = m
        if s.step == 0u8 { out.push(.Cafe) }
    }
    fn step(m: Utf8Spec, s: Utf8State, a: Utf8Act) -> Option<Utf8State> {
        let _ = m
        let _ = a
        if s.step == 0u8 {
            Option.Some(Utf8State { step: 1u8, note: "Café \"q\" \\ \n\t\u{01}" })
        } else {
            Option.None
        }
    }
}

impl verify.Named<Utf8Act> for Utf8Spec {
    fn action_name(m: Utf8Spec, a: Utf8Act) -> str {
        let _ = m
        let _ = a
        "ClientA.Café"
    }
}
`,
		);
		writeFileSync(
			join(tmp, "blood-explorer.json"),
			JSON.stringify({ scenarios: [{ id: "utf8_ok", specType: "Utf8Spec", modelExpr: "Utf8Spec {}" }] }),
		);

		const res = await runBloodScenario({ packageDir: tmp, scenarioId: "utf8_ok", bloodBin: BLOOD_BIN });
		assert.equal(res.verdict, "PROVED");
		assert.equal(res.nodes.length, 2);
		// Duplicate initial state must not mislabel node 1 as initial
		assert.equal(res.nodes[0].isInitial, true);
		assert.equal(res.nodes[1].isInitial, false);
		assert.equal(res.nodes[1].fields.note, 'Café "q" \\ \n\t\x01');
		assert.equal(res.edges.length, 1);
		assert.equal(res.edges[0].action, "ClientA.Café");
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("lock-counter unlocked_mutant does not exceed totalEdges and token-gate PROVED detail matches maxDepth", async () => {
	const [lc, tg] = await Promise.all([
		runBloodScenario({ packageDir: LOCK_COUNTER_DIR, scenarioId: "unlocked_mutant", bloodBin: BLOOD_BIN }),
		runBloodScenario({ packageDir: TOKEN_GATE_DIR, scenarioId: "token_gate_atomic", bloodBin: BLOOD_BIN }),
	]);
	assert.equal(lc.verdict, "VIOLATED");
	assert.ok(lc.stats.renderedEdges <= lc.stats.totalEdges, `expected renderedEdges (${lc.stats.renderedEdges}) <= totalEdges (${lc.stats.totalEdges})`);
	assert.equal(tg.verdict, "PROVED");
	assert.ok(tg.detail.includes(`max depth ${tg.stats.maxDepth}`), `expected detail "${tg.detail}" to include "max depth ${tg.stats.maxDepth}"`);
});

test("parseStructFields handles multiple fields on one line and block comments", () => {
	const src = `
pub struct OneLine { pub a: u64, pub b: bool, /* comment */ pub arr: [i64; 2], pub label: str }
`;
	const fields = parseStructFields(src, "OneLine");
	assert.deepEqual(
		fields.map((f) => [f.name, f.kind, Boolean(f.isBigInt), f.arrayLen ?? null]),
		[
			["a", "int", true, null],
			["b", "bool", false, null],
			["arr", "array_int", true, 2],
			["label", "str", false, null],
		],
	);
});

test("parser and runner support nested .blood directories", async () => {
	const tmp = mkdtempSync(join(tmpdir(), "blood-explorer-nested-"));
	try {
		mkdirSync(join(tmp, "models", "sub"), { recursive: true });
		writeFileSync(
			join(tmp, "package.blood"),
			`Package {
    name: "nested_pkg"
    version: "0.1.0"
    deps: [Dep { name: "verify", source: .Blood }]
}
`,
		);
		writeFileSync(
			join(tmp, "models", "sub", "counter.blood"),
			`namespace nested_pkg

@derive(Copy, Eq, Hash)
pub struct NestedState { pub n: u8, pub done: bool }

@derive(Copy, Eq, Hash)
pub enum NestedAct { Inc }

@derive(Copy, Eq)
pub struct NestedSpec {}

impl verify.Model<NestedState, NestedAct> for NestedSpec {
    fn init(m: NestedSpec, mut out: Vec<NestedState>) {
        let _ = m
        out.push(NestedState { n: 0u8, done: false })
    }
    fn actions(m: NestedSpec, s: NestedState, mut out: Vec<NestedAct>) {
        let _ = m
        if s.n < 2u8 { out.push(.Inc) }
    }
    fn step(m: NestedSpec, s: NestedState, a: NestedAct) -> Option<NestedState> {
        let _ = m
        let _ = a
        if s.n < 2u8 {
            Option.Some(NestedState { n: s.n + 1u8, done: s.n + 1u8 == 2u8 })
        } else {
            Option.None
        }
    }
}
`,
		);
		writeFileSync(
			join(tmp, "blood-explorer.json"),
			JSON.stringify({ scenarios: [{ id: "nested_ok", specType: "NestedSpec", modelExpr: "NestedSpec {}" }] }),
		);

		const parsed = parseBloodPackageSources(tmp);
		assert.deepEqual(parsed.files, ["models/sub/counter.blood"]);
		assert.equal(parsed.models.length, 1);
		assert.deepEqual(parsed.models[0].fields.map((f) => f.name), ["n", "done"]);

		const res = await runBloodScenario({ packageDir: tmp, scenarioId: "nested_ok", bloodBin: BLOOD_BIN });
		assert.equal(res.verdict, "PROVED");
		assert.equal(res.nodes.length, 3);
		assert.equal(res.hasDeadlock, true);
		assert.equal(res.stats.deadlockStates, 1);
		assert.equal(res.nodes.filter((n) => n.isDeadlock).length, 1);

		// With checkDeadlock: true, pkg/verify reports the terminal state as VIOLATED
		const dlRes = await runBloodScenario({
			packageDir: tmp,
			scenarioId: "nested_ok",
			checkDeadlock: true,
			bloodBin: BLOOD_BIN,
		});
		assert.equal(dlRes.verdict, "VIOLATED");
		assert.equal(dlRes.hasDeadlock, true);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("exact u64 and i64 precision preserved end to end via BigInt string serialization", async () => {
	const tmp = mkdtempSync(join(tmpdir(), "blood-explorer-bigint-"));
	try {
		writeFileSync(
			join(tmp, "package.blood"),
			`Package {
    name: "bigint_pkg"
    version: "0.1.0"
    deps: [Dep { name: "verify", source: .Blood }]
}
`,
		);
		writeFileSync(
			join(tmp, "big.blood"),
			`namespace bigint_pkg

@derive(Copy, Eq, Hash)
pub struct BigState { pub big_u: u64, pub big_i: i64, pub small_u: u64 }

@derive(Copy, Eq, Hash)
pub enum BigAct { Bump }

@derive(Copy, Eq)
pub struct BigSpec {}

impl verify.Model<BigState, BigAct> for BigSpec {
    fn init(m: BigSpec, mut out: Vec<BigState>) {
        let _ = m
        out.push(BigState { big_u: 18446744073709551614u64, big_i: -9223372036854775807i64, small_u: 7u64 })
    }
    fn actions(m: BigSpec, s: BigState, mut out: Vec<BigAct>) {
        let _ = m
        if s.small_u == 7u64 { out.push(.Bump) }
    }
    fn step(m: BigSpec, s: BigState, a: BigAct) -> Option<BigState> {
        let _ = m
        let _ = a
        if s.small_u == 7u64 {
            Option.Some(BigState { big_u: s.big_u + 1u64, big_i: s.big_i - 1i64, small_u: 8u64 })
        } else {
            Option.None
        }
    }
}
`,
		);
		writeFileSync(
			join(tmp, "blood-explorer.json"),
			JSON.stringify({ scenarios: [{ id: "big_ok", specType: "BigSpec", modelExpr: "BigSpec {}" }] }),
		);

		const res = await runBloodScenario({ packageDir: tmp, scenarioId: "big_ok", bloodBin: BLOOD_BIN });
		assert.equal(res.verdict, "PROVED");
		assert.equal(res.nodes.length, 2);
		assert.equal(res.nodes[0].fields.big_u, "18446744073709551614");
		assert.equal(res.nodes[0].fields.big_i, "-9223372036854775807");
		assert.equal(res.nodes[0].fields.small_u, 7);
		assert.equal(res.nodes[1].fields.big_u, "18446744073709551615");
		assert.equal(res.nodes[1].fields.big_i, "-9223372036854775808");
		assert.equal(res.nodes[1].fields.small_u, 8);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});
