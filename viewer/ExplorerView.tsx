import { useEffect, useMemo, useRef, useState } from "react";
import type {
	DiscoveredScenario,
	ExploreRunResult,
	GraphNode,
	ScenarioSummary,
} from "../core/types.ts";

export interface ExplorerViewProps {
	packageDir: string;
	packageName: string;
	bloodVersion: string;
	scenarios: Array<Pick<DiscoveredScenario, "id" | "label" | "testName" | "specType">>;
	verdicts: Record<string, Omit<ScenarioSummary, "id" | "label" | "specType">>;
	result: ExploreRunResult | null;
	status: string;
	errorMessage: string;
	canWrite: boolean;
	onScan: (dir: string) => void;
	onRunAll: (dir: string) => void;
	onRunScenario: (dir: string, scenarioId: string) => void;
}

const VERDICT_COLORS: Record<string, { bg: string; fg: string; border: string }> = {
	PROVED: { bg: "#0f2e1f", fg: "#4ade80", border: "#166534" },
	VIOLATED: { bg: "#3b1116", fg: "#f87171", border: "#991b1b" },
	BOUNDED: { bg: "#33250d", fg: "#fbbf24", border: "#92400e" },
	UNKNOWN: { bg: "#1f2430", fg: "#94a3b8", border: "#334155" },
};

const NODE_W = 214;
const NODE_H = 44;
const COL_GAP = 296;
const ROW_GAP = 72;

function fmtVal(v: unknown): string {
	if (Array.isArray(v)) return "[" + v.join(", ") + "]";
	if (typeof v === "boolean") return v ? "true" : "false";
	if (v === null || v === undefined) return "null";
	return String(v);
}

function layoutGraph(nodes: GraphNode[]): Map<number, { x: number; y: number }> {
	const byDepth = new Map<number, GraphNode[]>();
	for (const n of nodes) {
		const list = byDepth.get(n.depth) ?? [];
		list.push(n);
		byDepth.set(n.depth, list);
	}
	const pos = new Map<number, { x: number; y: number }>();
	const depths = [...byDepth.keys()].sort((a, b) => a - b);
	for (const d of depths) {
		const col = byDepth.get(d)!;
		col.sort((a, b) => (a.onTrace !== b.onTrace ? (a.onTrace ? -1 : 1) : a.id - b.id));
		col.forEach((n, idx) => {
			pos.set(n.id, { x: 40 + d * COL_GAP, y: 44 + idx * ROW_GAP });
		});
	}
	return pos;
}

export function ExplorerViewComponent(props: ExplorerViewProps) {
	const {
		packageDir,
		packageName,
		bloodVersion,
		scenarios,
		verdicts,
		result,
		status,
		errorMessage,
		canWrite,
		onScan,
		onRunAll,
		onRunScenario,
	} = props;

	const [dirInput, setDirInput] = useState(packageDir || "");
	const [activeStep, setActiveStep] = useState(0);
	const [selectedNodeId, setSelectedNodeId] = useState<number | null>(null);
	const [playing, setPlaying] = useState(false);
	const [zoom, setZoom] = useState(1);
	const [pan, setPan] = useState({ x: 0, y: 0 });
	const [onlyTrace, setOnlyTrace] = useState(false);
	const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

	useEffect(() => {
		if (packageDir) setDirInput(packageDir);
	}, [packageDir]);

	useEffect(() => {
		setPlaying(false);
		setPan({ x: 0, y: 0 });
		setZoom(1);
		setOnlyTrace(false);
		if (result && result.trace.length > 0) {
			const last = result.trace.length - 1;
			setActiveStep(last);
			setSelectedNodeId(result.trace[last].nodeId);
		} else if (result && result.nodes.length > 0) {
			setActiveStep(0);
			setSelectedNodeId(result.nodes[0].id);
		} else {
			setActiveStep(0);
			setSelectedNodeId(null);
		}
	}, [result?.scenarioId, result?.verdict]);

	useEffect(() => {
		if (!playing || !result || result.trace.length === 0) return;
		const id = setInterval(() => {
			setActiveStep((prev) => {
				if (prev >= result.trace.length - 1) {
					setPlaying(false);
					return prev;
				}
				const nxt = prev + 1;
				setSelectedNodeId(result.trace[nxt].nodeId);
				return nxt;
			});
		}, 900);
		return () => clearInterval(id);
	}, [playing, result]);

	const visibleNodes = useMemo(() => {
		if (!result) return [];
		return onlyTrace && result.trace.length > 0 ? result.nodes.filter((n) => n.onTrace) : result.nodes;
	}, [result, onlyTrace]);

	const visibleEdges = useMemo(() => {
		if (!result) return [];
		const visSet = new Set(visibleNodes.map((n) => n.id));
		return result.edges.filter((e) => visSet.has(e.from) && visSet.has(e.to) && (!onlyTrace || e.onTrace));
	}, [result, visibleNodes, onlyTrace]);

	const positions = useMemo(() => layoutGraph(visibleNodes), [visibleNodes]);
	const isBusy = status === "running";
	const verdictStyle = result ? (VERDICT_COLORS[result.verdict] ?? VERDICT_COLORS.UNKNOWN) : VERDICT_COLORS.UNKNOWN;
	const activeTraceEntry = result?.trace[activeStep] ?? null;
	const activeNode = result?.nodes.find((n) => n.id === selectedNodeId) ?? result?.nodes[0] ?? null;
	const diffMap = useMemo(() => {
		const m = new Map<string, { before: unknown; after: unknown }>();
		if (activeTraceEntry && activeNode && activeTraceEntry.nodeId === activeNode.id) {
			for (const d of activeTraceEntry.changedFields) {
				m.set(d.field, { before: d.before, after: d.after });
			}
		}
		return m;
	}, [activeTraceEntry, activeNode]);

	return (
		<div
			style={{
				display: "flex",
				flexDirection: "column",
				height: "100%",
				width: "100%",
				background: "#0b0f17",
				color: "#e2e8f0",
				fontFamily: 'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
				fontSize: "13px",
			}}
		>
			{/* Top bar */}
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: "8px",
					padding: "10px 12px",
					background: "#0d1320",
					borderBottom: "1px solid #1e293b",
					flexWrap: "wrap",
				}}
			>
				<strong style={{ color: "#f8fafc", fontSize: "14px" }}>Blood Explorer</strong>
				{packageName && (
					<span style={{ color: "#94a3b8", fontSize: "12px" }}>
						{packageName} {bloodVersion ? `| ${bloodVersion}` : ""}
					</span>
				)}
				<div style={{ display: "flex", flex: 1, minWidth: "240px", gap: "6px", marginLeft: "auto" }}>
					<input
						type="text"
						value={dirInput}
						placeholder="/path/to/blood-model-package"
						onChange={(e) => setDirInput(e.target.value)}
						style={{
							flex: 1,
							padding: "5px 8px",
							borderRadius: "6px",
							border: "1px solid #334155",
							background: "#080c14",
							color: "#f8fafc",
							fontSize: "12px",
						}}
					/>
					<button
						type="button"
						disabled={!canWrite || isBusy || !dirInput.trim()}
						onClick={() => onScan(dirInput.trim())}
						style={{
							padding: "5px 10px",
							borderRadius: "6px",
							border: "1px solid #334155",
							background: "#0f172a",
							color: "#e2e8f0",
							cursor: isBusy ? "wait" : "pointer",
						}}
					>
						Scan Package
					</button>
					<button
						type="button"
						disabled={!canWrite || isBusy || !dirInput.trim()}
						onClick={() => onRunAll(dirInput.trim())}
						style={{
							padding: "5px 10px",
							borderRadius: "6px",
							border: "1px solid #1d4ed8",
							background: "#172554",
							color: "#dbeafe",
							cursor: isBusy ? "wait" : "pointer",
						}}
					>
						{isBusy ? "Running..." : "Check All"}
					</button>
				</div>
			</div>

			{errorMessage && (
				<div
					style={{
						padding: "8px 12px",
						background: "#3b1116",
						color: "#fca5a5",
						borderBottom: "1px solid #991b1b",
						fontSize: "12px",
						whiteSpace: "pre-wrap",
					}}
				>
					{errorMessage}
				</div>
			)}

			{/* 3-pane body */}
			<style>{`@media (max-width: 960px) { .blood-explorer-grid { grid-template-columns: 1fr !important; overflow: visible !important; } .blood-explorer-canvas { min-height: 360px !important; height: 420px !important; } }`}</style>
			<div className="blood-explorer-grid" style={{ display: "grid", gridTemplateColumns: "260px 1fr 320px", flex: 1, minHeight: 0, overflow: "hidden" }}>
				{/* Left pane: scenarios */}
				<div style={{ overflowY: "auto", padding: "10px", background: "#0d1320", borderRight: "1px solid #1e293b" }}>
					<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
						<span style={{ fontWeight: 700, color: "#cbd5e1", fontSize: "11px", textTransform: "uppercase" }}>
							Scenarios
						</span>
						<span style={{ fontSize: "11px", color: "#64748b" }}>{scenarios.length} found</span>
					</div>

					{scenarios.length === 0 && (
						<div style={{ color: "#94a3b8", padding: "10px 4px", lineHeight: 1.5 }}>
							Enter a Blood package directory and click <strong>Scan Package</strong>.
						</div>
					)}

					{scenarios.map((sc) => {
						const v = verdicts[sc.id];
						const isActive = result?.scenarioId === sc.id;
						const pill = v ? (VERDICT_COLORS[v.verdict] ?? VERDICT_COLORS.UNKNOWN) : null;
						return (
							<button
								key={sc.id}
								type="button"
								data-blood-scenario={sc.id}
								disabled={!canWrite || isBusy}
								onClick={() => onRunScenario(packageDir || dirInput.trim(), sc.id)}
								style={{
									width: "100%",
									textAlign: "left",
									padding: "8px 10px",
									marginBottom: "6px",
									borderRadius: "8px",
									border: isActive ? "1px solid #60a5fa" : "1px solid #1e293b",
									background: isActive ? "#172554" : "#111827",
									color: "#e2e8f0",
									cursor: isBusy ? "wait" : "pointer",
									display: "block",
								}}
							>
								<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
									<span style={{ fontWeight: 600, fontSize: "12px", color: "#f8fafc" }}>{sc.id}</span>
									{pill && v ? (
										<span
											style={{
												fontSize: "10px",
												fontWeight: 700,
												padding: "2px 6px",
												borderRadius: "4px",
												background: pill.bg,
												color: pill.fg,
												border: `1px solid ${pill.border}`,
											}}
										>
											{v.verdict}
										</span>
									) : (
										<span style={{ fontSize: "10px", color: "#64748b" }}>{sc.specType}</span>
									)}
								</div>
								<div style={{ fontSize: "11px", color: "#94a3b8", marginTop: "3px" }}>{sc.testName}</div>
								{v && (
									<div style={{ fontSize: "10px", color: "#64748b", marginTop: "4px" }}>
										{v.totalStates.toLocaleString()} states | {v.totalEdges.toLocaleString()} edges | {v.durationMs}ms
										{v.traceLen > 0 ? ` | ${v.traceLen - 1} steps` : ""}
									</div>
								)}
							</button>
						);
					})}
				</div>

				{/* Center pane: SVG graph */}
				<div className="blood-explorer-canvas" style={{ position: "relative", overflow: "hidden", background: "#080c14" }}>
					<div
						style={{
							position: "absolute",
							top: "10px",
							left: "12px",
							right: "12px",
							zIndex: 5,
							display: "flex",
							alignItems: "center",
							justifyContent: "space-between",
							pointerEvents: "none",
						}}
					>
						<div style={{ display: "flex", alignItems: "center", gap: "8px", pointerEvents: "auto" }}>
							{result && (
								<span
									data-blood-verdict-badge={result.verdict}
									style={{
										padding: "4px 10px",
										borderRadius: "6px",
										fontWeight: 700,
										fontSize: "12px",
										background: verdictStyle.bg,
										color: verdictStyle.fg,
										border: `1px solid ${verdictStyle.border}`,
									}}
								>
									{result.verdict} | {result.scenarioId}
								</span>
							)}
							{result && (
								<span
									style={{
										padding: "4px 8px",
										borderRadius: "6px",
										fontSize: "11px",
										background: "rgba(15,23,42,0.88)",
										color: "#94a3b8",
										border: "1px solid #1e293b",
									}}
								>
									Showing {visibleNodes.length}/{result.stats.totalStates.toLocaleString()} states |{" "}
									{visibleEdges.length > result.stats.totalEdges
										? `${visibleEdges.length} edges (${result.stats.totalEdges.toLocaleString()} explored)`
										: `${visibleEdges.length}/${result.stats.totalEdges.toLocaleString()} edges`}
								</span>
							)}
						</div>
						<div style={{ display: "flex", alignItems: "center", gap: "6px", pointerEvents: "auto" }}>
							{result && result.trace.length > 0 && (
								<button
									type="button"
									onClick={() => setOnlyTrace((v) => !v)}
									style={{
										padding: "4px 8px",
										borderRadius: "6px",
										border: onlyTrace ? "1px solid #f87171" : "1px solid #334155",
										background: onlyTrace ? "#3b1116" : "#0f172a",
										color: onlyTrace ? "#fca5a5" : "#cbd5e1",
										fontSize: "11px",
										cursor: "pointer",
									}}
								>
									{onlyTrace ? "Trace Only: ON" : "Trace Only"}
								</button>
							)}
							<button
								type="button"
								onClick={() => setZoom((z) => Math.min(2.4, +(z + 0.15).toFixed(2)))}
								style={{ padding: "4px 8px", borderRadius: "6px", border: "1px solid #334155", background: "#0f172a", color: "#e2e8f0", cursor: "pointer" }}
							>
								+
							</button>
							<button
								type="button"
								onClick={() => setZoom((z) => Math.max(0.35, +(z - 0.15).toFixed(2)))}
								style={{ padding: "4px 8px", borderRadius: "6px", border: "1px solid #334155", background: "#0f172a", color: "#e2e8f0", cursor: "pointer" }}
							>
								-
							</button>
							<button
								type="button"
								onClick={() => {
									setZoom(1);
									setPan({ x: 0, y: 0 });
								}}
								style={{ padding: "4px 8px", borderRadius: "6px", border: "1px solid #334155", background: "#0f172a", color: "#e2e8f0", fontSize: "11px", cursor: "pointer" }}
							>
								Reset
							</button>
						</div>
					</div>

					{!result ? (
						<div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "#64748b", textAlign: "center", padding: "24px" }}>
							<div>Select a scenario on the left to explore its state space.</div>
						</div>
					) : (
						<svg
							data-blood-graph-svg
							width="100%"
							height="100%"
							style={{ cursor: "grab", display: "block" }}
							onWheel={(e) => {
								e.preventDefault();
								const delta = e.deltaY < 0 ? 0.1 : -0.1;
								setZoom((z) => Math.max(0.3, Math.min(2.4, +(z + delta).toFixed(2))));
							}}
							onMouseDown={(e) => {
								dragRef.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y };
							}}
							onMouseMove={(e) => {
								if (!dragRef.current) return;
								setPan({
									x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
									y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
								});
							}}
							onMouseUp={() => {
								dragRef.current = null;
							}}
							onMouseLeave={() => {
								dragRef.current = null;
							}}
						>
							<defs>
								<marker id="arrow-normal" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
									<path d="M 0 1 L 10 5 L 0 9 z" fill="#475569" />
								</marker>
								<marker id="arrow-trace" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
									<path d="M 0 1 L 10 5 L 0 9 z" fill="#f87171" />
								</marker>
								<marker id="arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto">
									<path d="M 0 1 L 10 5 L 0 9 z" fill="#fbbf24" />
								</marker>
							</defs>
							<g transform={`translate(${pan.x}, ${pan.y + 38}) scale(${zoom})`}>
								{visibleEdges
									.filter((e) => !e.onTrace)
									.map((e, i) => {
										const p1 = positions.get(e.from);
										const p2 = positions.get(e.to);
										if (!p1 || !p2) return null;
										const x1 = p1.x + NODE_W;
										const y1 = p1.y + NODE_H / 2;
										const x2 = p2.x;
										const y2 = p2.y + NODE_H / 2;
										const cx = (x1 + x2) / 2;
										const d =
											e.from === e.to
												? `M ${p1.x + NODE_W / 2} ${p1.y} C ${p1.x + NODE_W / 2 - 22} ${p1.y - 28}, ${p1.x + NODE_W / 2 + 22} ${p1.y - 28}, ${p1.x + NODE_W / 2 + 6} ${p1.y}`
												: `M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}`;
										return (
											<path
												key={`e-${i}`}
												d={d}
												fill="none"
												stroke="#334155"
												strokeWidth={1.1}
												strokeOpacity={result.trace.length > 0 ? 0.35 : 0.65}
												markerEnd="url(#arrow-normal)"
											/>
										);
									})}
								{visibleEdges
									.filter((e) => e.onTrace)
									.map((e, i) => {
										const p1 = positions.get(e.from);
										const p2 = positions.get(e.to);
										if (!p1 || !p2) return null;
										const isCurr = e.traceStep === activeStep;
										const isPast = (e.traceStep ?? 999) <= activeStep;
										const x1 = p1.x + NODE_W;
										const y1 = p1.y + NODE_H / 2;
										const x2 = p2.x;
										const y2 = p2.y + NODE_H / 2;
										const cx = (x1 + x2) / 2;
										const d = `M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}`;
										return (
											<g key={`te-${i}`}>
												<path
													d={d}
													fill="none"
													stroke={isCurr ? "#fbbf24" : "#f87171"}
													strokeWidth={isCurr ? 2.8 : 2}
													strokeOpacity={isPast ? 1 : 0.45}
													markerEnd={isCurr ? "url(#arrow-active)" : "url(#arrow-trace)"}
												/>
												<text
													x={cx}
													y={(y1 + y2) / 2 - 6}
													fill={isCurr ? "#fde68a" : "#fca5a5"}
													fontSize={10}
													fontWeight={isCurr ? 700 : 500}
													textAnchor="middle"
												>
													{e.traceStep}. {e.action}
												</text>
											</g>
										);
									})}
								{visibleNodes.map((n) => {
									const p = positions.get(n.id);
									if (!p) return null;
									const isSelected = n.id === selectedNodeId;
									const isActiveStep = activeTraceEntry?.nodeId === n.id;
									let fill = "#111827";
									let stroke = "#334155";
									if (n.isViolation) {
										fill = "#3b1116";
										stroke = "#f87171";
									} else if (n.isInitial) {
										fill = "#0f2e1f";
										stroke = "#4ade80";
									} else if (n.onTrace) {
										fill = "#29151a";
										stroke = "#ef4444";
									}
									if (isActiveStep) stroke = "#fbbf24";
									else if (isSelected) stroke = "#60a5fa";
									return (
										<g
											key={n.id}
											transform={`translate(${p.x}, ${p.y})`}
											style={{ cursor: "pointer" }}
											tabIndex={0}
											role="button"
											aria-label={n.label}
											onClick={(ev) => {
												ev.stopPropagation();
												setSelectedNodeId(n.id);
												if (n.traceSteps.length > 0) setActiveStep(n.traceSteps[0]);
											}}
											onKeyDown={(ev) => {
												if (ev.key === "Enter" || ev.key === " ") {
													ev.preventDefault();
													ev.stopPropagation();
													setSelectedNodeId(n.id);
													if (n.traceSteps.length > 0) setActiveStep(n.traceSteps[0]);
												}
											}}
										>
											<rect width={NODE_W} height={NODE_H} rx={8} ry={8} fill={fill} stroke={stroke} strokeWidth={isActiveStep || isSelected ? 2.4 : 1.2} />
											<text x={10} y={18} fill="#f8fafc" fontSize={11} fontWeight={700}>
												{n.label.length > 32 ? `${n.label.slice(0, 31)}...` : n.label}
											</text>
											<text x={10} y={34} fill="#94a3b8" fontSize={10}>
												depth {n.depth}
												{n.traceSteps.length > 0 ? ` | step ${n.traceSteps.join(",")}` : ""}
											</text>
										</g>
									);
								})}
							</g>
						</svg>
					)}
				</div>

				{/* Right pane: Counterexample stepper + field diff inspector */}
				<div style={{ overflowY: "auto", padding: "10px", background: "#0d1320", borderLeft: "1px solid #1e293b" }}>
					{!result ? (
						<div style={{ color: "#64748b", padding: "8px 2px" }}>No scenario selected.</div>
					) : (
						<>
							<div style={{ marginBottom: "14px" }}>
								<div style={{ fontWeight: 700, color: "#cbd5e1", fontSize: "11px", textTransform: "uppercase", marginBottom: "6px" }}>
									Verdict Detail
								</div>
								<div style={{ padding: "8px", borderRadius: "6px", background: "#111827", border: "1px solid #1e293b", color: "#94a3b8", fontSize: "11px" }}>
									{result.detail || result.verdict}
								</div>
							</div>

							{result.trace.length > 0 && (
								<div style={{ marginBottom: "14px" }}>
									<div style={{ fontWeight: 700, color: "#cbd5e1", fontSize: "11px", textTransform: "uppercase", marginBottom: "6px" }}>
										Counterexample Trace
									</div>
									<div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "8px" }}>
										<button
											type="button"
											disabled={activeStep <= 0}
											onClick={() => {
												setPlaying(false);
												const nxt = Math.max(0, activeStep - 1);
												setActiveStep(nxt);
												setSelectedNodeId(result.trace[nxt].nodeId);
											}}
											style={{ padding: "4px 8px", borderRadius: "6px", border: "1px solid #334155", background: "#0f172a", color: "#e2e8f0", cursor: "pointer" }}
										>
											Prev
										</button>
										<button
											type="button"
											onClick={() => {
												if (!playing && activeStep >= result.trace.length - 1) {
													setActiveStep(0);
													setSelectedNodeId(result.trace[0].nodeId);
												}
												setPlaying((p) => !p);
											}}
											style={{ padding: "4px 8px", borderRadius: "6px", border: "1px solid #334155", background: "#0f172a", color: "#e2e8f0", cursor: "pointer" }}
										>
											{playing ? "Pause" : "Play"}
										</button>
										<button
											type="button"
											disabled={activeStep >= result.trace.length - 1}
											onClick={() => {
												setPlaying(false);
												const nxt = Math.min(result.trace.length - 1, activeStep + 1);
												setActiveStep(nxt);
												setSelectedNodeId(result.trace[nxt].nodeId);
											}}
											style={{ padding: "4px 8px", borderRadius: "6px", border: "1px solid #334155", background: "#0f172a", color: "#e2e8f0", cursor: "pointer" }}
										>
											Next
										</button>
										<span style={{ marginLeft: "auto", fontSize: "11px", color: "#94a3b8" }}>
											Step {activeStep} / {result.trace.length - 1}
										</span>
									</div>
									{result.trace.map((t) => (
										<button
											key={t.step}
											type="button"
											onClick={() => {
												setPlaying(false);
												setActiveStep(t.step);
												setSelectedNodeId(t.nodeId);
											}}
											style={{
												width: "100%",
												textAlign: "left",
												padding: "6px 8px",
												marginBottom: "4px",
												borderRadius: "6px",
												border: t.step === activeStep ? "1px solid #fbbf24" : "1px solid #1e293b",
												background: t.step === activeStep ? "#29200a" : "#111827",
												color: t.step === activeStep ? "#fef3c7" : "#e2e8f0",
												cursor: "pointer",
												display: "flex",
												justifyContent: "space-between",
											}}
										>
											<span>{t.step === 0 ? "0. Initial state" : `${t.step}. ${t.action}`}</span>
											<span style={{ fontSize: "10px", color: "#fbbf24" }}>
												{t.changedFields.length > 0 ? `${t.changedFields.length} diff` : `S${t.nodeId}`}
											</span>
										</button>
									))}
								</div>
							)}

							<div>
								<div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, color: "#cbd5e1", fontSize: "11px", textTransform: "uppercase", marginBottom: "6px" }}>
									<span>State Inspector</span>
									<span style={{ color: "#64748b" }}>{activeNode ? `S${activeNode.id}` : ""}</span>
								</div>
								{activeNode && (
									<table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
										<tbody>
											{Object.entries(activeNode.fields).map(([k, v]) => {
												const diff = diffMap.get(k);
												return (
													<tr key={k} style={{ borderBottom: "1px solid #1e293b", background: diff ? "rgba(251,191,36,0.12)" : "transparent" }}>
														<td style={{ padding: "5px 4px", fontFamily: "ui-monospace, monospace", color: "#cbd5e1", width: "45%" }}>{k}</td>
														<td style={{ padding: "5px 4px", fontFamily: "ui-monospace, monospace", color: "#f8fafc" }}>
															{diff ? (
																<>
																	<span style={{ color: "#64748b", textDecoration: "line-through", marginRight: "4px" }}>
																		{fmtVal(diff.before)}
																	</span>
																	<span style={{ color: "#fbbf24", fontWeight: 600 }}>-&gt; {fmtVal(diff.after)}</span>
																</>
															) : (
																fmtVal(v)
															)}
														</td>
													</tr>
												);
											})}
										</tbody>
									</table>
								)}
							</div>
						</>
					)}
				</div>
			</div>
		</div>
	);
}
