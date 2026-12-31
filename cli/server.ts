import { watch, type FSWatcher } from "node:fs";
import { mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { basename, dirname, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
	BloodBuildError,
	runBloodBundle,
	type ExploreBundle,
} from "../core/index.ts";
import { embedBundleInHtml } from "../viewer/embed.ts";

const execFileAsync = promisify(execFile);

export const DEFAULT_SERVE_PORT = 4173;
export const WATCH_DEBOUNCE_MS = 150;
const HEARTBEAT_MS = 15_000;

const OFFLINE_CSP =
	"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';";
const LIVE_CSP = OFFLINE_CSP.replace("connect-src 'none'", "connect-src 'self'");
const LIVE_META = '<meta name="blood-explorer-live" content="1" />';

export type LiveStatus = "rebuilding" | "ready" | "error";

export interface LiveSessionOptions {
	packageDir: string;
	scenarioIds?: string[];
	bloodBin: string;
	maxStates?: number;
	maxDepth?: number;
	maxRenderNodes?: number;
	checkDeadlock?: boolean;
	serve: boolean;
	watch: boolean;
	port: number;
	outPath: string | null;
	htmlPath: string | null;
}

interface StatusPayload {
	state: LiveStatus;
	message?: string;
}

function writeAtomic(filePath: string, contents: string): string {
	const full = resolve(filePath);
	mkdirSync(dirname(full), { recursive: true });
	const tmp = full + ".tmp-" + process.pid;
	writeFileSync(tmp, contents, "utf8");
	renameSync(tmp, full);
	return full;
}

function isWatchedName(name: string | null): boolean {
	if (!name) return true;
	const base = basename(name);
	if (base === "blood-explorer.json") return true;
	if (!base.endsWith(".blood")) return false;
	if (base.startsWith(".") || base.startsWith("__blood_explorer_")) return false;
	return true;
}

function diagnosticFromError(err: unknown): string {
	if (err instanceof BloodBuildError) {
		const extra = (err.stderr || err.stdout || "").trim();
		const message = err.message.trim();
		if (extra && !message.includes(extra)) return (message + "\n" + extra).trim();
		return message;
	}
	if (err instanceof Error) return err.message.trim();
	return String(err);
}

async function compilerDiagnostic(packageDir: string, bloodBin: string): Promise<string> {
	try {
		const res = await execFileAsync(bloodBin, ["check"], {
			cwd: packageDir,
			timeout: 60_000,
			maxBuffer: 8 * 1024 * 1024,
		});
		const text = (res.stderr || res.stdout || "").trim();
		if (/syntax_error|error:|rejected/i.test(text)) return text;
		return "";
	} catch (err) {
		const e = err as { stderr?: string; stdout?: string; message?: string };
		return String(e.stderr || e.stdout || e.message || "").trim();
	}
}

async function explainFailure(err: unknown, packageDir: string, bloodBin: string): Promise<string> {
	const base = diagnosticFromError(err);
	if (/syntax_error|rejected|-->/.test(base)) return base;
	const checked = await compilerDiagnostic(packageDir, bloodBin);
	if (checked && /syntax_error|error:|rejected|-->/.test(checked)) {
		return checked;
	}
	return base || checked || "Blood exploration failed";
}

export function renderLiveHtml(bundle: ExploreBundle | null): string {
	let html = bundle ? embedBundleInHtml(bundle) : embedBundleInHtml({
		schemaVersion: 1,
		generatedAt: new Date().toISOString(),
		packageName: "",
		bloodVersion: "",
		scenarios: [],
		results: {},
	});
	if (!html.includes(OFFLINE_CSP)) {
		throw new Error("Viewer HTML is missing the offline Content-Security-Policy.");
	}
	html = html.replace(OFFLINE_CSP, LIVE_CSP);
	if (!html.includes("<title>")) {
		throw new Error("Viewer HTML is missing <title>.");
	}
	html = html.replace("<title>", LIVE_META + "\n<title>");
	return html;
}

class LiveSession {
	private readonly opts: LiveSessionOptions;
	private bundle: ExploreBundle | null = null;
	private status: StatusPayload = { state: "rebuilding" };
	private running = false;
	private queued = false;
	private closed = false;
	private debounce: NodeJS.Timeout | null = null;
	private watcher: FSWatcher | null = null;
	private server: Server | null = null;
	private heartbeat: NodeJS.Timeout | null = null;
	private readonly clients = new Set<ServerResponse>();
	private stopResolve: ((code: number) => void) | null = null;
	port = 0;

	constructor(opts: LiveSessionOptions) {
		this.opts = opts;
	}

	async start(): Promise<number> {
		await this.rebuildOnce(true);
		if (this.opts.serve) {
			await this.listen();
		}
		if (this.opts.watch) {
			this.startWatch();
		}
		const onSignal = () => {
			void this.shutdown(0);
		};
		process.on("SIGINT", onSignal);
		process.on("SIGTERM", onSignal);
		return await new Promise<number>((resolveStop) => {
			this.stopResolve = resolveStop;
		});
	}

	private async listen(): Promise<void> {
		const server = createServer((req, res) => {
			this.handle(req, res);
		});
		this.server = server;
		await new Promise<void>((resolveListen, rejectListen) => {
			server.once("error", rejectListen);
			server.listen(this.opts.port, "127.0.0.1", () => {
				server.off("error", rejectListen);
				resolveListen();
			});
		});
		const addr = server.address();
		if (!addr || typeof addr === "string") {
			throw new Error("Server did not bind a TCP port.");
		}
		this.port = addr.port;
		process.stdout.write(`Serving http://127.0.0.1:${this.port}\n`);
	}

	private startWatch(): void {
		const dir = resolve(this.opts.packageDir);
		this.watcher = watch(dir, { persistent: true, recursive: true }, (_event, filename) => {
			const name = filename == null ? null : String(filename);
			if (!isWatchedName(name)) return;
			this.scheduleRebuild();
		});
		this.watcher.on("error", (err) => {
			process.stderr.write(`watch error: ${err instanceof Error ? err.message : String(err)}\n`);
		});
	}

	private scheduleRebuild(): void {
		if (this.closed) return;
		if (this.debounce) clearTimeout(this.debounce);
		this.debounce = setTimeout(() => {
			this.debounce = null;
			void this.requestRebuild();
		}, WATCH_DEBOUNCE_MS);
	}

	private async requestRebuild(): Promise<void> {
		if (this.closed) return;
		if (this.running) {
			this.queued = true;
			return;
		}
		this.running = true;
		try {
			do {
				this.queued = false;
				await this.rebuildOnce(false);
			} while (this.queued && !this.closed);
		} finally {
			this.running = false;
		}
	}

	private setStatus(next: StatusPayload): void {
		this.status = next;
		this.broadcast("status", next);
	}

	private async rebuildOnce(initial: boolean): Promise<void> {
		if (!initial) this.setStatus({ state: "rebuilding" });
		try {
			const bundle = await runBloodBundle({
				packageDir: this.opts.packageDir,
				scenarioIds: this.opts.scenarioIds,
				maxStates: this.opts.maxStates,
				maxDepth: this.opts.maxDepth,
				maxRenderNodes: this.opts.maxRenderNodes,
				checkDeadlock: this.opts.checkDeadlock,
				bloodBin: this.opts.bloodBin,
			});
			if (this.closed) return;
			this.bundle = bundle;
			this.writeOutputs(bundle);
			this.broadcast("bundle", bundle);
			this.setStatus({ state: "ready" });
			if (!this.opts.serve || initial) this.printSummary(bundle, initial);
		} catch (err) {
			if (this.closed) return;
			const message = await explainFailure(err, resolve(this.opts.packageDir), this.opts.bloodBin);
			this.setStatus({ state: "error", message });
			process.stderr.write(`build error: ${message}\n`);
			if (initial && !this.opts.serve && !this.opts.watch) {
				throw err;
			}
		}
	}

	private writeOutputs(bundle: ExploreBundle): void {
		const jsonText = JSON.stringify(bundle, null, 2) + "\n";
		if (this.opts.outPath) {
			const written = writeAtomic(this.opts.outPath, jsonText);
			process.stdout.write(`Wrote JSON: ${written}\n`);
		}
		if (this.opts.htmlPath) {
			const written = writeAtomic(this.opts.htmlPath, embedBundleInHtml(bundle));
			process.stdout.write(`Wrote HTML: ${written}\n`);
		}
	}

	private printSummary(bundle: ExploreBundle, initial: boolean): void {
		if (initial && !this.opts.serve && !this.opts.outPath && !this.opts.htmlPath) {
			return;
		}
		for (const sc of bundle.scenarios) {
			process.stdout.write(
				`  ${sc.verdict.padEnd(8)} ${sc.id} (${sc.totalStates} states, ${sc.totalEdges} edges, ${sc.durationMs}ms)\n`,
			);
		}
	}

	private handle(req: IncomingMessage, res: ServerResponse): void {
		const method = req.method || "GET";
		if (method !== "GET" && method !== "HEAD") {
			res.writeHead(405, { Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" });
			res.end("Method Not Allowed");
			return;
		}
		const url = new URL(req.url || "/", "http://127.0.0.1");
		if (url.pathname === "/" || url.pathname === "/index.html") {
			const html = renderLiveHtml(this.bundle);
			res.writeHead(200, {
				"Content-Type": "text/html; charset=utf-8",
				"Cache-Control": "no-store",
				"Content-Security-Policy": LIVE_CSP,
			});
			res.end(method === "HEAD" ? undefined : html);
			return;
		}
		if (url.pathname === "/bundle.json") {
			if (!this.bundle) {
				res.writeHead(503, {
					"Content-Type": "application/json; charset=utf-8",
					"Cache-Control": "no-store",
				});
				res.end(JSON.stringify({ error: this.status.message || "No successful exploration yet" }) + "\n");
				return;
			}
			res.writeHead(200, {
				"Content-Type": "application/json; charset=utf-8",
				"Cache-Control": "no-store",
			});
			res.end(method === "HEAD" ? undefined : JSON.stringify(this.bundle, null, 2) + "\n");
			return;
		}
		if (url.pathname === "/events") {
			if (method === "HEAD") {
				res.writeHead(200, {
					"Content-Type": "text/event-stream; charset=utf-8",
					"Cache-Control": "no-cache",
					Connection: "keep-alive",
				});
				res.end();
				return;
			}
			res.writeHead(200, {
				"Content-Type": "text/event-stream; charset=utf-8",
				"Cache-Control": "no-cache",
				Connection: "keep-alive",
				"X-Accel-Buffering": "no",
			});
			this.clients.add(res);
			this.sendEvent(res, "status", this.status);
			if (this.bundle) this.sendEvent(res, "bundle", this.bundle);
			req.on("close", () => {
				this.clients.delete(res);
			});
			return;
		}
		res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
		res.end("Not Found");
	}

	private sendEvent(res: ServerResponse, event: string, data: unknown): void {
		if (res.writableEnded) return;
		const payload = JSON.stringify(data);
		res.write(`event: ${event}\ndata: ${payload}\n\n`);
	}

	private broadcast(event: string, data: unknown): void {
		for (const client of this.clients) {
			this.sendEvent(client, event, data);
		}
	}

	private async shutdown(code: number): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		if (this.debounce) clearTimeout(this.debounce);
		if (this.heartbeat) clearInterval(this.heartbeat);
		if (this.watcher) {
			this.watcher.close();
			this.watcher = null;
		}
		for (const client of this.clients) {
			try {
				client.end();
			} catch {
				// ignore
			}
		}
		this.clients.clear();
		if (this.server) {
			const server = this.server;
			this.server = null;
			server.closeAllConnections?.();
			await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
		}
		this.stopResolve?.(code);
	}

	armHeartbeat(): void {
		this.heartbeat = setInterval(() => {
			for (const client of this.clients) {
				this.sendEvent(client, "heartbeat", { t: Date.now() });
			}
		}, HEARTBEAT_MS);
		this.heartbeat.unref?.();
	}
}

export async function runLiveSession(opts: LiveSessionOptions): Promise<number> {
	const session = new LiveSession(opts);
	const started = session.start();
	session.armHeartbeat();
	return started;
}
