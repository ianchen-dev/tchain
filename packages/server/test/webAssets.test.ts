import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensureWorkspaceService, type WorkspaceService } from "../src/service.js";
import { initWorkspace } from "../src/workspace.js";

const directories: string[] = [];
const services: WorkspaceService[] = [];
function request(service: WorkspaceService, pathname: string) {
  const token = new URL(service.url).searchParams.get("token");
  return fetch(new URL(pathname, service.url), {
    headers: token ? { Cookie: `tchain_token=${token}`, Authorization: `Bearer ${token}` } : {}
  });
}
afterEach(async () => {
  for (const service of services.splice(0)) await service.server?.close();
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tchain-assets-"));
  directories.push(root);
  initWorkspace(root);
  const web = path.join(root, "web");
  fs.mkdirSync(web);
  fs.writeFileSync(path.join(web, "index.html"), '<script src="/assets/first.js"></script>');
  return { root, web };
}

describe("frontend selection and identity", () => {
  it("reports the live entry identity, disables HTML caching and returns 404 for missing assets", async () => {
    const { root, web } = setup();
    const service = await ensureWorkspaceService({ workspaceRoot: root, webDistDir: web, port: 18400, watch: false });
    services.push(service);
    const health = async () => (await request(service, "/api/health")).json();
    const first = await health();
    expect(first.webAssets).toEqual(service.webAssets);
    expect(first.webAssets.directory).toBe(fs.realpathSync.native(web));
    expect(first.webAssets.source).toBe("explicit");
    expect((await request(service, "/")).headers.get("cache-control")).toBe("no-store");
    expect((await request(service, "/assets/missing.js")).status).toBe(404);
    fs.writeFileSync(path.join(web, "index.html"), '<script src="/assets/second.js"></script>');
    expect((await health()).webAssets.buildId).not.toBe(first.webAssets.buildId);
    const reused = await ensureWorkspaceService({ workspaceRoot: root, webDistDir: web, watch: false });
    expect(reused.reused).toBe(true);
    expect(reused.webAssets).toEqual((await health()).webAssets);
  });

  it("rejects invalid directories and refuses to silently reuse a different frontend", async () => {
    const { root, web } = setup();
    await expect(ensureWorkspaceService({ workspaceRoot: root, webDistDir: root })).rejects.toThrow("index.html missing");
    const service = await ensureWorkspaceService({ workspaceRoot: root, webDistDir: web, port: 18400, watch: false });
    services.push(service);
    const other = path.join(root, "other");
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, "index.html"), "other");
    await expect(ensureWorkspaceService({ workspaceRoot: root, webDistDir: other })).rejects.toThrow("already running with frontend");
    expect((await request(service, "/")).status).toBe(200);
  });
});
