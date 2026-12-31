import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { extractBraceBlock } from "./parser.ts";
import type { DiscoveredScenario, StateFieldSpec } from "./types.ts";

export const JSON_START_MARKER = "BLOOD_EXPLORER_JSON_START";
export const JSON_END_MARKER = "BLOOD_EXPLORER_JSON_END";

function buildFieldSerializerBlood(stateType: string, fields: StateFieldSpec[]): string {
	const D = "$";
	const lines: string[] = [];
	lines.push("priv fn __exp_fmt_state(s: " + stateType + ") -> str {");
	lines.push('    let out = "{"');
	fields.forEach((f, idx) => {
		const sep = idx === 0 ? "" : ",";
		const keyPrefix = sep + '\\"' + f.name + '\\":';
		if (f.kind === "bool") {
			lines.push('    out.push("' + keyPrefix + '")');
			lines.push("    if s." + f.name + ' { out.push("true") } else { out.push("false") }');
		} else if (f.kind === "int" && f.isBigInt) {
			lines.push('    out.push("' + keyPrefix + '\\"' + D + "{s." + f.name + '}\\"")');
		} else if (f.kind === "int") {
			lines.push('    out.push("' + keyPrefix + D + "{s." + f.name + '}")');
		} else if (f.kind === "str") {
			lines.push('    out.push("' + keyPrefix + '\\"")');
			lines.push("    out.push(__exp_json_esc(s." + f.name + "))");
			lines.push('    out.push("\\"")');
		} else if (f.kind === "array_int" && f.arrayLen !== undefined) {
			lines.push('    out.push("' + keyPrefix + '[")');
			for (let i = 0; i < f.arrayLen; i++) {
				const asep = i === 0 ? "" : ",";
				if (f.isBigInt) {
					lines.push('    out.push("' + asep + '\\"' + D + "{s." + f.name + "[" + i + ']}\\"")');
				} else {
					lines.push('    out.push("' + asep + D + "{s." + f.name + "[" + i + ']}")');
				}
			}
			lines.push('    out.push("]")');
		} else if (f.kind === "array_bool" && f.arrayLen !== undefined) {
			lines.push('    out.push("' + keyPrefix + '[")');
			for (let i = 0; i < f.arrayLen; i++) {
				const asep = i === 0 ? "" : ",";
				lines.push(
					"    if s." +
						f.name +
						"[" +
						i +
						'] { out.push("' +
						asep +
						'true") } else { out.push("' +
						asep +
						'false") }',
				);
			}
			lines.push('    out.push("]")');
		} else {
			lines.push('    out.push("' + keyPrefix + '\\"")');
			lines.push('    out.push(__exp_json_esc("' + D + "{s." + f.name + '}"))');
			lines.push('    out.push("\\"")');
		}
	});
	lines.push('    out.push("}")');
	lines.push("    out");
	lines.push("}");
	return lines.join("\n");
}

export function buildDriverBlood(
	packageName: string,
	scenario: DiscoveredScenario,
	fields: StateFieldSpec[],
	opts: { maxStates?: number; maxDepth?: number; maxRenderNodes: number; checkDeadlock?: boolean },
): string {
	const D = "$";
	const maxStatesExpr =
		opts.maxStates && opts.maxStates > 0 ? "Option.Some(" + opts.maxStates + "u64)" : "Option.None";
	const maxDepthExpr =
		opts.maxDepth && opts.maxDepth > 0 ? "Option.Some(" + opts.maxDepth + "u64)" : "Option.None";
	const M = scenario.specType;
	const S = scenario.stateType;
	const A = scenario.actionType;
	const actNameCall = scenario.hasNamed ? "verify.Named.action_name<" + M + ">(m, a)" : '"action"';
	const L: string[] = [
		"namespace " + packageName,
		"",
		"priv fn __exp_println(s: str) needs { std.sys.Stdio } {",
		'    let bytes = std.bytes.of_str("' + D + 's\n")',
		"    match (try std.sys.Stdio.write_out(bytes.view_of())) {",
		"        .Ok(_) => ()",
		"        .Err(_) => ()",
		"    }",
		"}",
		"",
		"priv fn __exp_hex_digit(n: u8) -> str {",
		'    if n == 0u8 { "0" }',
		'    else if n == 1u8 { "1" }',
		'    else if n == 2u8 { "2" }',
		'    else if n == 3u8 { "3" }',
		'    else if n == 4u8 { "4" }',
		'    else if n == 5u8 { "5" }',
		'    else if n == 6u8 { "6" }',
		'    else if n == 7u8 { "7" }',
		'    else if n == 8u8 { "8" }',
		'    else if n == 9u8 { "9" }',
		'    else if n == 10u8 { "a" }',
		'    else if n == 11u8 { "b" }',
		'    else if n == 12u8 { "c" }',
		'    else if n == 13u8 { "d" }',
		'    else if n == 14u8 { "e" }',
		'    else { "f" }',
		"}",
		"",
		"priv fn __exp_json_esc(raw: str) -> str {",
		"    let rb: [u8] = raw",
		"    let out = std.text.with_capacity(rb.len + 8u64)",
		"    let start: u64 = 0u64",
		"    for i in 0u64..rb.len {",
		"        let b = rb[i]",
		"        if b == 34u8 || b == 92u8 || b < 32u8 {",
		"            if i > start {",
		"                out.push(raw[start..i])",
		"            }",
		"            if b == 34u8 {",
		'                out.push("\\\\\\"")',
		"            } else if b == 92u8 {",
		'                out.push("\\\\\\\\")',
		"            } else if b == 10u8 {",
		'                out.push("\\\\n")',
		"            } else if b == 13u8 {",
		'                out.push("\\\\r")',
		"            } else if b == 9u8 {",
		'                out.push("\\\\t")',
		"            } else if b == 8u8 {",
		'                out.push("\\\\b")',
		"            } else if b == 12u8 {",
		'                out.push("\\\\f")',
		"            } else {",
		'                out.push("\\\\u00")',
		"                out.push(__exp_hex_digit(b / 16u8))",
		"                out.push(__exp_hex_digit(b % 16u8))",
		"            }",
		"            start = i + 1u64",
		"        }",
		"    }",
		"    if start < rb.len {",
		"        out.push(raw[start..rb.len])",
		"    }",
		"    out",
		"}",
		"",
				buildFieldSerializerBlood(S, fields),
		"",
		"priv fn __exp_act_name(m: " + M + ", a: " + A + ") -> str {",
		"    " + actNameCall,
		"}",
		"",
		"priv fn __exp_is_deadlock(m: " + M + ", st: " + S + ") -> bool {",
		"    let acts: Vec<" + A + "> = []",
		"    verify.Model.actions<" + M + ">(m, st.clone(), mut acts)",
		"    for ai in 0u64..acts.len() {",
		"        match verify.Model.step<" + M + ">(m, st.clone(), acts[ai]) {",
		"            .Some(_) => return false,",
		"            .None => {},",
		"        }",
		"    }",
		"    true",
		"}",
		"",
		"pub fn main() needs { std.sys.Stdio } {",
		"    " + scenario.setupCode,
		"    let m: " + M + " = " + scenario.modelExpr,
		"    let sp = verify.spec<" + M + ", " + S + ", " + A + ">(m)",
		"    let explored = sp.try_explore(.{",
		'        name: "' + scenario.id + '",',
		"        max_states: " + maxStatesExpr + ",",
		"        max_depth: " + maxDepthExpr + ",",
		"        deadlock: " + (opts.checkDeadlock ? "true" : "false") + ",",
		"    })",
		"",
		'    let verdict_str = "UNKNOWN"',
		'    let detail_str = ""',
		'    let failure_id_str = ""',
		"    let trace_steps: Vec<" + A + "> = []",
		"    let trace_root: u64 = 0u64",
		"    let has_trace = false",
		"",
		"    match explored.verdict {",
		"        .Proved { stats } => {",
		'            verdict_str = "PROVED"',
		"            match stats {",
		"                .Graph { states, edges, depth, .. } => {",
		'                    detail_str = "PROVED (' + D + "{states} states, " + D + "{edges} edges, depth " + D + '{depth})"',
		"                },",
		'                _ => { detail_str = "PROVED" },',
		"            }",
		"        },",
		"        .Violated { id, witness, detail, .. } => {",
		'            verdict_str = "VIOLATED"',
		"            detail_str = detail",
		"            failure_id_str = id.text()",
		"            match witness {",
		"                .Trace { steps, root } => {",
		"                    trace_steps = steps",
		"                    trace_root = match root { .Some(r) => r, .None => 0u64 }",
		"                    has_trace = true",
		"                },",
		"                _ => {},",
		"            }",
		"        },",
		"        .Bounded { states, edges, depth, .. } => {",
		'            verdict_str = "BOUNDED"',
		'            detail_str = "BOUNDED (' + D + "{states} states, " + D + "{edges} edges, depth " + D + '{depth})"',
		"        },",
		"        .Unknown { detail, .. } => {",
		'            verdict_str = "UNKNOWN"',
		"            detail_str = detail",
		"        },",
		"        _ => {",
		'            verdict_str = "UNKNOWN"',
		'            detail_str = "Other verdict"',
		"        },",
		"    }",
		"",
		"    let total_states = explored.space.states_len()",
		"    let total_edges = explored.space.generated_edges()",
		"    let exhausted = explored.space.is_exhausted()",
		"",
		"    let inits: Vec<" + S + "> = []",
		"    verify.Model.init<" + M + ">(m, mut inits)",
		"",
		"    let trace_states: Vec<" + S + "> = []",
		"    let trace_actions: Vec<str> = []",
		"    if has_trace && trace_root < inits.len() {",
		"        let cur = inits[trace_root].clone()",
		"        trace_states.push(cur.clone())",
		"        for i in 0u64..trace_steps.len() {",
		"            let act = trace_steps[i]",
		"            trace_actions.push(__exp_act_name(m, act))",
		"            match verify.Model.step<" + M + ">(m, cur, act) {",
		"                .Some(nxt) => {",
		"                    cur = nxt.clone()",
		"                    trace_states.push(nxt)",
		"                },",
		"                .None => break,",
		"            }",
		"        }",
		"    }",
		"",
		"    let max_render: u64 = " + opts.maxRenderNodes + "u64",
		"    let render_states: Vec<" + S + "> = []",
		"    let state_to_idx: std.Map<" + S + ", u64> = std.Map.with_capacity<" + S + ", u64>(max_render + 16u64)",
		"",
		"    for i in 0u64..inits.len() {",
		"        let st = inits[i].clone()",
		"        if state_to_idx.get_cloned(st.clone()) is .None {",
		"            let idx = render_states.len()",
		"            state_to_idx.insert(st.clone(), idx)",
		"            render_states.push(st)",
		"        }",
		"    }",
		"    let unique_init_count = render_states.len()",
		"    for i in 0u64..trace_states.len() {",
		"        let st = trace_states[i].clone()",
		"        if state_to_idx.get_cloned(st.clone()) is .None {",
		"            let idx = render_states.len()",
		"            state_to_idx.insert(st.clone(), idx)",
		"            render_states.push(st)",
		"        }",
		"    }",
		"    let si: u64 = 0u64",
		"    while si < total_states && render_states.len() < max_render {",
		"        match explored.space.get_cloned(si) {",
		"            .Some(st) => {",
		"                if state_to_idx.get_cloned(st.clone()) is .None {",
		"                    let idx = render_states.len()",
		"                    state_to_idx.insert(st.clone(), idx)",
		"                    render_states.push(st)",
		"                }",
		"            },",
		"            .None => break,",
		"        }",
		"        si = si + 1u64",
		"    }",
		"",
		"    let has_viol_node = false",
		"    let viol_node_id: u64 = 0u64",
		'    if verdict_str == "VIOLATED" && trace_states.len() > 0u64 {',
		"        match state_to_idx.get_cloned(trace_states[trace_states.len() - 1u64].clone()) {",
		"            .Some(vid) => {",
		"                has_viol_node = true",
		"                viol_node_id = vid",
		"            },",
		"            .None => {},",
		"        }",
		"    }",
		"",
		"    let deadlock_count: u64 = 0u64",
		"    let di: u64 = 0u64",
		"    while di < total_states {",
		"        match explored.space.get_cloned(di) {",
		"            .Some(st) => {",
		"                if __exp_is_deadlock(m, st) {",
		"                    deadlock_count = deadlock_count + 1u64",
		"                }",
		"            },",
		"            .None => break,",
		"        }",
		"        di = di + 1u64",
		"    }",
		"",
		'    __exp_println("' + JSON_START_MARKER + '")',
		'    let exh_str = if exhausted { "true" } else { "false" }',
		'    __exp_println("{\\"verdict\\":\\"' +
			D +
			'{verdict_str}\\",\\"detail\\":\\"' +
			D +
			'{__exp_json_esc(detail_str)}\\",\\"failureId\\":\\"' +
			D +
			'{__exp_json_esc(failure_id_str)}\\",\\"totalStates\\":' +
			D +
			'{total_states},\\"totalEdges\\":' +
			D +
			'{total_edges},\\"deadlockStates\\":' +
			D +
			'{deadlock_count},\\"exhausted\\":' +
			D +
			'{exh_str},")',
		"",
		'    __exp_println("\\"nodes\\":[")',
		"    for u in 0u64..render_states.len() {",
		'        let comma = if u == 0u64 { "" } else { "," }',
		'        let is_init = if u < unique_init_count { "true" } else { "false" }',
		'        let is_dl = if __exp_is_deadlock(m, render_states[u].clone()) { "true" } else { "false" }',
		"        let fields_json = __exp_fmt_state(render_states[u])",
		'        __exp_println("' +
			D +
			'{comma}{\\"id\\":' +
			D +
			'{u},\\"isInitial\\":' +
			D +
			'{is_init},\\"isDeadlock\\":' +
			D +
			'{is_dl},\\"fields\\":' +
			D +
			'{fields_json}}")',
		"    }",
		'    __exp_println("],")',
		"",
		'    __exp_println("\\"edges\\":[")',
		"    let first_edge = true",
		"    let emitted_edges: u64 = 0u64",
		"    let seen_edges: std.Map<str, bool> = std.Map.with_capacity<str, bool>(64u64)",
		"    if trace_states.len() > 1u64 {",
		"        for ti in 1u64..trace_states.len() {",
		"            match state_to_idx.get_cloned(trace_states[ti - 1u64].clone()) {",
		"                .Some(u) => {",
		"                    match state_to_idx.get_cloned(trace_states[ti].clone()) {",
		"                        .Some(v) => {",
		"                            let aname = __exp_json_esc(trace_actions[ti - 1u64])",
		'                            let ekey = "' + D + '{u}->' + D + '{v}::' + D + '{aname}"',
		"                            if seen_edges.get_cloned(ekey.clone()) is .None {",
		"                                seen_edges.insert(ekey, true)",
		'                                let comma = if first_edge { "" } else { "," }',
		"                                first_edge = false",
		"                                emitted_edges = emitted_edges + 1u64",
		'                                __exp_println("' +
			D +
			'{comma}{\\"from\\":' +
			D +
			'{u},\\"to\\":' +
			D +
			'{v},\\"action\\":\\"' +
			D +
			'{aname}\\"}")',
		"                            }",
		"                        },",
		"                        .None => {},",
		"                    }",
		"                },",
		"                .None => {},",
		"            }",
		"        }",
		"    }",
		"    for u in 0u64..render_states.len() {",
		"        if !(has_viol_node && u == viol_node_id) {",
		"            let acts: Vec<" + A + "> = []",
		"            verify.Model.actions<" + M + ">(m, render_states[u], mut acts)",
		"            for ai in 0u64..acts.len() {",
		"                if exhausted || emitted_edges < total_edges {",
		"                    let a = acts[ai]",
		"                    match verify.Model.step<" + M + ">(m, render_states[u], a) {",
		"                        .Some(nxt) => {",
		"                            match state_to_idx.get_cloned(nxt) {",
		"                                .Some(v) => {",
		"                                    let aname = __exp_json_esc(__exp_act_name(m, a))",
		'                                    let ekey = "' + D + '{u}->' + D + '{v}::' + D + '{aname}"',
		"                                    if seen_edges.get_cloned(ekey.clone()) is .None {",
		"                                        seen_edges.insert(ekey, true)",
		'                                        let comma = if first_edge { "" } else { "," }',
		"                                        first_edge = false",
		"                                        emitted_edges = emitted_edges + 1u64",
		'                                        __exp_println("' +
			D +
			'{comma}{\\"from\\":' +
			D +
			'{u},\\"to\\":' +
			D +
			'{v},\\"action\\":\\"' +
			D +
			'{aname}\\"}")',
		"                                    }",
		"                                },",
		"                                .None => {},",
		"                            }",
		"                        },",
		"                        .None => {},",
		"                    }",
		"                }",
		"            }",
		"        }",
		"    }",
		'    __exp_println("],")',
		"",
		'    __exp_println("\\"trace\\":[")',
		"    for ti in 0u64..trace_states.len() {",
		'        let comma = if ti == 0u64 { "" } else { "," }',
		"        let nid = match state_to_idx.get_cloned(trace_states[ti]) {",
		"            .Some(v) => v,",
		"            .None => 0u64,",
		"        }",
		"        if ti == 0u64 {",
		'            __exp_println("' + D + '{comma}{\\"step\\":' + D + '{ti},\\"action\\":null,\\"nodeId\\":' + D + '{nid}}")',
		"        } else {",
		"            let ta = __exp_json_esc(trace_actions[ti - 1u64])",
		'            __exp_println("' +
			D +
			'{comma}{\\"step\\":' +
			D +
			'{ti},\\"action\\":\\"' +
			D +
			'{ta}\\",\\"nodeId\\":' +
			D +
			'{nid}}")',
		"        }",
		"    }",
		'    __exp_println("]}")',
		'    __exp_println("' + JSON_END_MARKER + '")',
		"}",
	];
	return L.join("\n");
}

function stripTestBlocks(source: string): string {
	let stripped = "";
	let pos = 0;
	const tRe = /\btest\s+"[^"]+"\s*\{/g;
	for (const tm of source.matchAll(tRe)) {
		stripped += source.slice(pos, tm.index!);
		const openIdx = tm.index! + tm[0].length - 1;
		const { endIdx } = extractBraceBlock(source, openIdx);
		pos = endIdx + 1;
	}
	stripped += source.slice(pos);
	return stripped;
}

export function getLockCachePath(packageDir: string): string {
	const key = createHash("sha256").update(packageDir).digest("hex").slice(0, 12);
	const cacheRoot = join(tmpdir(), "blood-explorer-locks");
	mkdirSync(cacheRoot, { recursive: true });
	return join(cacheRoot, `${basename(packageDir)}-${key}.lock`);
}

function extractVerifyDepFromTestDeps(pkgText: string): string {
	const testDepsMatch = pkgText.match(/\btest_deps\s*:\s*\[([\s\S]*?)\]/);
	if (!testDepsMatch) return 'Dep { name: "verify", source: .Blood }';
	const depMatch = testDepsMatch[1].match(/Dep\s*\{[^}]*name\s*:\s*"verify"[^}]*\}/);
	return depMatch ? depMatch[0] : 'Dep { name: "verify", source: .Blood }';
}

export function rewriteStagedPackageManifest(pkgText: string, packageName: string): string {
	let out = pkgText;
	const depsMatch = out.match(/\bdeps\s*:\s*\[([\s\S]*?)\]/);
	const hasDeps = depsMatch !== null;
	const hasTestDeps = /\btest_deps\s*:/.test(out);

	if (hasTestDeps && !hasDeps) {
		out = out.replace(/\btest_deps\s*:/, "deps:");
		const promoted = out.match(/\bdeps\s*:\s*\[([\s\S]*?)\]/);
		if (promoted && !/name\s*:\s*"verify"/.test(promoted[1])) {
			const verifyDep = 'Dep { name: "verify", source: .Blood }';
			const body = promoted[1].trim();
			const replacement = body.length === 0 ? `deps: [${verifyDep}]` : `deps: [${verifyDep}, ${promoted[1]}]`;
			out = out.replace(/\bdeps\s*:\s*\[[\s\S]*?\]/, () => replacement);
		}
	} else if (!hasDeps) {
		out = out.replace(/\}\s*$/, '    deps: [Dep { name: "verify", source: .Blood }]\n}\n');
	} else if (depsMatch && !/name\s*:\s*"verify"/.test(depsMatch[1])) {
		const verifyDep = extractVerifyDepFromTestDeps(out);
		const body = depsMatch[1].trim();
		const replacement = body.length === 0 ? `deps: [${verifyDep}]` : `deps: [${verifyDep}, ${depsMatch[1]}]`;
		out = out.replace(/\bdeps\s*:\s*\[[\s\S]*?\]/, () => replacement);
		if (hasTestDeps) {
			out = out.replace(/\btest_deps\s*:\s*\[([\s\S]*?)\]/, (_m, inner: string) => {
				const cleaned = inner
					.replace(/Dep\s*\{[^}]*name\s*:\s*"verify"[^}]*\}\s*,?\s*/g, "")
					.replace(/,\s*$/, "")
					.trim();
				return `test_deps: [${cleaned}]`;
			});
		}
	}

	if (/\bentry\s*:/.test(out)) {
		out = out.replace(/\bentry\s*:\s*"[^"]*"/, () => `entry: "${packageName}.main"`);
	} else {
		out = out.replace(/\}\s*$/, () => `    entry: "${packageName}.main"\n}\n`);
	}
	return out;
}

export function stagePackage(packageDir: string, packageName: string, files: string[]): string {
	const stageRoot = join(tmpdir(), "blood-explorer");
	mkdirSync(stageRoot, { recursive: true });
	const stageDir = mkdtempSync(join(stageRoot, `${basename(packageDir)}-`));

	try {
		const cachedLock = getLockCachePath(packageDir);
		if (existsSync(cachedLock)) {
			try {
				copyFileSync(cachedLock, join(stageDir, "package.lock"));
			} catch {
				// ignore cache copy error
			}
		}

		for (const f of files) {
			let ftext = readFileSync(join(packageDir, f), "utf8");
			ftext = ftext.replace(/\b(pub\s+)?fn\s+main\s*\(/g, "$1fn __blood_explorer_orig_main(");
			const destRel = f.endsWith("_tests.blood") ? f.replace(/_tests\.blood$/, "_test_helpers.blood") : f;
			const destPath = join(stageDir, destRel);
			mkdirSync(dirname(destPath), { recursive: true });
			if (f.endsWith("_tests.blood")) {
				const stripped = stripTestBlocks(ftext);
				writeFileSync(destPath, stripped, "utf8");
			} else {
				writeFileSync(destPath, ftext, "utf8");
			}
		}

		const pkgText = readFileSync(join(packageDir, "package.blood"), "utf8");
		const rewritten = rewriteStagedPackageManifest(pkgText, packageName);
		writeFileSync(join(stageDir, "package.blood"), rewritten, "utf8");
		return stageDir;
	} catch (err) {
		rmSync(stageDir, { recursive: true, force: true });
		throw err;
	}
}
