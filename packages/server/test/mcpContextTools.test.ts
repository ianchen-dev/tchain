import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Graph } from "@tchain/core";
import { ensureWorkspaceService, type WorkspaceService } from "../src/service.js";
import { initWorkspace } from "../src/workspace.js";

const dirs: string[] = [];
const services: WorkspaceService[] = [];
const clients: Client[] = [];

function writeGraph(dir: string, graph: Graph): void {
  fs.writeFileSync(
    path.join(dir, ".thoughtchain", "graphs", `${graph.id}.tgraph.json`),
    `${JSON.stringify(graph, null, 2)}\n`,
    "utf8"
  );
}

function makeWorkspaceWithMultiGraphs(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tchain-mcp-ctx-"));
  dirs.push(dir);
  initWorkspace(dir);

  const g1: Graph = {
    schemaVersion: 1,
    id: "announcement-source-replacement",
    title: "任务10：公告数据源替代与流程接入",
    nodes: [
      { id: "Q", type: "goal", title: "替代公告数据源", status: "active" },
      { id: "Q1", parentId: "Q", type: "decision", title: "不购买Gangtise", status: "done" },
      {
        id: "Q6",
        parentId: "Q",
        type: "decision",
        title: "公告分类体系决策",
        description: "第一行说明\n第二行说明",
        conclusion: "保留双方案对比",
        metrics: [{ label: "成本", value: "0元", tone: "positive" }]
      },
      {
        id: "Q6_1",
        parentId: "Q6",
        type: "option",
        title: "巨潮自带分类",
        status: "todo"
      },
      {
        id: "Q6_2",
        parentId: "Q6",
        type: "option",
        title: "自研分类规则",
        status: "parked",
        statusNote: "成本高暂缓"
      },
      {
        id: "Q6_2_TASK",
        parentId: "Q6_2",
        type: "task",
        title: "标注样本",
        status: "blocked",
        statusNote: "等分类方案确认"
      },
      {
        id: "Q_COMPAT_1",
        parentId: "Q",
        type: "task",
        title: "冻结巨潮单源公告持久化 Schema",
        status: "todo"
      }
    ],
    edges: [
      { source: "Q1", target: "Q6_1", kind: "depends_on" },
      { source: "Q6_1", target: "Q_COMPAT_1", kind: "depends_on" }
    ]
  };

  const g2: Graph = {
    schemaVersion: 1,
    id: "news-pipeline",
    title: "快讯管线",
    nodes: [
      { id: "N1", type: "goal", title: "快讯接入", status: "active" },
      {
        id: "N_REF_Q6",
        parentId: "N1",
        type: "task",
        title: "参考 Q6 分类口径做快讯映射",
        status: "todo"
      }
    ],
    edges: []
  };

  writeGraph(dir, g1);
  writeGraph(dir, g2);
  fs.writeFileSync(
    path.join(dir, ".thoughtchain", "graphs", "broken.tgraph.json"),
    "{invalid json",
    "utf8"
  );

  return dir;
}

async function connectService(dir: string): Promise<{ service: WorkspaceService; client: Client }> {
  const service = await ensureWorkspaceService({
    workspaceRoot: dir,
    port: 18450,
    watch: false
  });
  services.push(service);
  const client = new Client({ name: "mcp-ctx-test", version: "1.0.0" });
  clients.push(client);
  await client.connect(new StreamableHTTPClientTransport(new URL(service.mcpUrl)));
  return { service, client };
}

function parseJsonResult(res: Awaited<ReturnType<Client["callTool"]>>) {
  return JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
}

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
  for (const s of services.splice(0)) {
    await s.server?.close();
  }
  for (const d of dirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("MCP context metadata, get_nodes, and cross-graph search_nodes", () => {
  it("passes workspaceId into get_node_context and includes subtree external edges", async () => {
    const dir = makeWorkspaceWithMultiGraphs();
    const { client } = await connectService(dir);

    const mdRes = await client.callTool({
      name: "get_node_context",
      arguments: {
        graphId: "announcement-source-replacement",
        nodeId: "Q6",
        format: "md"
      }
    });
    const mdText = (mdRes.content as Array<{ text: string }>)[0]!.text;
    expect(mdText).toMatch(
      /> `workspace`: `[^`]+` \| `graphId`: `announcement-source-replacement` \| `nodeId`: `Q6` \| `type`: `decision` \| `status`: `todo`/
    );
    expect(mdText).toContain("子树对外边摘要");
    expect(mdText).toContain("Q_COMPAT_1 冻结巨潮单源公告持久化 Schema [todo]");

    const jsonRes = parseJsonResult(
      await client.callTool({
        name: "get_node_context",
        arguments: {
          graphId: "announcement-source-replacement",
          nodeId: "Q6",
          format: "json"
        }
      })
    );
    expect(jsonRes.ok).toBe(true);
    expect(jsonRes.data.workspaceId).toBe(jsonRes.workspaceId);
    expect(jsonRes.data.currentAndNeighbors.subtreeExternalEdges.outgoing).toHaveLength(1);
  });

  it("batch-reads raw nodes, derived fields, edges, notFoundIds, fields subset, and pendingPatches via get_nodes", async () => {
    const dir = makeWorkspaceWithMultiGraphs();
    const { client } = await connectService(dir);

    // Full batch read with duplicate + missing IDs
    const batch = parseJsonResult(
      await client.callTool({
        name: "get_nodes",
        arguments: {
          graphId: "announcement-source-replacement",
          nodeIds: ["Q6", "Q6_2_TASK", "Q6", "DOES_NOT_EXIST"]
        }
      })
    );

    expect(batch.ok).toBe(true);
    expect(batch.graphId).toBe("announcement-source-replacement");
    expect(batch.graphHash).toMatch(/^sha256:/);
    expect(batch.notFoundIds).toEqual(["DOES_NOT_EXIST"]);
    expect(batch.pendingPatches).toBeUndefined();
    expect(batch.nodes).toHaveLength(2);

    const q6 = batch.nodes[0];
    expect(q6.id).toBe("Q6");
    expect(q6.raw.description).toBe("第一行说明\n第二行说明");
    expect(q6.raw.metrics).toEqual([{ label: "成本", value: "0元", tone: "positive" }]);
    expect(q6.derived).toEqual({
      effectiveStatus: "todo",
      inheritedStatusFrom: null,
      isContainer: true,
      childrenIds: ["Q6_1", "Q6_2"]
    });
    expect(q6.edges).toEqual({
      incoming: [],
      outgoing: [],
      subtreeExternalIncoming: [{ innerNodeId: "Q6_1", source: "Q1", kind: "depends_on" }],
      subtreeExternalOutgoing: [
        { innerNodeId: "Q6_1", target: "Q_COMPAT_1", kind: "depends_on" }
      ]
    });

    const inherited = batch.nodes[1];
    expect(inherited.id).toBe("Q6_2_TASK");
    expect(inherited.derived).toEqual({
      effectiveStatus: "parked",
      inheritedStatusFrom: "Q6_2",
      isContainer: false,
      childrenIds: []
    });

    // Field subset + includeEdges: false
    const filtered = parseJsonResult(
      await client.callTool({
        name: "get_nodes",
        arguments: {
          graphId: "announcement-source-replacement",
          nodeIds: ["Q6"],
          fields: ["title", "conclusion"],
          includeEdges: false
        }
      })
    );
    expect(filtered.nodes[0].raw).toEqual({
      title: "公告分类体系决策",
      conclusion: "保留双方案对比"
    });
    expect(filtered.nodes[0].edges).toBeUndefined();

    // Pending patch touching Q6 appears in pendingPatches; unrelated query omits it
    const proposed = parseJsonResult(
      await client.callTool({
        name: "propose_graph_patch",
        arguments: {
          graphId: "announcement-source-replacement",
          title: "更新 Q6 结论",
          rationale: "测试 pendingPatches 摘要",
          ops: [{ op: "update_node", id: "Q6", set: { conclusion: "新结论" } }]
        }
      })
    );
    expect(proposed.ok).toBe(true);

    const withPending = parseJsonResult(
      await client.callTool({
        name: "get_nodes",
        arguments: {
          graphId: "announcement-source-replacement",
          nodeIds: ["Q6", "Q1"]
        }
      })
    );
    expect(withPending.pendingPatches.count).toBe(1);
    expect(withPending.pendingPatches.items[0].id).toBe(proposed.patchId);
    expect(withPending.pendingPatches.items[0].matchedNodeIds).toEqual(["Q6"]);

    const withoutPending = parseJsonResult(
      await client.callTool({
        name: "get_nodes",
        arguments: {
          graphId: "announcement-source-replacement",
          nodeIds: ["Q1"]
        }
      })
    );
    expect(withoutPending.pendingPatches).toBeUndefined();

    // Missing graph returns GRAPH_NOT_FOUND
    const missingGraph = await client.callTool({
      name: "get_nodes",
      arguments: {
        graphId: "no-such-graph",
        nodeIds: ["Q6"]
      }
    });
    expect(missingGraph.isError).toBe(true);
    expect(parseJsonResult(missingGraph).code).toBe("GRAPH_NOT_FOUND");
  });

  it("supports cross-graph search_nodes with exact ID hoisting while preserving single-graph contract", async () => {
    const dir = makeWorkspaceWithMultiGraphs();
    const { client } = await connectService(dir);

    // Single-graph search remains backward-compatible
    const single = parseJsonResult(
      await client.callTool({
        name: "search_nodes",
        arguments: {
          graphId: "announcement-source-replacement",
          query: "Q6"
        }
      })
    );
    expect(single.ok).toBe(true);
    expect(single.graphId).toBe("announcement-source-replacement");
    expect(single.scope).toBeUndefined();
    expect(single.count).toBe(4); // Q6, Q6_1, Q6_2, Q6_2_TASK

    // Workspace-wide search (graphId omitted) scans valid graphs, skips invalid, and hoists exact ID match
    const cross = parseJsonResult(
      await client.callTool({
        name: "search_nodes",
        arguments: {
          query: "q6"
        }
      })
    );
    expect(cross.ok).toBe(true);
    expect(cross.scope).toBe("workspace");
    expect(cross.scannedGraphs).toBe(2);
    expect(cross.skippedInvalidGraphs).toHaveLength(1);
    expect(cross.skippedInvalidGraphs[0].id).toBe("broken");
    expect(cross.count).toBe(5); // 4 in announcement-source-replacement + N_REF_Q6 in news-pipeline
    expect(cross.hits[0].id).toBe("Q6");
    expect(cross.hits[0].graphId).toBe("announcement-source-replacement");
    expect(cross.hits[0].graphTitle).toBe("任务10：公告数据源替代与流程接入");
    expect(cross.hits.some((h: { graphId: string; id: string }) => h.graphId === "news-pipeline" && h.id === "N_REF_Q6")).toBe(true);
  });

  it("exposes N13 L0 four-step impact review convention via MCP server instructions", async () => {
    const dir = makeWorkspaceWithMultiGraphs();
    const { client } = await connectService(dir);

    const instructions = client.getInstructions() ?? "";
    expect(instructions).toContain("反例可充分发散，进入 Patch 须充分收敛");
    expect(instructions).toContain("① 查关联");
    expect(instructions).toContain("② 想反例");
    expect(instructions).toContain("③ 查事实");
    expect(instructions).toContain("④ 做减法");
    expect(instructions).toContain("未发现值得改变行动的问题时不汇报整套排查过程");
    expect(instructions).toContain("只问最影响当前决策的一个问题");
  });
});
