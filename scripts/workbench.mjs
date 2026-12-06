import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const root = fileURLToPath(new URL("../", import.meta.url));
const [mode, ...args] = process.argv.slice(2).filter((arg) => arg !== "--");
if (!["dev", "preview"].includes(mode)) throw new Error("Expected dev or preview");
const cli = path.join(root, "packages/server/dist/cli.js");
const extra = mode === "preview" ? ["--web-dist", path.join(root, "packages/web/dist")] : [];
const isolated = args.includes("--isolated") ? [] : ["--isolated"];
const child = spawn(process.execPath, [cli, "serve", ...isolated, ...args, ...extra], {
  cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "inherit"]
});
let vite;
let shuttingDown = false;
async function close() {
  if (shuttingDown) return;
  shuttingDown = true;
  await vite?.close();
  if (child.exitCode === null && child.signalCode === null) child.kill();
}
process.once("SIGINT", () => void close());
process.once("SIGTERM", () => void close());
try {
  const service = await new Promise((resolve, reject) => {
    let buffer = "";
    child.stdout.on("data", (chunk) => {
      buffer += chunk.toString();
      try {
        const result = JSON.parse(buffer);
        if (result.ok) resolve(result);
        else reject(new Error(result.error));
      } catch (error) {
        if (!(error instanceof SyntaxError)) reject(error);
      }
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      reject(new Error(`Workspace service exited before reporting a valid service (${code}): ${buffer}`));
    });
  });
  console.log(JSON.stringify(service, null, 2));
  child.once("exit", (code) => {
    if (!shuttingDown && !service.reused && code !== 0) process.exitCode = code ?? 1;
  });
  if (mode === "dev") {
    process.env.TCHAIN_BACKEND_URL = new URL(service.url).origin;
    process.env.TCHAIN_BACKEND_TOKEN = new URL(service.url).searchParams.get("token") ?? "";
    const require = createRequire(path.join(root, "packages/web/package.json"));
    const { createServer } = await import(pathToFileURL(require.resolve("vite")).href);
    vite = await createServer({ root: path.join(root, "packages/web") });
    await vite.listen();
    console.log(`Frontend: source (Vite HMR), ${path.join(root, "packages/web/src")}`);
    console.log(`Workspace API: ${service.url} (${service.workspace})`);
    vite.printUrls();
    child.once("exit", () => { if (!service.reused) void close(); });
  } else {
    console.log(`Preview: ${service.url}`);
  }
} catch (error) {
  console.error(error.message);
  await close();
  process.exitCode = 1;
}
