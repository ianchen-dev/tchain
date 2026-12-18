import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { serializeGraph, type Graph } from "@tchain/core";
import { initWorkspace } from "../src/workspace.js";
import { applyPatchById, proposePatch } from "../src/storage.js";
import { startWorkbenchServer, type RunningServer } from "../src/server.js";

const dirs: string[] = [];
const servers: RunningServer[] = [];
let nextPort = 18940;

function createUnlockWorkspace(): { dir: string; graphId: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tchain-p3-unlock-"));
  dirs.push(dir);
  initWorkspace(dir);

  const graphId = "unlock-flow";
  const graph: Graph = {
    schemaVersion: 1,
    id: graphId,
    title: "P3 Unlock Flow",
    nodes: [
      { id: "Q_EGRESS_GW", type: "task", title: "代理网关", status: "active" },
      { id: "Q_OTHER_PRE", type: "task", title: "另一前置", status: "todo" },
      { id: "Q_CRAWL_6", type: "task", title: "巨潮列表适配器", status: "todo" },
      { id: "Q_CRAWL_7", type: "task", title: "巨潮文档适配器", status: "todo" },
      { id: "Q_JOIN", type: "task", title: "双前置汇合任务", status: "todo" },
      { id: "Q_PARKED", type: "task", title: "搁置任务", status: "parked" },
      { id: "Q_DISCARDED", type: "task", title: "废弃任务", status: "discarded" }
    ],
    edges: [
      { source: "Q_EGRESS_GW", target: "Q_CRAWL_6", kind: "depends_on" },
      { source: "Q_EGRESS_GW", target: "Q_CRAWL_7", kind: "depends_on" },
      { source: "Q_EGRESS_GW", target: "Q_JOIN", kind: "depends_on" },
      { source: "Q_OTHER_PRE", target: "Q_JOIN", kind: "depends_on" },
      { source: "Q_EGRESS_GW", target: "Q_PARKED", kind: "depends_on" },
      { source: "Q_EGRESS_GW", target: "Q_DISCARDED", kind: "depends_on" }
    ]
  };

  fs.writeFileSync(
    path.join(dir, `.thoughtchain/graphs/${graphId}.tgraph.json`),
    serializeGraph(graph),
    "utf8"
  );
  return { dir, graphId };
}

afterEach(async () => {
  for (const s of servers.splice(0)) {
    await s.close();
  }
  for (const d of dirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("Patch apply newlyUnlockedNodes linkage (P3)", () => {
  it("computes newlyUnlockedNodes in applyPatchById for done transition and blocking edge removal", async () => {
    const { dir, graphId } = createUnlockWorkspace();

    const p1 = await proposePatch({
      workspaceRoot: dir,
      graphId,
      title: "完成代理网关",
      rationale: "完成前置节点并解锁下游",
      author: "test",
      ops: [{ op: "update_node", id: "Q_EGRESS_GW", set: { status: "done" } }]
    });

    const applied1 = await applyPatchById({
      workspaceRoot: dir,
      patchId: p1.patch.id
    });

    expect(applied1.newlyUnlockedNodes).toEqual([
      { id: "Q_CRAWL_6", title: "巨潮列表适配器" },
      { id: "Q_CRAWL_7", title: "巨潮文档适配器" }
    ]);

    // Removing the remaining blocking edge unlocks Q_JOIN
    const p2 = await proposePatch({
      workspaceRoot: dir,
      graphId,
      title: "移除冗余阻塞边",
      rationale: "解耦 Q_OTHER_PRE -> Q_JOIN",
      author: "test",
      ops: [{ op: "remove_edge", source: "Q_OTHER_PRE", target: "Q_JOIN" }]
    });

    const applied2 = await applyPatchById({
      workspaceRoot: dir,
      patchId: p2.patch.id
    });

    expect(applied2.newlyUnlockedNodes).toEqual([
      { id: "Q_JOIN", title: "双前置汇合任务" }
    ]);
  });

  it("respects partial `only` op selection when calculating newlyUnlockedNodes", async () => {
    const { dir, graphId } = createUnlockWorkspace();

    const proposed = await proposePatch({
      workspaceRoot: dir,
      graphId,
      title: "修改标题并置完成",
      rationale: "部分勾选测试",
      author: "test",
      ops: [
        { op: "update_node", id: "Q_CRAWL_6", set: { title: "巨潮列表适配器 v2" } },
        { op: "update_node", id: "Q_EGRESS_GW", set: { status: "done" } }
      ]
    });

    // Apply only the title rename (index 0), skipping the status=done op (index 1)
    const applied = await applyPatchById({
      workspaceRoot: dir,
      patchId: proposed.patch.id,
      only: [0]
    });

    expect(applied.newlyUnlockedNodes).toEqual([]);
  });

  it("returns newlyUnlockedNodes from HTTP POST /patches/:patchId/apply", async () => {
    const { dir, graphId } = createUnlockWorkspace();
    const server = await startWorkbenchServer({
      workspaceRoot: dir,
      port: nextPort++,
      watch: false
    });
    servers.push(server);

    const proposed = await proposePatch({
      workspaceRoot: dir,
      graphId,
      title: "HTTP 审批完成代理网关",
      rationale: "验证 HTTP 响应携带 newlyUnlockedNodes",
      author: "test",
      ops: [{ op: "update_node", id: "Q_EGRESS_GW", set: { status: "done" } }]
    });

    const wsRes = await fetch(new URL("/api/workspaces", server.url));
    const wsBody = (await wsRes.json()) as {
      ok: boolean;
      workspaces: Array<{ id: string }>;
    };
    const wsId = wsBody.workspaces[0]!.id;
    const res = await fetch(
      new URL(
        `/api/workspaces/${encodeURIComponent(wsId)}/graphs/${encodeURIComponent(graphId)}/patches/${encodeURIComponent(proposed.patch.id)}/apply`,
        server.url
      ),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      }
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      newlyUnlockedNodes: Array<{ id: string; title: string }>;
    };
    expect(body.ok).toBe(true);
    expect(body.newlyUnlockedNodes).toEqual([
      { id: "Q_CRAWL_6", title: "巨潮列表适配器" },
      { id: "Q_CRAWL_7", title: "巨潮文档适配器" }
    ]);
  });
});
