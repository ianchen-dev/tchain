import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { applyOps, applySelectedPatchOps, computeNewlyUnlockedNodes, hashGraph, readDecisions, serializeGraph,
  type Graph, type Op, type RecordPlan } from "@tchain/core";
import { startWorkbenchServer } from "../src/server.js";
import { initWorkspace } from "../src/workspace.js";
import { decisionContextOptions } from "../src/decisionContext.js";
import {
  applyPatchById, findPatchRecord, listPendingPatches, mutateGraph, proposePatch, readHistoryIndex,
  readValidatedGraph, rejectPatchById, rollbackGraph
} from "../src/storage.js";

const dirs: string[] = [];
const graphId = "delivery";
const v1: Graph = {
  schemaVersion: 1, id: graphId, title: "P2",
  nodes: ["FIN", "NEWS", "Q4", "CONFIG", "OTHER"].map(id => ({ id, type: "task", title: id, status: "todo" })),
  edges: [{ source: "FIN", target: "Q4" }, { source: "NEWS", target: "Q4" }]
};
const ops: Op[] = [
  { op: "update_node", id: "Q4", set: { description: "先验证 100 股冷热启动" } },
  { op: "add_node", node: { id: "Q_VERIFY_100", type: "task", title: "联合验证", status: "todo" } },
  { op: "add_edge", source: "FIN", target: "Q_VERIFY_100" },
  { op: "add_edge", source: "NEWS", target: "Q_VERIFY_100" },
  { op: "add_edge", source: "Q_VERIFY_100", target: "Q4" },
  { op: "remove_edge", source: "FIN", target: "Q4" },
  { op: "remove_edge", source: "NEWS", target: "Q4" },
  { op: "update_node", id: "CONFIG", set: { description: "101 股返回容量错误" } },
  { op: "update_node", id: "OTHER", set: { title: "独立" } }
];
const gate = [0, 1, 2, 3, 4, 5, 6];
const recordPlan: RecordPlan = {
  requestId: "p2",
  records: [{ key: "timing", type: "decision", statement: "展示前先验证 100 股", topic: "展示", scope: "一期",
    targets: [{ nodeId: "Q4" }], source: "owner", choice: "accept", needsChanges: true }],
  groups: [
    { key: "gate", kind: "required", goal: "联合验证前置", recordIds: ["timing"], opIndices: gate },
    { key: "option", kind: "optional", goal: "101 股处理", recordIds: ["timing"], opIndices: [7] }
  ]
};
function fixture() {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tchain-records-"));
  dirs.push(workspaceRoot);
  initWorkspace(workspaceRoot);
  const file = path.join(workspaceRoot, ".thoughtchain/graphs/delivery.tgraph.json");
  fs.writeFileSync(file, serializeGraph(v1));
  const base = { workspaceRoot, graphId };
  const input = { ...base, title: "门槛", rationale: "P2", ops, recordPlan };
  return {
    ...base, file, input, base, read: () => readValidatedGraph(workspaceRoot, graphId),
    history: () => readHistoryIndex(workspaceRoot, graphId),
    apply: (patchId: string, only?: number[]) => applyPatchById({ ...base, patchId, only })
  };
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

it("A01/A02/A15 upgrades only on approval, restores queue on rollback and supports inverse rollback", async () => {
  const f = fixture();
  const ordinary = await proposePatch({ ...f.input, ops: [ops[8]!], recordPlan: undefined });
  const original = await f.apply(ordinary.patch.id);
  expect(original.graph.schemaVersion).toBe(1);
  expect(original.graph).not.toHaveProperty("records");
  const proposal = await proposePatch(f.input);
  expect(proposal.patch.diagnostics.some(d => d.code === "UPGRADE_TO_V2")).toBe(true);
  await rejectPatchById(f.workspaceRoot, proposal.patch.id);
  expect(f.read().graph).toEqual(original.graph);
  const resubmitted = await proposePatch({ ...f.input, recordPlan: { ...recordPlan, requestId: "retry" } });
  const applied = await f.apply(resubmitted.patch.id, [9]);
  expect(applied.graph.schemaVersion).toBe(2);
  expect(applied.graph.applications![0]!.beforeRev).toBe(applied.savedRev.rev);
  const back = await rollbackGraph({ ...f.base, rev: applied.savedRev.rev });
  expect(back.graph).toEqual(original.graph);
  expect(back.restoredPatchIds).toEqual([resubmitted.patch.id]);
  const forward = await rollbackGraph({ ...f.base, rev: back.savedRev.rev });
  expect(forward.graph).toEqual(applied.graph);
  expect(findPatchRecord(f.workspaceRoot, resubmitted.patch.id)?.patch.state).toBe("partially_applied");
  const unknown = JSON.stringify({ ...v1, schemaVersion: 42 });
  fs.writeFileSync(f.file, unknown);
  await expect(rollbackGraph({ ...f.base, rev: 1 })).rejects.toThrow();
  expect(fs.readFileSync(f.file, "utf8")).toBe(unknown);
});

it("A06 reuses pending IDs across proposals, optional suggestions stay out of the graph", async () => {
  const f = fixture();
  const { patch } = await proposePatch(f.input);
  expect((await proposePatch(f.input)).patch.id).toBe(patch.id);
  expect(listPendingPatches(f.workspaceRoot)).toHaveLength(1);
  const recorded = await f.apply(patch.id, [9]);
  expect(recorded.graph.nodes).toEqual(v1.nodes);
  expect(recorded.graph.edges).toEqual(v1.edges);
  expect(recorded.newlyUnlockedNodes).toEqual([]);
  expect(serializeGraph(recorded.graph)).not.toContain("101 股");
  const view = readDecisions(recorded.graph)[0]!;
  expect(view.sync).toBe("pending");
  const group = view.pending[0]!;
  const next = await proposePatch({ ...f.input, ops: ops.slice(0, 7), recordPlan: {
    requestId: "implement", records: [], groups: [{ key: group.id, goal: group.goal, kind: "required",
      recordIds: [view.decision.id], opIndices: gate }]
  } });
  const result = await f.apply(next.patch.id);
  expect(result.graph.records).toHaveLength(1);
  expect(result.graph.applications).toHaveLength(2);
  expect(readDecisions(result.graph, "Q_VERIFY_100")[0]).toMatchObject({ sync: "synced", pending: [] });
  expect(result.graph.applications![1]).toMatchObject({ nodeIds: ["Q4", "Q_VERIFY_100"],
    recordIds: [], groups: [{ id: group.id, recordIds: [view.decision.id] }] });
  expect(result.graph.applications![1]!.edgeKeys).toHaveLength(5);
  await expect(proposePatch({ ...f.input, recordPlan: { ...recordPlan, requestId: "again" } })).rejects.toThrow();
});

it("MCP accepts pure records, returns stable IDs and exposes the same plan to reviewers", async () => {
  const f = fixture();
  const server = await startWorkbenchServer({ workspaceRoot: f.workspaceRoot, port: 19153, watch: false });
  const client = new Client({ name: "records", version: "1" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", server.url)));
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).not.toBe(true);
      return JSON.parse((result.content as { text: string }[])[0]!.text);
    };
    const plan = { requestId: "keep", groups: [], records: recordPlan.records.map(r => ({ ...r, needsChanges: false })) };
    const args = { graphId, title: "保留", rationale: "决定", ops: [], recordPlan: plan };
    for (const extra of [{ sessionId: "fixturePrivate42" }, { rationale: "token=fixturePrivate42" },
      { recordPlan: { ...plan, transcript: "fixturePrivate42" } }]) {
      const rejected = await client.callTool({ name: "propose_graph_patch", arguments: { ...args, ...extra } });
      expect(rejected.isError).toBe(true);
      expect(JSON.stringify(rejected.content)).not.toContain("fixturePrivate42");
    }
    expect(listPendingPatches(f.workspaceRoot)).toHaveLength(0);
    const first = await call("propose_graph_patch", args);
    const next = await call("propose_graph_patch", { ...args, supersedes: [first.patchId],
      recordPlan: { ...plan, requestId: "corrected" } });
    expect(next.resolved.records[0].id).toBe(first.resolved.records[0].id);
    const pending = await call("list_pending_patches", { graphId });
    expect(pending.patches).toHaveLength(1);
    expect(pending.patches[0].records[0]).toEqual({ index: 0, id: first.resolved.records[0].id });
    expect(pending.patches[0].recordPlan.requestId).toBe("corrected");
    expect(pending.patches[0].touchedNodeIds).toEqual(["Q4"]);
    expect((await call("get_nodes", { graphId, nodeIds: ["Q4"] })).pendingPatches.count).toBe(1);
    expect(f.read().graph.schemaVersion).toBe(1);
    const result = await f.apply(next.patchId);
    expect(readDecisions(result.graph)[0]?.sync).toBe("unnecessary");
    expect(result.graph.applications![0]?.nodeIds).toEqual([]);
    expect(result.graph.applications![0]?.edgeKeys).toEqual([]);
  } finally {
    await client.close();
    await server.close();
  }
});

it("A08 rejects partial choices over HTTP and CLI without touching history, queue or graph", async () => {
  const f = fixture();
  const server = await startWorkbenchServer({ workspaceRoot: f.workspaceRoot, port: 19152, watch: false });
  try {
    const url = new URL("/api/graphs/delivery/patches", server.url).href;
    const post = (suffix: string, body: unknown) => fetch(url + suffix,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const response = await post("", { title: "门槛", ops, recordPlan });
    expect(response.status).toBe(200);
    const { patch } = await response.json() as { patch: { id: string } };
    const before = fs.readFileSync(findPatchRecord(f.workspaceRoot, patch.id)!.filePath, "utf8");
    for (const only of [[0, 9], [5, 6, 9], [1,2,3,4,5,6,9], gate, [7], [0,8,9]]) {
      expect((await post("/" + patch.id + "/apply", { only })).status).toBe(400);
    }
    const cli = spawnSync(process.execPath, [path.resolve(import.meta.dirname, "../dist/cli.js"),
      "-C", f.workspaceRoot, "patch", "apply", patch.id, "--only", "5,6,9"], { encoding: "utf8" });
    expect(cli.status).toBe(1);
    expect(cli.stdout).toContain("PARTIAL_GROUP");
    expect(f.read().hash).toBe(hashGraph(v1));
    expect(f.history()).toEqual([]);
    expect(fs.readFileSync(findPatchRecord(f.workspaceRoot, patch.id)!.filePath, "utf8")).toBe(before);
    expect((await post("/" + patch.id + "/apply", { only: [8] })).status).toBe(200);
    expect(f.read().graph.schemaVersion).toBe(1);
    expect(f.read().graph.nodes[4]!.title).toBe("独立");
  } finally { await server.close(); }
});

it("A09 requires both inputs before verification, then unlocks Q4", async () => {
  const f = fixture();
  const { patch } = await proposePatch(f.input);
  const result = await f.apply(patch.id);
  expect(result.graph.applications![0]?.groups.map(g => g.kind)).toEqual(["required", "optional"]);
  const preview = applySelectedPatchOps(v1, patch, result.appliedIndices,
    { now: result.graph.applications![0]!.appliedAt, beforeRev: result.savedRev.rev });
  expect(preview.graph).toEqual(result.graph);
  for (const order of [["FIN","NEWS"], ["NEWS","FIN"]]) {
    let current = result.graph;
    for (const [i, id] of [...order, "Q_VERIFY_100"].entries()) {
      const after = applyOps(current, [{ op: "update_node", id, set: { status: "done" } }]).graph;
      expect(computeNewlyUnlockedNodes(current, after).map(n => n.id)).toEqual([[], ["Q_VERIFY_100"], ["Q4"]][i]);
      current = after;
    }
    expect(readDecisions(current)[0]?.evidence).toEqual([]);
  }
});

it("A10 checks stale selections under lock and keeps unrelated operations available", async () => {
  const f = fixture();
  const { patch } = await proposePatch(f.input);
  await mutateGraph({ ...f.base, baseHash: f.read().hash, ops: [
    { op: "update_node", id: "Q4", set: { description: "已变更" } }
  ] });
  await expect(f.apply(patch.id)).rejects.toThrow();
  await expect(f.apply(patch.id, [...gate, 9])).rejects.toThrow();
  expect(f.history()).toEqual([]);
  const result = await f.apply(patch.id, [8,9]);
  expect(result.graph.nodes[2]!.description).toEqual("已变更");
  expect(readDecisions(result.graph)[0]?.sync).toBe("pending");
});

it("A10 serializes two agents replacing the same original decision", async () => {
  const f = fixture();
  const proposal = (key: string, replaces?: string) => proposePatch({
    ...f.input, ops: [], recordPlan: { requestId: key, groups: [],
      records: [{ ...recordPlan.records[0]!, type: "decision", topic: "展示", scope: "一期",
        choice: "accept", key, needsChanges: false, replaces }] }
  });
  const first = await f.apply((await proposal("original")).patch.id);
  const original = first.graph.records![0]!.id;
  const a = await proposal("a", original);
  const b = await proposal("b", original);
  const outcomes = await Promise.allSettled([f.apply(a.patch.id), f.apply(b.patch.id)]);
  expect(outcomes.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect(f.history()).toHaveLength(2);
  expect(readDecisions(f.read().graph).filter(d => d.active)).toHaveLength(1);
  expect(listPendingPatches(f.workspaceRoot)[0]?.evaluation?.defaultSelectedIndices).toEqual([]);
});

it("rejects pending records bound to a deleted and recreated target", async () => {
  const f = fixture();
  const { patch } = await proposePatch(f.input);
  await mutateGraph({ ...f.base, baseHash: f.read().hash, ops: [
    { op: "remove_node", id: "Q4", cascade: false },
    { op: "add_node", node: v1.nodes[2]! }
  ] });
  await expect(f.apply(patch.id, [9])).rejects.toThrow(/原目标/);
  expect(f.read().graph.schemaVersion).toBe(1);
});

it("rejects sensitive drafts before creating pending files", async () => {
  const f = fixture();
  await expect(proposePatch({ ...f.input, rationale: "token=private" })).rejects.toThrow(/不可共享/);
  await expect(proposePatch({ ...f.input, recordPlan: { ...recordPlan, records:
    recordPlan.records.map(r => ({ ...r, statement: "C:/Users/private" })) } })).rejects.toThrow(/不可共享/);
  expect(listPendingPatches(f.workspaceRoot)).toEqual([]);
});

it("A13 rejects sensitive fields and paths before sharing, including metadata and prior values", async () => {
  const f = fixture();
  const server = await startWorkbenchServer({ workspaceRoot: f.workspaceRoot, port: 19154, watch: false });
  const marker = "fixturePrivate42";
  const submit = async (extra: object) => {
    const response = await fetch(new URL("/api/graphs/delivery/patches", server.url), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "门槛", ops, recordPlan, ...extra })
    });
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain(marker);
  };
  try {
    for (const value of ["~/", "路径：/home/", "file:///D:/", "C%3A%5C", "会话ID：", "api_key=", "Bearer ", "codex resume "]) {
      await submit({ rationale: value + marker });
    }
    await submit({ supersedes: ["token=" + marker] });
    await submit({ recordPlan: { ...recordPlan, sessionId: marker } });
    await submit({ recordPlan: { ...recordPlan, records: [{ ...recordPlan.records[0], transcript: marker }] } });
    await submit({ ops: [{ op: "update_node", id: "Q4", set: { description: "secret=" + marker } }] });
    await mutateGraph({ ...f.base, baseHash: f.read().hash, ops: [
      { op: "update_node", id: "Q4", set: { description: "secret=" + marker } }
    ] });
    await submit({});
    expect(listPendingPatches(f.workspaceRoot)).toEqual([]);
    expect(fs.readdirSync(path.join(f.workspaceRoot, ".thoughtchain/patches")).filter(s => s.endsWith(".json"))).toEqual([]);
    expect(decisionContextOptions(f.workspaceRoot, graphId).fileExists!(".thoughtchain/graphs")).toBe(false);
  } finally { await server.close(); }
});

it("CLI lists record indices, rejects ambiguous selections and records without changing the schedule", async () => {
  const f = fixture();
  const cli = (...args: string[]) => spawnSync(process.execPath, [
    path.resolve(import.meta.dirname, "../dist/cli.js"), "-C", f.workspaceRoot, "patch", ...args
  ], { encoding: "utf8" });
  const file = path.join(f.workspaceRoot, "proposal.json");
  const input = { title: "门槛", graphId, ops, recordPlan };
  fs.writeFileSync(file, JSON.stringify({ ...input, sessionId: "fixturePrivate42" }));
  expect(cli("propose", graphId, "-f", file).status).toBe(1);
  fs.writeFileSync(file, JSON.stringify(input));
  const proposal = JSON.parse(cli("propose", graphId, "-f", file).stdout);
  const id = proposal.patchId;
  const listing = JSON.parse(cli("list", graphId).stdout).patches[0];
  expect(listing).toMatchObject({ recordCount: 1, upgradeToV2: true,
    records: [{ id: proposal.resolved.records[0].id, index: 9, source: "owner" }] });
  for (const bad of ["9x", "9.1", "9,"]) expect(cli("apply", id, "--only", bad).status).toBe(1);
  expect(f.history()).toHaveLength(0);
  const result = JSON.parse(cli("apply", id, "--records-only").stdout);
  expect(result.application).toMatchObject({ selectedIndices: [9], groups: [], unlockedNodeIds: [] });
  expect(f.read().graph.nodes).toEqual(v1.nodes);
  expect(readDecisions(f.read().graph)[0]?.sync).toBe("pending");
  const retry = JSON.parse(cli("propose", graphId, "-f", file).stdout);
  expect(retry).toMatchObject({ patchId: id, state: "partially_applied", deduplicated: true, pendingCount: 0 });
  expect(f.history()).toHaveLength(1);
}, 30000);

it("A15 session undo and redo include receipts and never reopen the queue", async () => {
  const f = fixture();
  const { patch } = await proposePatch(f.input);
  const result = await f.apply(patch.id, [...gate, 9]);
  const undo = await mutateGraph({ ...f.base, baseHash: result.hash, ops: result.inverse });
  expect(undo.graph).toEqual(v1);
  expect(listPendingPatches(f.workspaceRoot)).toEqual([]);
  const redo = await mutateGraph({ ...f.base, baseHash: undo.hash, ops: undo.inverse });
  expect(redo.graph).toEqual(result.graph);
  expect(findPatchRecord(f.workspaceRoot, patch.id)?.patch.state).toBe("partially_applied");
});

it("A15 repairs interrupted archive from graph receipt without a second write or unlock", async () => {
  const f = fixture();
  const { patch, filePath } = await proposePatch(f.input);
  const pending = fs.readFileSync(filePath);
  const archive = path.join(path.dirname(filePath), "archive", path.basename(filePath));
  fs.mkdirSync(archive);
  await expect(f.apply(patch.id, [9])).rejects.toThrow();
  const written = f.read();
  expect(written.graph.applications).toHaveLength(1);
  fs.rmdirSync(archive);
  // Simulate interruption even before the pending file was marked terminal.
  fs.writeFileSync(filePath, pending);
  const retry = await f.apply(patch.id);
  expect(retry.appliedIndices).toEqual([9]);
  expect(retry.newlyUnlockedNodes).toEqual([]);
  expect(f.read().hash).toBe(written.hash);
  expect(f.history()).toHaveLength(1);
  expect(listPendingPatches(f.workspaceRoot)).toEqual([]);
});
