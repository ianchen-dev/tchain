import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { ensureWorkspaceService, type WorkspaceService } from "../src/service.js";
import { initWorkspace } from "../src/workspace.js";

let child: ChildProcess | undefined;
let service: WorkspaceService | undefined;
let directory: string | undefined;
function request(service: WorkspaceService, pathname: string) {
  const token = new URL(service.url).searchParams.get("token");
  return fetch(new URL(pathname, service.url), {
    headers: token ? { Cookie: `tchain_token=${token}`, Authorization: `Bearer ${token}` } : {}
  });
}
afterEach(async () => {
  if (child && child.exitCode === null && child.signalCode === null) {
    const closed = once(child, "close");
    child.kill();
    await closed;
  }
  await service?.server?.close();
  if (directory) fs.rmSync(directory, { recursive: true, force: true });
  child = undefined;
  service = undefined;
  directory = undefined;
});

it("previews the explicit build and can reuse it without a repository-relative fallback", async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "tchain-preview-"));
  initWorkspace(directory);
  const web = path.resolve(import.meta.dirname, "../../web/dist");
  service = await ensureWorkspaceService({ workspaceRoot: directory, port: 18500, webDistDir: web, watch: false });
  const runner = path.resolve(import.meta.dirname, "../../../scripts/workbench.mjs");
  child = spawn(process.execPath, [runner, "preview", directory], { windowsHide: true });
  let output = "";
  child.stdout!.on("data", (chunk) => { output += chunk; });
  const [code] = await once(child, "close");
  expect(code).toBe(0);
  expect(output).toContain('"source": "explicit"');
  expect(output).toContain(`Preview: ${service.url}`);
  const html = await (await request(service, "/")).text();
  const asset = html.match(/src="(\/assets\/[^\"]+)"/)![1]!;
  expect((await request(service, asset)).headers.get("content-type")).toContain("javascript");
}, 10000);

it("runs source UI against the selected workspace port with working writes/SSE and local request boundaries", async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "tchain-dev-"));
  initWorkspace(directory);
  service = await ensureWorkspaceService({ workspaceRoot: directory, port: 18500, watch: false });
  const runner = path.resolve(import.meta.dirname, "../../../scripts/workbench.mjs");
  child = spawn(process.execPath, [runner, "dev", directory], { windowsHide: true });
  let output = "";
  let errors = "";
  child.stderr!.on("data", (chunk) => { errors += chunk; });
  const url = await new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Dev startup timed out: ${output} ${errors}`)), 20000);
    child!.stdout!.on("data", (chunk) => {
      output += chunk.toString().replace(/\x1b\[[0-9;]*m/g, "");
      const match = output.match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+\/)/);
      if (match) { clearTimeout(timeout); resolve(match[1]!); }
    });
    child!.once("exit", (code) => { clearTimeout(timeout); reject(new Error(`Dev exited ${code}: ${errors}`)); });
  });
  expect(output).toContain('"reused": true');
  expect(await (await fetch(url)).text()).toContain("/@vite/client");
  expect(await (await fetch(`${url}src/main.tsx`)).text()).toContain("react");
  const health = await (await fetch(`${url}api/health`)).json();
  expect(health.workspaceRoot).toBe(service.workspaceRoot);
  expect(health.mcpUrl).toBe(service.mcpUrl);
  const write = await fetch(`${url}api/graphs/missing/ops`, {
    method: "POST", headers: { Origin: new URL(url).origin, "Content-Type": "application/json" }, body: "{}"
  });
  // Reached backend validation rather than being rejected by Host/Origin protection.
  expect(write.status).toBe(400);
  expect((await fetch(`${url}api/health`, { headers: { Origin: "https://evil.example" } })).status).toBe(403);
  expect((await fetch(`${url}api/health`, { headers: { "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
  const controller = new AbortController();
  const events = await fetch(`${url}api/events`, { signal: controller.signal });
  expect(events.headers.get("content-type")).toContain("text/event-stream");
  const reader = events.body!.getReader();
  const first = await reader.read();
  expect(new TextDecoder().decode(first.value)).toContain("event:");
  controller.abort();
  await reader.cancel().catch(() => {});
}, 30000);
