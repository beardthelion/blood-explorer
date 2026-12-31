import { bloodExplorerPlugin } from "./plugin.ts";

export const messages = bloodExplorerPlugin.messages({
	en: {
		kindTitle: "Blood Explorer",
		view: "Explorer",
		tickRead: "Read",
		tickWrite: "Run",
		cardPinned: "Pinned a counterexample step",
		cardPinnedStep: (scenario: string, step: number) => `Pinned ${scenario} step ${step}`,
	},
});
