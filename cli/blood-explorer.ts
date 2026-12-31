#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
	BloodBuildError,
	BloodUsageError,
	DEFAULT_BLOOD_BIN,
	diffBundles,
	formatDiffMarkdown,
	formatTraceExport,
	formatDiffTerminal,
	resolveDiffTarget,
	runBloodBundle,
	scanBloodPackage,
} from "../core/index.ts";
import { embedBundleInHtml } from "../viewer/embed.ts";
import { DEFAULT_SERVE_PORT, runLiveSession } from "./server.ts";
import { existsSync, statSync } from "node:fs";

interface CliArgs {
	packageDir: string | null;
	scenarios: string[];
	all: boolean;
	outPath: string | null;
	htmlPath: string | null;
	bloodBin: string;
	maxStates?: number;
	maxDepth?: number;
	maxRenderNodes?: number;
	checkDeadlock: boolean;
	listOnly: boolean;
	help: boolean;
	serve: boolean;
	watch: boolean;
	port: number;
	portSet: boolean;
}

const DIFF_HELP_TEXT = `Usage: blood-explorer diff <before> <after> [options]

Compare two Blood exploration bundles (.json), package directories, or git refs
(including <ref>:<subdir>). Reports verdict regressions, new/fixed violations,
and added or removed states and transitions.

Options:
  --format FMT      Output format: terminal (default), markdown, or json.
  --markdown        Shorthand for --format markdown.
  --dir SUBDIR      Package subdirectory when comparing git refs or repo roots.
  --out FILE        Write the diff output to FILE instead of stdout.
  --html FILE       Write a standalone offline HTML viewer with a diff overlay.
  --blood PATH      Path to the blood binary (default: BLOOD_BIN env or "blood").
  --max-states N    Cap explored states per scenario.
  --max-depth N     Cap BFS exploration depth per scenario.
  --max-nodes N     Cap rendered graph nodes per scenario.
  --deadlock        Treat reachable states with no outgoing transitions as violations.
  -h, --help        Show this help message.

Exit codes:
  0  No regressions detected.
  1  One or more verdict regressions or new violations detected.
  2  Usage, discovery, or Blood build error.
`;

const HELP_TEXT = `Usage: blood-explorer <package-dir> [options]
       blood-explorer diff <before> <after> [options]
       blood-explorer export <package-dir|bundle.json> [options]

Explore Blood pkg/verify models, emit versioned JSON, and optionally generate a
self-contained offline HTML viewer.

Options:
  --scenario NAME   Explore one scenario by id (repeatable). Defaults to all
                    discovered scenarios if neither --scenario nor --all is set.
  --all             Explore all discovered scenarios in the package.
  --list            List discovered models and scenarios without running Blood.
  --out FILE        Write the JSON bundle to FILE (otherwise prints JSON to stdout
                    when --html is not given).
  --html FILE       Write a standalone offline HTML viewer with embedded data.
  --serve           Serve the viewer on http://127.0.0.1 (default port 4173) and
                    keep running until SIGINT or SIGTERM.
  --watch           Re-explore when a top-level .blood file or blood-explorer.json
                    in <package-dir> changes (debounced about 150ms). Implies
                    --serve unless --out or --html is given. With --out or --html
                    and without --serve, rewrites those files on each change.
  --port N          Port for --serve (default 4173). 0 picks a free port.
  --blood PATH      Path to the blood binary (default: BLOOD_BIN env or "blood").
  --max-states N    Cap explored states per scenario.
  --max-depth N     Cap BFS exploration depth per scenario.
  --max-nodes N     Cap rendered graph nodes per scenario (default: 64, range 10..250).
  --deadlock        Treat reachable states with no outgoing transitions as violations.
  -h, --help        Show this help message.

Exit codes:
  0  All explored scenarios PROVED (or --list / --help succeeded).
  1  One or more scenarios VIOLATED, BOUNDED, or UNKNOWN.
  2  Usage, discovery, or Blood build error.
`;

function parseIntArg(flag: string, value: string | undefined): number {
	if (!value || !/^\d+$/.test(value)) {
		throw new BloodUsageError(`${flag} expects a positive integer (>= 1), got: ${value ?? "(missing)"}`);
	}
	const n = Number.parseInt(value, 10);
	if (n < 1) {
		throw new BloodUsageError(`${flag} expects a positive integer (>= 1), got: ${value}`);
	}
	return n;
}

function parseArgs(argv: string[]): CliArgs {
	const args: CliArgs = {
		packageDir: null,
		scenarios: [],
		all: false,
		outPath: null,
		htmlPath: null,
		bloodBin: DEFAULT_BLOOD_BIN,
		checkDeadlock: false,
		listOnly: false,
		help: false,
		serve: false,
		watch: false,
		port: DEFAULT_SERVE_PORT,
		portSet: false,
	};

	for (let i = 0; i < argv.length; i++) {
		const tok = argv[i];
		if (tok === "-h" || tok === "--help") {
			args.help = true;
		} else if (tok === "--all") {
			args.all = true;
		} else if (tok === "--list") {
			args.listOnly = true;
		} else if (tok === "--serve") {
			args.serve = true;
		} else if (tok === "--watch") {
			args.watch = true;
		} else if (tok === "--port") {
			const v = argv[++i];
			if (v === undefined || !/^\d+$/.test(v)) {
				throw new BloodUsageError(`--port expects an integer from 0 to 65535, got: ${v ?? "(missing)"}`);
			}
			const n = Number.parseInt(v, 10);
			if (n < 0 || n > 65535) {
				throw new BloodUsageError(`--port expects an integer from 0 to 65535, got: ${v}`);
			}
			args.port = n;
			args.portSet = true;
		} else if (tok === "--scenario" || tok === "-s") {
			const v = argv[++i];
			if (!v) throw new BloodUsageError("--scenario requires a scenario id");
			args.scenarios.push(v);
		} else if (tok === "--out" || tok === "-o") {
			const v = argv[++i];
			if (!v) throw new BloodUsageError("--out requires a file path");
			args.outPath = v;
		} else if (tok === "--html") {
			const v = argv[++i];
			if (!v) throw new BloodUsageError("--html requires a file path");
			args.htmlPath = v;
		} else if (tok === "--blood") {
			const v = argv[++i];
			if (!v) throw new BloodUsageError("--blood requires a binary path");
			args.bloodBin = v.includes("/") || v.includes("\\") || v.startsWith(".") ? resolve(v) : v;
		} else if (tok === "--max-states") {
			args.maxStates = parseIntArg("--max-states", argv[++i]);
		} else if (tok === "--max-depth") {
			args.maxDepth = parseIntArg("--max-depth", argv[++i]);
		} else if (tok === "--max-nodes") {
			args.maxRenderNodes = parseIntArg("--max-nodes", argv[++i]);
		} else if (tok === "--deadlock") {
			args.checkDeadlock = true;
		} else if (tok.startsWith("-")) {
			throw new BloodUsageError(`Unknown option: ${tok}`);
		} else if (!args.packageDir) {
			args.packageDir = tok;
		} else {
			throw new BloodUsageError(`Unexpected positional argument: ${tok}`);
		}
	}

	return args;
}

function writeOutFile(filePath: string, contents: string): string {
	const full = resolve(filePath);
	mkdirSync(dirname(full), { recursive: true });
	writeFileSync(full, contents, "utf8");
	return full;
}

async function runDiffCommand(argv: string[]): Promise<number> {
	let beforeSpec: string | null = null;
	let afterSpec: string | null = null;
	let format: "terminal" | "markdown" | "json" = "terminal";
	let subdir: string | undefined;
	let outPath: string | null = null;
	let htmlPath: string | null = null;
	let bloodBin = DEFAULT_BLOOD_BIN;
	let maxStates: number | undefined;
	let maxDepth: number | undefined;
	let maxRenderNodes: number | undefined;
	let checkDeadlock = false;

	for (let i = 0; i < argv.length; i++) {
		const tok = argv[i];
		if (tok === "-h" || tok === "--help") {
			process.stdout.write(DIFF_HELP_TEXT);
			return 0;
		} else if (tok === "--markdown") {
			format = "markdown";
		} else if (tok === "--format") {
			const v = argv[++i];
			if (v !== "terminal" && v !== "markdown" && v !== "json") {
				throw new BloodUsageError(`--format must be terminal, markdown, or json, got: ${v ?? "(missing)"}`);
			}
			format = v;
		} else if (tok === "--dir") {
			const v = argv[++i];
			if (!v) throw new BloodUsageError("--dir requires a subdirectory path");
			subdir = v;
		} else if (tok === "--out" || tok === "-o") {
			const v = argv[++i];
			if (!v) throw new BloodUsageError("--out requires a file path");
			outPath = v;
		} else if (tok === "--html") {
			const v = argv[++i];
			if (!v) throw new BloodUsageError("--html requires a file path");
			htmlPath = v;
		} else if (tok === "--blood") {
			const v = argv[++i];
			if (!v) throw new BloodUsageError("--blood requires a binary path");
			bloodBin = v.includes("/") || v.includes("\\") || v.startsWith(".") ? resolve(v) : v;
		} else if (tok === "--max-states") {
			maxStates = parseIntArg("--max-states", argv[++i]);
		} else if (tok === "--max-depth") {
			maxDepth = parseIntArg("--max-depth", argv[++i]);
		} else if (tok === "--max-nodes") {
			maxRenderNodes = parseIntArg("--max-nodes", argv[++i]);
		} else if (tok === "--deadlock") {
			checkDeadlock = true;
		} else if (tok.startsWith("-")) {
			throw new BloodUsageError(`Unknown option for diff: ${tok}`);
		} else if (!beforeSpec) {
			beforeSpec = tok;
		} else if (!afterSpec) {
			afterSpec = tok;
		} else {
			throw new BloodUsageError(`Unexpected positional argument for diff: ${tok}`);
		}
	}

	if (!beforeSpec || !afterSpec) {
		throw new BloodUsageError("diff requires two arguments: blood-explorer diff <before> <after>");
	}

	const targetOpts = { bloodBin, packageSubdir: subdir, maxStates, maxDepth, maxRenderNodes, checkDeadlock };
	const before = await resolveDiffTarget(beforeSpec, targetOpts);
	const after = await resolveDiffTarget(afterSpec, targetOpts);
	const diff = diffBundles(before.bundle, after.bundle, {
		beforeLabel: before.label,
		afterLabel: after.label,
	});

	const rendered =
		format === "markdown"
			? formatDiffMarkdown(diff)
			: format === "json"
				? JSON.stringify(diff, null, 2) + "\n"
				: formatDiffTerminal(diff);

	if (outPath) {
		writeOutFile(outPath, rendered);
	} else {
		process.stdout.write(rendered);
	}

	if (htmlPath) {
		const htmlText = embedBundleInHtml(after.bundle, undefined, diff);
		writeOutFile(htmlPath, htmlText);
	}

	return diff.hasRegression ? 1 : 0;
}

const EXPORT_HELP_TEXT = `Usage: blood-explorer export <package-dir|bundle.json> [options]

Export a counterexample trace as a JSON action sequence or starter replay
test harness (TypeScript, Rust, or Go).

Options:
  --scenario NAME   Scenario id to export (defaults to first scenario with a trace).
  --format FMT      Output format: json (default), ts, rust, or go.
  --out FILE        Write exported output to FILE instead of stdout.
  --blood PATH      Path to the blood binary when exporting from a package dir.
  --deadlock        Check deadlocks when exploring a package dir.
  -h, --help        Show this help message.
`;

async function runExportCommand(argv: string[]): Promise<number> {
	let targetSpec: string | null = null;
	let scenarioId: string | null = null;
	let format: "json" | "ts" | "rust" | "go" = "json";
	let outPath: string | null = null;
	let bloodBin = DEFAULT_BLOOD_BIN;
	let checkDeadlock = false;

	for (let i = 0; i < argv.length; i++) {
		const tok = argv[i];
		if (tok === "-h" || tok === "--help") {
			process.stdout.write(EXPORT_HELP_TEXT);
			return 0;
		} else if (tok === "--scenario" || tok === "-s") {
			const v = argv[++i];
			if (!v) throw new BloodUsageError("--scenario requires a scenario id");
			scenarioId = v;
		} else if (tok === "--format") {
			const v = argv[++i];
			if (v !== "json" && v !== "ts" && v !== "rust" && v !== "go") {
				throw new BloodUsageError(`--format must be json, ts, rust, or go, got: ${v ?? "(missing)"}`);
			}
			format = v;
		} else if (tok === "--out" || tok === "-o") {
			const v = argv[++i];
			if (!v) throw new BloodUsageError("--out requires a file path");
			outPath = v;
		} else if (tok === "--blood") {
			const v = argv[++i];
			if (!v) throw new BloodUsageError("--blood requires a binary path");
			bloodBin = v.includes("/") || v.includes("\\") || v.startsWith(".") ? resolve(v) : v;
		} else if (tok === "--deadlock") {
			checkDeadlock = true;
		} else if (tok.startsWith("-")) {
			throw new BloodUsageError(`Unknown option for export: ${tok}`);
		} else if (!targetSpec) {
			targetSpec = tok;
		} else {
			throw new BloodUsageError(`Unexpected positional argument for export: ${tok}`);
		}
	}

	if (!targetSpec) {
		throw new BloodUsageError("export requires a <package-dir> or <bundle.json>");
	}

	const resolved = await resolveDiffTarget(targetSpec, { bloodBin, checkDeadlock });
	const bundle = resolved.bundle;
	const chosen = scenarioId
		? bundle.results[scenarioId]
		: bundle.scenarios.map((s) => bundle.results[s.id]).find((r) => r && r.trace.length > 0);
	if (!chosen) {
		throw new BloodUsageError(
			scenarioId
				? `Scenario "${scenarioId}" not found in ${targetSpec}`
				: `No scenario with a counterexample trace found in ${targetSpec}`,
		);
	}

	const output = formatTraceExport(chosen, format);
	if (outPath) {
		writeOutFile(outPath, output);
	} else {
		process.stdout.write(output);
	}
	return 0;
}

async function main(): Promise<number> {
	if (process.argv[2] === "export") {
		return await runExportCommand(process.argv.slice(3));
	}
	if (process.argv[2] === "diff") {
		return await runDiffCommand(process.argv.slice(3));
	}
	let args: CliArgs;
	try {
		args = parseArgs(process.argv.slice(2));
	} catch (err) {
		process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`);
		process.stderr.write("Run with --help for usage.\n");
		return 2;
	}

	if (args.help) {
		process.stdout.write(HELP_TEXT);
		return 0;
	}

	if (!args.packageDir) {
		process.stderr.write("error: missing <package-dir>\n");
		process.stderr.write("Run with --help for usage.\n");
		return 2;
	}

	const live = args.serve || args.watch;
	if (live && args.listOnly) {
		throw new BloodUsageError("--serve and --watch cannot be combined with --list");
	}
	if (args.portSet && !args.serve && !args.watch) {
		throw new BloodUsageError("--port requires --serve or --watch");
	}

	if (args.listOnly) {
		const scan = await scanBloodPackage(args.packageDir, args.bloodBin);
		process.stdout.write(`Package: ${scan.packageName} (${scan.bloodVersion})\n`);
		process.stdout.write(`Models: ${scan.models.map((m) => `${m.specType}<${m.stateType}, ${m.actionType}>`).join(", ") || "none"}\n`);
		process.stdout.write(`Scenarios (${scan.scenarios.length}):\n`);
		for (const sc of scan.scenarios) {
			process.stdout.write(`  ${sc.id} [${sc.source}] ${sc.label}\n`);
		}
		return 0;
	}

	const scenarioIds = args.all ? undefined : args.scenarios.length > 0 ? args.scenarios : undefined;

	if (live) {
		const packageDir = resolve(args.packageDir);
		if (!existsSync(packageDir) || !statSync(packageDir).isDirectory()) {
			throw new BloodUsageError(`Directory does not exist: ${packageDir}`);
		}
		const serve = args.serve || (!args.outPath && !args.htmlPath);
		if (args.portSet && !serve) {
			throw new BloodUsageError("--port requires the local server; omit --out/--html or pass --serve");
		}
		return await runLiveSession({
			packageDir,
			scenarioIds,
			bloodBin: args.bloodBin,
			maxStates: args.maxStates,
			maxDepth: args.maxDepth,
			maxRenderNodes: args.maxRenderNodes,
			checkDeadlock: args.checkDeadlock,
			serve,
			watch: args.watch,
			port: args.port,
			outPath: args.outPath,
			htmlPath: args.htmlPath,
		});
	}

	const bundle = await runBloodBundle({
		packageDir: args.packageDir,
		scenarioIds,
		maxStates: args.maxStates,
		maxDepth: args.maxDepth,
		maxRenderNodes: args.maxRenderNodes,
		checkDeadlock: args.checkDeadlock,
		bloodBin: args.bloodBin,
	});

	const jsonText = JSON.stringify(bundle, null, 2) + "\n";

	if (args.outPath) {
		const written = writeOutFile(args.outPath, jsonText);
		process.stdout.write(`Wrote JSON: ${written}\n`);
	}

	if (args.htmlPath) {
		const htmlText = embedBundleInHtml(bundle);
		const written = writeOutFile(args.htmlPath, htmlText);
		process.stdout.write(`Wrote HTML: ${written}\n`);
	}

	if (!args.outPath && !args.htmlPath) {
		process.stdout.write(jsonText);
	} else {
		for (const sc of bundle.scenarios) {
			process.stdout.write(
				`  ${sc.verdict.padEnd(8)} ${sc.id} (${sc.totalStates} states, ${sc.totalEdges} edges, ${sc.durationMs}ms)\n`,
			);
		}
	}

	const anyNotProved = bundle.scenarios.some((s) => s.verdict !== "PROVED");
	return anyNotProved ? 1 : 0;
}

main()
	.then((code) => {
		process.exitCode = code;
	})
	.catch((err: unknown) => {
		if (err instanceof BloodUsageError) {
			process.stderr.write(`error: ${err.message}\n`);
			process.exitCode = 2;
		} else if (err instanceof BloodBuildError) {
			process.stderr.write(`build error: ${err.message}\n`);
			process.exitCode = 2;
		} else {
			process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`);
			process.exitCode = 2;
		}
	});
