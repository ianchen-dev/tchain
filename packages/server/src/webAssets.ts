import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface WebAssetsInfo {
  directory: string | null;
  source: "explicit" | "bundled";
  buildId: string | null;
}

export function validateWebDistDir(directory: string): string {
  const absolute = path.resolve(directory);
  if (!fs.existsSync(path.join(absolute, "index.html"))) {
    throw new Error(`Frontend index.html missing in ${absolute}; run pnpm build or choose --web-dist.`);
  }
  return fs.realpathSync.native(absolute);
}

export function describeWebAssets(directory: string | null, explicit = false): WebAssetsInfo {
  let buildId: string | null = null;
  if (directory) {
    // Derive the identity from the entry actually served, including legacy builds.
    try {
      const html = fs.readFileSync(path.join(directory, "index.html"), "utf8");
      buildId = crypto.createHash("sha256").update(html).digest("hex").slice(0, 12);
    } catch { /* Health still reports the configured directory if it was removed. */ }
  }
  return { directory, source: explicit ? "explicit" : "bundled", buildId };
}
