#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
	BloodBuildError,
	BloodUsageError,
	DEFAULT_BLOOD_BIN,
	runBloodBundle,
	scanBloodPackage,
} from "../core/index.ts";
import { embedBundleInHtml } from "../viewer/embed.ts";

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
	listOnly: boolean;
	help: boolean;
}

const HELP_TEXT = `Usage: blood-explorer <package-dir> [options]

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
  --blood PATH      Path to the blood binary (default: BLOOD_BIN env or "blood").
  --max-states N    Cap explored states per scenario.
  --max-depth N     Cap BFS exploration depth per scenario.
  --max-nodes N     Cap rendered graph nodes per scenario (default: 64, range 10..250).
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
		listOnly: false,
		help: false,
	};

	for (let i = 0; i < argv.length; i++) {
		const tok = argv[i];
		if (tok === "-h" || tok === "--help") {
			args.help = true;
		} else if (tok === "--all") {
			args.all = true;
		} else if (tok === "--list") {
			args.listOnly = true;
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

async function main(): Promise<number> {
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
	const bundle = await runBloodBundle({
		packageDir: args.packageDir,
		scenarioIds,
		maxStates: args.maxStates,
		maxDepth: args.maxDepth,
		maxRenderNodes: args.maxRenderNodes,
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
