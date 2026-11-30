import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = path.join(root, "packages/web/dist");
const destination = path.join(root, "packages/server/dist/web");
const html = fs.readFileSync(path.join(source, "index.html"), "utf8");
const info = JSON.parse(fs.readFileSync(path.join(source, "build-info.json"), "utf8"));
if (!info.buildId) throw new Error("Frontend build metadata missing; run pnpm build.");
if (info.buildId !== crypto.createHash("sha256").update(html).digest("hex").slice(0, 12)) {
  throw new Error("Frontend build metadata does not match index.html; rebuild the frontend.");
}
for (const match of html.matchAll(/(?:src|href)="(\/assets\/[^\"]+)"/g)) {
  if (!fs.existsSync(path.join(source, match[1]))) {
    throw new Error(`Frontend asset missing: ${match[1]}`);
  }
}
// Preserve older hashed assets for open browser tabs; publish the entry last.
fs.mkdirSync(destination, { recursive: true });
for (const entry of fs.readdirSync(source)) {
  if (entry !== "index.html") fs.cpSync(path.join(source, entry), path.join(destination, entry), { recursive: true });
}
fs.copyFileSync(path.join(source, "index.html"), path.join(destination, "index.html"));
console.log(`Packaged frontend ${info.buildId}: ${destination}`);
