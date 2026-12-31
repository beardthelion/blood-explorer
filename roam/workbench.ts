// Workbench logic for the Pi Roam plugin: spec edit proposals, counterexample pins, and side-by-side
// comparison of two scenarios. No Pi Roam imports, so it is tested directly with node --test.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { ExploreRunResult, TraceStepEntry } from "blood-explorer/core";
import type { CompareDiff, Pin, Proposal, SourceFile } from "./workbench-types.ts";

export * from "./workbench-types.ts";

export const MAX_EDIT_CHARS = 200_000;
export const MAX_PROPOSALS = 200;
export const MAX_PINS = 200;
export const MAX_NOTE_CHARS = 2_000;

export function sha256(text: string): string {
	return createHash("sha256").update(text, "utf8").digest("hex");
}

export function newId(prefix: string): string {
	return `${prefix}_${randomUUID().slice(0, 8)}`;
}

/**
 * Resolves one top-level .blood file of a package. Refuses paths, separators, symlinks, and anything that
 * resolves outside the package directory, so a proposal can only touch the package's own sources.
 */
export function resolveBloodFile(packageDir: string, file: string): string {
	const dir = resolve(packageDir.trim());
	if (!existsSync(dir) || !statSync(dir).isDirectory()) {
		throw new Error(`Directory does not exist: ${dir}`);
	}
	if (!existsSync(join(dir, "package.blood"))) {
		throw new Error(`No package.blood found in ${dir}`);
	}
	if (
		!file ||
		file !== basename(file) ||
		file.includes("/") ||
		file.includes("\\") ||
		file.includes("\0") ||
		!file.endsWith(".blood") ||
		file.startsWith(".") ||
		file.startsWith("__blood_explorer_")
	) {
		throw new Error(`Not a top-level .blood file of the package: ${JSON.stringify(file)}`);
	}
	const root = realpathSync(dir);
	const target = join(root, file);
	if (!existsSync(target)) {
		throw new Error(`No such file in ${root}: ${file}`);
	}
	if (lstatSync(target).isSymbolicLink()) {
		throw new Error(`Refusing to edit a symlink: ${file}`);
	}
	const real = realpathSync(target);
	if (dirname(real) !== root) {
		throw new Error(`File resolves outside the package: ${file}`);
	}
	return real;
}

export function listSources(packageDir: string): { dir: string; files: SourceFile[] } {
	const dir = resolve(packageDir.trim());
	if (!existsSync(join(dir, "package.blood"))) {
		throw new Error(`No package.blood found in ${dir}`);
	}
	const names = readdirSync(dir)
		.filter((f) => f.endsWith(".blood") && !f.startsWith(".") && !f.startsWith("__blood_explorer_"))
		.sort();
	const files: SourceFile[] = [];
	for (const file of names) {
		try {
			const path = resolveBloodFile(dir, file);
			const text = readFileSync(path, "utf8");
			files.push({ file, text, sha256: sha256(text) });
		} catch {
			// Skip symlinks and anything that leaves the package.
		}
	}
	return { dir: realpathSync(dir), files };
}

export function countOccurrences(text: string, needle: string): number {
	if (!needle) return 0;
	let count = 0;
	let at = text.indexOf(needle);
	while (at >= 0) {
		count++;
		at = text.indexOf(needle, at + needle.length);
	}
	return count;
}

export function applyReplacement(text: string, oldText: string, newText: string): string {
	if (!oldText) throw new Error("oldText must not be empty");
	const n = countOccurrences(text, oldText);
	if (n === 0) throw new Error("oldText does not occur in the file");
	if (n > 1) throw new Error(`oldText occurs ${n} times in the file; include more surrounding text so it occurs once`);
	const at = text.indexOf(oldText);
	return text.slice(0, at) + newText + text.slice(at + oldText.length);
}

export function makeProposal(
	input: { dir: string; file: string; oldText: string; newText: string; summary: string },
	author: string,
	existing: Proposal[],
): Proposal {
	if (input.oldText.length + input.newText.length > MAX_EDIT_CHARS) {
		throw new Error(`Edit is too large (limit ${MAX_EDIT_CHARS} characters)`);
	}
	if (input.oldText === input.newText) throw new Error("oldText and newText are identical");
	if (existing.length >= MAX_PROPOSALS) throw new Error(`Too many proposals stored (limit ${MAX_PROPOSALS})`);
	const path = resolveBloodFile(input.dir, input.file);
	const text = readFileSync(path, "utf8");
	applyReplacement(text, input.oldText, input.newText);
	return {
		id: newId("prop"),
		dir: realpathSync(resolve(input.dir.trim())),
		file: input.file,
		oldText: input.oldText,
		newText: input.newText,
		summary: input.summary.slice(0, MAX_NOTE_CHARS),
		author,
		status: "pending",
		createdAt: new Date().toISOString(),
		decidedAt: "",
		decidedBy: "",
		baseHash: sha256(text),
		note: "",
	};
}

/**
 * Applies a pending proposal to disk. If the file no longer contains oldText exactly once, nothing is
 * written and the proposal is marked stale.
 */
export function applyProposal(p: Proposal, by: string): { proposal: Proposal; written: boolean } {
	if (p.status !== "pending") throw new Error(`Proposal ${p.id} is ${p.status}, not pending`);
	const now = new Date().toISOString();
	const path = resolveBloodFile(p.dir, p.file);
	const text = readFileSync(path, "utf8");
	let next: string;
	try {
		next = applyReplacement(text, p.oldText, p.newText);
	} catch (err) {
		return {
			proposal: {
				...p,
				status: "stale",
				decidedAt: now,
				decidedBy: by,
				note: err instanceof Error ? err.message : String(err),
			},
			written: false,
		};
	}
	const tmp = join(dirname(path), `.${basename(path)}.blood-explorer-${process.pid}.tmp`);
	writeFileSync(tmp, next, "utf8");
	renameSync(tmp, path);
	return { proposal: { ...p, status: "applied", decidedAt: now, decidedBy: by, note: "" }, written: true };
}

export function rejectProposal(p: Proposal, by: string): Proposal {
	if (p.status !== "pending") throw new Error(`Proposal ${p.id} is ${p.status}, not pending`);
	return { ...p, status: "rejected", decidedAt: new Date().toISOString(), decidedBy: by };
}

export function makePin(
	result: ExploreRunResult,
	dir: string,
	step: number,
	note: string,
	author: string,
	existing: Pin[],
): Pin {
	if (existing.length >= MAX_PINS) throw new Error(`Too many pins stored (limit ${MAX_PINS})`);
	if (!Number.isInteger(step) || step < 0 || step >= result.trace.length) {
		throw new Error(
			result.trace.length === 0
				? `Scenario ${result.scenarioId} has no counterexample trace (${result.verdict})`
				: `Step ${step} is out of range: ${result.scenarioId} has steps 0 to ${result.trace.length - 1}`,
		);
	}
	const s: TraceStepEntry = result.trace[step]!;
	return {
		id: newId("pin"),
		dir,
		scenarioId: result.scenarioId,
		scenarioLabel: result.scenarioLabel,
		verdict: result.verdict,
		failureId: result.failureId,
		step,
		traceLen: result.trace.length,
		action: s.action,
		nodeId: s.nodeId,
		label: s.label,
		fields: s.fields,
		changedFields: s.changedFields,
		note: note.slice(0, MAX_NOTE_CHARS),
		author,
		createdAt: new Date().toISOString(),
	};
}

function actionsOf(r: ExploreRunResult): Set<string> {
	const out = new Set<string>();
	for (const e of r.edges) out.add(e.action);
	return out;
}

function fieldsOf(r: ExploreRunResult): Set<string> {
	const out = new Set<string>();
	for (const n of r.nodes) for (const k of Object.keys(n.fields)) out.add(k);
	return out;
}

export function diffResults(left: ExploreRunResult, right: ExploreRunResult): CompareDiff {
	const la = actionsOf(left);
	const ra = actionsOf(right);
	const lf = fieldsOf(left);
	const rf = fieldsOf(right);
	return {
		sameVerdict: left.verdict === right.verdict,
		statesDelta: right.stats.totalStates - left.stats.totalStates,
		edgesDelta: right.stats.totalEdges - left.stats.totalEdges,
		traceLenDelta: right.trace.length - left.trace.length,
		actionsOnlyLeft: [...la].filter((a) => !ra.has(a)).sort(),
		actionsOnlyRight: [...ra].filter((a) => !la.has(a)).sort(),
		fieldsOnlyLeft: [...lf].filter((f) => !rf.has(f)).sort(),
		fieldsOnlyRight: [...rf].filter((f) => !lf.has(f)).sort(),
	};
}

/** Compact summary of a result for agent tool answers (no graph). */
export function summarizeResult(r: ExploreRunResult | null) {
	if (!r) return null;
	return {
		scenarioId: r.scenarioId,
		label: r.scenarioLabel,
		verdict: r.verdict,
		detail: r.detail,
		failureId: r.failureId,
		totalStates: r.stats.totalStates,
		totalEdges: r.stats.totalEdges,
		traceLen: r.trace.length,
	};
}
