import { editor, int, method, obj, opt, str, viewer } from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { bloodExplorerPlugin } from "./plugin.ts";

export const ExplorerView = bloodExplorerPlugin.view("explorer");

export const ExplorerKind = bloodExplorerPlugin.thing("explorer", {
	version: 1,
	make: { atLeast: editor },
	state: {
		packageDir: str(),
		discoveredJson: str(),
		verdictsJson: str(),
		resultJson: str(),
		status: str(),
		errorMessage: str(),
	},
	methods: {
		scanPackage: method(obj({ dir: str() })),
		runScenario: method(
			obj({
				dir: str(),
				scenarioId: str(),
				maxStates: opt(int()),
				maxDepth: opt(int()),
				maxRenderNodes: opt(int()),
			}),
		),
		runAllVerdicts: method(obj({ dir: str() })),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["packageDir", "discoveredJson", "verdictsJson", "resultJson", "status", "errorMessage"],
			atLeast: viewer,
		},
		write: {
			label: messages.message("tickWrite"),
			gives: ["read", "scanPackage", "runScenario", "runAllVerdicts"],
			atLeast: editor,
		},
	},
});
