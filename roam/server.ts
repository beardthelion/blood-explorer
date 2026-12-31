import { defineFacet, str } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { runBloodScenario, scanBloodPackage } from "blood-explorer/core";
import type { ExploreRunResult } from "blood-explorer/core";
import { ExplorerKind } from "./contract.ts";
import { bloodExplorerPlugin } from "./plugin.ts";
import {
	applyProposal,
	diffResults,
	listSources,
	makePin,
	makeProposal,
	parseJson,
	rejectProposal,
	type CompareRecord,
	type CompareSide,
	type Pin,
	type Proposal,
} from "./workbench.ts";

const PackageDir = bloodExplorerPlugin.thingValue(ExplorerKind, "package-dir", { version: 1, schema: str(), empty: "" });
const DiscoveredJson = bloodExplorerPlugin.thingValue(ExplorerKind, "discovered-json", { version: 1, schema: str(), empty: "" });
const VerdictsJson = bloodExplorerPlugin.thingValue(ExplorerKind, "verdicts-json", { version: 1, schema: str(), empty: "{}" });
const ResultJson = bloodExplorerPlugin.thingValue(ExplorerKind, "result-json", { version: 1, schema: str(), empty: "" });
const Status = bloodExplorerPlugin.thingValue(ExplorerKind, "status", { version: 1, schema: str(), empty: "idle" });
const ErrorMessage = bloodExplorerPlugin.thingValue(ExplorerKind, "error-message", { version: 1, schema: str(), empty: "" });
const SourcesJson = bloodExplorerPlugin.thingValue(ExplorerKind, "sources-json", { version: 1, schema: str(), empty: "" });
const ProposalsJson = bloodExplorerPlugin.thingValue(ExplorerKind, "proposals-json", { version: 1, schema: str(), empty: "[]" });
const PinsJson = bloodExplorerPlugin.thingValue(ExplorerKind, "pins-json", { version: 1, schema: str(), empty: "[]" });
const CompareJson = bloodExplorerPlugin.thingValue(ExplorerKind, "compare-json", { version: 1, schema: str(), empty: "" });

type VerdictSummary = {
	verdict: string;
	totalStates: number;
	totalEdges: number;
	durationMs: number;
	detail: string;
	failureId: string;
	traceLen: number;
};

function messageOf(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** Who made a change, for the proposal, pin, and compare records. */
function authorOf(principal: unknown): string {
	const p = principal as { kind?: string; name?: string } | undefined;
	if (p?.kind === "person") return p.name || "person";
	if (p?.kind === "worker") return "agent";
	if (p?.kind === "server") return "server";
	return "unknown";
}

export default defineFacet((host) => {
	thingServer(host, ExplorerKind, {
		values: [
			PackageDir,
			DiscoveredJson,
			VerdictsJson,
			ResultJson,
			Status,
			ErrorMessage,
			SourcesJson,
			ProposalsJson,
			PinsJson,
			CompareJson,
		],
		implement: ({ thing, self }) => {
			const packageDir = PackageDir.at(self, thing);
			const discoveredJson = DiscoveredJson.at(self, thing);
			const verdictsJson = VerdictsJson.at(self, thing);
			const resultJson = ResultJson.at(self, thing);
			const status = Status.at(self, thing);
			const errorMessage = ErrorMessage.at(self, thing);
			const sourcesJson = SourcesJson.at(self, thing);
			const proposalsJson = ProposalsJson.at(self, thing);
			const pinsJson = PinsJson.at(self, thing);
			const compareJson = CompareJson.at(self, thing);

			const dirOr = (dir: string): string => {
				const d = dir.trim() || packageDir.value.value;
				if (!d) throw new Error("No package directory: scan a package first or pass dir");
				return d;
			};

			/** Runs a workbench change; failures land in errorMessage without touching the explorer status. */
			const attempt = async (ctx: Parameters<typeof errorMessage.update>[1], fn: () => Promise<void>) => {
				await errorMessage.update(() => "", ctx);
				try {
					await fn();
				} catch (err: unknown) {
					await errorMessage.update(() => messageOf(err), ctx);
				}
				return null;
			};

			return {
				packageDir: () => packageDir.value,
				discoveredJson: () => discoveredJson.value,
				verdictsJson: () => verdictsJson.value,
				resultJson: () => resultJson.value,
				status: () => status.value,
				errorMessage: () => errorMessage.value,
				sourcesJson: () => sourcesJson.value,
				proposalsJson: () => proposalsJson.value,
				pinsJson: () => pinsJson.value,
				compareJson: () => compareJson.value,

				scanPackage: async (input, ctx) => {
					await status.update(() => "running", ctx);
					await errorMessage.update(() => "", ctx);
					try {
						const scan = await scanBloodPackage(input.dir);
						await packageDir.update(() => scan.packageDir, ctx);
						await discoveredJson.update(() => JSON.stringify(scan), ctx);
						await verdictsJson.update(() => "{}", ctx);
						await resultJson.update(() => "", ctx);
						await status.update(() => "ready", ctx);
					} catch (err: unknown) {
						await errorMessage.update(() => messageOf(err), ctx);
						await status.update(() => "error", ctx);
					}
					return null;
				},

				runScenario: async (input, ctx) => {
					await status.update(() => "running", ctx);
					await errorMessage.update(() => "", ctx);
					try {
						const res = await runBloodScenario({
							packageDir: input.dir,
							scenarioId: input.scenarioId,
							maxStates: input.maxStates,
							maxDepth: input.maxDepth,
							maxRenderNodes: input.maxRenderNodes ?? 64,
						});
						await packageDir.update(() => input.dir, ctx);
						await resultJson.update(() => JSON.stringify(res), ctx);
						await verdictsJson.update((prevStr) => {
							let prev: Record<string, VerdictSummary> = {};
							try {
								prev = JSON.parse(prevStr || "{}") as Record<string, VerdictSummary>;
							} catch {
								prev = {};
							}
							prev[res.scenarioId] = {
								verdict: res.verdict,
								totalStates: res.stats.totalStates,
								totalEdges: res.stats.totalEdges,
								durationMs: res.stats.durationMs,
								detail: res.detail,
								failureId: res.failureId,
								traceLen: res.trace.length,
							};
							return JSON.stringify(prev);
						}, ctx);
						await status.update(() => "ready", ctx);
					} catch (err: unknown) {
						await errorMessage.update(() => messageOf(err), ctx);
						await status.update(() => "error", ctx);
					}
					return null;
				},

				runAllVerdicts: async (input, ctx) => {
					await status.update(() => "running", ctx);
					await errorMessage.update(() => "", ctx);
					try {
						const scan = await scanBloodPackage(input.dir);
						await packageDir.update(() => scan.packageDir, ctx);
						await discoveredJson.update(() => JSON.stringify(scan), ctx);
						const verdicts: Record<string, VerdictSummary> = {};
						let lastResultJson = "";
						for (const sc of scan.scenarios) {
							try {
								const res = await runBloodScenario({
									packageDir: scan.packageDir,
									scenarioId: sc.id,
									maxRenderNodes: 64,
								});
								verdicts[sc.id] = {
									verdict: res.verdict,
									totalStates: res.stats.totalStates,
									totalEdges: res.stats.totalEdges,
									durationMs: res.stats.durationMs,
									detail: res.detail,
									failureId: res.failureId,
									traceLen: res.trace.length,
								};
								if (res.verdict === "VIOLATED" || !lastResultJson) {
									lastResultJson = JSON.stringify(res);
								}
							} catch (err: unknown) {
								verdicts[sc.id] = {
									verdict: "UNKNOWN",
									totalStates: 0,
									totalEdges: 0,
									durationMs: 0,
									detail: messageOf(err),
									failureId: "",
									traceLen: 0,
								};
							}
							await verdictsJson.update(() => JSON.stringify(verdicts), ctx);
						}
						await resultJson.update(() => lastResultJson, ctx);
						await status.update(() => "ready", ctx);
					} catch (err: unknown) {
						await errorMessage.update(() => messageOf(err), ctx);
						await status.update(() => "error", ctx);
					}
					return null;
				},

				listSources: (input, ctx) =>
					attempt(ctx, async () => {
						const listed = listSources(dirOr(input.dir));
						await sourcesJson.update(() => JSON.stringify(listed), ctx);
					}),

				proposeEdit: (input, ctx) =>
					attempt(ctx, async () => {
						const existing = parseJson<Proposal[]>(proposalsJson.value.value, []);
						const p = makeProposal({ ...input, dir: dirOr(input.dir) }, authorOf(ctx.principal), existing);
						await proposalsJson.update(() => JSON.stringify([...existing, p]), ctx);
					}),

				applyProposal: (input, ctx) =>
					attempt(ctx, async () => {
						const existing = parseJson<Proposal[]>(proposalsJson.value.value, []);
						const p = existing.find((x) => x.id === input.id);
						if (!p) throw new Error(`No proposal ${input.id}`);
						const { proposal, written } = applyProposal(p, authorOf(ctx.principal));
						await proposalsJson.update(() => JSON.stringify(existing.map((x) => (x.id === p.id ? proposal : x))), ctx);
						if (!written) {
							throw new Error(`Proposal ${p.id} is stale and was not applied: ${proposal.note}`);
						}
						// The sources on screen are out of date once a file changed.
						const listed = listSources(p.dir);
						await sourcesJson.update(() => JSON.stringify(listed), ctx);
					}),

				rejectProposal: (input, ctx) =>
					attempt(ctx, async () => {
						const existing = parseJson<Proposal[]>(proposalsJson.value.value, []);
						const p = existing.find((x) => x.id === input.id);
						if (!p) throw new Error(`No proposal ${input.id}`);
						const next = rejectProposal(p, authorOf(ctx.principal));
						await proposalsJson.update(() => JSON.stringify(existing.map((x) => (x.id === p.id ? next : x))), ctx);
					}),

				pinStep: (input, ctx) =>
					attempt(ctx, async () => {
						const dir = dirOr(input.dir);
						let result: ExploreRunResult | null = null;
						const current = parseJson<ExploreRunResult | null>(resultJson.value.value, null);
						if (current && current.scenarioId === input.scenarioId) {
							result = current;
						} else {
							const cmp = parseJson<CompareRecord | null>(compareJson.value.value, null);
							for (const side of [cmp?.left, cmp?.right]) {
								if (side?.result && side.result.scenarioId === input.scenarioId && side.dir === dir) {
									result = side.result;
								}
							}
						}
						if (!result) {
							result = await runBloodScenario({ packageDir: dir, scenarioId: input.scenarioId, maxRenderNodes: 64 });
						}
						const existing = parseJson<Pin[]>(pinsJson.value.value, []);
						const pin = makePin(result, dir, input.step, input.note, authorOf(ctx.principal), existing);
						await pinsJson.update(() => JSON.stringify([...existing, pin]), ctx);
					}),

				unpinStep: (input, ctx) =>
					attempt(ctx, async () => {
						const existing = parseJson<Pin[]>(pinsJson.value.value, []);
						if (!existing.some((x) => x.id === input.id)) throw new Error(`No pin ${input.id}`);
						await pinsJson.update(() => JSON.stringify(existing.filter((x) => x.id !== input.id)), ctx);
					}),

				compareMachines: async (input, ctx) => {
					await status.update(() => "running", ctx);
					await errorMessage.update(() => "", ctx);
					const side = async (dirInput: string, scenarioId: string): Promise<CompareSide> => {
						let dir = dirInput;
						try {
							dir = dirOr(dirInput);
							const result = await runBloodScenario({ packageDir: dir, scenarioId, maxRenderNodes: 64 });
							return { dir, scenarioId, result, error: "" };
						} catch (err: unknown) {
							return { dir, scenarioId, result: null, error: messageOf(err) };
						}
					};
					try {
						const left = await side(input.leftDir, input.leftScenario);
						const right = await side(input.rightDir, input.rightScenario);
						const record: CompareRecord = {
							left,
							right,
							diff: left.result && right.result ? diffResults(left.result, right.result) : null,
							createdAt: new Date().toISOString(),
							author: authorOf(ctx.principal),
						};
						await compareJson.update(() => JSON.stringify(record), ctx);
						if (left.error || right.error) {
							await errorMessage.update(
								() => [left.error && `Left: ${left.error}`, right.error && `Right: ${right.error}`].filter(Boolean).join("; "),
								ctx,
							);
						}
						await status.update(() => "ready", ctx);
					} catch (err: unknown) {
						await errorMessage.update(() => messageOf(err), ctx);
						await status.update(() => "error", ctx);
					}
					return null;
				},

				clearCompare: (_input, ctx) => attempt(ctx, async () => { await compareJson.update(() => "", ctx); }),
			};
		},
	});
});
