import { agentTool, defineFacet, int, obj, opt, str, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	getThingWith,
	MAKER_NOTE,
	makeAsAgents,
	thingTools,
	WORKSPACE_FROM,
} from "@earendil-works/pi-roam/v1/worker/harness";
import type { ExploreRunResult, PackageScanResult } from "blood-explorer/core";
import { ExplorerId, ExplorerKind } from "./contract.ts";
import {
	parseJson,
	summarizeResult,
	type CompareRecord,
	type Pin,
	type Proposal,
	type SourceFile,
} from "./workbench.ts";

const EXPLORER_FROM = `\`explorer\` from ${agentTool("pi.things.workspace", "things")} (kind beardthelion__blood_explorer__explorer) or a make's answer`;

type Explorer = Awaited<ReturnType<typeof getThingWith<typeof ExplorerKind, "write">>>;
type Reader = Awaited<ReturnType<typeof getThingWith<typeof ExplorerKind, "read">>>;

async function failure(ex: { errorMessage: unknown }): Promise<string> {
	const v = ex.errorMessage as { value?: unknown } | string;
	if (typeof v === "string") return v;
	return typeof v?.value === "string" ? v.value : "";
}

function readJson<T>(member: unknown, fallback: T): T {
	if (typeof member === "string") return parseJson(member, fallback);
	const v = (member as { value?: unknown } | undefined)?.value;
	return typeof v === "string" ? parseJson(v, fallback) : fallback;
}

export default defineFacet((_host, self) => {
	thingTools(self, ExplorerKind, {
		description: "Blood Explorer: Blood pkg/verify models, spec edit proposals, counterexample pins, and side-by-side comparison.",
		instructions:
			"Use an explorer thing as a shared design workbench. Editors can read the package's .blood sources, propose an edit " +
			"(oldText must occur exactly once; nothing is written until the proposal is applied), apply or reject proposals, " +
			"re-run pkg/verify for one scenario or all, pin one counterexample step so it stays on the explorer for the room, " +
			"and compare two scenarios side by side. Running, reading sources, and changing proposals need the Editor role on the explorer.",
		tools: ({ here }) => [
			defineTool({
				name: "make",
				description: `Makes a Blood Explorer in your session, or in a place (${WORKSPACE_FROM}). Answers { explorer }. ${MAKER_NOTE}`,
				parameters: obj({ workspace: opt(WorkspaceId), name: str({ min: 1, max: 200 }) }),
				structuredOutputSchema: obj({ explorer: ExplorerId }),
				execute: async ({ workspace, name }, _api, context) =>
					answered({
						explorer: await chord((ctx) => makeAsAgents(here, workspace, ExplorerKind, { name, input: {} }, ctx), context),
					}),
			}),
			defineTool({
				name: "sources",
				description: `Reads the top-level .blood files of the explorer's package (${EXPLORER_FROM}). Needs Editor. Answers { dir, files: [{ file, text, sha256 }] }.`,
				parameters: obj({ explorer: ExplorerId, dir: opt(str()) }),
				structuredOutputSchema: obj({ dir: str(), files: str() }),
				replay: "safe",
				execute: async ({ explorer, dir }, _api, context) =>
					answered(
						await chord(async (ctx) => {
							const ex = (await getThingWith(ExplorerKind, explorer, "write", ctx)) as Explorer;
							await ex.listSources({ dir: dir ?? "" }, ctx);
							const err = await failure(ex);
							if (err) throw new Error(err);
							const listed = readJson<{ dir: string; files: SourceFile[] }>(ex.sourcesJson, { dir: "", files: [] });
							return { dir: listed.dir, files: JSON.stringify(listed.files) };
						}, context),
					),
			}),
			defineTool({
				name: "propose-edit",
				description: `Proposes replacing oldText with newText in one .blood file of the explorer's package (${EXPLORER_FROM}). oldText must occur exactly once. The file is not changed until apply_proposal. Needs Editor. Answers { proposals }.`,
				parameters: obj({
					explorer: ExplorerId,
					file: str(),
					oldText: str(),
					newText: str(),
					summary: opt(str()),
					dir: opt(str()),
				}),
				structuredOutputSchema: obj({ proposals: str() }),
				execute: async ({ explorer, file, oldText, newText, summary, dir }, _api, context) =>
					answered(
						await chord(async (ctx) => {
							const ex = (await getThingWith(ExplorerKind, explorer, "write", ctx)) as Explorer;
							const before = readJson<Proposal[]>(ex.proposalsJson, []).length;
							await ex.proposeEdit(
								{ dir: dir ?? "", file, oldText, newText, summary: summary ?? "" },
								ctx,
							);
							const err = await failure(ex);
							const proposals = readJson<Proposal[]>(ex.proposalsJson, []);
							if (err || proposals.length === before) throw new Error(err || "Proposal was not stored");
							return { proposals: JSON.stringify(proposals.map(briefProposal)) };
						}, context),
					),
			}),
			defineTool({
				name: "proposals",
				description: `Lists spec edit proposals on an explorer (${EXPLORER_FROM}), with status pending, applied, rejected, or stale. Answers { proposals }.`,
				parameters: obj({ explorer: ExplorerId }),
				structuredOutputSchema: obj({ proposals: str() }),
				replay: "safe",
				execute: async ({ explorer }, _api, context) =>
					answered(
						await chord(async (ctx) => {
							const ex = (await getThingWith(ExplorerKind, explorer, "read", ctx)) as Reader;
							return { proposals: JSON.stringify(readJson<Proposal[]>(ex.proposalsJson, []).map(briefProposal)) };
						}, context),
					),
			}),
			defineTool({
				name: "apply-proposal",
				description: `Applies a pending proposal to its .blood file (${EXPLORER_FROM}). If the file changed so oldText no longer occurs exactly once, nothing is written and the proposal becomes stale. Needs Editor. Answers { proposals }.`,
				parameters: obj({ explorer: ExplorerId, proposal: str() }),
				structuredOutputSchema: obj({ proposals: str() }),
				execute: async ({ explorer, proposal }, _api, context) =>
					answered(
						await chord(async (ctx) => {
							const ex = (await getThingWith(ExplorerKind, explorer, "write", ctx)) as Explorer;
							await ex.applyProposal({ id: proposal }, ctx);
							const err = await failure(ex);
							if (err) throw new Error(err);
							return { proposals: JSON.stringify(readJson<Proposal[]>(ex.proposalsJson, []).map(briefProposal)) };
						}, context),
					),
			}),
			defineTool({
				name: "reject-proposal",
				description: `Rejects a pending proposal without changing any file (${EXPLORER_FROM}). Needs Editor. Answers { proposals }.`,
				parameters: obj({ explorer: ExplorerId, proposal: str() }),
				structuredOutputSchema: obj({ proposals: str() }),
				execute: async ({ explorer, proposal }, _api, context) =>
					answered(
						await chord(async (ctx) => {
							const ex = (await getThingWith(ExplorerKind, explorer, "write", ctx)) as Explorer;
							await ex.rejectProposal({ id: proposal }, ctx);
							const err = await failure(ex);
							if (err) throw new Error(err);
							return { proposals: JSON.stringify(readJson<Proposal[]>(ex.proposalsJson, []).map(briefProposal)) };
						}, context),
					),
			}),
			defineTool({
				name: "verify",
				description: `Re-runs Blood pkg/verify on an explorer (${EXPLORER_FROM}): one scenario when scenario is given, otherwise every discovered scenario. Needs Editor, because exploring compiles and runs the package's Blood code. Answers { verdicts, result }.`,
				parameters: obj({ explorer: ExplorerId, scenario: opt(str()), dir: opt(str()) }),
				structuredOutputSchema: obj({ verdicts: str(), result: str() }),
				execute: async ({ explorer, scenario, dir }, _api, context) =>
					answered(
						await chord(async (ctx) => {
							const ex = (await getThingWith(ExplorerKind, explorer, "write", ctx)) as Explorer;
							let d = dir ?? "";
							if (!d) {
								const scan = readJson<PackageScanResult | null>(ex.discoveredJson, null);
								d = scan?.packageDir ?? readJson<string>(ex.packageDir, "");
							}
							if (scenario) await ex.runScenario({ dir: d, scenarioId: scenario, maxRenderNodes: 64 }, ctx);
							else await ex.runAllVerdicts({ dir: d }, ctx);
							const err = await failure(ex);
							if (err) throw new Error(err);
							return {
								verdicts: JSON.stringify(readJson<Record<string, unknown>>(ex.verdictsJson, {})),
								result: JSON.stringify(summarizeResult(readJson<ExploreRunResult | null>(ex.resultJson, null))),
							};
						}, context),
					),
			}),
			defineTool({
				name: "pin-step",
				description: `Pins one counterexample step of a scenario on the explorer (${EXPLORER_FROM}), so the room sees that step, its action, state fields, and field changes, with an optional note. Steps are numbered from 0. Needs Editor. Answers { pins }.`,
				parameters: obj({ explorer: ExplorerId, scenario: str(), step: int(), note: opt(str()), dir: opt(str()) }),
				structuredOutputSchema: obj({ pins: str() }),
				execute: async ({ explorer, scenario, step, note, dir }, _api, context) =>
					answered(
						await chord(async (ctx) => {
							const ex = (await getThingWith(ExplorerKind, explorer, "write", ctx)) as Explorer;
							const before = readJson<Pin[]>(ex.pinsJson, []).length;
							await ex.pinStep({ dir: dir ?? "", scenarioId: scenario, step, note: note ?? "" }, ctx);
							const pins = readJson<Pin[]>(ex.pinsJson, []);
							const err = await failure(ex);
							if (err || pins.length === before) throw new Error(err || "Pin was not stored");
							return { pins: JSON.stringify(pins) };
						}, context),
					),
			}),
			defineTool({
				name: "pins",
				description: `Lists the counterexample steps pinned on an explorer (${EXPLORER_FROM}). Answers { pins }.`,
				parameters: obj({ explorer: ExplorerId }),
				structuredOutputSchema: obj({ pins: str() }),
				replay: "safe",
				execute: async ({ explorer }, _api, context) =>
					answered(
						await chord(async (ctx) => {
							const ex = (await getThingWith(ExplorerKind, explorer, "read", ctx)) as Reader;
							return { pins: JSON.stringify(readJson<Pin[]>(ex.pinsJson, [])) };
						}, context),
					),
			}),
			defineTool({
				name: "unpin-step",
				description: `Removes a pinned counterexample step by pin id (${EXPLORER_FROM}). Needs Editor. Answers { pins }.`,
				parameters: obj({ explorer: ExplorerId, pin: str() }),
				structuredOutputSchema: obj({ pins: str() }),
				execute: async ({ explorer, pin }, _api, context) =>
					answered(
						await chord(async (ctx) => {
							const ex = (await getThingWith(ExplorerKind, explorer, "write", ctx)) as Explorer;
							await ex.unpinStep({ id: pin }, ctx);
							const err = await failure(ex);
							if (err) throw new Error(err);
							return { pins: JSON.stringify(readJson<Pin[]>(ex.pinsJson, [])) };
						}, context),
					),
			}),
			defineTool({
				name: "compare",
				description: `Runs pkg/verify on two scenarios and puts them side by side on the explorer's shared view (${EXPLORER_FROM}). Each side names a scenario and optionally a package dir (default: the explorer's package). Needs Editor. Answers { left, right, diff }.`,
				parameters: obj({
					explorer: ExplorerId,
					leftScenario: str(),
					rightScenario: str(),
					leftDir: opt(str()),
					rightDir: opt(str()),
				}),
				structuredOutputSchema: obj({ left: str(), right: str(), diff: str() }),
				execute: async ({ explorer, leftScenario, rightScenario, leftDir, rightDir }, _api, context) =>
					answered(
						await chord(async (ctx) => {
							const ex = (await getThingWith(ExplorerKind, explorer, "write", ctx)) as Explorer;
							await ex.compareMachines(
								{
									leftDir: leftDir ?? "",
									leftScenario,
									rightDir: rightDir ?? "",
									rightScenario,
								},
								ctx,
							);
							const cmp = readJson<CompareRecord | null>(ex.compareJson, null);
							if (!cmp) throw new Error((await failure(ex)) || "Comparison was not stored");
							return {
								left: JSON.stringify({ ...summarizeResult(cmp.left.result), error: cmp.left.error }),
								right: JSON.stringify({ ...summarizeResult(cmp.right.result), error: cmp.right.error }),
								diff: JSON.stringify(cmp.diff),
							};
						}, context),
					),
			}),
		],
	});
});

function briefProposal(p: Proposal) {
	return {
		id: p.id,
		file: p.file,
		summary: p.summary,
		status: p.status,
		author: p.author,
		note: p.note,
	};
}
