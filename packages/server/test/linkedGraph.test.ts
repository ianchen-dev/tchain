import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import { hashGraph, type Graph } from "@tchain/core";
import { startWorkbenchServer, type RunningServer } from "../src/server.js";
import { listWorkspaceGraphs, summarizeGraphProgress, WorkspaceStore } from "../src/store.js";
import { initWorkspace } from "../src/workspace.js";
import { mutateGraph, proposePatch, readValidatedGraph } from "../src/storage.js";

const directories: string[] = [];
const servers: RunningServer[] = [];
const clients: Client[] = [];
const stores: WorkspaceStore[] = [];
const parent: Graph = { schemaVersion: 1, id: "parent", title: "Parent", nodes: [
  { id: "A", type: "goal", title: "Child portal", status: "active", linkedGraph: { graphId: "child", nodeId: "X" } }
], edges: [] };
const child: Graph = { schemaVersion: 1, id: "child", title: "Child", nodes: [
  { id: "Group", type: "goal", title: "Group", status: "parked", statusNote: "later" },
  { id: "Parked", parentId: "Group", type: "task", title: "Parked by ancestor", status: "active" },
  { id: "X", type: "task", title: "Task", status: "done", updatedAt: "2026-11-30T20:00:00+08:00" },
  { id: "Y", type: "task", title: "Task", status: "todo", createdAt: "2026-12-01T02:00:00Z" },
  { id: "Z", type: "option", title: "Rejected", status: "discarded", statusNote: "rejected" }
], edges: [] };
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tchain-linked-"));
  directories.push(dir);
  initWorkspace(dir);
  write(dir, parent); write(dir, child);
  return dir;
}
function write(dir: string, graph: Graph) {
  fs.writeFileSync(path.join(dir, ".thoughtchain/graphs", `${graph.id}.tgraph.json`), JSON.stringify(graph));
}
function json(result: Awaited<ReturnType<Client["callTool"]>>) {
  return JSON.parse((result.content as Array<{ text: string }>)[0]!.text);
}
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
  await Promise.all(servers.splice(0).map((s) => s.close()));
  await Promise.all(stores.splice(0).map((s) => s.close()));
  for (const dir of directories.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("workspace linked graph integration", () => {
  it("derives progress from effective leaves, handles terminal priority and normalizes the latest timestamp", () => {
    const dir = setup();
    const result = listWorkspaceGraphs(dir).find((g) => g.id === "child")!;
    expect(result.counts).toMatchObject({ leafTotal: 4, containerTotal: 1, active: 0, parked: 1, discarded: 1, done: 1, todo: 1 });
    expect(result.derivedStatus).toBe("todo");
    expect(result.lastUpdatedAt).toBe("2026-12-01T02:00:00.000Z");
    expect(summarizeGraphProgress({ ...child, nodes: [] })).toEqual({});
    expect(summarizeGraphProgress({ ...child, nodes: [child.nodes[2]!, child.nodes[4]!] }).derivedStatus).toBe("done");
  });

  it("updates live warnings when targets disappear, break or lose anchors, without blocking writes", async () => {
    const dir = setup();
    const store = new WorkspaceStore(dir);
    stores.push(store);
    const target = path.join(dir, ".thoughtchain/graphs/child.tgraph.json");
    fs.writeFileSync(target, "{broken");
    expect(store.getEntry("parent")!.lastValidWarnings.some((w) => w.code === "INVALID_LINKED_GRAPH")).toBe(true);
    fs.rmSync(target);
    expect(store.getEntry("parent")!.lastValidWarnings.some((w) => w.code === "MISSING_LINKED_GRAPH")).toBe(true);
    const proposal = await proposePatch({ workspaceRoot: dir, graphId: "parent", title: "Link", rationale: "test", author: "test", ops: [{ op: "update_node", id: "A", set: { linkedGraph: { graphId: "child", nodeId: "X" } } }] });
    expect(proposal.patch.diagnostics.some((w) => w.code === "MISSING_LINKED_GRAPH")).toBe(true);
    write(dir, { ...child, nodes: [] });
    expect(readValidatedGraph(dir, "parent").warnings.some((w) => w.code === "MISSING_LINKED_NODE")).toBe(true);
    const applied = await mutateGraph({ workspaceRoot: dir, graphId: "parent", baseHash: hashGraph(parent), ops: [{ op: "update_node", id: "A", set: { linkedGraph: null } }] });
    expect(applied.graph.nodes[0]!.linkedGraph).toBeUndefined();
  });

  it("validates references by graph identity with renamed files, without recursive validation of cycles", () => {
    const dir = setup();
    fs.renameSync(path.join(dir, ".thoughtchain/graphs/child.tgraph.json"), path.join(dir, ".thoughtchain/graphs/renamed.tgraph.json"));
    const cyclic = { ...child, nodes: [...child.nodes, { id: "Back", type: "task" as const, title: "Back", status: "todo" as const, linkedGraph: { graphId: "parent" } }] };
    fs.writeFileSync(path.join(dir, ".thoughtchain/graphs/renamed.tgraph.json"), JSON.stringify(cyclic));
    expect(readValidatedGraph(dir, "parent").warnings).toEqual([]);
    expect(readValidatedGraph(dir, "child").graph.id).toBe("child");
  });

  it("exposes matching summaries and references over HTTP and MCP, and accepts patch link warnings", async () => {
    const dir = setup();
    const server = await startWorkbenchServer({ workspaceRoot: dir, port: 18700, watch: false });
    servers.push(server);
    const base = `http://127.0.0.1:${server.port}`;
    const client = new Client({ name: "linked-test", version: "1" });
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
    const httpList = await (await fetch(`${base}/api/graphs`)).json();
    const mcpList = json(await client.callTool({ name: "list_graphs", arguments: {} }));
    expect(mcpList.graphs.find((g: { id: string }) => g.id === "child")).toMatchObject({ derivedStatus: "todo", lastUpdatedAt: "2026-12-01T02:00:00.000Z" });
    expect(httpList.graphs.find((g: { id: string }) => g.id === "child").counts).toEqual(mcpList.graphs.find((g: { id: string }) => g.id === "child").counts);
    const overview = json(await client.callTool({ name: "get_graph_overview", arguments: { graphId: "parent" } }));
    expect(overview.overview.tree[0].linkedGraph).toEqual(parent.nodes[0]!.linkedGraph);
    const proposal = json(await client.callTool({ name: "propose_graph_patch", arguments: {
      graphId: "parent", title: "Reference", rationale: "test", ops: [{ op: "update_node", id: "A", set: { linkedGraph: { graphId: "missing" } } }]
    } }));
    expect(proposal.ok).toBe(true);
    expect(proposal.warnings).toContainEqual(expect.objectContaining({ code: "MISSING_LINKED_GRAPH", level: "warning" }));
    expect(readValidatedGraph(dir, "parent").graph.nodes[0]!.linkedGraph?.graphId).toBe("child");
    const detail = await (await fetch(`${base}/api/graphs/child`)).json();
    const response = await fetch(`${base}/api/graphs/child/ops`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ baseHash: detail.hash, ops: [{ op: "update_node", id: "Y", set: { status: "active" } }] }) });
    expect(response.ok).toBe(true);
    const updated = await (await fetch(`${base}/api/graphs`)).json();
    expect(updated.graphs.find((g: { id: string }) => g.id === "child").derivedStatus).toBe("active");
    const latest = json(await client.callTool({ name: "list_graphs", arguments: {} }));
    expect(latest.graphs.find((g: { id: string }) => g.id === "child").derivedStatus).toBe("active");
  });

  it("emits update, error, removal and patch events for linked targets", async () => {
    const dir = setup();
    const store = new WorkspaceStore(dir);
    stores.push(store);
    const events: string[] = [];
    store.subscribe((event) => events.push(event.type));
    store.startWatching();
    // Wait for the watchers to finish their initial scan before editing files.
    await new Promise((resolve) => setTimeout(resolve, 250));
    write(dir, { ...child, nodes: [...child.nodes, { id: "New", type: "task", title: "New", status: "active" }] });
    await expect.poll(() => events.includes("external:changed"), { timeout: 4000 }).toBe(true);
    await store.acceptExternalChange("child");
    expect(events).toContain("graph:updated");
    expect(store.listSummaries().find((g) => g.id === "child")!.derivedStatus).toBe("active");
    await proposePatch({ workspaceRoot: dir, graphId: "parent", title: "test", rationale: "", author: "test", ops: [{ op: "update_node", id: "A", set: { linkedGraph: null } }] });
    await expect.poll(() => events.includes("patches:updated"), { timeout: 4000 }).toBe(true);
    fs.writeFileSync(path.join(dir, ".thoughtchain/graphs/child.tgraph.json"), "{");
    await expect.poll(() => events.includes("graph:error"), { timeout: 4000 }).toBe(true);
    expect(store.listSummaries().find((g) => g.id === "child")!.valid).toBe(false);
    fs.rmSync(path.join(dir, ".thoughtchain/graphs/child.tgraph.json"));
    await expect.poll(() => events.includes("graph:removed"), { timeout: 4000 }).toBe(true);
  });

  it("CLI validate reports workspace link warnings and exits successfully", () => {
    const dir = setup();
    write(dir, { ...parent, nodes: [{ ...parent.nodes[0]!, linkedGraph: { graphId: "missing", nodeId: "X" } }] });
    const output = execFileSync(process.execPath, [path.resolve(import.meta.dirname, "../dist/cli.js"), "validate", "parent", "--no-fs-check", "--dir", dir], { encoding: "utf8" });
    const validation = JSON.parse(output);
    expect(validation.ok).toBe(true);
    expect(validation.results[0].warnings.some((w: { code: string }) => w.code === "MISSING_LINKED_GRAPH")).toBe(true);
  });
});
