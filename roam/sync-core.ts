import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dest = join(root, "roam", "node_modules", "blood-explorer");

rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
cpSync(join(root, "package.json"), join(dest, "package.json"));
cpSync(join(root, "core"), join(dest, "core"), { recursive: true });
mkdirSync(join(dest, "viewer"), { recursive: true });
cpSync(join(root, "viewer", "ExplorerView.tsx"), join(dest, "viewer", "ExplorerView.tsx"));
console.log("Synced blood-explorer into", dest);
