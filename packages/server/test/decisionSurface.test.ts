import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  applyOps,
  applySelectedPatchOps,
  hashGraph,
  preparePatchOps,
  serializeGraph,
  type Graph,
  type PatchFile
} from "@tchain/core";
import { ensureWorkspaceService, type WorkspaceService } from "../src/service.js";
import { initWorkspace } from "../src/workspace.js";

const T15 = "2026-12-15T08:00:00.000Z";
const T18 = "2026-12-18T12:19:15.000Z";

const dirs: string[] = [];
const services: WorkspaceService[] = [];
const clients: Client[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
  for (const s of services.splice(0)) {
    await s.server?.close();
  }
  for (const d of dirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

function setupWorkspaceWithSnapshots(): { dir: string; histDir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tchain-n14-surface-"));
  dirs.push(dir);
  initWorkspace(dir);

  const rev72: Graph = {
    schemaVersion: 1,
    id: "ann",
    title: "公告替代",
    nodes: [
      { id: "Q8", type: "decision", title: "500 股基线", status: "done" },
      { id: "Q4", type: "milestone", title: "一期交付", status: "todo" },
      { id: "V_CN", type: "task", title: "巨潮真测", status: "todo" },
      { id: "V_FIN", type: "task", title: "财报真测", status: "todo" }
    ],
    edges: [
      { source: "V_CN", target: "Q4", kind: "depends_on" },
      { source: "V_FIN", target: "Q4", kind: "depends_on" }
    ]
  };

  const rev73 = applyOps(rev72, [
    { op: "update_node", id: "Q8", set: { title: "一期定标：100 股冷热启动", conclusion: "500 股仅作历史对照" } }
  ]).graph;

  const rev92 = rev73;
  const rev93 = applyOps(rev92, [
    { op: "add_node", node: { id: "Q_VERIFY_100", type: "task", title: "100 股联合验证", status: "todo" } },
    { op: "remove_edge", source: "V_CN", target: "Q4" },
    { op: "remove_edge", source: "V_FIN", target: "Q4" },
    { op: "add_edge", source: "V_CN", target: "Q_VERIFY_100", kind: "depends_on" },
    { op: "add_edge", source: "V_FIN", target: "Q_VERIFY_100", kind: "depends_on" },
    { op: "add_edge", source: "Q_VERIFY_100", target: "Q4", kind: "depends_on" }
  ]).graph;

  const patch: PatchFile = {
    id: "backfill",
    graphId: "ann",
    baseHash: hashGraph(rev93),
    title: "补录决定",
    author: "test",
    rationale: "",
    createdAt: T18,
    state: "pending",
    diagnostics: [],
    ops: preparePatchOps(rev93, []).ops,
    recordPlan: {
      requestId: "backfill",
      groups: [],
      records: [
        {
          key: "est",
          type: "basis",
          kind: "estimate",
          source: "estimate",
          targets: [{ nodeId: "Q8" }],
          statement: "500 股只是早期自选负载测算参考值。"
        },
        {
          key: "meeting",
          type: "basis",
          kind: "reported",
          source: "reported",
          targets: [{ nodeId: "Q4" }],
          statement: "上级希望尽快出效果给老板看。"
        },
        {
          key: "d9",
          type: "decision",
          source: "owner",
          occurredAt: "2026-12-15",
          targets: [{ nodeId: "Q8" }],
          topic: "D9 · 一期容量承诺",
          scope: "一期",
          choice: "accept",
          needsChanges: false,
          basedOn: ["est"],
          statement: "一期单批 100 股冷热启动，500 股退回历史对照。",
          reason: "基于单账号吞吐测算，先让两路跑通。"
        },
        {
          key: "v1",
          type: "decision",
          source: "owner",
          occurredAt: "2026-12-18",
          targets: [{ nodeId: "Q4" }],
          topic: "首次展示条件",
          scope: "一期",
          choice: "accept",
          needsChanges: false,
          statement: "两路跑通即可展示，规模暂缓。"
        },
        {
          key: "v2",
          type: "decision",
          source: "owner",
          occurredAt: "2026-12-18",
          targets: [{ nodeId: "Q4" }, { nodeId: "Q8" }, { nodeId: "Q_VERIFY_100" }],
          topic: "首次展示条件",
          scope: "一期",
          choice: "accept",
          needsChanges: false,
          basedOn: ["meeting"],
          replaces: "v1",
          statement: "先完成 100 股联合验证再向老板展示。",
          reason: "负责人将容量保障提前到首展之前，取代旧口径。"
        }
      ]
    }
  };
  const current = applySelectedPatchOps(rev93, patch, [0, 1, 2, 3, 4], {
    now: T18,
    beforeRev: 93
  }).graph;

  fs.writeFileSync(
    path.join(dir, ".thoughtchain", "graphs", "ann.tgraph.json"),
    serializeGraph(current),
    "utf8"
  );

  const histDir = path.join(dir, ".thoughtchain", "history", "ann");
  fs.mkdirSync(histDir, { recursive: true });
  const writeRev = (rev: number, g: Graph) => {
    fs.writeFileSync(
      path.join(histDir, `rev-${String(rev).padStart(4, "0")}.json`),
      serializeGraph(g),
      "utf8"
    );
  };
  writeRev(72, rev72);
  writeRev(73, rev73);
  writeRev(92, rev92);
  writeRev(93, rev93);
  const emptyCounts = {
    addNode: 0,
    updateNode: 0,
    removeNode: 0,
    addEdge: 0,
    removeEdge: 0,
    totalOps: 0
  };
  fs.writeFileSync(
    path.join(histDir, "index.json"),
    JSON.stringify(
      [
        { rev: 72, at: T15, source: "patch", title: "D9 前", counts: emptyCounts, hash: hashGraph(rev72) },
        { rev: 73, at: "2026-12-15T08:30:00.000Z", source: "patch", title: "D9 后", counts: emptyCounts, hash: hashGraph(rev73) },
        { rev: 92, at: "2026-12-18T10:14:37.000Z", source: "patch", title: "插入 Q_VERIFY_100 前", counts: emptyCounts, hash: hashGraph(rev92) },
        { rev: 93, at: T18, source: "patch", title: "补录前", counts: emptyCounts, hash: hashGraph(rev93) }
      ],
      null,
      2
    ),
    "utf8"
  );

  return { dir, histDir };
}

describe("N14_SURFACE server HTTP + MCP cross-surface alignment", () => {
  it("aligns the same Q4 & D9 case across sidebar context, Markdown, JSON, and MCP, and handles B04 snapshot deletion", async () => {
    const { dir, histDir } = setupWorkspaceWithSnapshots();
    const service = await ensureWorkspaceService({ workspaceRoot: dir, port: 19740, watch: false });
    services.push(service);

    const client = new Client({ name: "n14-surface-test", version: "1.0.0" });
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(service.mcpUrl)));

    // 1. Sidebar context API (expandDecisions=1) includes decisionHistory with snapshots
    const ctxResp = await fetch(`${service.url}api/graphs/ann/context?node=Q4&expandDecisions=1`);
    const ctxJson = (await ctxResp.json()) as any;
    expect(ctxJson.ok).toBe(true);
    expect(ctxJson.data.decisionHistory.hasDecisionHistory).toBe(true);
    const q4Topic = ctxJson.data.decisionHistory.topics[0];
    expect(q4Topic.topic).toBe("首次展示条件");
    expect(q4Topic.versions).toHaveLength(2);
    expect(q4Topic.currentVersion.directBasis).toHaveLength(1);
    expect(q4Topic.currentVersion.relatedBackground[0].topic).toBe("D9 · 一期容量承诺");
    expect(q4Topic.currentVersion.effects[0].attribution).toBe("concurrent");
    expect(q4Topic.currentVersion.effects[0].effect.addedNodeIds).toEqual(["Q_VERIFY_100"]);

    // Normal MCP get_node_context omits decisionHistory (keeps handoff compact)
    const mcpCtxRaw = await client.callTool({
      name: "get_node_context",
      arguments: { graphId: "ann", nodeId: "Q4", format: "json" }
    });
    const mcpCtxJson = JSON.parse((mcpCtxRaw.content as Array<{ text: string }>)[0]!.text);
    expect(mcpCtxJson.data.decisionHistory).toBeUndefined();

    // 2. HTTP activity Markdown (default leader) & JSON & agent mode
    const actMdResp = await fetch(
      `${service.url}api/graphs/ann/activity?since=2026-12-12&until=2026-12-19&format=md`
    );
    const actMd = (await actMdResp.json()) as any;
    expect(actMd.ok).toBe(true);
    expect(actMd.text).toContain("## 关键取舍");
    expect(actMd.text).toContain("### 本周拍板（1）");
    expect(actMd.text).toContain("### 本周补录（1）");
    expect(actMd.text).toContain("### 本周落实（0）");
    expect(actMd.text).toContain("原因未记录");
    expect(actMd.text).toContain("依据为测算，未实测");
    expect(actMd.text).toContain("Q_VERIFY_100");
    expect(actMd.text).not.toContain("同期变化");
    expect(actMd.text).not.toContain("无法判断");

    const actAgentResp = await fetch(
      `${service.url}api/graphs/ann/activity?since=2026-12-12&until=2026-12-19&format=md&audience=agent`
    );
    const actAgent = (await actAgentResp.json()) as any;
    expect(actAgent.text).toContain("[同期变化，未计入实施效果]");

    const badAudience = await fetch(`${service.url}api/graphs/ann/activity?audience=invalid`);
    expect(badAudience.status).toBe(400);

    // 3. MCP get_graph_activity matches HTTP JSON & Markdown
    const mcpActJsonRaw = await client.callTool({
      name: "get_graph_activity",
      arguments: { graphId: "ann", since: "2026-12-12", until: "2026-12-19", format: "json" }
    });
    const mcpActJson = JSON.parse((mcpActJsonRaw.content as Array<{ text: string }>)[0]!.text);
    expect(mcpActJson.data.keyTradeoffs.buckets.decided[0].topic).toBe("首次展示条件");
    expect(mcpActJson.data.keyTradeoffs.buckets.backfilled[0].topic).toBe("D9 · 一期容量承诺");
    expect(mcpActJson.data.keyTradeoffs.buckets.backfilled[0].basisOnlyEstimates).toBe(true);
    expect(mcpActJson.data.keyTradeoffs.reviewCues).toHaveLength(1);

    const mcpActMdRaw = await client.callTool({
      name: "get_graph_activity",
      arguments: { graphId: "ann", since: "2026-12-12", until: "2026-12-19", format: "md" }
    });
    const mcpActMd = (mcpActMdRaw.content as Array<{ text: string }>)[0]!.text;
    expect(mcpActMd).toContain("关键取舍");
    expect(mcpActMd).not.toContain("同期变化");

    // 4. B04: Delete rev-0092.json -> Q4 degrades to undetermined in sidebar while D9 stays intact
    fs.unlinkSync(path.join(histDir, "rev-0092.json"));
    const degradedCtx = (await (
      await fetch(`${service.url}api/graphs/ann/context?node=Q4&expandDecisions=1`)
    ).json()) as any;
    expect(degradedCtx.data.decisionHistory.topics[0].currentVersion.effects[0].attribution).toBe(
      "undetermined"
    );

    const degradedD9 = (await (
      await fetch(`${service.url}api/graphs/ann/context?node=Q8&expandDecisions=1`)
    ).json()) as any;
    const d9Topic = degradedD9.data.decisionHistory.topics.find((t: any) =>
      t.topic.startsWith("D9")
    );
    expect(d9Topic.currentVersion.effects[0].attribution).toBe("concurrent");
  });
});
