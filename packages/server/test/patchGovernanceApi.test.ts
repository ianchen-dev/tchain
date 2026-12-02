import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { initWorkspace } from "../src/workspace.js";
import { startWorkbenchServer, type RunningServer } from "../src/server.js";

const dirs: string[] = [];
const servers: RunningServer[] = [];
const clients: Client[] = [];
let nextPort = 18720;
const graphId = "announcement-pipeline";
const cli = path.resolve(import.meta.dirname, "../dist/cli.js");
const proposal = (node = "K3") => ({ graphId, title: "Governance", rationale: "Review this",
  ops: [{ op: "update_node", id: node, set: { title: "Updated" } }] });
function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tchain-gov-api-"));
  dirs.push(dir);
  initWorkspace(dir);
  fs.copyFileSync(path.resolve(import.meta.dirname, "../../../fixtures/announcement-pipeline.tgraph.json"),
    path.join(dir, `.thoughtchain/graphs/${graphId}.tgraph.json`));
  return dir;
}
async function start(watch = false) {
  const dir = workspace();
  const server = await startWorkbenchServer({ workspaceRoot: dir, port: nextPort++, watch });
  servers.push(server);
  return server;
}
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  for (const server of servers.splice(0)) await server.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

it("serves HTTP overlap 409, invalid replacement 400, metadata, replacement and batch rejection with one event", async () => {
  const server = await start(true);
  await new Promise((resolve) => setTimeout(resolve, 250));
  const url = new URL(`/api/graphs/${graphId}/patches`, server.url).href;
  const post = async (body: unknown, suffix = "") => {
    const res = await fetch(url + suffix, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() as any };
  };
  const a = await post(proposal());
  expect(a.status).toBe(200);
  const overlap = await post(proposal());
  expect(overlap.status).toBe(409);
  expect(overlap.data).toMatchObject({ code: "PENDING_PATCH_OVERLAP", overlaps: [
    { patchId: a.data.patch.id, overlappingNodeIds: ["K3"] }
  ], hint: expect.stringContaining("supersedes") });
  const invalid = await post({ ...proposal(), supersedes: ["missing"] });
  expect(invalid.status).toBe(400);
  expect(invalid.data.code).toBe("INVALID_SUPERSEDES");
  const b = await post({ ...proposal(), allowOverlap: true });
  const list = await (await fetch(url)).json() as any;
  expect(list.patches).toHaveLength(2);
  expect(list.patches.every((p: any) => p.touched.nodeIds[0] === "K3" && p.overlap.overlappingPatchIds.length === 1)).toBe(true);
  const replacement = await post({ ...proposal(), supersedes: [a.data.patch.id] });
  expect(replacement.status).toBe(409);
  const c = await post({ ...proposal(), supersedes: [a.data.patch.id, b.data.patch.id] });
  expect(c.data).toMatchObject({ supersededPatchIds: [a.data.patch.id, b.data.patch.id], pendingCount: 1 });
  const d = await post(proposal("K4"));
  const events: string[] = [];
  const unsubscribe = server.store.subscribe((event) => events.push(event.type));
  try {
    const result = await post({ patchIds: [c.data.patch.id, d.data.patch.id, a.data.patch.id, "missing"] }, "/reject-batch");
    expect(result.status).toBe(200);
    expect(result.data).toMatchObject({ rejectedIds: [c.data.patch.id, d.data.patch.id], skippedIds: [a.data.patch.id, "missing"] });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(events).toEqual(["patches:updated"]);
  } finally { unsubscribe(); }
  expect((await post({ patchIds: [] }, "/reject-batch")).status).toBe(400);
  expect((await post({ patchIds: [""] }, "/reject-batch")).status).toBe(400);
});

it("closes the MCP discover, notice, overlap and supersession loop", async () => {
  const server = await start();
  const client = new Client({ name: "governance", version: "1" });
  clients.push(client);
  await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", server.url)));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const raw = await client.callTool({ name, arguments: args });
    return { raw, data: JSON.parse((raw.content as { text: string }[])[0]!.text) };
  };
  expect((await call("get_graph_overview", { graphId })).data.pendingPatches).toBeUndefined();
  const a = await call("propose_graph_patch", proposal());
  expect(a.data).toMatchObject({ ok: true, pendingCount: 1, supersededPatchIds: [], pendingNotice: expect.stringContaining("审查") });
  const blocked = await call("propose_graph_patch", proposal());
  expect(blocked.raw.isError).toBe(true);
  expect(blocked.data.code).toBe("PENDING_PATCH_OVERLAP");
  const b = await call("propose_graph_patch", { ...proposal(), allowOverlap: true });
  expect(b.data.pendingNotice).toContain("积压 2");
  const full = await call("list_pending_patches");
  expect(full.data.count).toBe(2);
  expect(full.data.patches[0]).toMatchObject({ rationale: "Review this", touchedNodeIds: ["K3"],
    ops: expect.any(Array), overlappingNodeIds: ["K3"] });
  const slim = await call("list_pending_patches", { graphId, includeOps: false });
  expect(slim.data.patches[0].ops).toBeUndefined();
  expect((await call("get_graph_overview", { graphId })).data.pendingPatches.count).toBe(2);
  expect((await call("get_node_context", { graphId, nodeId: "K3", format: "json" })).data.pendingPatches.count).toBe(2);
  for (const [nodeId, message] of [["K3", "当前节点 K3 已被待审提案"], ["K4", "当前图谱共有 2 份待审提案"]]) {
    const md = await client.callTool({ name: "get_node_context", arguments: { graphId, nodeId } });
    expect((md.content as { text: string }[])[0]!.text).toContain(message);
  }
  const invalid = await call("propose_graph_patch", { ...proposal(), supersedes: ["missing"] });
  expect(invalid.raw.isError).toBe(true);
  expect(invalid.data.code).toBe("INVALID_SUPERSEDES");
  const next = await call("propose_graph_patch", { ...proposal(), supersedes: [a.data.patchId, b.data.patchId] });
  expect(next.data).toMatchObject({ pendingCount: 1, supersededPatchIds: [a.data.patchId, b.data.patchId] });
});

it("supports CLI governance flags, file metadata, precedence and structured nonzero errors", () => {
  const dir = workspace();
  const file = path.join(dir, "proposal.json");
  const write = (extra = {}) => fs.writeFileSync(file, JSON.stringify({ ...proposal(), ...extra }));
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, [cli, "-C", dir, "patch", ...args], { encoding: "utf8" });
    return { status: result.status, data: JSON.parse(result.stdout) };
  };
  write();
  const a = run("propose", graphId, "-f", file);
  expect(a.status).toBe(0);
  expect(run("propose", graphId, "-f", file)).toMatchObject({ status: 1, data: { code: "PENDING_PATCH_OVERLAP", overlaps: expect.any(Array), hint: expect.any(String) } });
  const b = run("propose", graphId, "-f", file, "--allow-overlap");
  expect(b.data.pendingCount).toBe(2);
  expect(run("list", graphId).data.patches[0]).toMatchObject({ touchedNodeIds: ["K3"], touchedEdgeKeys: [], overlappingNodeIds: ["K3"], overlappingPatchIds: expect.any(Array) });
  write({ supersedes: ["missing"] });
  expect(run("propose", graphId, "-f", file)).toMatchObject({ status: 1, data: { code: "INVALID_SUPERSEDES" } });
  const c = run("propose", graphId, "-f", file, "--supersedes", `${a.data.patchId},${b.data.patchId}`);
  expect(c).toMatchObject({ status: 0, data: { pendingCount: 1, supersededPatchIds: [a.data.patchId, b.data.patchId] } });
  write({ supersedes: [c.data.patchId] });
  expect(run("propose", graphId, "-f", file).data.supersededPatchIds).toEqual([c.data.patchId]);
}, 15000);
