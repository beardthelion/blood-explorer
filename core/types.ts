export const SCHEMA_VERSION = 1 as const;

export type Verdict = "PROVED" | "VIOLATED" | "BOUNDED" | "UNKNOWN";

export interface StateFieldSpec {
	name: string;
	rawType: string;
	kind: "bool" | "int" | "str" | "array_int" | "array_bool" | "other";
	arrayLen?: number;
	isBigInt?: boolean;
}

export interface DiscoveredModel {
	specType: string;
	stateType: string;
	actionType: string;
	hasNamed: boolean;
	fields: StateFieldSpec[];
}

export interface DiscoveredScenario {
	id: string;
	label: string;
	testName: string;
	specType: string;
	stateType: string;
	actionType: string;
	hasNamed: boolean;
	setupCode: string;
	modelExpr: string;
	source: "test" | "manifest";
	expectedHint?: "PROVED" | "VIOLATED";
}

export interface ManifestScenarioEntry {
	id: string;
	label?: string;
	specType: string;
	setupCode?: string;
	modelExpr: string;
	expectedHint?: "PROVED" | "VIOLATED";
}

export interface BloodExplorerManifest {
	scenarios?: ManifestScenarioEntry[];
}

export interface PackageScanResult {
	packageDir: string;
	packageName: string;
	bloodBin: string;
	bloodVersion: string;
	models: DiscoveredModel[];
	scenarios: DiscoveredScenario[];
	files: string[];
	manifestPath: string | null;
}

export interface GraphNode {
	id: number;
	label: string;
	fields: Record<string, unknown>;
	depth: number;
	isInitial: boolean;
	isViolation: boolean;
	isDeadlock: boolean;
	onTrace: boolean;
	traceSteps: number[];
}

export interface GraphEdge {
	from: number;
	to: number;
	action: string;
	onTrace: boolean;
	traceStep?: number;
}

export interface FieldDiff {
	field: string;
	before: unknown;
	after: unknown;
}

export interface TraceStepEntry {
	step: number;
	action: string | null;
	nodeId: number;
	label: string;
	fields: Record<string, unknown>;
	changedFields: FieldDiff[];
}

export interface ExploreStats {
	totalStates: number;
	totalEdges: number;
	renderedNodes: number;
	renderedEdges: number;
	deadlockStates: number;
	maxDepth: number;
	exhausted: boolean;
	durationMs: number;
}

export interface ExploreRunResult {
	schemaVersion: typeof SCHEMA_VERSION;
	packageName: string;
	scenarioId: string;
	scenarioLabel: string;
	specType: string;
	stateType: string;
	actionType: string;
	bloodVersion: string;
	verdict: Verdict;
	hasDeadlock: boolean;
	detail: string;
	failureId: string;
	stats: ExploreStats;
	nodes: GraphNode[];
	edges: GraphEdge[];
	trace: TraceStepEntry[];
}

export interface ScenarioSummary {
	id: string;
	label: string;
	specType: string;
	verdict: Verdict;
	hasDeadlock: boolean;
	deadlockStates: number;
	totalStates: number;
	totalEdges: number;
	durationMs: number;
	detail: string;
	failureId: string;
	traceLen: number;
}

export interface ExploreBundle {
	schemaVersion: typeof SCHEMA_VERSION;
	generatedAt: string;
	packageName: string;
	bloodVersion: string;
	scenarios: ScenarioSummary[];
	results: Record<string, ExploreRunResult>;
}

export interface RunScenarioOptions {
	packageDir: string;
	scenarioId?: string;
	maxStates?: number;
	maxDepth?: number;
	maxRenderNodes?: number;
	checkDeadlock?: boolean;
	bloodBin?: string;
}

export interface RunBundleOptions {
	packageDir: string;
	scenarioIds?: string[];
	maxStates?: number;
	maxDepth?: number;
	maxRenderNodes?: number;
	checkDeadlock?: boolean;
	bloodBin?: string;
}

export class BloodUsageError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "BloodUsageError";
	}
}

export class BloodBuildError extends Error {
	readonly stderr: string;
	readonly stdout: string;

	constructor(message: string, stdout = "", stderr = "") {
		super(message);
		this.name = "BloodBuildError";
		this.stdout = stdout;
		this.stderr = stderr;
	}
}
