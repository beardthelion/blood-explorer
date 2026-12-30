import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { LanIcon, type ThingViewProps, thingPage, useAction } from "@earendil-works/pi-roam/v1/web";
import { useMemo } from "react";
import type { ExploreRunResult, PackageScanResult, ScenarioSummary } from "blood-explorer/core";
import { ExplorerViewComponent } from "blood-explorer/viewer/ExplorerView";
import { ExplorerKind, ExplorerView } from "./contract.ts";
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
				read: ["packageDir", "discoveredJson", "verdictsJson", "resultJson", "status", "errorMessage"],
				keepMounted: true,
			},
		],
	});
	self.contribute(Translations, messages.translations);
});

function ExplorerScreen({
	held,
}: ThingViewProps<
	typeof ExplorerKind,
	["packageDir", "discoveredJson", "verdictsJson", "resultJson", "status", "errorMessage"]
>) {
	const { packageDir, discoveredJson, verdictsJson, resultJson, status, errorMessage } = held.data;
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

	return (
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
	);
}
