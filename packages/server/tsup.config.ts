import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/cli.ts"],
  format: ["esm"],
  target: "node20",
  outDir: "dist",
  // Backend-only compilation must not erase assets served by running workspaces.
  clean: false,
  sourcemap: true,
  dts: false,
  noExternal: ["@tchain/core"]
});
