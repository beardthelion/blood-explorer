import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
	BloodUsageError,
	type BloodExplorerManifest,
	type DiscoveredModel,
	type DiscoveredScenario,
	type StateFieldSpec,
} from "./types.ts";

interface WrapperDef {
	fnName: string;
	params: string[];
	specType: string;
	stateType: string;
	actionType: string;
	ctorExpr: string;
}

export function stripLineComment(line: string): string {
	let inStr = false;
	for (let i = 0; i < line.length; i++) {
		if (line[i] === '"' && line[i - 1] !== "\\") inStr = !inStr;
		if (!inStr && line[i] === "/" && line[i + 1] === "/") return line.slice(0, i);
	}
	return line;
}

export function extractBraceBlock(src: string, openBraceIdx: number): { body: string; endIdx: number } {
	let depth = 0;
	let inStr = false;
	for (let i = openBraceIdx; i < src.length; i++) {
		const ch = src[i];
		if (ch === '"' && src[i - 1] !== "\\") inStr = !inStr;
		if (inStr) continue;
		if (ch === "{") depth++;
		else if (ch === "}") {
			depth--;
			if (depth === 0) {
				return { body: src.slice(openBraceIdx + 1, i), endIdx: i };
			}
		}
	}
	return { body: src.slice(openBraceIdx + 1), endIdx: src.length - 1 };
}

function extractBalancedParen(src: string, openAfterIdx: number): { inner: string; endIdx: number } {
	let p = 1;
	let inStr = false;
	let i = openAfterIdx;
	for (; i < src.length && p > 0; i++) {
		const ch = src[i];
		if (ch === '"' && src[i - 1] !== "\\") inStr = !inStr;
		if (!inStr) {
			if (ch === "(") p++;
			else if (ch === ")") p--;
		}
	}
	return { inner: src.slice(openAfterIdx, Math.max(openAfterIdx, i - 1)).trim(), endIdx: i };
}

export function splitTopLevelArgs(argStr: string): string[] {
	const args: string[] = [];
	let cur = "";
	let paren = 0;
	let brace = 0;
	let bracket = 0;
	let inStr = false;
	for (let i = 0; i < argStr.length; i++) {
		const ch = argStr[i];
		if (ch === '"' && argStr[i - 1] !== "\\") inStr = !inStr;
		if (!inStr) {
			if (ch === "(") paren++;
			else if (ch === ")") paren--;
			else if (ch === "{") brace++;
			else if (ch === "}") brace--;
			else if (ch === "[") bracket++;
			else if (ch === "]") bracket--;
			else if (ch === "," && paren === 0 && brace === 0 && bracket === 0) {
				if (cur.trim()) args.push(cur.trim());
				cur = "";
				continue;
			}
		}
		cur += ch;
	}
	if (cur.trim()) args.push(cur.trim());
	return args;
}

const BIG_INT_TYPE_RE = /^(u64|u128|i64|i128|usize|isize)$/;
const ANY_INT_TYPE_RE = /^(u8|u16|u32|u64|u128|i8|i16|i32|i64|i128|usize|isize)$/;

export function classifyFieldType(rawType: string): Pick<StateFieldSpec, "kind" | "arrayLen" | "isBigInt"> {
	const t = rawType.trim();
	if (t === "bool") return { kind: "bool" };
	if (ANY_INT_TYPE_RE.test(t)) return { kind: "int", isBigInt: BIG_INT_TYPE_RE.test(t) };
	if (t === "str") return { kind: "str" };
	const arrMatch = t.match(/^\[\s*([a-zA-Z0-9_]+)\s*;\s*(\d+)\s*\]$/);
	if (arrMatch) {
		const elem = arrMatch[1];
		const len = Number.parseInt(arrMatch[2], 10);
		if (elem === "bool") return { kind: "array_bool", arrayLen: len };
		if (ANY_INT_TYPE_RE.test(elem)) {
			return { kind: "array_int", arrayLen: len, isBigInt: BIG_INT_TYPE_RE.test(elem) };
		}
	}
	return { kind: "other" };
}

function stripBlockComments(src: string): string {
	let out = "";
	let inStr = false;
	for (let i = 0; i < src.length; i++) {
		const ch = src[i];
		if (ch === '"' && src[i - 1] !== "\\") inStr = !inStr;
		if (!inStr && ch === "/" && src[i + 1] === "*") {
			i += 2;
			while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
				if (src[i] === "\n") out += "\n";
				i++;
			}
			i++;
			continue;
		}
		out += ch;
	}
	return out;
}

export function parseStructFields(allSource: string, structName: string): StateFieldSpec[] {
	const re = new RegExp("(?:pub\\s+)?struct\\s+" + structName + "\\s*\\{", "m");
	const m = re.exec(allSource);
	if (!m) return [];
	const openIdx = m.index + m[0].length - 1;
	const { body } = extractBraceBlock(allSource, openIdx);
	const cleaned = stripBlockComments(body);
	const fields: StateFieldSpec[] = [];
	for (const rawLine of cleaned.split("\n")) {
		const line = stripLineComment(rawLine).trim();
		if (!line) continue;
		for (const part of splitTopLevelArgs(line)) {
			const item = part.trim().replace(/,$/, "").trim();
			if (!item) continue;
			const fm = item.match(/^(?:pub\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(.+)$/);
			if (!fm) continue;
			const name = fm[1];
			const rawType = fm[2].replace(/\s*=.*$/, "").trim();
			fields.push({ name, rawType, ...classifyFieldType(rawType) });
		}
	}
	return fields;
}

export function parseBloodPackageSources(dirInput: string): {
	packageDir: string;
	packageName: string;
	files: string[];
	models: DiscoveredModel[];
	scenarios: DiscoveredScenario[];
	manifestPath: string | null;
} {
	const packageDir = resolve(dirInput.trim());
	if (!existsSync(packageDir)) {
		throw new BloodUsageError(`Directory does not exist: ${packageDir}`);
	}
	const pkgFile = join(packageDir, "package.blood");
	if (!existsSync(pkgFile)) {
		throw new BloodUsageError(`No package.blood found in ${packageDir}`);
	}
	const pkgText = readFileSync(pkgFile, "utf8");
	const nameMatch = pkgText.match(/name\s*:\s*"([^"]+)"/);
	if (!nameMatch) {
		throw new BloodUsageError(`Could not parse package name from ${pkgFile}`);
	}
	const packageName = nameMatch[1];

	const SKIP_DIRS = new Set(["node_modules", "target", "build", "dist", "out"]);
	const collectBloodFiles = (rootDir: string, relDir = ""): string[] => {
		const dir = relDir ? join(rootDir, relDir) : rootDir;
		const entries = readdirSync(dir, { withFileTypes: true });
		const found: string[] = [];
		for (const entry of entries) {
			if (entry.name.startsWith(".")) continue;
			const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				if (SKIP_DIRS.has(entry.name)) continue;
				found.push(...collectBloodFiles(rootDir, relPath));
			} else if (
				entry.isFile() &&
				entry.name.endsWith(".blood") &&
				relPath !== "package.blood" &&
				!entry.name.startsWith("__blood_explorer_")
			) {
				found.push(relPath);
			}
		}
		return found;
	};
	const files = collectBloodFiles(packageDir).sort();
	const contents = files.map((f) => ({ file: f, text: readFileSync(join(packageDir, f), "utf8") }));
	const allSource = contents.map((c) => c.text).join("\n\n");

	// 1. Discover impl verify.Model<S, A> for M and impl verify.Named<A> for M
	const namedSet = new Set<string>();
	for (const nm of allSource.matchAll(/impl\s+verify\.Named\s*<\s*([^>]+?)\s*>\s+for\s+([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
		namedSet.add(nm[2].trim());
	}

	const models: DiscoveredModel[] = [];
	const modelBySpec = new Map<string, DiscoveredModel>();
	for (const mm of allSource.matchAll(
		/impl\s+verify\.Model\s*<\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*,\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*>\s+for\s+([a-zA-Z_][a-zA-Z0-9_]*)/g,
	)) {
		const [, stateType, actionType, specType] = mm;
		if (modelBySpec.has(specType)) continue;
		const model: DiscoveredModel = {
			specType,
			stateType,
			actionType,
			hasNamed: namedSet.has(specType),
			fields: parseStructFields(allSource, stateType),
		};
		models.push(model);
		modelBySpec.set(specType, model);
	}

	// 2. Discover wrapper functions that call verify.spec<M, S, A>(ctorExpr)
	const wrappers = new Map<string, WrapperDef>();
	const fnRe = /(?:pub\s+)?fn\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)[^{]*\{/g;
	for (const fm of allSource.matchAll(fnRe)) {
		const fnName = fm[1];
		const rawParams = fm[2];
		const openIdx = fm.index! + fm[0].length - 1;
		const { body } = extractBraceBlock(allSource, openIdx);
		const specCall = body.match(
			/verify\.spec(?:\s*<\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*,\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*,\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*>)?\s*\(/,
		);
		if (!specCall) continue;
		const callStart = specCall.index! + specCall[0].length;
		const { inner: ctorExpr } = extractBalancedParen(body, callStart);
		const specType = specCall[1] || ctorExpr.match(/^([a-zA-Z_][a-zA-Z0-9_]*)/)?.[1] || "";
		const model = modelBySpec.get(specType);
		if (!model) continue;
		const params = splitTopLevelArgs(rawParams)
			.map((pStr) => pStr.split(":")[0].replace(/^mut\s+/, "").trim())
			.filter(Boolean);
		wrappers.set(fnName, {
			fnName,
			params,
			specType: model.specType,
			stateType: model.stateType,
			actionType: model.actionType,
			ctorExpr,
		});
	}

	// 3. Discover scenarios from test "..." { ... } blocks
	const scenarios: DiscoveredScenario[] = [];
	const seenIds = new Set<string>();
	const makeUniqueId = (rawId: string): string => {
		const clean = rawId.replace(/[^a-zA-Z0-9_-]/g, "_").replace(/^_+|_+$/g, "") || "scenario";
		let id = clean;
		let suffix = 2;
		while (seenIds.has(id)) {
			id = `${clean}_${suffix++}`;
		}
		seenIds.add(id);
		return id;
	};

	const testRe = /test\s+"([^"]+)"\s*\{/g;
	for (const tm of allSource.matchAll(testRe)) {
		const testName = tm[1];
		const openIdx = tm.index! + tm[0].length - 1;
		const { body } = extractBraceBlock(allSource, openIdx);
		const lines = body
			.split(/\n|;/)
			.map((l) => stripLineComment(l).trim())
			.filter(Boolean);

		const setupLines: string[] = [];
		for (const line of lines) {
			let matched = false;

			// 3a. Wrapper function call
			for (const [wName, wDef] of wrappers) {
				const callRe = new RegExp(`\\b${wName}\\s*\\(`);
				const cm = callRe.exec(line);
				if (!cm) continue;
				matched = true;
				const { inner: argsRaw } = extractBalancedParen(line, cm.index + cm[0].length);
				const args = splitTopLevelArgs(argsRaw);
				const bindings: string[] = [...setupLines];
				let labelArg = "";
				for (let i = 0; i < wDef.params.length && i < args.length; i++) {
					const pName = wDef.params[i];
					const argVal = args[i];
					if (pName === "label" || pName === "name") {
						labelArg = argVal.replace(/^"|"$/g, "");
						continue;
					}
					if (pName !== argVal) {
						bindings.push(`let ${pName} = ${argVal}`);
					}
				}
				const id = makeUniqueId(labelArg || testName);
				let expectedHint: "PROVED" | "VIOLATED" | undefined;
				if (/is\s+\.Proved/.test(line)) expectedHint = "PROVED";
				else if (/is\s+\.Violated/.test(line) || /mutant|breaks|violates|bug/i.test(testName)) expectedHint = "VIOLATED";

				const model = modelBySpec.get(wDef.specType)!;
				scenarios.push({
					id,
					label: testName,
					testName,
					specType: model.specType,
					stateType: model.stateType,
					actionType: model.actionType,
					hasNamed: model.hasNamed,
					setupCode: bindings.join("\n    "),
					modelExpr: wDef.ctorExpr,
					source: "test",
					expectedHint,
				});
				break;
			}

			// 3b. Direct verify.spec<M, S, A>(ctorExpr) call inside test block
			if (!matched) {
				const directSpec = line.match(
					/verify\.spec(?:\s*<\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*,\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*,\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*>)?\s*\(/,
				);
				if (directSpec) {
					const callStart = directSpec.index! + directSpec[0].length;
					const { inner: ctorExpr } = extractBalancedParen(line, callStart);
					const specType = directSpec[1] || ctorExpr.match(/^([a-zA-Z_][a-zA-Z0-9_]*)/)?.[1] || "";
					const model = modelBySpec.get(specType);
					if (model) {
						matched = true;
						const id = makeUniqueId(testName);
						let expectedHint: "PROVED" | "VIOLATED" | undefined;
						if (/is\s+\.Proved/.test(body)) expectedHint = "PROVED";
						else if (/is\s+\.Violated/.test(body) || /mutant|breaks|violates|bug/i.test(testName)) expectedHint = "VIOLATED";
						scenarios.push({
							id,
							label: testName,
							testName,
							specType: model.specType,
							stateType: model.stateType,
							actionType: model.actionType,
							hasNamed: model.hasNamed,
							setupCode: setupLines.join("\n    "),
							modelExpr: ctorExpr,
							source: "test",
							expectedHint,
						});
					}
				}
			}

			if (!matched && !line.startsWith("assert ") && !line.startsWith("let _ =")) {
				setupLines.push(line);
			}
		}
	}

	// 4. Optional blood-explorer.json manifest (adds new scenarios or overrides matching ids)
	const manifestFile = join(packageDir, "blood-explorer.json");
	let manifestPath: string | null = null;
	if (existsSync(manifestFile)) {
		manifestPath = manifestFile;
		let rawManifest: unknown;
		try {
			rawManifest = JSON.parse(readFileSync(manifestFile, "utf8"));
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			throw new BloodUsageError(`Invalid JSON in ${manifestFile}: ${msg}`);
		}
		if (!rawManifest || typeof rawManifest !== "object" || Array.isArray(rawManifest)) {
			throw new BloodUsageError(`Manifest ${manifestFile} must be a JSON object`);
		}
		const manifest = rawManifest as BloodExplorerManifest;
		if (manifest.scenarios !== undefined && !Array.isArray(manifest.scenarios)) {
			throw new BloodUsageError(`Manifest ${manifestFile} field "scenarios" must be an array`);
		}
		for (const entry of manifest.scenarios ?? []) {
			if (!entry || typeof entry !== "object" || Array.isArray(entry) || !entry.id || !entry.specType || !entry.modelExpr) {
				throw new BloodUsageError(
					`Manifest ${manifestFile} scenario entry must include "id", "specType", and "modelExpr"`,
				);
			}
			const model = modelBySpec.get(entry.specType);
			if (!model) {
				throw new BloodUsageError(
					`Manifest ${manifestFile} references unknown specType "${entry.specType}" (known: ${models.map((m) => m.specType).join(", ") || "none"})`,
				);
			}
			const sc: DiscoveredScenario = {
				id: entry.id,
				label: entry.label || entry.id,
				testName: entry.label || entry.id,
				specType: model.specType,
				stateType: model.stateType,
				actionType: model.actionType,
				hasNamed: model.hasNamed,
				setupCode: entry.setupCode ?? "",
				modelExpr: entry.modelExpr,
				source: "manifest",
				expectedHint: entry.expectedHint,
			};
			const existingIdx = scenarios.findIndex((s) => s.id === entry.id);
			if (existingIdx >= 0) {
				scenarios[existingIdx] = sc;
			} else {
				seenIds.add(entry.id);
				scenarios.push(sc);
			}
		}
	}

	return {
		packageDir,
		packageName,
		files,
		models,
		scenarios,
		manifestPath,
	};
}
