// Shapes shared by the Pi Roam server, worker, and page facets. No Node imports, so the page can load it.
import type { ExploreRunResult, FieldDiff } from "blood-explorer/core";

export type ProposalStatus = "pending" | "applied" | "rejected" | "stale";

export interface Proposal {
	id: string;
	dir: string;
	file: string;
	oldText: string;
	newText: string;
	summary: string;
	author: string;
	status: ProposalStatus;
	createdAt: string;
	decidedAt: string;
	decidedBy: string;
	/** SHA-256 of the file when the proposal was made. */
	baseHash: string;
	note: string;
}

export interface SourceFile {
	file: string;
	text: string;
	sha256: string;
}

export interface Pin {
	id: string;
	dir: string;
	scenarioId: string;
	scenarioLabel: string;
	verdict: string;
	failureId: string;
	step: number;
	traceLen: number;
	action: string | null;
	nodeId: number;
	label: string;
	fields: Record<string, unknown>;
	changedFields: FieldDiff[];
	note: string;
	author: string;
	createdAt: string;
}

export interface CompareSide {
	dir: string;
	scenarioId: string;
	result: ExploreRunResult | null;
	error: string;
}

export interface CompareDiff {
	sameVerdict: boolean;
	statesDelta: number;
	edgesDelta: number;
	traceLenDelta: number;
	actionsOnlyLeft: string[];
	actionsOnlyRight: string[];
	fieldsOnlyLeft: string[];
	fieldsOnlyRight: string[];
}

export interface CompareRecord {
	left: CompareSide;
	right: CompareSide;
	diff: CompareDiff | null;
	createdAt: string;
	author: string;
}

export function parseJson<T>(text: string, fallback: T): T {
	if (!text) return fallback;
	try {
		return JSON.parse(text) as T;
	} catch {
		return fallback;
	}
}

