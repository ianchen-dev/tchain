import fs from "node:fs";
import path from "node:path";
import ELK from "elkjs/lib/elk.bundled.js";
import { describe, expect, it } from "vitest";
import { computeTaskLanes, getDefaultCollapsed, projectGraph, type Graph } from "@tchain/core";
import { buildElkGraph, flattenElkOutput, type ElkNodeOutput } from "../src/layout/elkGraph.js";
import { estimateNodeSize, getCardWidth } from "../src/layout/sizing.js";
import { getLayoutCacheKey } from "../src/layout/layoutClient.js";

const FIXTURE_PATH = path.resolve(
  import.meta.dirname,
  "../../../fixtures/announcement-pipeline.tgraph.json"
);

function loadSampleGraph(): Graph {
  return JSON.parse(fs.readFileSync(FIXTURE_PATH, "utf8")) as Graph;
}

describe("Web ELK Layout Engine & Sizing (0 号样板 smoke tests)", () => {
  const sample = loadSampleGraph();
  const elk = new ELK();

  it("estimates taller dimensions in report view and keeps short conclusion cards at fixed base width", () => {
    const rgWs = projectGraph(sample, { view: "workspace" });
    const rgRep = projectGraph(sample, { view: "report", collapsed: [] });

    const h9Ws = rgWs.nodes.find((n) => n.id === "H9")!;
    const h9Rep = rgRep.nodes.find((n) => n.id === "H9")!;

    const sWs = estimateNodeSize(h9Ws, "workspace");
    const sRep = estimateNodeSize(h9Rep, "report");

    expect(sWs.width).toBe(320);
    expect(sRep.width).toBe(316);
    expect(sRep.height).toBeGreaterThan(sWs.height);
    expect(sWs.height).toBeGreaterThanOrEqual(78);
  });

  it("allocates the full conclusion and metrics on the workspace K2 card", () => {
    const graph = projectGraph(sample, { view: "workspace" });
    const k2 = graph.nodes.find((node) => node.id === "K2")!;
    const card = {
      ...k2,
      node: {
        ...k2.node,
        conclusion: "据业务人员反馈，私有数据库已有结构化财报数据。财报分析使用已有结构化数据。"
      }
    };

    expect(estimateNodeSize(card, "workspace")).toEqual({ width: 320, height: 146 });
  });

  it("widens cards dynamically with an upper cap for long conclusions without affecting short text", () => {
    const k2 = projectGraph(sample, { view: "workspace" }).nodes.find((node) => node.id === "K2")!;
    const shortConclusion = "短结论：已确认采用方案 A，不影响固定宽度。";
    const mediumConclusion = "这是一段中等偏长的核心结论，用于验证换行超过阈值后会平滑增加卡片宽度，改善竖向过长观感。".repeat(6);
    const hugeParagraphs = [
      "调查已完成：样本重组报告书全文12份均值489.33页、并购独立财务顾问报告15份均值311.53页、募集说明书35份均值138.17页、问询回复65份均值100.97页。",
      "1. 不依赖供应商二级分类粗过滤，采用“文档形态×体量阈值”双维度过滤与下载前/解析前/分析前三道渐进门禁，收敛为黑名单→白名单→短件默认放行→通用硬熔断四层。",
      "2. 实证纠偏①：章程全文、纯章程变更/修订对照表及其他制度文件高多空率均为0.0%，纯章程修订/对照表随全文一并在Stage 1排除；同时禁用裸词“管理办法”。",
      "3. 实证纠偏②：股权激励与员工持股移出大文件特批白名单，走默认40页上限；白名单收敛为WL-01~WL-04四类核心高影响事件，摘要检出效果与全文一致。",
      "4. 伪高多空核实：持续督导与常规审计附件高多空系复读已排除定期财报的影子重复，上述均支持按既定黑名单排除，待冻结第6.3节阈值参数并转入下一阶段。"
    ];
    const hugeConclusion = [...hugeParagraphs, ...hugeParagraphs].join("\n");

    // Short / empty conclusions stay on exact base width across views and collapse states
    expect(getCardWidth("workspace", false)).toBe(320);
    expect(getCardWidth("workspace", false, shortConclusion)).toBe(320);
    expect(getCardWidth("workspace", true, shortConclusion)).toBe(360);
    expect(getCardWidth("report", false, shortConclusion)).toBe(316);
    expect(getCardWidth("report", true, shortConclusion)).toBe(344);

    // Medium conclusions widen smoothly between base and cap
    const mediumWs = getCardWidth("workspace", false, mediumConclusion);
    const mediumRep = getCardWidth("report", false, mediumConclusion);
    expect(mediumWs).toBeGreaterThan(320);
    expect(mediumWs).toBeLessThan(560);
    expect(mediumRep).toBeGreaterThan(316);
    expect(mediumRep).toBeLessThan(600);

    // Very long conclusions hit the view-specific upper cap and reduce height
    const hugeWs = estimateNodeSize(
      { ...k2, node: { ...k2.node, conclusion: hugeConclusion } },
      "workspace"
    );
    const hugeRep = estimateNodeSize(
      { ...k2, node: { ...k2.node, conclusion: hugeConclusion } },
      "report"
    );
    expect(hugeWs.width).toBe(560);
    expect(hugeRep.width).toBe(600);

    // Many short lines that don't wrap must NOT widen the card
    const manyShortLines = Array(20).fill("短行结论").join("\n");
    expect(getCardWidth("workspace", false, manyShortLines)).toBe(320);

    // Multi-line medium lines cap at the longest unwrapped line instead of adding blank whitespace
    const mediumRepeatedLines = Array(15)
      .fill("这是一段大约二十八个汉字的条目内容测试用于验证折行上限控制")
      .join("\n");
    const repeatedWidth = getCardWidth("workspace", false, mediumRepeatedLines);
    expect(repeatedWidth).toBeGreaterThan(320);
    expect(repeatedWidth).toBeLessThan(450);

    // Report expanded container minimum width also expands for long container conclusions
    const reportContainerGraph: Graph = {
      schemaVersion: 1,
      id: "long-container",
      title: "Long container",
      nodes: [
        { id: "C", type: "goal", title: "Root", conclusion: hugeConclusion },
        { id: "Leaf", parentId: "C", type: "decision", title: "Child", status: "done" }
      ],
      edges: []
    };
    const { elkGraph } = buildElkGraph(
      projectGraph(reportContainerGraph, { view: "report", collapsed: [] })
    );
    const containerElk = elkGraph.children!.find((n) => n.id === "C")!;
    expect(containerElk.layoutOptions?.["elk.nodeSize.minimum"]).toBe("(600, 120)");
  });

  it.each(["workspace", "focus", "report"] as const)(
    "grows leaf and collapsed cards for every title and conclusion line in %s",
    (view) => {
      const node = projectGraph(sample, { view: "workspace" }).nodes.find((n) => n.id === "K2")!;
      for (const isCollapsed of [false, true]) {
        const short = { ...node, isCollapsed, node: { ...node.node, title: "标题", conclusion: "结论" } };
        const long = {
          ...short,
          node: {
            ...short.node,
            title: Array(12).fill("标题").join("\n"),
            conclusion: Array(12).fill("结论").join("\n")
          }
        };
        const shortSize = estimateNodeSize(short, view);
        const longSize = estimateNodeSize(long, view);
        expect(longSize.width).toBe(shortSize.width);
        expect(longSize.height - shortSize.height).toBe(11 * (view === "report" ? 22 + 19 : 19 + 17));
      }
    }
  );

  it("includes measured heights in layout cache keys regardless of measurement order", () => {
    const graph = projectGraph(sample, { view: "workspace" });
    const heights = new Map([["K2", 350], ["H9", 400]]);
    expect(getLayoutCacheKey(graph, heights)).not.toBe(getLayoutCacheKey(graph));
    expect(getLayoutCacheKey(graph, heights)).toBe(
      getLayoutCacheKey(graph, new Map([...heights].reverse()))
    );
    expect(getLayoutCacheKey(graph, new Map([["K2", 360], ["H9", 400]]))).not.toBe(
      getLayoutCacheKey(graph, heights)
    );
  });

  it("routes edges and sizes containers around measured card heights", async () => {
    const graph: Graph = {
      schemaVersion: 1, id: "long-text", title: "Long text",
      nodes: [
        { id: "Container", type: "goal", title: "Container" },
        { id: "a", parentId: "Container", type: "decision", title: "Long card", status: "done" },
        { id: "b", parentId: "Container", type: "decision", title: "Next card", status: "done" }
      ],
      edges: [{ source: "a", target: "b", kind: "flow" }]
    };
    const renderGraph = projectGraph(graph, { view: "workspace", collapsed: [] });
    const { elkGraph } = buildElkGraph(renderGraph, new Map([["a", 450], ["b", 1], ["Container", 180]]));
    const out = await elk.layout(elkGraph as Parameters<typeof elk.layout>[0]) as ElkNodeOutput;
    const result = flattenElkOutput(renderGraph, out, 0);
    const a = result.nodes.find((n) => n.id === "a")!;
    const b = result.nodes.find((n) => n.id === "b")!;
    const container = result.nodes.find((n) => n.id === "Container")!;
    expect(a.height).toBe(450);
    expect(a.y).toBeGreaterThanOrEqual(container.y + 180);
    expect(b.height).toBeGreaterThanOrEqual(78);
    expect(b.y).toBeGreaterThan(a.y + a.height);
    expect(container.y + container.height).toBeGreaterThan(b.y + b.height);
    expect(result.edges[0]!.points[0]!.y).toBe(a.y + a.height);
  });

  it("layouts full workspace, report, collapsed, and drilled views with valid absolute edge points in <300ms", async () => {
    const scenarios = [
      {
        name: "workspace-full",
        rg: projectGraph(sample, { view: "workspace", showDiscarded: true, showParked: true })
      },
      {
        name: "workspace-collapsed-H2-K",
        rg: projectGraph(sample, {
          view: "workspace",
          collapsed: ["H2", "K"],
          showDiscarded: false,
          showParked: false
        })
      },
      {
        name: "drill-H2",
        rg: projectGraph(sample, {
          view: "workspace",
          drillRoot: "H2",
          showDiscarded: true,
          showParked: true
        })
      },
      {
        name: "report-default",
        rg: projectGraph(sample, {
          view: "report",
          collapsed: getDefaultCollapsed(sample, "report")
        })
      }
    ];

    for (const sc of scenarios) {
      const taskLanes = computeTaskLanes(sample, {
        scopeNodeId: sc.rg.drillRoot,
        includeDone: true
      });
      const { elkGraph } = buildElkGraph(sc.rg, undefined, taskLanes);
      const t0 = performance.now();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const out = (await elk.layout(elkGraph as any)) as ElkNodeOutput;
      const ms = performance.now() - t0;

      const positioned = flattenElkOutput(sc.rg, out, ms);
      expect(positioned.nodes.length).toBe(
        sc.rg.nodes.length + sc.rg.externalStubs.length + sc.rg.capsules.length
      );
      expect(positioned.edges.length).toBe(sc.rg.edges.length);

      for (const n of positioned.nodes) {
        expect(Number.isFinite(n.x)).toBe(true);
        expect(Number.isFinite(n.y)).toBe(true);
        expect(n.width).toBeGreaterThan(0);
        expect(n.height).toBeGreaterThan(0);
      }

      for (const e of positioned.edges) {
        expect(e.points.length).toBeGreaterThanOrEqual(2);
        for (const p of e.points) {
          expect(Number.isFinite(p.x)).toBe(true);
          expect(Number.isFinite(p.y)).toBe(true);
        }
      }

      expect(ms).toBeLessThan(300);
    }
  });

  it("aligns unequal parallel branches onto the same starting line with top/left alignment", async () => {
    const baseGraph: Graph = {
      schemaVersion: 1,
      id: "parallel-start-align",
      title: "Parallel start align",
      layout: { direction: "DOWN" },
      nodes: [
        { id: "short_start", type: "task", title: "短起跑节点", status: "todo" },
        {
          id: "tall_start",
          type: "task",
          title: "高卡片独立起跑节点",
          status: "todo",
          conclusion:
            "这是一段较长的结论文本，用于确保该卡片在自由拓扑布局下的高度显著大于同层并行卡片，验证顶部对齐生效。".repeat(3)
        },
        { id: "mid", type: "task", title: "中间步骤", status: "todo" },
        { id: "join", type: "milestone", title: "汇合验收", status: "todo" }
      ],
      edges: [
        { source: "short_start", target: "mid", kind: "flow" },
        { source: "mid", target: "join", kind: "flow" },
        { source: "tall_start", target: "join", kind: "flow" }
      ]
    };

    // DOWN direction: both L0 sources align on the exact same top y
    const rgDown = projectGraph(baseGraph, { view: "workspace", collapsed: [] });
    const lanesDown = computeTaskLanes(baseGraph, { includeDone: true });
    const { elkGraph: elkDown } = buildElkGraph(rgDown, undefined, lanesDown);
    expect(elkDown.layoutOptions?.["elk.layered.layering.strategy"]).toBe("LONGEST_PATH_SOURCE");
    expect(elkDown.layoutOptions?.["elk.layered.cycleBreaking.strategy"]).toBe("GREEDY_MODEL_ORDER");

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const outDown = (await elk.layout(elkDown as any)) as ElkNodeOutput;
    const resDown = flattenElkOutput(rgDown, outDown, 0);
    const sDown = resDown.nodes.find((n) => n.id === "short_start")!;
    const tDown = resDown.nodes.find((n) => n.id === "tall_start")!;
    const mDown = resDown.nodes.find((n) => n.id === "mid")!;
    const jDown = resDown.nodes.find((n) => n.id === "join")!;
    expect(tDown.height).toBeGreaterThan(sDown.height);
    expect(sDown.y).toBe(tDown.y);
    expect(mDown.y).toBeGreaterThan(sDown.y);
    expect(jDown.y).toBeGreaterThan(mDown.y);

    // RIGHT direction: both L0 sources align on the exact same left x
    const rightGraph: Graph = { ...baseGraph, layout: { direction: "RIGHT" } };
    const rgRight = projectGraph(rightGraph, { view: "workspace", collapsed: [] });
    const lanesRight = computeTaskLanes(rightGraph, { includeDone: true });
    const { elkGraph: elkRight } = buildElkGraph(rgRight, undefined, lanesRight);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const outRight = (await elk.layout(elkRight as any)) as ElkNodeOutput;
    const resRight = flattenElkOutput(rgRight, outRight, 0);
    const sRight = resRight.nodes.find((n) => n.id === "short_start")!;
    const tRight = resRight.nodes.find((n) => n.id === "tall_start")!;
    expect(sRight.x).toBe(tRight.x);
  });

  it("orders sibling branches by task lane without reversing done-to-active sequential DAG edges", async () => {
    const graph: Graph = {
      schemaVersion: 1,
      id: "lane-order-and-dag",
      title: "Lane order and DAG direction",
      layout: { direction: "DOWN" },
      nodes: [
        { id: "S_DONE", type: "task", title: "已完成阶段容器" },
        { id: "D1", parentId: "S_DONE", type: "task", title: "历史任务1", status: "done" },
        { id: "D2", parentId: "S_DONE", type: "task", title: "历史任务2", status: "done" },
        { id: "S_NEXT", type: "task", title: "当前推进容器" },
        { id: "N_DONE", parentId: "S_NEXT", type: "task", title: "已完结子项", status: "done" },
        { id: "N_ACTIVE", parentId: "S_NEXT", type: "task", title: "进行中子项", status: "active" }
      ],
      edges: [
        { source: "D1", target: "D2", kind: "flow" },
        { source: "S_DONE", target: "S_NEXT", kind: "flow" }
      ]
    };

    const rg = projectGraph(graph, { view: "workspace", collapsed: [] });
    const taskLanes = computeTaskLanes(graph, { includeDone: true });
    const { elkGraph } = buildElkGraph(rg, undefined, taskLanes);

    // Inside S_NEXT, active lane node N_ACTIVE is ordered ahead of done lane node N_DONE
    const sNextElk = elkGraph.children!.find((n) => n.id === "S_NEXT")!;
    expect(sNextElk.children!.map((c) => c.id)).toEqual(["N_ACTIVE", "N_DONE"]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const out = (await elk.layout(elkGraph as any)) as ElkNodeOutput;
    const res = flattenElkOutput(rg, out, 0);
    const sDone = res.nodes.find((n) => n.id === "S_DONE")!;
    const sNext = res.nodes.find((n) => n.id === "S_NEXT")!;
    const nActive = res.nodes.find((n) => n.id === "N_ACTIVE")!;
    const nDone = res.nodes.find((n) => n.id === "N_DONE")!;

    // Sequential edge S_DONE -> S_NEXT must never be reversed despite S_NEXT having an earlier lane index
    expect(sNext.y).toBeGreaterThan(sDone.y + sDone.height);
    // Inside S_NEXT, N_ACTIVE sits to the left of N_DONE and both align at the same top y
    expect(nActive.x).toBeLessThan(nDone.x);
    expect(nActive.y).toBe(nDone.y);

    // Cache key incorporates taskLanes signature
    expect(getLayoutCacheKey(rg, undefined, taskLanes)).not.toBe(getLayoutCacheKey(rg));
  });

  it("estimates identical card size for legacy double-escaped newlines and real newlines", () => {
    const graph = projectGraph(sample, { view: "workspace" });
    const k2 = graph.nodes.find((node) => node.id === "K2")!;
    const realLines = [
      "已拍板（6/7项：5项同意 / 1项拒绝）：",
      "1. D4：统一单出口配置。",
      "2. D5：砍掉自建计费需求。",
      "3. D6：收敛为核心离线回归。"
    ].join("\n");
    const escapedLines = realLines.replaceAll("\n", "\\\\n");

    expect(getCardWidth("workspace", false, escapedLines)).toBe(
      getCardWidth("workspace", false, realLines)
    );
    expect(
      estimateNodeSize({ ...k2, node: { ...k2.node, conclusion: escapedLines } }, "workspace")
    ).toEqual(
      estimateNodeSize({ ...k2, node: { ...k2.node, conclusion: realLines } }, "workspace")
    );
  });
});
