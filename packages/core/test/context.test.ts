import { describe, expect, it } from "vitest";
import {
  compileContext,
  compileDispatchPrompt,
  compileNodeAnchor,
  computeSubtreeExternalEdges,
  deriveGraph,
  type Graph
} from "../src/index.js";

function makeRichGraph(): Graph {
  return {
    schemaVersion: 1,
    id: "announcement-source-replacement",
    title: "任务10：公告数据源替代与流程接入",
    nodes: [
      {
        id: "Q",
        type: "goal",
        title: "替换公告数据源并接入分析流水线",
        status: "active",
        description: "摆脱外部收费接口，建立稳定的巨潮单源公告流水线",
        attachments: [
          {
            path: "docs/arch.html",
            title: "交互式系统架构图",
            note: "远端顶层架构文档的长备注：包含多阶段迁移背景与历史版本对比，不应在折叠模式下刷屏"
          }
        ]
      },
      {
        id: "Q1",
        parentId: "Q",
        type: "decision",
        title: "不购买Gangtise数据服务",
        status: "done",
        conclusion: "放弃 Gangtise，改走巨潮公开源"
      },
      {
        id: "Q_PDF_HYBRID",
        parentId: "Q",
        type: "option",
        title: "PDF 混合解析备选分支",
        status: "parked",
        statusNote: "等吞吐需求扩大后恢复",
        attachments: Array.from({ length: 12 }, (_, idx) => ({
          path: `docs/reports/pdf-benchmark-${idx + 1}.md`,
          title: `PDF 解析实测报告 #${idx + 1}`,
          note: `第 ${idx + 1} 份非常冗长的远端实测备注，详细记录显存、吞吐与精度细节`
        }))
      },
      {
        id: "Q_PDF_CHILD",
        parentId: "Q_PDF_HYBRID",
        type: "task",
        title: "压测 MinerU 并发队列",
        status: "blocked",
        statusNote: "等待 GPU 机器"
      },
      {
        id: "Q6",
        parentId: "Q",
        type: "decision",
        title: "公告分类体系决策",
        description: "确定公告分类方案并约束下游 Schema",
        conclusion: "优先评估巨潮无层级分类与规则映射",
        statusNote: "待确认是否保留兼容字段",
        metrics: [{ label: "覆盖率", value: "98%", tone: "positive" }],
        linkedGraph: { graphId: "classification-detail", nodeId: "C1" },
        attachments: [
          {
            path: "docs/q6-classification.md",
            title: "Q6 分类方案对比",
            note: "当前节点直接附件备注：必须完整保留"
          }
        ]
      },
      {
        id: "Q6_1",
        parentId: "Q6",
        type: "option",
        title: "考虑采用：巨潮资讯自带无层级公告分类",
        status: "todo"
      },
      {
        id: "Q6_2",
        parentId: "Q6",
        type: "option",
        title: "自研多层级业务分类器",
        status: "parked",
        statusNote: "研发成本较高，暂缓"
      },
      {
        id: "Q6_1_SUB",
        parentId: "Q6_1",
        type: "task",
        title: "校验巨潮分类枚举映射表",
        status: "todo"
      },
      {
        id: "Q_COMPAT_1",
        parentId: "Q",
        type: "task",
        title: "冻结巨潮单源公告持久化 Schema",
        status: "todo"
      },
      {
        id: "Q_REVIEW",
        parentId: "Q",
        type: "task",
        title: "回审分类口径",
        status: "active"
      }
    ],
    edges: [
      { source: "Q1", target: "Q6_1", kind: "depends_on" },
      { source: "Q6_1", target: "Q6_2", kind: "flow" },
      { source: "Q6_1", target: "Q_COMPAT_1", kind: "depends_on" },
      { source: "Q6_1_SUB", target: "Q_COMPAT_1", kind: "flow" },
      { source: "Q_REVIEW", target: "Q6_1", kind: "revises" }
    ]
  };
}

describe("R1: compileContext machine-readable metadata line", () => {
  it("renders workspace, graphId, nodeId, type, status right below title", () => {
    const graph = makeRichGraph();
    const res = compileContext(graph, "Q6", {
      format: "md",
      workspaceId: "finance-news-flash"
    });

    const lines = res.text.split("\n");
    expect(lines[0]).toBe("# 上下文包：任务10：公告数据源替代与流程接入（目标节点：Q6）");
    expect(lines[1]).toBe("");
    expect(lines[2]).toBe(
      "> `workspace`: `finance-news-flash` | `graphId`: `announcement-source-replacement` | `nodeId`: `Q6` | `type`: `decision` | `status`: `todo`"
    );
    expect(res.data.workspaceId).toBe("finance-news-flash");
  });

  it("omits workspace when not provided and formats inheritedStatusFrom", () => {
    const graph = makeRichGraph();
    const res = compileContext(graph, "Q_PDF_CHILD", { format: "md" });
    const lines = res.text.split("\n");
    expect(lines[2]).toBe(
      "> `graphId`: `announcement-source-replacement` | `nodeId`: `Q_PDF_CHILD` | `type`: `task` | `status`: `parked (inherited from Q_PDF_HYBRID)`"
    );
    expect(res.data.workspaceId).toBeUndefined();
  });
});

describe("R3: subtree external edges summary", () => {
  it("aggregates cross-boundary incoming and outgoing edges for container nodes without internal edges", () => {
    const graph = makeRichGraph();
    const derived = deriveGraph(graph);
    const ext = computeSubtreeExternalEdges(derived, "Q6");

    expect(ext.incoming).toEqual([
      {
        innerNodeId: "Q6_1",
        innerNodeTitle: "考虑采用：巨潮资讯自带无层级公告分类",
        externalNodeId: "Q1",
        externalNodeTitle: "不购买Gangtise数据服务",
        externalStatus: "done",
        edgeKind: "depends_on"
      },
      {
        innerNodeId: "Q6_1",
        innerNodeTitle: "考虑采用：巨潮资讯自带无层级公告分类",
        externalNodeId: "Q_REVIEW",
        externalNodeTitle: "回审分类口径",
        externalStatus: "active",
        edgeKind: "revises"
      }
    ]);
    expect(ext.outgoing).toEqual([
      {
        innerNodeId: "Q6_1",
        innerNodeTitle: "考虑采用：巨潮资讯自带无层级公告分类",
        externalNodeId: "Q_COMPAT_1",
        externalNodeTitle: "冻结巨潮单源公告持久化 Schema",
        externalStatus: "todo",
        edgeKind: "depends_on"
      },
      {
        innerNodeId: "Q6_1_SUB",
        innerNodeTitle: "校验巨潮分类枚举映射表",
        externalNodeId: "Q_COMPAT_1",
        externalNodeTitle: "冻结巨潮单源公告持久化 Schema",
        externalStatus: "todo",
        edgeKind: "flow"
      }
    ]);

    const compiled = compileContext(graph, "Q6", { format: "md" });
    expect(compiled.data.currentAndNeighbors.subtreeExternalEdges).toEqual(ext);
    expect(compiled.text).toContain("- **子树对外边摘要（子节点跨容器连线）**：");
    expect(compiled.text).toContain(
      "  - 输入：`Q1 不购买Gangtise数据服务 [done]` --`depends_on`--> `Q6_1 考虑采用：巨潮资讯自带无层级公告分类`"
    );
    expect(compiled.text).toContain(
      "  - 输出：`Q6_1 考虑采用：巨潮资讯自带无层级公告分类` --`depends_on`--> `Q_COMPAT_1 冻结巨潮单源公告持久化 Schema [todo]`"
    );
    // Internal edge Q6_1 -> Q6_2 must not appear as external
    expect(compiled.text).not.toContain("`Q6_2 自研多层级业务分类器");
  });

  it("omits subtree external edges section for leaf nodes and containers with no external edges", () => {
    const graph = makeRichGraph();
    const leafCtx = compileContext(graph, "Q_COMPAT_1", { format: "md" });
    expect(leafCtx.data.currentAndNeighbors.subtreeExternalEdges).toEqual({
      incoming: [],
      outgoing: []
    });
    expect(leafCtx.text).not.toContain("子树对外边摘要");

    const isolatedContainerCtx = compileContext(graph, "Q_PDF_HYBRID", { format: "md" });
    expect(isolatedContainerCtx.data.currentAndNeighbors.subtreeExternalEdges).toEqual({
      incoming: [],
      outgoing: []
    });
    expect(isolatedContainerCtx.text).not.toContain("子树对外边摘要");
  });
});

describe("R4: evidence distance & remote evidence collapse", () => {
  it("tracks distance on evidencePaths and collapses remote notes + caps at 10 when enabled", () => {
    const graph = makeRichGraph();
    // Q6 has distance 0, Q (direct parent) has distance 1, Q_PDF_HYBRID (sibling of Q6 via Q) has distance 2 (actually sibling of Q6 has dist = upstreamDistance(Q6)+1 = 1! Let's check Q6_1 where Q is distance 2 and Q_PDF_HYBRID is distance 2)
    const expanded = compileContext(graph, "Q6_1", {
      format: "md",
      collapseRemoteEvidence: false
    });
    const collapsed = compileContext(graph, "Q6_1", {
      format: "md",
      collapseRemoteEvidence: true
    });

    // Q6 is direct parent of Q6_1 -> distance 1 (near)
    const q6Evidence = collapsed.data.evidencePaths.find((e) => e.nodeId === "Q6");
    expect(q6Evidence?.distance).toBe(1);
    // Q is grandparent of Q6_1 -> distance 2 (remote); Q_PDF_HYBRID is sibling of Q6 -> distance 2 (remote)
    const qEvidence = collapsed.data.evidencePaths.find((e) => e.nodeId === "Q");
    expect(qEvidence?.distance).toBe(2);
    const pdfEvidence = collapsed.data.evidencePaths.filter((e) => e.nodeId === "Q_PDF_HYBRID");
    expect(pdfEvidence).toHaveLength(12);
    expect(pdfEvidence.every((e) => e.distance === 2)).toBe(true);

    // Near evidence retains full note in collapsed mode
    expect(collapsed.text).toContain(
      "- [Q6] Q6 分类方案对比 — `docs/q6-classification.md`（当前节点直接附件备注：必须完整保留）"
    );
    // Remote evidence is collapsed into compact index without notes and capped at 10 (13 total -> 3 hidden)
    expect(collapsed.text).toContain(
      "- **远端参考证据（距离 ≥ 2，已省略备注，共 13 条）**："
    );
    expect(collapsed.text).toContain("  - [Q] 交互式系统架构图 — `docs/arch.html`");
    expect(collapsed.text).not.toContain("远端顶层架构文档的长备注");
    expect(collapsed.text).not.toContain("非常冗长的远端实测备注");
    expect(collapsed.text).toContain(
      "  - …其余 3 条远端附件已折叠，可通过 get_node_context 查看"
    );

    // Expanded mode keeps all notes and does not render collapsed header
    expect(expanded.text).not.toContain("远端参考证据");
    expect(expanded.text).toContain("远端顶层架构文档的长备注");
    expect(expanded.text).toContain("第 12 份非常冗长的远端实测备注");
    expect(collapsed.estimatedTokens).toBeLessThan(expanded.estimatedTokens);
  });
});

describe("R2: compileNodeAnchor lightweight MCP anchor", () => {
  it("compiles a compact anchor with metadata, subtree edges, and direct attachments only", () => {
    const graph = makeRichGraph();
    const anchor = compileNodeAnchor(graph, "Q6", {
      workspaceId: "finance-news-flash"
    });
    const full = compileContext(graph, "Q6", {
      workspaceId: "finance-news-flash"
    });

    // Kitchen-sink node with all fields + 4 external edges stays dramatically smaller than full context
    expect(anchor.estimatedTokens).toBeLessThan(full.estimatedTokens * 0.5);

    const lines = anchor.text.split("\n");
    expect(lines[0]).toBe("# 节点锚点：Q6 公告分类体系决策（任务10：公告数据源替代与流程接入）");
    expect(lines[2]).toBe(
      "> `workspace`: `finance-news-flash` | `graphId`: `announcement-source-replacement` | `nodeId`: `Q6` | `type`: `decision` | `status`: `todo`"
    );

    expect(anchor.text).toContain("- **所属层级**：Q 替换公告数据源并接入分析流水线 [active]");
    expect(anchor.text).toContain("- **量化指标**：覆盖率: 98%");
    expect(anchor.text).toContain("- **关联子图谱**：`classification-detail`（锚点：`C1`）");
    expect(anchor.text).toContain("- **包含子节点**：");
    expect(anchor.text).toContain("- **子树对外边摘要（子节点跨容器连线）**：");
    expect(anchor.text).toContain("Q_COMPAT_1 冻结巨潮单源公告持久化 Schema [todo]");
    expect(anchor.text).toContain("- **当前节点附件**：");
    expect(anchor.text).toContain("docs/q6-classification.md");

    // Must not include remote attachments or 6-section boilerplate
    expect(anchor.text).not.toContain("## ① 全局目标");
    expect(anchor.text).not.toContain("docs/arch.html");
    expect(anchor.text).not.toContain("pdf-benchmark-1.md");
    expect(anchor.data.attachments).toHaveLength(1);
    expect(anchor.data.attachments[0]!.distance).toBe(0);
  });

  it("keeps typical decision node anchor under 400 tokens", () => {
    const typicalGraph: Graph = {
      schemaVersion: 1,
      id: "announcement-source-replacement",
      title: "任务10：公告数据源替代与流程接入",
      nodes: [
        { id: "Q", type: "goal", title: "替换公告数据源", status: "active" },
        { id: "Q1", parentId: "Q", type: "decision", title: "不购买Gangtise数据服务", status: "done" },
        {
          id: "Q6",
          parentId: "Q",
          type: "decision",
          title: "公告分类体系决策",
          description: "确认采用巨潮自带分类还是自研映射"
        },
        { id: "Q6_1", parentId: "Q6", type: "option", title: "巨潮资讯自带无层级公告分类", status: "todo" },
        { id: "Q6_2", parentId: "Q6", type: "option", title: "自研多层级业务分类器", status: "parked" },
        { id: "Q_COMPAT_1", parentId: "Q", type: "task", title: "冻结巨潮单源公告持久化 Schema", status: "todo" }
      ],
      edges: [
        { source: "Q1", target: "Q6_1", kind: "depends_on" },
        { source: "Q6_1", target: "Q_COMPAT_1", kind: "depends_on" }
      ]
    };

    const anchor = compileNodeAnchor(typicalGraph, "Q6", {
      workspaceId: "finance-news-flash"
    });
    expect(anchor.estimatedTokens).toBeLessThan(400);
    expect(anchor.text).toContain("Q_COMPAT_1 冻结巨潮单源公告持久化 Schema [todo]");
  });

  it("supports json output and throws on unknown nodeId", () => {
    const graph = makeRichGraph();
    const jsonRes = compileNodeAnchor(graph, "Q6", {
      format: "json",
      workspaceId: "finance-news-flash"
    });
    const parsed = JSON.parse(jsonRes.text);
    expect(parsed.workspaceId).toBe("finance-news-flash");
    expect(parsed.targetNodeId).toBe("Q6");
    expect(parsed.subtreeExternalEdges.outgoing).toHaveLength(2);

    expect(() => compileNodeAnchor(graph, "MISSING")).toThrow(/Node not found/);
  });
});

describe("compileDispatchPrompt (P2 node one-click dispatch)", () => {
  it("generates first-line tchain-dispatch anchor, quadruple, and all 3 execution constraints", () => {
    const graph = makeRichGraph();
    const res = compileDispatchPrompt(graph, "Q_COMPAT_1", {
      workspaceId: "finance-news-flash"
    });

    const firstLine = res.text.split("\n")[0];
    expect(firstLine).toBe(
      "> `tchain-dispatch`: `finance-news-flash` / `announcement-source-replacement` / `Q_COMPAT_1`"
    );
    expect(res.text).toContain("请推进 tchain 节点任务：**Q_COMPAT_1**（冻结巨潮单源公告持久化 Schema）");
    expect(res.text).toContain(
      'get_node_context(workspace="finance-news-flash", graphId="announcement-source-replacement", nodeId="Q_COMPAT_1")'
    );
    expect(res.text).toContain("补齐必要单元测试并运行验证");
    expect(res.text).toContain("不要直接编辑 `.tgraph.json`");
    expect(res.text).toContain("propose_graph_patch");
    expect(res.data).toMatchObject({
      workspaceId: "finance-news-flash",
      graphId: "announcement-source-replacement",
      nodeId: "Q_COMPAT_1",
      nodeTitle: "冻结巨潮单源公告持久化 Schema",
      effectiveStatus: "todo"
    });
    expect(res.estimatedTokens).toBeGreaterThan(20);
  });

  it("appends optional customNote, handles missing workspaceId, and throws on unknown nodeId", () => {
    const graph = makeRichGraph();
    const withNote = compileDispatchPrompt(graph, "Q_COMPAT_1", {
      workspaceId: "finance-news-flash",
      customNote: "  优先兼容 SQLite 与 Postgres 字段类型  "
    });
    expect(withNote.text).toContain("补充说明：\n优先兼容 SQLite 与 Postgres 字段类型");
    expect(withNote.data.customNote).toBe("优先兼容 SQLite 与 Postgres 字段类型");

    const withoutWs = compileDispatchPrompt(graph, "Q_COMPAT_1");
    expect(withoutWs.text).toContain("`graphId`: `announcement-source-replacement`");
    expect(withoutWs.text).toContain(
      'get_node_context(graphId="announcement-source-replacement", nodeId="Q_COMPAT_1")'
    );
    expect(withoutWs.data.dispatchAnchor).toBeUndefined();

    expect(() => compileDispatchPrompt(graph, "UNKNOWN_NODE")).toThrow(/Node not found/);
  });
});
