import { describe, expect, it } from "vitest";
import {
  compileDecouplingBrief,
  compilePlanningBrief,
  compileWorkspaceDecouplingBrief,
  DecouplingBriefError,
  type Graph
} from "../src/index.js";

function makeGoldenBeforeGraph(): Graph {
  return {
    schemaVersion: 1,
    id: "announcement-source-replacement",
    title: "任务10：公告数据源替代与流程接入",
    nodes: [
      {
        id: "Q",
        type: "goal",
        title: "替代 Gangtise 并保持原流程运行",
        status: "active"
      },
      {
        id: "Q1",
        parentId: "Q",
        type: "decision",
        title: "不购买 Gangtise 数据服务",
        status: "done",
        conclusion: "确认走自有替代链路"
      },
      {
        id: "Q7_3",
        parentId: "Q",
        type: "option",
        title: "生产共用公司新加坡办公主 IP",
        status: "discarded",
        statusNote: "存在办公与跨境电商资产安全风险"
      },
      {
        id: "Q7_2",
        parentId: "Q",
        type: "option",
        title: "商业动态代理池方案",
        status: "parked",
        statusNote: "当前 500 股场景无需高成本动态池"
      },
      {
        id: "Q0",
        parentId: "Q",
        type: "decision",
        title: "冻结按需负载、预算与验收口径",
        status: "active",
        description: "确定 500 股负载口径与预算边界"
      },
      {
        id: "Q_CRAWL",
        parentId: "Q",
        type: "task",
        title: "爬虫与代理采集模块"
      },
      {
        id: "Q_CRAWL_1",
        parentId: "Q_CRAWL",
        type: "task",
        title: "独立出口选型比价",
        status: "todo",
        description: "对比轻量云独立 IP 与青果长效代理"
      },
      {
        id: "Q_CRAWL_2",
        parentId: "Q_CRAWL",
        type: "task",
        title: "短期采购试用",
        status: "todo",
        description: "低成本购买 1 周试测"
      },
      {
        id: "Q_CRAWL_4",
        parentId: "Q_CRAWL",
        type: "task",
        title: "代理出口轻量冒烟验证",
        status: "todo",
        description: "验证列表与大 PDF 实际吞吐"
      },
      {
        id: "Q_CRAWL_5",
        parentId: "Q_CRAWL",
        type: "task",
        title: "限流/熔断/传输层工程化",
        status: "todo",
        description: "可配置传输层封装"
      },
      {
        id: "Q_CRAWL_6",
        parentId: "Q_CRAWL",
        type: "task",
        title: "列表适配器与兼容排查",
        status: "todo",
        description: "验证字段、东八区时间与分页兼容"
      },
      {
        id: "Q_CRAWL_7",
        parentId: "Q_CRAWL",
        type: "task",
        title: "PDF 下载适配器与校验",
        status: "todo",
        description: "下载校验与续传"
      },
      {
        id: "Q_PDF",
        parentId: "Q",
        type: "task",
        title: "云 PDF 解析模块"
      },
      {
        id: "Q_PDF_1",
        parentId: "Q_PDF",
        type: "task",
        title: "落实 MinerU 账号与 API 规格",
        status: "todo"
      },
      {
        id: "Q_PDF_2",
        parentId: "Q_PDF",
        type: "task",
        title: "实现 PDF 解析适配器",
        status: "todo"
      },
      {
        id: "Q_COMPAT_4",
        parentId: "Q",
        type: "task",
        title: "主流程采集与解析编排",
        status: "todo"
      },
      {
        id: "Q_VERIFY",
        parentId: "Q",
        type: "milestone",
        title: "全链路验收上线",
        status: "todo"
      }
    ],
    edges: [
      { source: "Q1", target: "Q0", kind: "flow" },
      { source: "Q0", target: "Q_CRAWL_1", kind: "flow" },
      { source: "Q_CRAWL_1", target: "Q_CRAWL_2", kind: "flow" },
      { source: "Q_CRAWL_2", target: "Q_CRAWL_4", kind: "flow" },
      { source: "Q_CRAWL_4", target: "Q_CRAWL_5", kind: "flow" },
      { source: "Q_CRAWL_5", target: "Q_CRAWL_6", kind: "flow" },
      { source: "Q_CRAWL_5", target: "Q_CRAWL_7", kind: "flow" },
      { source: "Q_CRAWL_6", target: "Q_COMPAT_4", kind: "depends_on" },
      { source: "Q_CRAWL_7", target: "Q_COMPAT_4", kind: "depends_on" },
      { source: "Q0", target: "Q_PDF_1", kind: "flow" },
      { source: "Q_PDF_1", target: "Q_PDF_2", kind: "flow" },
      { source: "Q_PDF_2", target: "Q_COMPAT_4", kind: "depends_on" },
      { source: "Q_COMPAT_4", target: "Q_VERIFY", kind: "flow" },
      { source: "Q_VERIFY", target: "Q0", kind: "revises" }
    ]
  };
}

function makeGoldenAfterGraph(): Graph {
  const base = makeGoldenBeforeGraph();
  const nodes = [
    ...base.nodes,
    {
      id: "Q_CRAWL_3",
      parentId: "Q_CRAWL",
      type: "milestone" as const,
      title: "一线代理并入二线配置位（汇合门禁）",
      status: "todo" as const,
      description: "验证通过后并入 proxy_url，生产失败绝不回切办公主 IP"
    }
  ];
  const edges = base.edges
    .filter(
      (e) =>
        !(e.source === "Q_CRAWL_4" && e.target === "Q_CRAWL_5") &&
        !(e.source === "Q_CRAWL_6" && e.target === "Q_COMPAT_4") &&
        !(e.source === "Q_CRAWL_7" && e.target === "Q_COMPAT_4")
    )
    .concat([
      { source: "Q0", target: "Q_CRAWL_5", kind: "flow" },
      { source: "Q_CRAWL_4", target: "Q_CRAWL_3", kind: "depends_on" },
      { source: "Q_CRAWL_6", target: "Q_CRAWL_3", kind: "depends_on" },
      { source: "Q_CRAWL_7", target: "Q_CRAWL_3", kind: "depends_on" },
      { source: "Q_CRAWL_3", target: "Q_COMPAT_4", kind: "flow" }
    ]);
  return { ...base, nodes, edges };
}

describe("compileDecouplingBrief", () => {
  it("golden case 1: identifies Q_CRAWL_4 -> Q_CRAWL_5 as top implementation bottleneck while tagging Q0 as decision_gate", () => {
    const graph = makeGoldenBeforeGraph();
    const res = compileDecouplingBrief(graph, {
      planDoc: { exists: true, path: ".thoughtchain/plans/announcement-source-replacement.md" }
    });

    expect(res.data.summary.unfinishedCount).toBe(11);
    expect(res.data.summary.maxCriticalPathLength).toBe(8);
    expect(res.data.summary.congestionLevel).toBe("high");
    expect(res.data.criticalSpines[0]?.nodeIds).toEqual([
      "Q0",
      "Q_CRAWL_1",
      "Q_CRAWL_2",
      "Q_CRAWL_4",
      "Q_CRAWL_5",
      "Q_CRAWL_6",
      "Q_COMPAT_4",
      "Q_VERIFY"
    ]);

    const crawlEdge = res.data.bottleneckEdges.find(
      (e) => e.source === "Q_CRAWL_4" && e.target === "Q_CRAWL_5"
    );
    expect(crawlEdge).toBeDefined();
    expect(crawlEdge?.sourceRiskHint).toBe("implementation_link");
    expect(crawlEdge?.criticalPathReduction).toBeGreaterThanOrEqual(2);
    expect(crawlEdge?.shiftedDownstreamCount).toBe(5);
    expect(crawlEdge?.newlyReadyNodeIds).toEqual(["Q_CRAWL_5"]);
    expect(crawlEdge?.onCriticalSpine).toBe(true);

    // Decision gate risk hint for Q0
    const q0Chokepoint = res.data.chokepointNodes.find((c) => c.id === "Q0");
    expect(q0Chokepoint?.riskHint).toBe("decision_gate");
    expect(q0Chokepoint?.strictlyGatedCount).toBe(10);

    const crawl4Chokepoint = res.data.chokepointNodes.find((c) => c.id === "Q_CRAWL_4");
    expect(crawl4Chokepoint?.riskHint).toBe("implementation_link");
    expect(crawl4Chokepoint?.strictlyGatedCount).toBe(3);

    // Post-gate parallel branches after shared L0 gate Q0
    expect(res.data.parallelLanes).toHaveLength(1);
    // Downstream Q_COMPAT_4 joins them, so post-gate still joins via Q_COMPAT_4;
    // verify markdown renders all 7 sections + optional planDoc hint + two-question rule
    expect(res.text).toContain("## ① 全局目标、已拍板前提与避坑约束");
    expect(res.text).toContain("## ② 并行度体检与关键路径骨架");
    expect(res.text).toContain("## ③ 高杠杆瓶颈边与单点门神（反事实增益排行）");
    expect(res.text).toContain("## ④ 现有并行支流画像");
    expect(res.text).toContain("## ⑤ 未完成任务明细");
    expect(res.text).toContain("## ⑥ 未完成原始依赖边表");
    expect(res.text).toContain("## ⑦ 任务与架构解耦自审与两阶段提案规约");
    expect(res.text).toContain("沉没成本测试");
    expect(res.text).toContain("接口替换测试");
    expect(res.text).toContain("局部 Mermaid 拓扑前后对照规范");
    expect(res.text).toContain("两张独立的 Mermaid `flowchart LR` 代码块");
    expect(res.text).toContain("严禁在本轮直接调用 `propose_graph_patch`");
    expect(res.text).toContain("既有执行剧本（可选参考）");

    // Cross-tool nudge from planBrief
    const planRes = compilePlanningBrief(graph);
    expect(planRes.data.decouplingHint).toBeDefined();
    expect(planRes.data.decouplingHint?.maxCriticalPathLength).toBe(8);
    expect(planRes.text).toContain("get_decoupling_brief");
  });

  it("golden case 2: verifies critical path drops and old bottleneck disappears after decoupling with join gate", () => {
    const before = compileDecouplingBrief(makeGoldenBeforeGraph());
    const after = compileDecouplingBrief(makeGoldenAfterGraph());

    expect(after.data.summary.maxCriticalPathLength).toBeLessThan(
      before.data.summary.maxCriticalPathLength
    );
    expect(after.data.summary.maxCriticalPathLength).toBe(7);
    expect(
      after.data.bottleneckEdges.some(
        (e) => e.source === "Q_CRAWL_4" && e.target === "Q_CRAWL_5"
      )
    ).toBe(false);
    expect(after.data.summary.avgParallelWidth).toBeGreaterThan(
      before.data.summary.avgParallelWidth
    );
  });

  it("golden case 3: exposes coarse container-to-container dam edges and computes counterfactual leaf gain", () => {
    const graph: Graph = {
      schemaVersion: 1,
      id: "container-dam",
      title: "容器级大坝边测试",
      nodes: [
        { id: "C1", type: "task", title: "上游模块" },
        { id: "A1", parentId: "C1", type: "task", title: "步骤1", status: "todo" },
        { id: "A2", parentId: "C1", type: "task", title: "步骤2", status: "todo" },
        { id: "A3", parentId: "C1", type: "task", title: "收尾文档", status: "todo" },
        { id: "C2", type: "task", title: "下游模块" },
        { id: "B1", parentId: "C2", type: "task", title: "核心开发1", status: "todo" },
        { id: "B2", parentId: "C2", type: "task", title: "核心开发2", status: "todo" },
        { id: "B3", parentId: "C2", type: "task", title: "核心开发3", status: "todo" }
      ],
      edges: [
        { source: "A1", target: "A2", kind: "flow" },
        { source: "A2", target: "A3", kind: "flow" },
        { source: "C1", target: "C2", kind: "depends_on" }
      ]
    };

    const res = compileDecouplingBrief(graph);
    expect(res.data.summary.coarseContainerEdgeCount).toBe(1);
    expect(res.data.coarseContainerEdges).toHaveLength(1);
    const dam = res.data.coarseContainerEdges[0]!;
    expect(dam.source).toBe("C1");
    expect(dam.target).toBe("C2");
    expect(dam.expandedLeafEdgeCount).toBe(9);
    expect(dam.sourceTailLeafIds[0]).toBe("A3");
    expect(dam.targetEntryLeafIds).toEqual(["B1", "B2", "B3"]);
    expect(dam.criticalPathReduction).toBe(1);
    expect(dam.shiftedDownstreamCount).toBe(3);

    const top = res.data.bottleneckEdges[0]!;
    expect(top.source).toBe("C1");
    expect(top.target).toBe("C2");
    expect(top.isCoarseContainerEdge).toBe(true);
    expect(top.newlyReadyNodeIds).toEqual(["B1", "B2", "B3"]);
  });

  it("handles redundant edges safely without false counterfactual gain", () => {
    const graph: Graph = {
      schemaVersion: 1,
      id: "redundant-edge",
      title: "冗余边测试",
      nodes: [
        { id: "C1", type: "task", title: "上游容器" },
        { id: "A1", parentId: "C1", type: "task", title: "子任务A1", status: "todo" },
        { id: "B1", type: "task", title: "下游B1", status: "todo" }
      ],
      edges: [
        { source: "C1", target: "B1", kind: "flow" },
        { source: "A1", target: "B1", kind: "depends_on" }
      ]
    };

    const res = compileDecouplingBrief(graph);
    // Removing either single raw edge still leaves the other raw edge supporting A1 -> B1
    expect(res.data.bottleneckEdges).toHaveLength(0);
    expect(res.data.coarseContainerEdges).toHaveLength(1);
    expect(res.data.coarseContainerEdges[0]?.shiftedDownstreamCount).toBe(0);
  });

  it("surfaces post-gate parallel branches when a single L0 gate fans out to independent streams", () => {
    const graph: Graph = {
      schemaVersion: 1,
      id: "fanout-streams",
      title: "公共门禁分流测试",
      nodes: [
        { id: "G0", type: "decision", title: "总口径门禁", status: "active" },
        { id: "L1", type: "task", title: "左线1", status: "todo" },
        { id: "L2", type: "task", title: "左线2", status: "todo" },
        { id: "R1", type: "task", title: "右线1", status: "todo" },
        { id: "R2", type: "task", title: "右线2", status: "todo" }
      ],
      edges: [
        { source: "G0", target: "L1", kind: "flow" },
        { source: "L1", target: "L2", kind: "flow" },
        { source: "G0", target: "R1", kind: "flow" },
        { source: "R1", target: "R2", kind: "flow" }
      ]
    };

    const res = compileDecouplingBrief(graph);
    expect(res.data.parallelLanes).toHaveLength(1);
    expect(res.data.postGateLanes).toBeDefined();
    expect(res.data.postGateLanes?.sharedGateIds).toEqual(["G0"]);
    expect(res.data.postGateLanes?.lanes).toHaveLength(2);
    expect(res.data.criticalSpines.length).toBeGreaterThanOrEqual(2);
  });

  it("supports scopeNodeId subtree filtering, external blockers, and throws NODE_NOT_FOUND for invalid node", () => {
    const graph = makeGoldenBeforeGraph();
    const scoped = compileDecouplingBrief(graph, { scopeNodeId: "Q_CRAWL" });

    expect(scoped.data.scope).toEqual({ nodeId: "Q_CRAWL", title: "爬虫与代理采集模块" });
    expect(scoped.data.summary.unfinishedCount).toBe(6);
    expect(scoped.data.externalBlockers.map((b) => b.id)).toContain("Q0");

    expect(() =>
      compileDecouplingBrief(graph, { scopeNodeId: "NON_EXISTENT" })
    ).toThrow(DecouplingBriefError);
  });

  it("handles all-completed empty state, minimal graph, includeGuide=false, and maxTokens truncation", () => {
    const doneGraph: Graph = {
      schemaVersion: 1,
      id: "all-done",
      title: "全部完成",
      nodes: [
        { id: "A", type: "task", title: "已完成A", status: "done" },
        { id: "B", type: "task", title: "已搁置B", status: "parked", statusNote: "暂缓" }
      ],
      edges: [{ source: "A", target: "B", kind: "flow" }]
    };

    const emptyRes = compileDecouplingBrief(doneGraph);
    expect(emptyRes.data.summary.unfinishedCount).toBe(0);
    expect(emptyRes.data.summary.congestionLevel).toBe("low");
    expect(emptyRes.text).toContain("当前范围内无待执行任务");

    const noGuide = compileDecouplingBrief(makeGoldenBeforeGraph(), {
      includeGuide: false
    });
    expect(noGuide.text).not.toContain("## ⑦ 任务与架构解耦自审与两阶段提案规约");

    const tight = compileDecouplingBrief(makeGoldenBeforeGraph(), {
      maxTokens: 350
    });
    expect(tight.data.truncatedSections.length).toBeGreaterThan(0);
    expect(tight.text).toContain("## ② 并行度体检与关键路径骨架");
    expect(tight.text).toContain("## ③ 高杠杆瓶颈边与单点门神（反事实增益排行）");
  });

  it("scans entire workspace deterministically and sorts by congestion level", () => {
    const congested = makeGoldenBeforeGraph();
    const healthy: Graph = {
      schemaVersion: 1,
      id: "healthy-parallel",
      title: "健康并行图",
      nodes: [
        { id: "T1", type: "task", title: "独立任务1", status: "todo" },
        { id: "T2", type: "task", title: "独立任务2", status: "todo" },
        { id: "T3", type: "task", title: "独立任务3", status: "todo" }
      ],
      edges: []
    };

    const ws = compileWorkspaceDecouplingBrief([healthy, congested], {
      pendingPatchCounts: { "announcement-source-replacement": 2 },
      skippedGraphs: [{ file: ".thoughtchain/graphs/broken.tgraph.json", reason: "JSON error" }]
    });

    expect(ws.data.graphCount).toBe(2);
    expect(ws.data.graphs[0]?.graphId).toBe("announcement-source-replacement");
    expect(ws.data.graphs[0]?.congestionLevel).toBe("high");
    expect(ws.data.graphs[0]?.pendingPatchCount).toBe(2);
    expect(ws.data.graphs[1]?.graphId).toBe("healthy-parallel");
    expect(ws.data.graphs[1]?.congestionLevel).toBe("low");
    expect(ws.text).toContain("待审 Patch 2");
    expect(ws.text).toContain("broken.tgraph.json");
    expect(ws.text).toContain("get_decoupling_brief");
  });

  it("remains deterministic and fast on a 150-node / 200+ edge graph", () => {
    const nodes: Graph["nodes"] = [];
    const edges: Graph["edges"] = [];
    for (let i = 0; i < 150; i++) {
      nodes.push({
        id: `N${i}`,
        type: i % 15 === 0 ? "milestone" : "task",
        title: `节点 ${i}`,
        status: "todo"
      });
      if (i > 0 && i % 10 !== 0) {
        edges.push({ source: `N${i - 1}`, target: `N${i}`, kind: "flow" });
      }
      if (i >= 10 && i % 5 === 0) {
        edges.push({ source: `N${i - 10}`, target: `N${i}`, kind: "depends_on" });
      }
    }
    const bigGraph: Graph = {
      schemaVersion: 1,
      id: "large-stress",
      title: "压力测试图",
      nodes,
      edges
    };

    const t0 = Date.now();
    const r1 = compileDecouplingBrief(bigGraph, { format: "json" });
    const elapsedMs = Date.now() - t0;
    const r2 = compileDecouplingBrief(bigGraph, { format: "json" });

    expect(r1.text).toBe(r2.text);
    expect(elapsedMs).toBeLessThan(1000);
    expect(r1.data.bottleneckEdges.length).toBeGreaterThan(0);
  });
});
