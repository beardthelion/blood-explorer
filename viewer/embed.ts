import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExploreBundle, ExploreRunResult } from "../core/types.ts";

const VIEWER_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_VIEWER_HTML_PATH = join(VIEWER_DIR, "index.html");

const DATA_TAG = '<script id="blood-explorer-data" type="application/json"></script>';

export function escapeJsonForScript(value: unknown): string {
	return JSON.stringify(value)
		.replace(/</g, "\\u003c")
		.replace(/>/g, "\\u003e")
		.replace(/&/g, "\\u0026")
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029");
}

export function embedBundleInHtml(
	payload: ExploreBundle | ExploreRunResult,
	htmlTemplate?: string,
): string {
	const template = htmlTemplate ?? readFileSync(DEFAULT_VIEWER_HTML_PATH, "utf8");
	if (!template.includes(DATA_TAG)) {
		throw new Error("Viewer HTML template is missing the blood-explorer-data script tag.");
	}
	const safeJson = escapeJsonForScript(payload);
	return template.replace(
		DATA_TAG,
		() => `<script id="blood-explorer-data" type="application/json">${safeJson}</script>`,
	);
}
