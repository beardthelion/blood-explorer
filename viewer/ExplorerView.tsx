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
	PROVED: { bg: "rgba(16, 64, 46, 0.72)", fg: "#3dffb0", border: "rgba(61, 255, 176, 0.55)" },
	VIOLATED: { bg: "rgba(72, 12, 32, 0.78)", fg: "#ff5d86", border: "rgba(255, 61, 110, 0.62)" },
	BOUNDED: { bg: "rgba(64, 42, 8, 0.78)", fg: "#ffb020", border: "rgba(255, 176, 32, 0.55)" },
	UNKNOWN: { bg: "#101820", fg: "#8aa4b8", border: "#24384c" },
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
				background: "#05070b",
				color: "#d7e6f2",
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
					background: "#070b12",
					borderBottom: "1px solid rgba(53, 220, 255, 0.22)",
					flexWrap: "wrap",
				}}
			>
				<span aria-hidden="true" style={{ width: 16, height: 16, border: "1px solid #35dcff", background: "#031218", boxShadow: "0 0 10px rgba(53, 220, 255, 0.55)", display: "inline-block" }} />
				<strong style={{ color: "#f4fbff", fontSize: "13px", letterSpacing: "0.12em", textTransform: "uppercase", fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" }}>Blood Explorer</strong>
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
							border: "1px solid #24384c",
							background: "#05070b",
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
							border: "1px solid #24384c",
							background: "#081018",
							color: "#d7e6f2",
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
							border: "1px solid rgba(53, 220, 255, 0.7)",
							background: "#0a1c28",
							color: "#8becff",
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
						background: "rgba(72, 12, 32, 0.78)",
						color: "#ffb3c6",
						borderBottom: "1px solid rgba(255, 61, 110, 0.62)",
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
				<div style={{ overflowY: "auto", padding: "10px", background: "#070b12", borderRight: "1px solid rgba(53, 220, 255, 0.16)" }}>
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
									border: isActive ? "1px solid rgba(53, 220, 255, 0.75)" : "1px solid #1a2c3e",
									background: isActive ? "#0a1c28" : "#0a111a",
									color: "#d7e6f2",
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
				<div className="blood-explorer-canvas" style={{ position: "relative", overflow: "hidden", backgroundColor: "#05070b",
					backgroundImage: "radial-gradient(ellipse 72% 58% at 42% 32%, rgba(53, 220, 255, 0.11), transparent 68%), radial-gradient(ellipse 40% 36% at 78% 78%, rgba(255, 61, 110, 0.045), transparent 70%), url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='28' height='28'%3E%3Cpath d='M14 10.5v7M10.5 14h7' stroke='%237eb6d4' stroke-opacity='0.28' stroke-width='1'/%3E%3C/svg%3E\"), linear-gradient(rgba(53, 220, 255, 0.075) 1px, transparent 1px), linear-gradient(90deg, rgba(53, 220, 255, 0.075) 1px, transparent 1px), linear-gradient(rgba(126, 182, 212, 0.045) 1px, transparent 1px), linear-gradient(90deg, rgba(126, 182, 212, 0.045) 1px, transparent 1px)",
					backgroundSize: "auto, auto, 28px 28px, 112px 112px, 112px 112px, 28px 28px, 28px 28px" }}>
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
										border: "1px solid rgba(53, 220, 255, 0.28)",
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
										border: onlyTrace ? "1px solid #ff3d6e" : "1px solid #24384c",
										background: onlyTrace ? "rgba(72, 12, 32, 0.85)" : "#081018",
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
								style={{ padding: "4px 8px", borderRadius: "6px", border: "1px solid #24384c", background: "#081018", color: "#d7e6f2", cursor: "pointer" }}
							>
								+
							</button>
							<button
								type="button"
								onClick={() => setZoom((z) => Math.max(0.35, +(z - 0.15).toFixed(2)))}
								style={{ padding: "4px 8px", borderRadius: "6px", border: "1px solid #24384c", background: "#081018", color: "#d7e6f2", cursor: "pointer" }}
							>
								-
							</button>
							<span style={{ minWidth: "42px", textAlign: "center", color: "#8becff", fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", fontSize: "10px", letterSpacing: "0.06em" }}>
								{Math.round(zoom * 100)}%
							</span>
							<button
								type="button"
								onClick={() => {
									setZoom(1);
									setPan({ x: 0, y: 0 });
								}}
								style={{ padding: "4px 8px", borderRadius: "2px", border: "1px solid #24384c", background: "#081018", color: "#d7e6f2", fontSize: "11px", cursor: "pointer" }}
							>
								Fit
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
									<path d="M 0 1 L 10 5 L 0 9 z" fill="#4d7d96" />
								</marker>
								<marker id="arrow-trace" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
									<path d="M 0 1 L 10 5 L 0 9 z" fill="#ff3d6e" />
								</marker>
								<marker id="arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto">
									<path d="M 0 1 L 10 5 L 0 9 z" fill="#ff8fb0" />
								</marker>
								<filter id="glow-cyan" x="-50%" y="-50%" width="200%" height="200%">
									<feGaussianBlur stdDeviation="2.6" result="b" />
									<feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
								</filter>
								<filter id="glow-trace" x="-50%" y="-50%" width="200%" height="200%">
									<feGaussianBlur stdDeviation="2.8" result="b" />
									<feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
								</filter>
								<filter id="glow-edge" x="-40%" y="-40%" width="180%" height="180%">
									<feGaussianBlur stdDeviation="2.2" result="b" />
									<feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
								</filter>
							</defs>
							<g transform={"translate(" + pan.x + ", " + (pan.y + 38) + ") scale(" + zoom + ")"}>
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
												? "M " + (p1.x + NODE_W / 2) + " " + p1.y + " C " + (p1.x + NODE_W / 2 - 22) + " " + (p1.y - 28) + ", " + (p1.x + NODE_W / 2 + 22) + " " + (p1.y - 28) + ", " + (p1.x + NODE_W / 2 + 6) + " " + p1.y
												: "M " + x1 + " " + y1 + " C " + cx + " " + y1 + ", " + cx + " " + y2 + ", " + x2 + " " + y2;
										return (
											<path
												key={"e-" + i}
												d={d}
												fill="none"
												stroke="#3d6d86"
												strokeWidth={1.15}
												strokeOpacity={result.trace.length > 0 ? 0.42 : 0.78}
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
										const d = "M " + x1 + " " + y1 + " C " + cx + " " + y1 + ", " + cx + " " + y2 + ", " + x2 + " " + y2;
										const stroke = isCurr ? "#ff7aa2" : "#ff3d6e";
										const label = String(e.traceStep) + ". " + e.action;
										const lw = Math.max(36, label.length * 5.6 + 12);
										const sameRow = Math.abs(y1 - y2) < 8;
										const ly = sameRow ? Math.max(y1, y2) + NODE_H / 2 + 16 : (y1 + y2) / 2 + 4;
										return (
											<g key={"te-" + i}>
												<path d={d} fill="none" stroke={stroke} strokeWidth={isCurr ? 5.5 : 4} strokeOpacity={isPast ? 0.28 : 0.12} filter="url(#glow-edge)" />
												<path
													d={d}
													fill="none"
													stroke={stroke}
													strokeWidth={isCurr ? 2.2 : 1.7}
													strokeOpacity={isPast ? 1 : 0.5}
													markerEnd={isCurr ? "url(#arrow-active)" : "url(#arrow-trace)"}
												/>
												<rect
													x={cx - lw / 2}
													y={ly - 11}
													width={lw}
													height={16}
													rx={2}
													ry={2}
													fill="#070b12"
													stroke={isCurr ? "rgba(255, 122, 162, 0.7)" : "rgba(255, 61, 110, 0.45)"}
													strokeWidth={1}
												/>
												<text
													x={cx}
													y={ly}
													fill={isCurr ? "#ffd0dc" : "#ff8fb0"}
													fontSize={10}
													fontWeight={isCurr ? 700 : 500}
													textAnchor="middle"
													fontFamily="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
												>
													{label}
												</text>
											</g>
										);
									})}
								{visibleNodes.map((n) => {
									const p = positions.get(n.id);
									if (!p) return null;
									const isSelected = n.id === selectedNodeId;
									const isActiveStep = activeTraceEntry?.nodeId === n.id;
									let fill = "#0a111a";
									let stroke = "#24384c";
									let glow = "";
									let accent = "#3d6d86";
									if (n.isViolation) {
										fill = "#1c0812";
										stroke = "#ff3d6e";
										glow = "url(#glow-trace)";
										accent = "#ff5d86";
									} else if (n.isInitial) {
										fill = "#061820";
										stroke = "#35dcff";
										glow = "url(#glow-cyan)";
										accent = "#8becff";
									} else if (n.onTrace) {
										fill = "#160910";
										stroke = "#ff3d6e";
										glow = "url(#glow-trace)";
										accent = "#ff7aa2";
									}
									if (isActiveStep && !n.isViolation) {
										stroke = "#ff8fb0";
										accent = "#ffd0dc";
									}
									const b = 7;
									return (
										<g
											key={n.id}
											transform={"translate(" + p.x + ", " + p.y + ")"}
											style={{ cursor: "pointer" }}
											tabIndex={0}
											role="button"
											aria-label={n.label}
											data-node-id={n.id}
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
											{glow && (
												<rect width={NODE_W} height={NODE_H} rx={2} ry={2} fill="none" stroke={stroke} strokeWidth={2.4} strokeOpacity={0.85} filter={glow} />
											)}
											{isSelected && (
												<rect x={-4} y={-4} width={NODE_W + 8} height={NODE_H + 8} rx={3} ry={3} fill="none" stroke="#35dcff" strokeWidth={1.4} filter="url(#glow-cyan)" />
											)}
											<rect className="node-card" width={NODE_W} height={NODE_H} rx={2} ry={2} fill={fill} stroke={stroke} strokeWidth={isActiveStep || isSelected ? 1.6 : 1.1} />
											<line x1={8} y1={1} x2={NODE_W - 8} y2={1} stroke={accent} strokeWidth={1} strokeOpacity={0.7} />
											<path d={"M 1 " + b + " L 1 1 L " + b + " 1"} fill="none" stroke={accent} strokeWidth={1.3} />
											<path d={"M " + (NODE_W - b) + " 1 L " + (NODE_W - 1) + " 1 L " + (NODE_W - 1) + " " + b} fill="none" stroke={accent} strokeWidth={1.3} />
											<path d={"M 1 " + (NODE_H - b) + " L 1 " + (NODE_H - 1) + " L " + b + " " + (NODE_H - 1)} fill="none" stroke={accent} strokeWidth={1.3} />
											<path d={"M " + (NODE_W - b) + " " + (NODE_H - 1) + " L " + (NODE_W - 1) + " " + (NODE_H - 1) + " L " + (NODE_W - 1) + " " + (NODE_H - b)} fill="none" stroke={accent} strokeWidth={1.3} />
											<text x={12} y={18} fill="#f4fbff" fontSize={11} fontWeight={700} fontFamily="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace">
												{n.label.length > 32 ? n.label.slice(0, 31) + "..." : n.label}
											</text>
											<text x={12} y={34} fill="#8aa4b8" fontSize={10} fontFamily="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace">
												depth {n.depth}
												{n.traceSteps.length > 0 ? " | step " + n.traceSteps.join(",") : ""}
											</text>
										</g>
									);
								})}
							</g>
						</svg>
					)}
				</div>

				{/* Right pane: Counterexample stepper + field diff inspector */}
				<div style={{ overflowY: "auto", padding: "10px", background: "#070b12", borderLeft: "1px solid rgba(53, 220, 255, 0.16)" }}>
					{!result ? (
						<div style={{ color: "#64748b", padding: "8px 2px" }}>No scenario selected.</div>
					) : (
						<>
							<div style={{ marginBottom: "14px" }}>
								<div style={{ fontWeight: 700, color: "#cbd5e1", fontSize: "11px", textTransform: "uppercase", marginBottom: "6px" }}>
									Verdict Detail
								</div>
								<div style={{ padding: "8px", borderRadius: "6px", background: "#111827", border: "1px solid rgba(53, 220, 255, 0.28)", color: "#94a3b8", fontSize: "11px" }}>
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
											style={{ padding: "4px 8px", borderRadius: "6px", border: "1px solid #24384c", background: "#081018", color: "#d7e6f2", cursor: "pointer" }}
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
											style={{ padding: "4px 8px", borderRadius: "6px", border: "1px solid #24384c", background: "#081018", color: "#d7e6f2", cursor: "pointer" }}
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
											style={{ padding: "4px 8px", borderRadius: "6px", border: "1px solid #24384c", background: "#081018", color: "#d7e6f2", cursor: "pointer" }}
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
												border: t.step === activeStep ? "1px solid rgba(255, 61, 110, 0.8)" : "1px solid #1a2c3e",
												background: t.step === activeStep ? "rgba(255, 61, 110, 0.14)" : "#0a111a",
												color: t.step === activeStep ? "#ffe4ec" : "#d7e6f2",
												cursor: "pointer",
												display: "flex",
												justifyContent: "space-between",
											}}
										>
											<span>{t.step === 0 ? "0. Initial state" : `${t.step}. ${t.action}`}</span>
											<span style={{ fontSize: "10px", color: "#ff8fb0" }}>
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
													<tr key={k} style={{ borderBottom: "1px solid rgba(53, 220, 255, 0.22)", background: diff ? "rgba(53, 220, 255, 0.08)" : "transparent" }}>
														<td style={{ padding: "5px 4px", fontFamily: "ui-monospace, monospace", color: "#cbd5e1", width: "45%" }}>{k}</td>
														<td style={{ padding: "5px 4px", fontFamily: "ui-monospace, monospace", color: "#f8fafc" }}>
															{diff ? (
																<>
																	<span style={{ color: "#64748b", textDecoration: "line-through", marginRight: "4px" }}>
																		{fmtVal(diff.before)}
																	</span>
																	<span style={{ color: "#8becff", fontWeight: 700 }}>-&gt; {fmtVal(diff.after)}</span>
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
