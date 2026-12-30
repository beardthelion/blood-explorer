import { defineFacet, str } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { runBloodScenario, scanBloodPackage } from "blood-explorer/core";
import { ExplorerKind } from "./contract.ts";
import { bloodExplorerPlugin } from "./plugin.ts";

const PackageDir = bloodExplorerPlugin.thingValue(ExplorerKind, "package-dir", { version: 1, schema: str(), empty: "" });
const DiscoveredJson = bloodExplorerPlugin.thingValue(ExplorerKind, "discovered-json", { version: 1, schema: str(), empty: "" });
const VerdictsJson = bloodExplorerPlugin.thingValue(ExplorerKind, "verdicts-json", { version: 1, schema: str(), empty: "{}" });
const ResultJson = bloodExplorerPlugin.thingValue(ExplorerKind, "result-json", { version: 1, schema: str(), empty: "" });
const Status = bloodExplorerPlugin.thingValue(ExplorerKind, "status", { version: 1, schema: str(), empty: "idle" });
const ErrorMessage = bloodExplorerPlugin.thingValue(ExplorerKind, "error-message", { version: 1, schema: str(), empty: "" });

type VerdictSummary = {
	verdict: string;
	totalStates: number;
	totalEdges: number;
	durationMs: number;
	detail: string;
	failureId: string;
	traceLen: number;
};

export default defineFacet((host) => {
	thingServer(host, ExplorerKind, {
		values: [PackageDir, DiscoveredJson, VerdictsJson, ResultJson, Status, ErrorMessage],
		implement: ({ thing, self }) => {
			const packageDir = PackageDir.at(self, thing);
			const discoveredJson = DiscoveredJson.at(self, thing);
			const verdictsJson = VerdictsJson.at(self, thing);
			const resultJson = ResultJson.at(self, thing);
			const status = Status.at(self, thing);
			const errorMessage = ErrorMessage.at(self, thing);

			return {
				packageDir: () => packageDir.value,
				discoveredJson: () => discoveredJson.value,
				verdictsJson: () => verdictsJson.value,
				resultJson: () => resultJson.value,
				status: () => status.value,
				errorMessage: () => errorMessage.value,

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
						await errorMessage.update(() => (err instanceof Error ? err.message : String(err)), ctx);
						await status.update(() => "error", ctx);
					}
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
						await errorMessage.update(() => (err instanceof Error ? err.message : String(err)), ctx);
						await status.update(() => "error", ctx);
					}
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
									detail: err instanceof Error ? err.message : String(err),
									failureId: "",
									traceLen: 0,
								};
							}
							await verdictsJson.update(() => JSON.stringify(verdicts), ctx);
						}
						await resultJson.update(() => lastResultJson, ctx);
						await status.update(() => "ready", ctx);
					} catch (err: unknown) {
						await errorMessage.update(() => (err instanceof Error ? err.message : String(err)), ctx);
						await status.update(() => "error", ctx);
					}
				},
			};
		},
	});
});
