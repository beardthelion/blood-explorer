import { execFile } from "node:child_process";
import { copyFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { buildDriverBlood, getLockCachePath, JSON_END_MARKER, JSON_START_MARKER, stagePackage } from "./driver.ts";
import { parseBloodPackageSources } from "./parser.ts";
import {
	BloodBuildError,
	BloodUsageError,
	SCHEMA_VERSION,
	type ExploreBundle,
	type ExploreRunResult,
	type FieldDiff,
	type GraphEdge,
	type GraphNode,
	type PackageScanResult,
	type RunBundleOptions,
	type RunScenarioOptions,
	type ScenarioSummary,
	type StateFieldSpec,
	type TraceStepEntry,
	type Verdict,
} from "./types.ts";

const execFileAsync = promisify(execFile);

export const DEFAULT_BLOOD_BIN = process.env.BLOOD_BIN || "blood";

export function resolveBloodBin(bloodBin = DEFAULT_BLOOD_BIN): string {
	const trimmed = bloodBin.trim() || DEFAULT_BLOOD_BIN;
	if (trimmed.includes("/") || trimmed.includes("\\") || trimmed.startsWith(".")) {
		return resolve(trimmed);
	}
	return trimmed;
}

const versionCache = new Map<string, string>();

export async function getBloodVersion(bloodBin = DEFAULT_BLOOD_BIN): Promise<string> {
	const bin = resolveBloodBin(bloodBin);
	const cached = versionCache.get(bin);
	if (cached) return cached;
	try {
		const { stdout } = await execFileAsync(bin, ["--version"], { timeout: 10_000 });
		const v = stdout.trim();
		versionCache.set(bin, v);
		return v;
	} catch {
		return "unknown";
	}
}

export async function scanBloodPackage(
	dirInput: string,
	bloodBin = DEFAULT_BLOOD_BIN,
): Promise<PackageScanResult> {
	const bin = resolveBloodBin(bloodBin);
	const parsed = parseBloodPackageSources(dirInput);
	const bloodVersion = await getBloodVersion(bin);
	return {
		...parsed,
		bloodBin: bin,
		bloodVersion,
	};
}

function formatShortVal(v: unknown): string {
	if (Array.isArray(v)) {
		return `[${v.slice(0, 3).join(",")}${v.length > 3 ? "..." : ""}]`;
	}
	return String(v);
}

const MAX_SAFE_BI = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BI = BigInt(Number.MIN_SAFE_INTEGER);
const INT_STR_RE = /^-?\d+$/;

function normalizeBigIntScalar(val: unknown): number | string | unknown {
	if (typeof val === "bigint") {
		if (val >= MIN_SAFE_BI && val <= MAX_SAFE_BI) return Number(val);
		return val.toString();
	}
	if (typeof val === "string" && INT_STR_RE.test(val)) {
		const bi = BigInt(val);
		if (bi >= MIN_SAFE_BI && bi <= MAX_SAFE_BI) return Number(bi);
		return bi.toString();
	}
	return val;
}

function normalizeFields(
	rawFields: Record<string, unknown>,
	fieldSpecs: StateFieldSpec[],
): Record<string, unknown> {
	const specByName = new Map(fieldSpecs.map((f) => [f.name, f]));
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(rawFields)) {
		const spec = specByName.get(k);
		if (spec?.isBigInt) {
			if (spec.kind === "array_int" && Array.isArray(v)) {
				out[k] = v.map((el) => normalizeBigIntScalar(el));
			} else {
				out[k] = normalizeBigIntScalar(v);
			}
		} else {
			out[k] = v;
		}
	}
	return out;
}

function isNonDefaultValue(v: unknown): boolean {
	if (typeof v === "boolean") return v === true;
	if (typeof v === "number") return v !== 0;
	if (typeof v === "bigint") return v !== 0n;
	if (typeof v === "string") return v.length > 0 && v !== "0";
	if (Array.isArray(v)) return v.some((x) => isNonDefaultValue(x));
	return v !== null && v !== undefined;
}

function makeShortLabel(
	id: number,
	fields: Record<string, unknown>,
	isInitial: boolean,
	isViolation: boolean,
	initFields: Record<string, unknown> | null,
): string {
	const entries = Object.entries(fields);
	const prefix = isViolation ? `S${id} X` : isInitial ? `S${id} *` : `S${id}`;
	if (entries.length === 0) return prefix;

	const candidates: string[] = [];
	for (const [k, v] of entries) {
		if (k.startsWith("v_") && v === true) {
			candidates.push(`!${k}`);
		}
	}

	if (candidates.length === 0) {
		const changed =
			!isInitial && initFields
				? entries.filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(initFields[k]))
				: [];
		const pool = changed.length > 0 ? changed : entries;
		const sorted = [...pool].sort((a, b) => {
			const na = isNonDefaultValue(a[1]) ? 1 : 0;
			const nb = isNonDefaultValue(b[1]) ? 1 : 0;
			return nb - na;
		});
		for (const [k, v] of sorted) {
			candidates.push(`${k}=${formatShortVal(v)}`);
		}
	}

	const picked: string[] = [candidates[0]];
	if (candidates.length > 1) {
		const combined = `${prefix} ${candidates[0]} | ${candidates[1]}`;
		if (combined.length <= 32) {
			picked.push(candidates[1]);
		}
	}
	return `${prefix} ${picked.join(" | ")}`;
}

function computeDiff(prev: Record<string, unknown> | null, curr: Record<string, unknown>): FieldDiff[] {
	if (!prev) return [];
	const changed: FieldDiff[] = [];
	for (const [k, v] of Object.entries(curr)) {
		const before = prev[k];
		if (JSON.stringify(before) !== JSON.stringify(v)) {
			changed.push({ field: k, before, after: v });
		}
	}
	return changed;
}

function formatExecError(err: unknown): { message: string; stdout: string; stderr: string } {
	const e = err as { code?: string; stderr?: string; stdout?: string; message?: string };
	const stdout = String(e?.stdout ?? "");
	const stderr = String(e?.stderr ?? "");
	if (e?.code === "ENOENT") {
		return {
			message: `Blood binary not found. Pass --blood PATH or set BLOOD_BIN.`,
			stdout,
			stderr,
		};
	}
	const detail = (stderr || stdout || e?.message || "unknown error").trim();
	return { message: detail, stdout, stderr };
}

export async function runBloodScenario(opts: RunScenarioOptions): Promise<ExploreRunResult> {
	const bloodBin = resolveBloodBin(opts.bloodBin || DEFAULT_BLOOD_BIN);
	const t0 = Date.now();
	const scan = await scanBloodPackage(opts.packageDir, bloodBin);

	if (scan.scenarios.length === 0) {
		throw new BloodUsageError(
			`No runnable verify.Model scenarios found in ${scan.packageDir}. Add a test block or a blood-explorer.json manifest.`,
		);
	}

	let scenario = scan.scenarios[0];
	if (opts.scenarioId !== undefined) {
		const found = scan.scenarios.find((s) => s.id === opts.scenarioId);
		if (!found) {
			const avail = scan.scenarios.map((s) => s.id).join(", ");
			throw new BloodUsageError(`Scenario "${opts.scenarioId}" not found. Available: ${avail}`);
		}
		scenario = found;
	}

	const model = scan.models.find((m) => m.specType === scenario.specType);
	if (!model) {
		throw new BloodUsageError(`Model ${scenario.specType} not found in ${scan.packageDir}`);
	}

	const stageDir = stagePackage(scan.packageDir, scan.packageName, scan.files);
	const maxRenderNodes = Math.max(10, Math.min(250, opts.maxRenderNodes ?? 64));
	let stdout = "";
	let stderr = "";
	try {
		const driverCode = buildDriverBlood(scan.packageName, scenario, model.fields, {
			maxStates: opts.maxStates,
			maxDepth: opts.maxDepth,
			maxRenderNodes,
			checkDeadlock: opts.checkDeadlock,
		});
		writeFileSync(join(stageDir, "__blood_explorer_driver.blood"), driverCode, "utf8");

		const saveLock = () => {
			try {
				if (existsSync(join(stageDir, "package.lock"))) {
					copyFileSync(join(stageDir, "package.lock"), getLockCachePath(scan.packageDir));
				}
			} catch {
				// ignore lock cache write error
			}
		};

		if (!existsSync(join(stageDir, "package.lock"))) {
			try {
				await execFileAsync(bloodBin, ["pkg", "update"], { cwd: stageDir, timeout: 60_000 });
				saveLock();
			} catch (err) {
				const info = formatExecError(err);
				throw new BloodBuildError(`blood pkg update failed: ${info.message.slice(0, 1500)}`, info.stdout, info.stderr);
			}
		}

		try {
			const res = await execFileAsync(bloodBin, ["run"], {
				cwd: stageDir,
				timeout: 120_000,
				maxBuffer: 24 * 1024 * 1024,
			});
			stdout = res.stdout;
			stderr = res.stderr;
		} catch (err) {
			const info = formatExecError(err);
			if (info.message.includes("blood pkg update")) {
				try {
					await execFileAsync(bloodBin, ["pkg", "update"], { cwd: stageDir, timeout: 60_000 });
					saveLock();
					const res = await execFileAsync(bloodBin, ["run"], {
						cwd: stageDir,
						timeout: 120_000,
						maxBuffer: 24 * 1024 * 1024,
					});
					stdout = res.stdout;
					stderr = res.stderr;
				} catch (retryErr) {
					const retryInfo = formatExecError(retryErr);
					throw new BloodBuildError(
						`Blood model failed to build or run (${scenario.id}): ${retryInfo.message.slice(0, 1500)}`,
						retryInfo.stdout,
						retryInfo.stderr,
					);
				}
			} else {
				throw new BloodBuildError(
					`Blood model failed to build or run (${scenario.id}): ${info.message.slice(0, 1500)}`,
					info.stdout,
					info.stderr,
				);
			}
		}
	} finally {
		rmSync(stageDir, { recursive: true, force: true });
	}

	const sIdx = stdout.indexOf(JSON_START_MARKER);
	const eIdx = stdout.indexOf(JSON_END_MARKER);
	if (sIdx < 0 || eIdx < 0 || eIdx <= sIdx) {
		throw new BloodBuildError(
			`Could not locate JSON output from Blood driver for scenario "${scenario.id}".`,
			stdout.slice(0, 800),
			stderr.slice(0, 800),
		);
	}
	const rawJson = stdout.slice(sIdx + JSON_START_MARKER.length, eIdx).trim();
	const parsed = JSON.parse(rawJson) as {
		verdict: Verdict;
		detail: string;
		failureId: string;
		totalStates: number;
		totalEdges: number;
		deadlockStates?: number;
		exhausted: boolean;
		nodes: Array<{ id: number; isInitial: boolean; isDeadlock?: boolean; fields: Record<string, unknown> }>;
		edges: Array<{ from: number; to: number; action: string }>;
		trace: Array<{ step: number; action: string | null; nodeId: number }>;
	};

	// BFS depths from initial states
	const adj = new Map<number, number[]>();
	for (const e of parsed.edges) {
		const list = adj.get(e.from) ?? [];
		list.push(e.to);
		adj.set(e.from, list);
	}
	const depths = new Map<number, number>();
	const q: number[] = [];
	for (const n of parsed.nodes) {
		if (n.isInitial) {
			depths.set(n.id, 0);
			q.push(n.id);
		}
	}
	while (q.length > 0) {
		const u = q.shift()!;
		const du = depths.get(u) ?? 0;
		for (const v of adj.get(u) ?? []) {
			if (!depths.has(v)) {
				depths.set(v, du + 1);
				q.push(v);
			}
		}
	}

	const traceNodeSteps = new Map<number, number[]>();
	for (const t of parsed.trace) {
		const arr = traceNodeSteps.get(t.nodeId) ?? [];
		arr.push(t.step);
		traceNodeSteps.set(t.nodeId, arr);
	}
	const violationNodeId =
		parsed.verdict === "VIOLATED" && parsed.trace.length > 0
			? parsed.trace[parsed.trace.length - 1].nodeId
			: -1;

	const normalizedRawNodes = parsed.nodes.map((n) => ({
		...n,
		fields: normalizeFields(n.fields, model.fields),
	}));
	const initFields = normalizedRawNodes.find((n) => n.isInitial)?.fields ?? null;
	const nodes: GraphNode[] = normalizedRawNodes.map((n) => {
		const tSteps = traceNodeSteps.get(n.id) ?? [];
		const isViolation = n.id === violationNodeId;
		return {
			id: n.id,
			label: makeShortLabel(n.id, n.fields, n.isInitial, isViolation, initFields),
			fields: n.fields,
			depth: depths.get(n.id) ?? 0,
			isInitial: n.isInitial,
			isViolation,
			isDeadlock: Boolean(n.isDeadlock),
			onTrace: tSteps.length > 0,
			traceSteps: tSteps,
		};
	});

	const traceEdgeMap = new Map<string, number>();
	for (let i = 1; i < parsed.trace.length; i++) {
		const fromId = parsed.trace[i - 1].nodeId;
		const toId = parsed.trace[i].nodeId;
		const act = parsed.trace[i].action ?? "";
		const key = `${fromId}->${toId}::${act}`;
		if (!traceEdgeMap.has(key)) traceEdgeMap.set(key, i);
	}

	const edges: GraphEdge[] = parsed.edges.map((e) => {
		const key = `${e.from}->${e.to}::${e.action}`;
		const tStep = traceEdgeMap.get(key);
		return {
			from: e.from,
			to: e.to,
			action: e.action,
			onTrace: tStep !== undefined,
			traceStep: tStep,
		};
	});

	const nodeById = new Map(nodes.map((n) => [n.id, n]));
	const trace: TraceStepEntry[] = [];
	let prevFields: Record<string, unknown> | null = null;
	for (const t of parsed.trace) {
		const node = nodeById.get(t.nodeId);
		const fields = node?.fields ?? {};
		trace.push({
			step: t.step,
			action: t.action,
			nodeId: t.nodeId,
			label: node?.label ?? `S${t.nodeId}`,
			fields,
			changedFields: computeDiff(prevFields, fields),
		});
		prevFields = fields;
	}

	const maxDepth = nodes.reduce((m, n) => Math.max(m, n.depth), 0);
	let detail = parsed.detail;
	if ((parsed.verdict === "PROVED" || parsed.verdict === "BOUNDED") && nodes.length === parsed.totalStates) {
		detail = `${parsed.verdict} (${parsed.totalStates} states, ${parsed.totalEdges} edges, max depth ${maxDepth})`;
	}

	const deadlockStates = parsed.deadlockStates ?? nodes.filter((n) => n.isDeadlock).length;
	return {
		schemaVersion: SCHEMA_VERSION,
		packageName: scan.packageName,
		scenarioId: scenario.id,
		scenarioLabel: scenario.label,
		specType: scenario.specType,
		stateType: scenario.stateType,
		actionType: scenario.actionType,
		bloodVersion: scan.bloodVersion,
		verdict: parsed.verdict,
		hasDeadlock: deadlockStates > 0,
		detail,
		failureId: parsed.failureId,
		stats: {
			totalStates: parsed.totalStates,
			totalEdges: parsed.totalEdges,
			renderedNodes: nodes.length,
			renderedEdges: edges.length,
			deadlockStates,
			maxDepth,
			exhausted: parsed.exhausted,
			durationMs: Date.now() - t0,
		},
		nodes,
		edges,
		trace,
	};
}

export async function runBloodBundle(opts: RunBundleOptions): Promise<ExploreBundle> {
	const bloodBin = resolveBloodBin(opts.bloodBin || DEFAULT_BLOOD_BIN);
	const scan = await scanBloodPackage(opts.packageDir, bloodBin);
	if (scan.scenarios.length === 0) {
		throw new BloodUsageError(
			`No runnable verify.Model scenarios found in ${scan.packageDir}. Add a test block or a blood-explorer.json manifest.`,
		);
	}

	const targetIds =
		opts.scenarioIds && opts.scenarioIds.length > 0
			? opts.scenarioIds
			: scan.scenarios.map((s) => s.id);

	for (const id of targetIds) {
		if (!scan.scenarios.some((s) => s.id === id)) {
			const avail = scan.scenarios.map((s) => s.id).join(", ");
			throw new BloodUsageError(`Scenario "${id}" not found. Available: ${avail}`);
		}
	}

	const scenarios: ScenarioSummary[] = [];
	const results: Record<string, ExploreRunResult> = {};

	for (const id of targetIds) {
		const res = await runBloodScenario({
			packageDir: scan.packageDir,
			scenarioId: id,
			maxStates: opts.maxStates,
			maxDepth: opts.maxDepth,
			maxRenderNodes: opts.maxRenderNodes,
			checkDeadlock: opts.checkDeadlock,
			bloodBin,
		});
		results[res.scenarioId] = res;
		scenarios.push({
			id: res.scenarioId,
			label: res.scenarioLabel,
			specType: res.specType,
			verdict: res.verdict,
			hasDeadlock: res.hasDeadlock,
			deadlockStates: res.stats.deadlockStates,
			totalStates: res.stats.totalStates,
			totalEdges: res.stats.totalEdges,
			durationMs: res.stats.durationMs,
			detail: res.detail,
			failureId: res.failureId,
			traceLen: res.trace.length,
		});
	}

	return {
		schemaVersion: SCHEMA_VERSION,
		generatedAt: new Date().toISOString(),
		packageName: scan.packageName,
		bloodVersion: scan.bloodVersion,
		scenarios,
		results,
	};
}
