import { useMemo, useState } from "react";
import type { ExploreRunResult, GraphNode } from "blood-explorer/core";
import type { CompareRecord, CompareSide, Pin, Proposal, SourceFile } from "./workbench-types.ts";

const NODE_W = 170;
const NODE_H = 34;
const COL_GAP = 220;
const ROW_GAP = 52;

const VERDICT_COLOR: Record<string, string> = {
	PROVED: "#3dffb0",
	VIOLATED: "#ff5d86",
	BOUNDED: "#ffb020",
	UNKNOWN: "#8aa4b8",
};

const panel: React.CSSProperties = {
	border: "1px solid rgba(53, 220, 255, 0.28)",
	background: "rgba(3, 12, 20, 0.86)",
	padding: 12,
	color: "#cfe8f5",
	fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
	fontSize: 12,
};

const button: React.CSSProperties = {
	border: "1px solid rgba(53, 220, 255, 0.55)",
	background: "#031218",
	color: "#35dcff",
	padding: "3px 8px",
	cursor: "pointer",
	fontFamily: "inherit",
	fontSize: 12,
};

const input: React.CSSProperties = {
	border: "1px solid #24384c",
	background: "#020a10",
	color: "#cfe8f5",
	padding: "3px 6px",
	fontFamily: "inherit",
	fontSize: 12,
	width: "100%",
	boxSizing: "border-box",
};

function layout(nodes: GraphNode[]): Map<number, { x: number; y: number }> {
	const byDepth = new Map<number, GraphNode[]>();
	for (const n of nodes) {
		const list = byDepth.get(n.depth) ?? [];
		list.push(n);
		byDepth.set(n.depth, list);
	}
	const pos = new Map<number, { x: number; y: number }>();
	for (const d of [...byDepth.keys()].sort((a, b) => a - b)) {
		const col = byDepth.get(d)!;
		col.sort((a, b) => (a.onTrace !== b.onTrace ? (a.onTrace ? -1 : 1) : a.id - b.id));
		col.forEach((n, idx) => pos.set(n.id, { x: 20 + d * COL_GAP, y: 20 + idx * ROW_GAP }));
	}
	return pos;
}

function Graph({ result, pinned }: { result: ExploreRunResult; pinned: Set<number> }) {
	const pos = useMemo(() => layout(result.nodes), [result]);
	let w = 200;
	let h = 120;
	for (const p of pos.values()) {
		w = Math.max(w, p.x + NODE_W + 20);
		h = Math.max(h, p.y + NODE_H + 20);
	}
	return (
		<div style={{ overflow: "auto", maxHeight: 420, border: "1px solid #14283a" }}>
			<svg width={w} height={h} data-blood-compare-graph={result.scenarioId}>
				{result.edges.map((e, i) => {
					const a = pos.get(e.from);
					const b = pos.get(e.to);
					if (!a || !b) return null;
					return (
						<line
							key={i}
							x1={a.x + NODE_W}
							y1={a.y + NODE_H / 2}
							x2={b.x}
							y2={b.y + NODE_H / 2}
							stroke={e.onTrace ? "#ff5d86" : "#2b4a63"}
							strokeWidth={e.onTrace ? 2 : 1}
						/>
					);
				})}
				{result.nodes.map((n) => {
					const p = pos.get(n.id);
					if (!p) return null;
					const stroke = pinned.has(n.id) ? "#ffe066" : n.isViolation ? "#ff5d86" : n.onTrace ? "#ff9fbd" : "#35dcff";
					return (
						<g key={n.id} transform={`translate(${p.x},${p.y})`}>
							<rect width={NODE_W} height={NODE_H} fill="#04141d" stroke={stroke} strokeWidth={pinned.has(n.id) ? 2.4 : 1.1} />
							<text x={6} y={21} fill="#cfe8f5" fontSize={11}>
								{n.label.length > 24 ? n.label.slice(0, 23) + "..." : n.label}
							</text>
						</g>
					);
				})}
			</svg>
		</div>
	);
}

function Side({ title, side, pins }: { title: string; side: CompareSide; pins: Pin[] }) {
	const r = side.result;
	const pinned = new Set(pins.filter((p) => r && p.scenarioId === r.scenarioId).map((p) => p.nodeId));
	return (
		<div style={{ flex: "1 1 320px", minWidth: 0 }} data-blood-compare-side={title.toLowerCase()}>
			<div style={{ display: "flex", gap: 8, alignItems: "baseline", marginBottom: 6 }}>
				<strong style={{ color: "#35dcff" }}>{title}</strong>
				<span>{side.scenarioId}</span>
				{r ? (
					<span style={{ color: VERDICT_COLOR[r.verdict] ?? "#8aa4b8" }} data-blood-verdict={r.verdict}>
						{r.verdict}
					</span>
				) : null}
			</div>
			<div style={{ color: "#7eb6d4", marginBottom: 6, overflowWrap: "anywhere" }}>{side.dir}</div>
			{side.error ? <div style={{ color: "#ff5d86" }}>{side.error}</div> : null}
			{r ? (
				<>
					<div style={{ marginBottom: 6 }}>
						{r.stats.totalStates} states, {r.stats.totalEdges} edges, trace {r.trace.length} steps
						{r.failureId ? `, failed: ${r.failureId}` : ""}
					</div>
					<Graph result={r} pinned={pinned} />
				</>
			) : null}
		</div>
	);
}

export interface WorkbenchActions {
	listSources: (dir: string) => void;
	proposeEdit: (p: { dir: string; file: string; oldText: string; newText: string; summary: string }) => void;
	applyProposal: (id: string) => void;
	rejectProposal: (id: string) => void;
	pinStep: (p: { dir: string; scenarioId: string; step: number; note: string }) => void;
	unpinStep: (id: string) => void;
	compare: (p: { leftDir: string; leftScenario: string; rightDir: string; rightScenario: string }) => void;
	clearCompare: () => void;
}

export function WorkbenchPanel(props: {
	packageDir: string;
	scenarios: string[];
	currentScenario: string;
	sources: { dir: string; files: SourceFile[] } | null;
	proposals: Proposal[];
	pins: Pin[];
	compare: CompareRecord | null;
	canWrite: boolean;
	actions: WorkbenchActions;
}) {
	const { canWrite, actions } = props;
	const [file, setFile] = useState("");
	const [oldText, setOldText] = useState("");
	const [newText, setNewText] = useState("");
	const [summary, setSummary] = useState("");
	const [pinScenario, setPinScenario] = useState("");
	const [pinStep, setPinStep] = useState("0");
	const [pinNote, setPinNote] = useState("");
	const [left, setLeft] = useState("");
	const [right, setRight] = useState("");
	const [leftDir, setLeftDir] = useState("");
	const [rightDir, setRightDir] = useState("");
	const files = props.sources?.files ?? [];
	const chosenFile = file || files[0]?.file || "";

	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 12, padding: 12, background: "#020a10" }} data-blood-workbench>
			{props.compare ? (
				<section style={panel} data-blood-compare>
					<div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
						<strong style={{ color: "#35dcff" }}>Side-by-side comparison</strong>
						{canWrite ? (
							<button style={button} onClick={() => actions.clearCompare()}>
								Clear
							</button>
						) : null}
					</div>
					<div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
						<Side title="Left" side={props.compare.left} pins={props.pins} />
						<Side title="Right" side={props.compare.right} pins={props.pins} />
					</div>
					{props.compare.diff ? (
						<div style={{ marginTop: 8 }} data-blood-compare-diff>
							{props.compare.diff.sameVerdict ? "Same verdict." : "Verdicts differ."} States delta{" "}
							{props.compare.diff.statesDelta}, edges delta {props.compare.diff.edgesDelta}, trace delta{" "}
							{props.compare.diff.traceLenDelta}.
							{props.compare.diff.actionsOnlyLeft.length ? ` Only left: ${props.compare.diff.actionsOnlyLeft.join(", ")}.` : ""}
							{props.compare.diff.actionsOnlyRight.length ? ` Only right: ${props.compare.diff.actionsOnlyRight.join(", ")}.` : ""}
						</div>
					) : null}
				</section>
			) : null}

			<div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
				<section style={{ ...panel, flex: "1 1 320px" }} data-blood-proposals>
					<strong style={{ color: "#35dcff" }}>Spec edit proposals</strong>
					{canWrite ? (
						<div style={{ display: "flex", flexDirection: "column", gap: 6, margin: "8px 0" }}>
							<div style={{ display: "flex", gap: 6 }}>
								<button style={button} onClick={() => actions.listSources("")}>
									Load sources
								</button>
								<select style={input} value={chosenFile} onChange={(e) => setFile(e.target.value)} aria-label="File">
									{files.map((f) => (
										<option key={f.file} value={f.file}>
											{f.file}
										</option>
									))}
								</select>
							</div>
							<textarea style={{ ...input, minHeight: 48 }} placeholder="oldText (must occur exactly once)" value={oldText} onChange={(e) => setOldText(e.target.value)} />
							<textarea style={{ ...input, minHeight: 48 }} placeholder="newText" value={newText} onChange={(e) => setNewText(e.target.value)} />
							<input style={input} placeholder="Summary" value={summary} onChange={(e) => setSummary(e.target.value)} />
							<button
								style={button}
								disabled={!chosenFile || !oldText}
								onClick={() => {
									actions.proposeEdit({ dir: "", file: chosenFile, oldText, newText, summary });
									setOldText("");
									setNewText("");
									setSummary("");
								}}
							>
								Propose edit
							</button>
						</div>
					) : null}
					{props.proposals.length === 0 ? <div style={{ color: "#7eb6d4" }}>No proposals.</div> : null}
					{props.proposals.map((p) => (
						<div key={p.id} style={{ borderTop: "1px solid #14283a", padding: "6px 0" }} data-blood-proposal={p.id}>
							<div>
								<span style={{ color: p.status === "pending" ? "#ffe066" : "#7eb6d4" }}>{p.status}</span> {p.id} {p.file}{" "}
								<span style={{ color: "#7eb6d4" }}>by {p.author}</span>
							</div>
							{p.summary ? <div>{p.summary}</div> : null}
							<pre style={{ margin: "4px 0", whiteSpace: "pre-wrap", color: "#ff9fbd" }}>- {p.oldText}</pre>
							<pre style={{ margin: "4px 0", whiteSpace: "pre-wrap", color: "#3dffb0" }}>+ {p.newText}</pre>
							{p.note ? <div style={{ color: "#ffb020" }}>{p.note}</div> : null}
							{canWrite && p.status === "pending" ? (
								<div style={{ display: "flex", gap: 6 }}>
									<button style={button} onClick={() => actions.applyProposal(p.id)}>
										Apply
									</button>
									<button style={button} onClick={() => actions.rejectProposal(p.id)}>
										Reject
									</button>
								</div>
							) : null}
						</div>
					))}
				</section>

				<section style={{ ...panel, flex: "1 1 320px" }} data-blood-pins>
					<strong style={{ color: "#35dcff" }}>Pinned counterexample steps</strong>
					{canWrite ? (
						<div style={{ display: "flex", gap: 6, margin: "8px 0", flexWrap: "wrap" }}>
							<input
								style={{ ...input, width: 180 }}
								placeholder={props.currentScenario || "scenario"}
								value={pinScenario}
								onChange={(e) => setPinScenario(e.target.value)}
								list="blood-scenarios"
							/>
							<datalist id="blood-scenarios">
								{props.scenarios.map((s) => (
									<option key={s} value={s} />
								))}
							</datalist>
							<input style={{ ...input, width: 60 }} value={pinStep} onChange={(e) => setPinStep(e.target.value)} aria-label="Step" />
							<input style={{ ...input, width: 180 }} placeholder="Note" value={pinNote} onChange={(e) => setPinNote(e.target.value)} />
							<button
								style={button}
								onClick={() =>
									actions.pinStep({
										dir: "",
										scenarioId: pinScenario || props.currentScenario,
										step: Number(pinStep),
										note: pinNote,
									})
								}
							>
								Pin step
							</button>
						</div>
					) : null}
					{props.pins.length === 0 ? <div style={{ color: "#7eb6d4" }}>No pinned steps.</div> : null}
					{props.pins.map((p) => (
						<div key={p.id} style={{ borderTop: "1px solid #14283a", padding: "6px 0" }} data-blood-pin={p.id}>
							<div>
								<span style={{ color: "#ffe066" }}>{p.scenarioId}</span> step {p.step} of {p.traceLen - 1}{" "}
								<span style={{ color: VERDICT_COLOR[p.verdict] ?? "#8aa4b8" }}>{p.verdict}</span>{" "}
								<span style={{ color: "#7eb6d4" }}>by {p.author}</span>
							</div>
							<div>
								{p.action ? `after ${p.action}: ` : "initial: "}
								{p.label}
							</div>
							{p.changedFields.length ? (
								<div style={{ color: "#7eb6d4" }}>
									{p.changedFields.map((d) => `${d.field}: ${JSON.stringify(d.before)} -> ${JSON.stringify(d.after)}`).join("; ")}
								</div>
							) : null}
							{p.note ? <div>{p.note}</div> : null}
							{canWrite ? (
								<button style={button} onClick={() => actions.unpinStep(p.id)}>
									Unpin
								</button>
							) : null}
						</div>
					))}
				</section>
			</div>

			{canWrite ? (
				<section style={panel} data-blood-compare-form>
					<strong style={{ color: "#35dcff" }}>Compare two scenarios</strong>
					<div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
						<input style={{ ...input, width: 200 }} placeholder={`Left dir (default ${props.packageDir || "package"})`} value={leftDir} onChange={(e) => setLeftDir(e.target.value)} />
						<input style={{ ...input, width: 180 }} placeholder="Left scenario" value={left} onChange={(e) => setLeft(e.target.value)} list="blood-scenarios" />
						<input style={{ ...input, width: 200 }} placeholder={`Right dir (default ${props.packageDir || "package"})`} value={rightDir} onChange={(e) => setRightDir(e.target.value)} />
						<input style={{ ...input, width: 180 }} placeholder="Right scenario" value={right} onChange={(e) => setRight(e.target.value)} list="blood-scenarios" />
						<button
							style={button}
							disabled={!left || !right}
							onClick={() => actions.compare({ leftDir, leftScenario: left, rightDir, rightScenario: right })}
						>
							Compare
						</button>
					</div>
				</section>
			) : null}
		</div>
	);
}
