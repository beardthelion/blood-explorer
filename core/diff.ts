import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { DEFAULT_BLOOD_BIN, runBloodBundle } from "./runner.ts";
import {
	BloodUsageError,
	SCHEMA_VERSION,
	type ExploreBundle,
	type ExploreRunResult,
	type Verdict,
} from "./types.ts";

const execFileAsync = promisify(execFile);

export type ScenarioDiffStatus = "regression" | "fixed" | "changed" | "added" | "removed" | "unchanged";

export interface DiffEdgeSummary {
	from: Record<string, unknown>;
	to: Record<string, unknown>;
	action: string;
}

export interface ScenarioDiff {
	id: string;
	status: ScenarioDiffStatus;
	beforeVerdict: Verdict | null;
	afterVerdict: Verdict | null;
	beforeFailureId: string;
	afterFailureId: string;
	beforeStates: number;
	afterStates: number;
	deltaStates: number;
	beforeEdges: number;
	afterEdges: number;
	deltaEdges: number;
	beforeDeadlocks: number;
	afterDeadlocks: number;
	addedStates: Array<Record<string, unknown>>;
	removedStates: Array<Record<string, unknown>>;
	addedEdges: DiffEdgeSummary[];
	removedEdges: DiffEdgeSummary[];
	addedStateKeys: string[];
	addedEdgeKeys: string[];
	isRegression: boolean;
	isFixed: boolean;
}

export interface BundleDiffSummary {
	total: number;
	regressions: number;
	fixed: number;
	newViolations: number;
	addedScenarios: number;
	removedScenarios: number;
	unchanged: number;
}

export interface BundleDiff {
	schemaVersion: typeof SCHEMA_VERSION;
	beforeLabel: string;
	afterLabel: string;
	hasRegression: boolean;
	summary: BundleDiffSummary;
	scenarios: ScenarioDiff[];
}

export interface ResolveDiffTargetOptions {
	bloodBin?: string;
	packageSubdir?: string;
	maxStates?: number;
	maxDepth?: number;
	maxRenderNodes?: number;
	checkDeadlock?: boolean;
	cwd?: string;
}

function stableStringify(value: unknown): string {
	if (value === null || typeof value !== "object") {
		return JSON.stringify(value);
	}
	if (Array.isArray(value)) {
		return "[" + value.map((v) => stableStringify(v)).join(",") + "]";
	}
	const keys = Object.keys(value as Record<string, unknown>).sort();
	return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify((value as Record<string, unknown>)[k])).join(",") + "}";
}

export function canonicalFieldsKey(fields: Record<string, unknown>): string {
	return stableStringify(fields);
}

export function canonicalEdgeKey(fromKey: string, action: string, toKey: string): string {
	return `${fromKey}::${action}::${toKey}`;
}

const VERDICT_RANK: Record<Verdict, number> = {
	PROVED: 3,
	BOUNDED: 2,
	UNKNOWN: 1,
	VIOLATED: 0,
};

function isVerdictRegression(before: Verdict | null, after: Verdict | null, beforeFail: string, afterFail: string): boolean {
	if (before === null && after === "VIOLATED") return true;
	if (before !== null && after !== null) {
		if (VERDICT_RANK[after] < VERDICT_RANK[before]) return true;
		if (before === "VIOLATED" && after === "VIOLATED" && beforeFail !== afterFail && afterFail.length > 0) {
			return true;
		}
	}
	return false;
}

function indexResultGraph(res: ExploreRunResult | undefined): {
	states: Map<string, Record<string, unknown>>;
	edges: Map<string, DiffEdgeSummary>;
} {
	const states = new Map<string, Record<string, unknown>>();
	const edges = new Map<string, DiffEdgeSummary>();
	if (!res) return { states, edges };
	const idToKey = new Map<number, string>();
	const idToFields = new Map<number, Record<string, unknown>>();
	for (const n of res.nodes) {
		const k = canonicalFieldsKey(n.fields);
		idToKey.set(n.id, k);
		idToFields.set(n.id, n.fields);
		if (!states.has(k)) states.set(k, n.fields);
	}
	for (const e of res.edges) {
		const fk = idToKey.get(e.from);
		const tk = idToKey.get(e.to);
		if (!fk || !tk) continue;
		const ek = canonicalEdgeKey(fk, e.action, tk);
		if (!edges.has(ek)) {
			edges.set(ek, {
				from: idToFields.get(e.from) ?? {},
				to: idToFields.get(e.to) ?? {},
				action: e.action,
			});
		}
	}
	return { states, edges };
}

export function diffBundles(
	before: ExploreBundle,
	after: ExploreBundle,
	opts?: { beforeLabel?: string; afterLabel?: string },
): BundleDiff {
	const ids: string[] = [];
	const seen = new Set<string>();
	for (const s of after.scenarios) {
		if (!seen.has(s.id)) {
			seen.add(s.id);
			ids.push(s.id);
		}
	}
	for (const s of before.scenarios) {
		if (!seen.has(s.id)) {
			seen.add(s.id);
			ids.push(s.id);
		}
	}

	const scenarios: ScenarioDiff[] = [];
	let regressions = 0;
	let fixed = 0;
	let newViolations = 0;
	let addedScenarios = 0;
	let removedScenarios = 0;
	let unchanged = 0;

	for (const id of ids) {
		const bRes = before.results[id];
		const aRes = after.results[id];
		const bVerdict = bRes?.verdict ?? null;
		const aVerdict = aRes?.verdict ?? null;
		const bFail = bRes?.failureId ?? "";
		const aFail = aRes?.failureId ?? "";
		const bStates = bRes?.stats.totalStates ?? 0;
		const aStates = aRes?.stats.totalStates ?? 0;
		const bEdges = bRes?.stats.totalEdges ?? 0;
		const aEdges = aRes?.stats.totalEdges ?? 0;
		const bDead = bRes?.stats.deadlockStates ?? 0;
		const aDead = aRes?.stats.deadlockStates ?? 0;

		const bGraph = indexResultGraph(bRes);
		const aGraph = indexResultGraph(aRes);

		const addedStates: Array<Record<string, unknown>> = [];
		const addedStateKeys: string[] = [];
		for (const [k, fields] of aGraph.states) {
			if (!bGraph.states.has(k)) {
				addedStates.push(fields);
				addedStateKeys.push(k);
			}
		}
		const removedStates: Array<Record<string, unknown>> = [];
		for (const [k, fields] of bGraph.states) {
			if (!aGraph.states.has(k)) {
				removedStates.push(fields);
			}
		}

		const addedEdges: DiffEdgeSummary[] = [];
		const addedEdgeKeys: string[] = [];
		for (const [k, edge] of aGraph.edges) {
			if (!bGraph.edges.has(k)) {
				addedEdges.push(edge);
				addedEdgeKeys.push(k);
			}
		}
		const removedEdges: DiffEdgeSummary[] = [];
		for (const [k, edge] of bGraph.edges) {
			if (!aGraph.edges.has(k)) {
				removedEdges.push(edge);
			}
		}

		const reg = isVerdictRegression(bVerdict, aVerdict, bFail, aFail);
		const fix = bVerdict === "VIOLATED" && aVerdict === "PROVED";
		let status: ScenarioDiffStatus;
		if (reg) {
			status = "regression";
			regressions++;
			if (aVerdict === "VIOLATED" && bVerdict !== "VIOLATED") newViolations++;
		} else if (fix) {
			status = "fixed";
			fixed++;
		} else if (bVerdict === null) {
			status = "added";
			addedScenarios++;
		} else if (aVerdict === null) {
			status = "removed";
			removedScenarios++;
		} else if (
			bVerdict !== aVerdict ||
			bStates !== aStates ||
			bEdges !== aEdges ||
			bDead !== aDead ||
			addedStates.length > 0 ||
			removedStates.length > 0 ||
			addedEdges.length > 0 ||
			removedEdges.length > 0
		) {
			status = "changed";
		} else {
			status = "unchanged";
			unchanged++;
		}

		scenarios.push({
			id,
			status,
			beforeVerdict: bVerdict,
			afterVerdict: aVerdict,
			beforeFailureId: bFail,
			afterFailureId: aFail,
			beforeStates: bStates,
			afterStates: aStates,
			deltaStates: aStates - bStates,
			beforeEdges: bEdges,
			afterEdges: aEdges,
			deltaEdges: aEdges - bEdges,
			beforeDeadlocks: bDead,
			afterDeadlocks: aDead,
			addedStates,
			removedStates,
			addedEdges,
			removedEdges,
			addedStateKeys,
			addedEdgeKeys,
			isRegression: reg,
			isFixed: fix,
		});
	}

	return {
		schemaVersion: SCHEMA_VERSION,
		beforeLabel: opts?.beforeLabel ?? before.packageName,
		afterLabel: opts?.afterLabel ?? after.packageName,
		hasRegression: regressions > 0,
		summary: {
			total: scenarios.length,
			regressions,
			fixed,
			newViolations,
			addedScenarios,
			removedScenarios,
			unchanged,
		},
		scenarios,
	};
}

function fmtDelta(n: number): string {
	return n > 0 ? `+${n}` : String(n);
}

export function formatDiffTerminal(diff: BundleDiff): string {
	const lines: string[] = [];
	lines.push(`blood-explorer diff: ${diff.beforeLabel} -> ${diff.afterLabel}`);
	lines.push(
		`Summary: ${diff.summary.total} scenarios | ${diff.summary.regressions} regressions | ${diff.summary.fixed} fixed | ${diff.summary.unchanged} unchanged`,
	);
	lines.push("");
	for (const s of diff.scenarios) {
		const tag = s.status.toUpperCase().padEnd(10);
		const vStr = `${s.beforeVerdict ?? "(none)"} -> ${s.afterVerdict ?? "(none)"}`;
		const stStr = `states ${s.beforeStates}->${s.afterStates} (${fmtDelta(s.deltaStates)})`;
		const edStr = `edges ${s.beforeEdges}->${s.afterEdges} (${fmtDelta(s.deltaEdges)})`;
		lines.push(`  [${tag}] ${s.id}: ${vStr} | ${stStr}, ${edStr}`);
		if (s.afterFailureId && s.afterFailureId !== s.beforeFailureId) {
			lines.push(`               failure: ${s.afterFailureId}`);
		}
		if (s.addedStates.length > 0 || s.removedStates.length > 0 || s.addedEdges.length > 0 || s.removedEdges.length > 0) {
			lines.push(
				`               graph delta: +${s.addedStates.length}/-${s.removedStates.length} states, +${s.addedEdges.length}/-${s.removedEdges.length} transitions`,
			);
		}
	}
	return lines.join("\n") + "\n";
}

export function formatDiffMarkdown(diff: BundleDiff): string {
	const lines: string[] = [];
	lines.push("<!-- blood-explorer-diff -->");
	lines.push("## Blood Explorer Diff: `" + diff.beforeLabel + "` -> `" + diff.afterLabel + "`");
	lines.push("");
	const statusLine = diff.hasRegression
		? `**Result: REGRESSION DETECTED** (${diff.summary.regressions} regression(s), ${diff.summary.newViolations} new violation(s), ${diff.summary.fixed} fixed)`
		: `**Result: PASS** (${diff.summary.fixed} fixed, ${diff.summary.unchanged} unchanged, ${diff.summary.total} total)`;
	lines.push(statusLine);
	lines.push("");
	lines.push("| Scenario | Status | Verdict | States | Edges | Graph Delta |");
	lines.push("| --- | --- | --- | --- | --- | --- |");
	for (const s of diff.scenarios) {
		const verdictCell = `${s.beforeVerdict ?? "none"} -> ${s.afterVerdict ?? "none"}`;
		const statesCell = `${s.beforeStates} -> ${s.afterStates} (${fmtDelta(s.deltaStates)})`;
		const edgesCell = `${s.beforeEdges} -> ${s.afterEdges} (${fmtDelta(s.deltaEdges)})`;
		const deltaCell = `+${s.addedStates.length}/-${s.removedStates.length} states, +${s.addedEdges.length}/-${s.removedEdges.length} edges`;
		lines.push(`| \`${s.id}\` | ${s.status} | ${verdictCell} | ${statesCell} | ${edgesCell} | ${deltaCell} |`);
	}
	const regressions = diff.scenarios.filter((s) => s.isRegression);
	if (regressions.length > 0) {
		lines.push("");
		lines.push("### Regressions");
		for (const r of regressions) {
			const failNote = r.afterFailureId ? ` (failure: \`${r.afterFailureId}\`)` : "";
			lines.push(`- \`${r.id}\`: ${r.beforeVerdict ?? "none"} -> ${r.afterVerdict ?? "none"}${failNote}`);
		}
	}
	return lines.join("\n") + "\n";
}

function normalizeLoadedBundle(raw: unknown, sourceLabel: string): ExploreBundle {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new BloodUsageError(`Invalid bundle JSON in ${sourceLabel}`);
	}
	const obj = raw as Record<string, unknown>;
	if (Array.isArray(obj.scenarios) && obj.results && typeof obj.results === "object") {
		return obj as unknown as ExploreBundle;
	}
	if (typeof obj.scenarioId === "string" && Array.isArray(obj.nodes)) {
		const res = obj as unknown as ExploreRunResult;
		return {
			schemaVersion: SCHEMA_VERSION,
			generatedAt: new Date().toISOString(),
			packageName: res.packageName || "model",
			bloodVersion: res.bloodVersion || "unknown",
			scenarios: [
				{
					id: res.scenarioId,
					label: res.scenarioLabel || res.scenarioId,
					specType: res.specType || "",
					verdict: res.verdict,
					hasDeadlock: Boolean(res.hasDeadlock),
					deadlockStates: res.stats?.deadlockStates ?? 0,
					totalStates: res.stats?.totalStates ?? res.nodes.length,
					totalEdges: res.stats?.totalEdges ?? res.edges.length,
					durationMs: res.stats?.durationMs ?? 0,
					detail: res.detail || "",
					failureId: res.failureId || "",
					traceLen: res.trace?.length ?? 0,
				},
			],
			results: { [res.scenarioId]: res },
		};
	}
	throw new BloodUsageError(`Unrecognized JSON format in ${sourceLabel}; expected ExploreBundle or ExploreRunResult`);
}

async function isGitRef(ref: string, cwd: string): Promise<boolean> {
	try {
		await execFileAsync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd, timeout: 10_000 });
		return true;
	} catch {
		return false;
	}
}

async function runBundleFromGitRef(
	ref: string,
	subdir: string | undefined,
	opts: ResolveDiffTargetOptions,
): Promise<ExploreBundle> {
	const cwd = opts.cwd ?? process.cwd();
	const tmp = mkdtempSync(join(tmpdir(), "blood-explorer-gitdiff-"));
	try {
		const { stdout: topRaw } = await execFileAsync("git", ["rev-parse", "--show-toplevel"], { cwd, timeout: 10_000 });
		const repoRoot = topRaw.trim();
		const tarFile = join(tmp, "tree.tar");
		const archiveArgs = ["archive", "--format=tar", "-o", tarFile, ref];
		if (subdir && subdir !== ".") {
			archiveArgs.push("--", subdir);
		}
		await execFileAsync("git", archiveArgs, { cwd: repoRoot, timeout: 30_000 });
		const extractDir = join(tmp, "tree");
		await execFileAsync("mkdir", ["-p", extractDir]);
		await execFileAsync("tar", ["-xf", tarFile, "-C", extractDir], { timeout: 30_000 });
		const pkgDir = subdir && subdir !== "." ? join(extractDir, subdir) : extractDir;
		if (!existsSync(join(pkgDir, "package.blood"))) {
			throw new BloodUsageError(
				`No package.blood found at git ref "${ref}"${subdir ? ` in "${subdir}"` : ""}. Pass --dir <subdir> if the Blood package is in a subdirectory.`,
			);
		}
		return await runBloodBundle({
			packageDir: pkgDir,
			bloodBin: opts.bloodBin ?? DEFAULT_BLOOD_BIN,
			maxStates: opts.maxStates,
			maxDepth: opts.maxDepth,
			maxRenderNodes: opts.maxRenderNodes,
			checkDeadlock: opts.checkDeadlock,
		});
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

export async function resolveDiffTarget(
	spec: string,
	opts: ResolveDiffTargetOptions = {},
): Promise<{ bundle: ExploreBundle; label: string }> {
	const cwd = opts.cwd ?? process.cwd();
	const absPath = resolve(cwd, spec);
	if (existsSync(absPath)) {
		const st = statSync(absPath);
		if (st.isFile()) {
			let raw: unknown;
			try {
				raw = JSON.parse(readFileSync(absPath, "utf8"));
			} catch (err) {
				throw new BloodUsageError(`Failed to parse JSON file ${absPath}: ${err instanceof Error ? err.message : String(err)}`);
			}
			return { bundle: normalizeLoadedBundle(raw, absPath), label: spec };
		}
		if (st.isDirectory()) {
			const pkgDir = opts.packageSubdir ? join(absPath, opts.packageSubdir) : absPath;
			const bundle = await runBloodBundle({
				packageDir: pkgDir,
				bloodBin: opts.bloodBin ?? DEFAULT_BLOOD_BIN,
				maxStates: opts.maxStates,
				maxDepth: opts.maxDepth,
				maxRenderNodes: opts.maxRenderNodes,
				checkDeadlock: opts.checkDeadlock,
			});
			return { bundle, label: spec };
		}
	}

	// Check <git-ref>:<subdir> syntax
	const colonIdx = spec.indexOf(":");
	if (colonIdx > 0) {
		const refPart = spec.slice(0, colonIdx);
		const subPart = spec.slice(colonIdx + 1);
		if (await isGitRef(refPart, cwd)) {
			const bundle = await runBundleFromGitRef(refPart, subPart || opts.packageSubdir, opts);
			return { bundle, label: spec };
		}
	}

	// Check plain git ref
	if (await isGitRef(spec, cwd)) {
		const bundle = await runBundleFromGitRef(spec, opts.packageSubdir, opts);
		return { bundle, label: opts.packageSubdir ? `${spec}:${opts.packageSubdir}` : spec };
	}

	throw new BloodUsageError(`Diff target not found as file, directory, or git ref: ${spec}`);
}
