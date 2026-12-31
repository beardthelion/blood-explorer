import { editor, type IdOf, int, method, nul, obj, opt, str, viewer } from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { bloodExplorerPlugin } from "./plugin.ts";

export const ExplorerView = bloodExplorerPlugin.view("explorer");

const ExplorerKindV1 = bloodExplorerPlugin.thing("explorer", {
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

/**
 * Version 2 adds the design workbench: source listing, spec edit proposals, counterexample pins, and a
 * side-by-side comparison. Every new method sits on the write tick, which needs Editor, like running a model:
 * reading sources and writing proposals touch the host's files, and applying a proposal writes them.
 */
export const ExplorerKind = ExplorerKindV1.evolve((e) =>
	e
		.addState("sourcesJson", str())
		.addState("proposalsJson", str())
		.addState("pinsJson", str())
		.addState("compareJson", str())
		.addMethod("listSources", obj({ dir: str() }), nul())
		.addMethod(
			"proposeEdit",
			obj({ dir: str(), file: str(), oldText: str(), newText: str(), summary: str() }), nul(),
		)
		.addMethod("applyProposal", obj({ id: str() }), nul())
		.addMethod("rejectProposal", obj({ id: str() }), nul())
		.addMethod("pinStep", obj({ dir: str(), scenarioId: str(), step: int(), note: str() }), nul())
		.addMethod("unpinStep", obj({ id: str() }), nul())
		.addMethod(
			"compareMachines",
			obj({ leftDir: str(), leftScenario: str(), rightDir: str(), rightScenario: str() }), nul(),
		)
		.addMethod("clearCompare", obj({}), nul())
		.changeTick("read", {
			gives: [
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
			],
		})
		.changeTick("write", {
			gives: [
				"read",
				"scanPackage",
				"runScenario",
				"runAllVerdicts",
				"listSources",
				"proposeEdit",
				"applyProposal",
				"rejectProposal",
				"pinStep",
				"unpinStep",
				"compareMachines",
				"clearCompare",
			],
		}),
);

/** An explorer's id: a thing of `ExplorerKind`. */
export type ExplorerId = IdOf<typeof ExplorerKind>;

/** An explorer's id's schema (see `ExplorerId`). */
export const ExplorerId = str<ExplorerId>();
