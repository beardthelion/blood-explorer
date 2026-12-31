import { chmodSync, copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const distDir = join(root, "dist");

rmSync(distDir, { recursive: true, force: true });

function compileTsFile(relPath) {
	const srcPath = join(root, relPath);
	const outRel = relPath.replace(/\.ts$/, ".js");
	const outPath = join(distDir, outRel);
	mkdirSync(dirname(outPath), { recursive: true });
	let raw = readFileSync(srcPath, "utf8");
	let shebang = "";
	if (raw.startsWith("#!")) {
		const nl = raw.indexOf("\n");
		shebang = raw.slice(0, nl + 1);
		raw = raw.slice(nl + 1);
	}
	const stripped = stripTypeScriptTypes(raw, { mode: "strip" });
	// Rewrite relative .ts import/export specifiers to .js
	const rewritten = stripped.replace(
		/((?:from|import)\s+["'])(\.\.?\/[^"']+?)\.ts(["'])/g,
		"$1$2.js$3",
	);
	writeFileSync(outPath, shebang + rewritten, "utf8");
	return outPath;
}

for (const dir of ["core", "cli"]) {
	for (const name of readdirSync(join(root, dir))) {
		if (name.endsWith(".ts")) {
			compileTsFile(join(dir, name));
		}
	}
}

compileTsFile(join("viewer", "embed.ts"));
mkdirSync(join(distDir, "viewer"), { recursive: true });
copyFileSync(join(root, "viewer", "index.html"), join(distDir, "viewer", "index.html"));
chmodSync(join(distDir, "cli", "blood-explorer.js"), 0o755);

console.log("Built dist/ successfully.");
