import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { LanIcon, type ThingViewProps, thingPage, useAction } from "@earendil-works/pi-roam/v1/web";
import { useMemo } from "react";
import { agentTool } from "@earendil-works/pi-roam/v1";
import { toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import type { ExploreRunResult, PackageScanResult, ScenarioSummary } from "blood-explorer/core";
import { ExplorerViewComponent } from "blood-explorer/viewer/ExplorerView";
import { ExplorerKind, ExplorerView } from "./contract.ts";
import { WorkbenchPanel } from "./workbench-view.tsx";
import { parseJson, type CompareRecord, type Pin, type Proposal, type SourceFile } from "./workbench-types.ts";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
	thingPage(self, ExplorerKind, {
		title: messages.message("kindTitle"),
		icon: LanIcon,
		views: [
			{
				id: ExplorerView,
				title: messages.message("view"),
				area: "main",
				component: ExplorerScreen,
				read: ["packageDir", "discoveredJson", "verdictsJson", "resultJson", "status", "errorMessage", "sourcesJson", "proposalsJson", "pinsJson", "compareJson"],
				keepMounted: true,
			},
		],
	});
	self.contribute(Translations, messages.translations);
	// A pin shows in the session transcript as its own row, so the step an agent pinned stays in the thread.
	toolCard(self, agentTool(ExplorerKind.name, "pin-step"), {
		standalone: true,
		describe: (call) => {
			const a = call.args.kind === "object" ? call.args.value : {};
			const scenario = typeof a.scenario === "string" ? a.scenario : "";
			const step = typeof a.step === "number" ? a.step : undefined;
			return scenario && step !== undefined
				? { kind: "tool", verb: messages.message("cardPinnedStep", scenario, step) }
				: { kind: "tool", verb: messages.message("cardPinned") };
		},
		description: (call) => {
			const a = call.args.kind === "object" ? call.args.value : {};
			return typeof a.note === "string" && a.note ? a.note : undefined;
		},
	});
});

function ExplorerScreen({
	held,
}: ThingViewProps<
	typeof ExplorerKind,
	[
			"packageDir",
			"discoveredJson",
			"verdictsJson",
			"resultJson",
			"status",
			"errorMessage",
			"sourcesJson",
			"proposalsJson",
			"pinsJson",
			"compareJson",
		]
>) {
	const { packageDir, discoveredJson, verdictsJson, resultJson, status, errorMessage, sourcesJson, proposalsJson, pinsJson, compareJson } = held.data;
	const write = held.can.write;
	const action = useAction(held);

	const discovered = useMemo<PackageScanResult | null>(() => {
		if (!discoveredJson) return null;
		try {
			return JSON.parse(discoveredJson) as PackageScanResult;
		} catch {
			return null;
		}
	}, [discoveredJson]);

	const verdicts = useMemo<Record<string, Omit<ScenarioSummary, "id" | "label" | "specType">>>(() => {
		if (!verdictsJson) return {};
		try {
			return JSON.parse(verdictsJson) as Record<string, Omit<ScenarioSummary, "id" | "label" | "specType">>;
		} catch {
			return {};
		}
	}, [verdictsJson]);

	const result = useMemo<ExploreRunResult | null>(() => {
		if (!resultJson) return null;
		try {
			return JSON.parse(resultJson) as ExploreRunResult;
		} catch {
			return null;
		}
	}, [resultJson]);

	const sources = useMemo(() => parseJson<{ dir: string; files: SourceFile[] } | null>(sourcesJson || "", null), [sourcesJson]);
	const proposals = useMemo(() => parseJson<Proposal[]>(proposalsJson || "", []), [proposalsJson]);
	const pins = useMemo(() => parseJson<Pin[]>(pinsJson || "", []), [pinsJson]);
	const compare = useMemo(() => parseJson<CompareRecord | null>(compareJson || "", null), [compareJson]);

	return (
		<div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "auto" }}>
		<div style={{ flex: "1 0 60%", minHeight: 420 }}>
		<ExplorerViewComponent
			packageDir={packageDir || ""}
			packageName={discovered?.packageName ?? result?.packageName ?? ""}
			bloodVersion={discovered?.bloodVersion ?? result?.bloodVersion ?? ""}
			scenarios={discovered?.scenarios ?? []}
			verdicts={verdicts}
			result={result}
			status={status}
			errorMessage={errorMessage}
			canWrite={Boolean(write)}
			onScan={(dir) => {
				if (write) action.run((ctx) => write.scanPackage({ dir }, ctx));
			}}
			onRunAll={(dir) => {
				if (write) action.run((ctx) => write.runAllVerdicts({ dir }, ctx));
			}}
			onRunScenario={(dir, scenarioId) => {
				if (write) action.run((ctx) => write.runScenario({ dir, scenarioId, maxRenderNodes: 64 }, ctx));
			}}
		/>
		</div>
		<WorkbenchPanel
			packageDir={packageDir || ""}
			scenarios={(discovered?.scenarios ?? []).map((sc) => sc.id)}
			currentScenario={result?.scenarioId ?? ""}
			sources={sources}
			proposals={proposals}
			pins={pins}
			compare={compare}
			canWrite={Boolean(write)}
			actions={{
				listSources: (dir) => {
					if (write) action.run((ctx) => write.listSources({ dir }, ctx));
				},
				proposeEdit: (p) => {
					if (write) action.run((ctx) => write.proposeEdit(p, ctx));
				},
				applyProposal: (id) => {
					if (write) action.run((ctx) => write.applyProposal({ id }, ctx));
				},
				rejectProposal: (id) => {
					if (write) action.run((ctx) => write.rejectProposal({ id }, ctx));
				},
				pinStep: (p) => {
					if (write) action.run((ctx) => write.pinStep(p, ctx));
				},
				unpinStep: (id) => {
					if (write) action.run((ctx) => write.unpinStep({ id }, ctx));
				},
				compare: (p) => {
					if (write) action.run((ctx) => write.compareMachines(p, ctx));
				},
				clearCompare: () => {
					if (write) action.run((ctx) => write.clearCompare({}, ctx));
				},
			}}
		/>
		</div>
	);
}