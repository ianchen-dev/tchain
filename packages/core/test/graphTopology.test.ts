import { describe, expect, it } from "vitest";
import {
  compileGraphTopology,
  computeTaskLanes,
  GraphTopologyError,
  simulateGraphDiff,
  type Graph,
  type Op
} from "../src/index.js";

/**
 * Multi-lane engineering fixture inspired by announcement-source-replacement:
 * - Lane A (Q_COMPAT): done baseline + unfinished chain Q_COMPAT_1 -> Q_COMPAT_2 -> Q_COMPAT_3 -> Q_COMPAT_4 (head_start / waiting)
 * - Lane B (Q_CRAWL): Q_EGRESS_GW (L0) -> Q_CRAWL_6, Q_CRAWL_7 -> Q_CRAWL_8; Q_EGRESS_GW also blocks Q_COMPAT_3 (cross-lane mid-join!)
 * - Lane C (Q_PDF): Q_PDF_1 -> Q_PDF_2 (true independent lane with zero incoming cross-lane deps)
 * - Lane D (Q_VERIFY): convergence join waiting on Q_COMPAT_4 + Q_CRAWL_8 + Q_PDF_2 -> M_DONE
 * - Lane E (Q_HIST): already done container
 * - Plus a discarded option X_OLD and parked option P_LATER
 */
function makeMultiLaneFixture(): Graph {
  return {
    schemaVersion: 1,
    id: "announcement-source-replacement",
    title: "公告数据源替代与流程接入",
    nodes: [
      {
        id: "G",
        type: "goal",
        title: "完成公告数据源替代",
        status: "active",
        attachments: [
          {
            path: "docs/architecture.md",
            title: "架构说明",
            note: "整体迁移目标与约束"
          }
        ]
      },
      {
        id: "X_OLD",
        parentId: "G",
        type: "option",
        title: "继续续费旧数据源",
        status: "discarded",
        statusNote: "成本过高已否决",
        attachments: [{ path: "docs/discarded-cost.md", title: "废弃测算" }]
      },
      {
        id: "P_LATER",
        parentId: "G",
        type: "option",
        title: "历史十年回补",
        status: "parked",
        statusNote: "首期后再议"
      },
      {
        id: "Q_HIST",
        parentId: "G",
        type: "task",
        title: "00 前期基线调研",
        attachments: [{ path: "docs/done-survey.md", title: "已完成调研" }]
      },
      {
        id: "Q_HIST_1",
        parentId: "Q_HIST",
        type: "task",
        title: "盘点现有接口",
        status: "done",
        attachments: [{ path: "src/legacy.py", title: "旧代码" }]
      },
      {
        id: "Q_HIST_2",
        parentId: "Q_HIST",
        type: "decision",
        title: "拍板切换自采方案",
        status: "done",
        conclusion: "确认走自采 + 隔离出口"
      },
      {
        id: "Q_COMPAT",
        parentId: "G",
        type: "task",
        title: "01 兼容层与模型适配",
        attachments: [
          {
            path: "sql/announcement_pipeline.sql",
            title: "核心库表 DDL",
            note: "含 BYTEA 约束，写库前必查"
          }
        ]
      },
      {
        id: "Q_COMPAT_1",
        parentId: "Q_COMPAT",
        type: "task",
        title: "配置项与模型定义",
        status: "active",
        attachments: [
          { path: "src/config.py", title: "配置模块", note: "定义数据源开关" },
          { path: "src/config.py", title: "重复路径测试" }
        ]
      },
      {
        id: "Q_COMPAT_2",
        parentId: "Q_COMPAT",
        type: "task",
        title: "领域模型与存储适配",
        status: "todo",
        attachments: [{ path: "src/domain/models.py", title: "领域模型" }]
      },
      {
        id: "Q_COMPAT_3",
        parentId: "Q_COMPAT",
        type: "task",
        title: "切换主链路调用",
        status: "todo"
      },
      {
        id: "Q_COMPAT_4",
        parentId: "Q_COMPAT",
        type: "task",
        title: "兼容层集成回归",
        status: "todo"
      },
      {
        id: "Q_CRAWL",
        parentId: "G",
        type: "task",
        title: "02 爬虫与隔离出口采集",
        attachments: [{ path: "src/crawler/gateway.py", title: "出口网关源码" }]
      },
      {
        id: "Q_EGRESS_GW",
        parentId: "Q_CRAWL",
        type: "task",
        title: "隔离出口网关落地",
        status: "todo"
      },
      {
        id: "Q_CRAWL_6",
        parentId: "Q_CRAWL",
        type: "task",
        title: "列表抓取适配器",
        status: "todo"
      },
      {
        id: "Q_CRAWL_7",
        parentId: "Q_CRAWL",
        type: "task",
        title: "正文下载适配器",
        status: "todo"
      },
      {
        id: "Q_CRAWL_8",
        parentId: "Q_CRAWL",
        type: "task",
        title: "采集管道联调",
        status: "todo"
      },
      {
        id: "Q_PDF",
        parentId: "G",
        type: "task",
        title: "03 本地文档解析"
      },
      {
        id: "Q_PDF_1",
        parentId: "Q_PDF",
        type: "task",
        title: "PDF 文本抽取",
        status: "todo",
        attachments: [{ path: "src/pdf/extractor.py", title: "抽取器" }]
      },
      {
        id: "Q_PDF_2",
        parentId: "Q_PDF",
        type: "task",
        title: "解析结果入库",
        status: "todo"
      },
      {
        id: "Q_VERIFY",
        parentId: "G",
        type: "task",
        title: "04 全链路联调与验收"
      },
      {
        id: "Q_VERIFY_1",
        parentId: "Q_VERIFY",
        type: "task",
        title: "全量离线回归",
        status: "todo"
      },
      {
        id: "M_DONE",
        parentId: "Q_VERIFY",
        type: "milestone",
        title: "替代验收通过",
        status: "todo"
      }
    ],
    edges: [
      { source: "Q_HIST_1", target: "Q_HIST_2", kind: "flow" },
      { source: "Q_HIST_2", target: "Q_COMPAT_1", kind: "flow" },
      { source: "Q_COMPAT_1", target: "Q_COMPAT_2", kind: "flow" },
      { source: "Q_COMPAT_2", target: "Q_COMPAT_3", kind: "flow" },
      { source: "Q_COMPAT_3", target: "Q_COMPAT_4", kind: "flow" },
      // Mid-lane cross dependency from Q_CRAWL into Q_COMPAT_3 -> makes Q_COMPAT head_start
      { source: "Q_EGRESS_GW", target: "Q_COMPAT_3", kind: "depends_on" },
      // Notice: Q_CRAWL_6 and Q_CRAWL_7 are currently missing edge from Q_EGRESS_GW (pseudo-parallel)
      { source: "Q_EGRESS_GW", target: "Q_CRAWL_8", kind: "flow" },
      { source: "Q_CRAWL_6", target: "Q_CRAWL_8", kind: "flow" },
      { source: "Q_CRAWL_7", target: "Q_CRAWL_8", kind: "flow" },
      { source: "Q_PDF_1", target: "Q_PDF_2", kind: "flow" },
      { source: "Q_COMPAT_4", target: "Q_VERIFY_1", kind: "flow" },
      { source: "Q_CRAWL_8", target: "Q_VERIFY_1", kind: "flow" },
      { source: "Q_PDF_2", target: "Q_VERIFY_1", kind: "flow" },
      { source: "Q_VERIFY_1", target: "M_DONE", kind: "flow" }
    ]
  };
}

describe("compileGraphTopology (E01–E02)", () => {
  it("E01: outputs strictly neutral topology consistent with computeTaskLanes and free of legacy bias signals", () => {
    const graph = makeMultiLaneFixture();
    const res = compileGraphTopology(graph, { format: "md" });
    const lanes = computeTaskLanes(graph, { includeDone: true });

    // Strict neutrality red lines (no congestion ratings, bottleneck rankings, chokepoints, or risk hints)
    const rawJson = JSON.stringify(res.data);
    for (const forbidden of [
      "congestionLevel",
      "bottleneckEdges",
      "chokepointNodes",
      "sourceRiskHint",
      "implementation_link",
      "decision_gate",
      "milestone_gate",
      "拥堵度",
      "单点门神",
      "瓶颈边"
    ]) {
      expect(rawJson).not.toContain(forbidden);
      expect(res.text).not.toContain(forbidden);
    }

    // 100% parity with computeTaskLanes five-state counts and topology metrics
    expect(res.data.summary.laneCounts).toEqual({
      total: lanes.summary.totalLanes,
      independent: lanes.summary.independentParallelLanes,
      headStart: lanes.summary.headStartLanes,
      waiting: lanes.summary.waitingLanes,
      join: lanes.summary.joinLanes,
      done: lanes.summary.doneLanes
    });
    expect(res.data.summary.launchableNowCount).toBe(lanes.summary.launchableNowCount);
    expect(res.data.summary.maxChainLength).toBe(lanes.summary.maxCriticalPathLength);
    expect(res.data.summary.peakWaveWidth).toBe(lanes.summary.peakParallelWidth);
    expect(res.data.summary.unfinishedCount).toBe(lanes.summary.unfinishedLeaves);

    // Verify five-state lane roles explicitly distinguish head_start vs independent vs join vs done
    const byContainer = new Map(
      res.data.swimlanes.filter((l) => l.containerId).map((l) => [l.containerId!, l])
    );
    expect(byContainer.get("Q_COMPAT")?.parallelRole).toBe("head_start");
    expect(byContainer.get("Q_PDF")?.parallelRole).toBe("independent");
    expect(byContainer.get("Q_VERIFY")?.parallelRole).toBe("join");
    expect(byContainer.get("Q_HIST")?.parallelRole).toBe("done");

    // Wave count matches maxChainLength and L0 nodes have zero unfinished predecessors
    expect(res.data.waves).toHaveLength(res.data.summary.maxChainLength);
    const l0Ids = res.data.waves[0]!.nodes.map((n) => n.id);
    expect(l0Ids).toContain("Q_COMPAT_1");
    expect(l0Ids).toContain("Q_EGRESS_GW");
    expect(l0Ids).toContain("Q_CRAWL_6");
    expect(l0Ids).toContain("Q_CRAWL_7");
    expect(l0Ids).toContain("Q_PDF_1");

    // Longest chain #1 matches maxChainLength
    expect(res.data.longestChains.length).toBeGreaterThanOrEqual(1);
    expect(res.data.longestChains[0]!.length).toBe(res.data.summary.maxChainLength);
    expect(res.data.longestChains[0]!.rank).toBe(1);
  });

  it("E02: exposes cross-lane unfinished edges and deduplicated attachments from unfinished nodes and non-terminal ancestors", () => {
    const graph = makeMultiLaneFixture();
    const res = compileGraphTopology(graph);

    // Cross-lane edges expose the mid-lane interlock Q_EGRESS_GW -> Q_COMPAT_3 and the 3 joins into Q_VERIFY_1
    const crossPairs = res.data.swimlaneCrossEdges.map((e) => `${e.source}->${e.target}`);
    expect(crossPairs).toContain("Q_EGRESS_GW->Q_COMPAT_3");
    expect(crossPairs).toContain("Q_COMPAT_4->Q_VERIFY_1");
    expect(crossPairs).toContain("Q_CRAWL_8->Q_VERIFY_1");
    expect(crossPairs).toContain("Q_PDF_2->Q_VERIFY_1");
    // Intra-lane edges must NOT appear in swimlaneCrossEdges
    expect(crossPairs).not.toContain("Q_COMPAT_1->Q_COMPAT_2");
    expect(crossPairs).not.toContain("Q_PDF_1->Q_PDF_2");

    // Attachments include unfinished leaves + non-terminal ancestor containers, deduplicated by (nodeId, path)
    const attKeys = res.data.nodeAttachments.map((a) => `${a.nodeId}::${a.path}`);
    expect(attKeys).toContain("G::docs/architecture.md");
    expect(attKeys).toContain("Q_COMPAT::sql/announcement_pipeline.sql");
    expect(attKeys).toContain("Q_COMPAT_1::src/config.py");
    expect(attKeys).toContain("Q_COMPAT_2::src/domain/models.py");
    expect(attKeys).toContain("Q_CRAWL::src/crawler/gateway.py");
    expect(attKeys).toContain("Q_PDF_1::src/pdf/extractor.py");
    // Duplicate (Q_COMPAT_1, src/config.py) is deduplicated
    expect(attKeys.filter((k) => k === "Q_COMPAT_1::src/config.py")).toHaveLength(1);
    // Done and discarded nodes' attachments are NOT leaked
    expect(attKeys).not.toContain("X_OLD::docs/discarded-cost.md");
    expect(attKeys).not.toContain("Q_HIST::docs/done-survey.md");
    expect(attKeys).not.toContain("Q_HIST_1::src/legacy.py");
  });

  it("supports scopeNodeId subtree snapshots, external blockers, empty state, and maxTokens truncation order", () => {
    const graph = makeMultiLaneFixture();

    // Scoped to Q_COMPAT: Q_EGRESS_GW is an external blocker; attachments include Q_COMPAT (subtree root) & leaves
    const scoped = compileGraphTopology(graph, { scopeNodeId: "Q_COMPAT" });
    expect(scoped.data.scope).toEqual({ nodeId: "Q_COMPAT", title: "01 兼容层与模型适配" });
    expect(scoped.data.externalBlockers.map((b) => b.id)).toEqual(["Q_EGRESS_GW"]);
    expect(scoped.data.nodeAttachments.map((a) => a.path)).toEqual([
      "sql/announcement_pipeline.sql",
      "src/config.py",
      "src/domain/models.py"
    ]);

    // Missing scopeNodeId throws GraphTopologyError
    expect(() => compileGraphTopology(graph, { scopeNodeId: "NO_SUCH_NODE" })).toThrowError(
      GraphTopologyError
    );

    // All-done empty state
    const allDone: Graph = {
      schemaVersion: 1,
      id: "done-only",
      title: "全部完结",
      nodes: [
        { id: "G", type: "goal", title: "目标", status: "done" },
        { id: "T1", parentId: "G", type: "task", title: "步骤1", status: "done" }
      ],
      edges: []
    };
    const emptyRes = compileGraphTopology(allDone);
    expect(emptyRes.data.summary.unfinishedCount).toBe(0);
    expect(emptyRes.data.summary.maxChainLength).toBe(0);
    expect(emptyRes.data.waves).toEqual([]);
    expect(emptyRes.text).toContain("当前范围内无未完成任务");

    // maxTokens trims in deterministic order: ① attachment notes -> ② secondary chains -> ③ done swimlanes
    const full = compileGraphTopology(graph, { maxChains: 5 });
    const tight = compileGraphTopology(graph, {
      maxChains: 5,
      maxTokens: Math.max(80, Math.floor(full.estimatedTokens * 0.5))
    });
    expect(tight.data.truncatedSections[0]).toBe("⑤ 附件备注");
    expect(tight.estimatedTokens).toBeLessThan(full.estimatedTokens);
    // Core waves, cross-edges, and attachment paths stay intact
    expect(tight.text).toContain("## ① 执行波次");
    expect(tight.text).toContain("sql/announcement_pipeline.sql");
    expect(tight.text).toContain("Q_EGRESS_GW");
  });
});

describe("simulateGraphDiff (E03–E06)", () => {
  it("E03: supports bidirectional simulation (add hidden deps, remove pseudo-serial edge, split node, park node)", () => {
    const graph = makeMultiLaneFixture();
    const beforeSnapshotJson = JSON.stringify(graph);

    // 1. Add missing hidden prerequisites: Q_EGRESS_GW -> Q_CRAWL_6 and Q_EGRESS_GW -> Q_CRAWL_7
    const addHiddenDeps: Op[] = [
      { op: "add_edge", source: "Q_EGRESS_GW", target: "Q_CRAWL_6", kind: "depends_on" },
      { op: "add_edge", source: "Q_EGRESS_GW", target: "Q_CRAWL_7", kind: "depends_on" }
    ];
    const addRes = simulateGraphDiff(graph, addHiddenDeps);
    expect(addRes.ok).toBe(true);
    if (!addRes.ok) return;

    expect(addRes.validDag).toBe(true);
    expect(addRes.danglingNodes).toEqual([]);
    expect(addRes.opsSummary.addedEdges).toBe(2);
    expect(addRes.wavesBeforeAfter.afterLaunchableNow).toBe(
      addRes.wavesBeforeAfter.beforeLaunchableNow - 2
    );
    expect(addRes.wavesBeforeAfter.noLongerLaunchable.map((n) => n.id).sort()).toEqual([
      "Q_CRAWL_6",
      "Q_CRAWL_7"
    ]);
    expect(addRes.wavesBeforeAfter.shiftedNodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "Q_CRAWL_6", beforeLevel: 0, afterLevel: 1, delta: 1 }),
        expect.objectContaining({ id: "Q_CRAWL_7", beforeLevel: 0, afterLevel: 1, delta: 1 }),
        expect.objectContaining({ id: "Q_CRAWL_8", beforeLevel: 1, afterLevel: 2, delta: 1 })
      ])
    );

    // 2. Remove pseudo-serial edge Q_COMPAT_2 -> Q_COMPAT_3 and rewire Q_COMPAT_2 -> Q_COMPAT_4 (shorten critical chain)
    const removeSerialOps: Op[] = [
      { op: "remove_edge", source: "Q_COMPAT_2", target: "Q_COMPAT_3" },
      { op: "add_edge", source: "Q_COMPAT_2", target: "Q_COMPAT_4", kind: "flow" }
    ];
    const removeRes = simulateGraphDiff(graph, removeSerialOps);
    expect(removeRes.ok).toBe(true);
    if (!removeRes.ok) return;
    expect(removeRes.danglingNodes).toEqual([]);
    expect(removeRes.longestChainBeforeAfter.beforeLength).toBe(6);
    expect(removeRes.longestChainBeforeAfter.afterLength).toBe(5);
    expect(removeRes.longestChainBeforeAfter.delta).toBe(-1);

    // 3. Split node (add_node + add_edge) & park node (update_node status=parked)
    const splitAndParkOps: Op[] = [
      {
        op: "add_node",
        node: {
          id: "Q_PDF_1B",
          parentId: "Q_PDF",
          type: "task",
          title: "表格抽取子任务",
          status: "todo"
        }
      },
      { op: "add_edge", source: "Q_PDF_1B", target: "Q_PDF_2", kind: "flow" },
      { op: "update_node", id: "Q_CRAWL_7", set: { status: "parked" } }
    ];
    const splitRes = simulateGraphDiff(graph, splitAndParkOps);
    expect(splitRes.ok).toBe(true);
    if (!splitRes.ok) return;
    expect(splitRes.danglingNodes).toEqual([]);
    expect(splitRes.wavesBeforeAfter.addedUnfinished).toEqual([
      { id: "Q_PDF_1B", title: "表格抽取子任务", afterLevel: 0 }
    ]);
    expect(splitRes.wavesBeforeAfter.removedOrTerminalUnfinished).toEqual([
      { id: "Q_CRAWL_7", title: "正文下载适配器", beforeLevel: 0 }
    ]);

    // Pure in-memory guarantee: original graph untouched
    expect(JSON.stringify(graph)).toBe(beforeSnapshotJson);
  });

  it("E04: catches DAG cycles cleanly and returns structured DAG_CYCLE failure without mutating input graph", () => {
    const graph = makeMultiLaneFixture();
    const beforeSnapshotJson = JSON.stringify(graph);

    const cycleOps: Op[] = [
      { op: "add_edge", source: "Q_COMPAT_4", target: "Q_COMPAT_1", kind: "flow" }
    ];
    const res = simulateGraphDiff(graph, cycleOps);
    expect(res.ok).toBe(false);
    if (res.ok) return;

    expect(res.validDag).toBe(false);
    expect(res.errors.some((d) => d.code === "DAG_CYCLE")).toBe(true);
    expect(res.errors.some((d) => d.message.includes("Q_COMPAT_1"))).toBe(true);
    expect(JSON.stringify(graph)).toBe(beforeSnapshotJson);

    // Also handles invalid ops (e.g. removing non-existent edge) cleanly without throwing
    const badEdgeRes = simulateGraphDiff(graph, [
      { op: "remove_edge", source: "Q_PDF_1", target: "Q_COMPAT_4" }
    ]);
    expect(badEdgeRes.ok).toBe(false);
    if (!badEdgeRes.ok) {
      expect(badEdgeRes.validDag).toBe(false);
      expect(badEdgeRes.errors.some((d) => d.code === "EDGE_NOT_FOUND")).toBe(true);
    }
  });

  it("E05: detects dangling nodes (lost_all_downstream & isolated) and clears when join edge is restored", () => {
    const graph = makeMultiLaneFixture();

    // Remove Q_COMPAT_2 -> Q_COMPAT_3 without adding Q_COMPAT_2 -> Q_COMPAT_4
    const brokenRes = simulateGraphDiff(graph, [
      { op: "remove_edge", source: "Q_COMPAT_2", target: "Q_COMPAT_3" }
    ]);
    expect(brokenRes.ok).toBe(true);
    if (!brokenRes.ok) return;
    expect(brokenRes.danglingNodes).toEqual([
      {
        id: "Q_COMPAT_2",
        title: "领域模型与存储适配",
        type: "task",
        reason: "lost_all_downstream"
      }
    ]);

    // Adding join edge Q_COMPAT_2 -> Q_COMPAT_4 resolves the dangling warning
    const fixedRes = simulateGraphDiff(graph, [
      { op: "remove_edge", source: "Q_COMPAT_2", target: "Q_COMPAT_3" },
      { op: "add_edge", source: "Q_COMPAT_2", target: "Q_COMPAT_4", kind: "flow" }
    ]);
    expect(fixedRes.ok).toBe(true);
    if (!fixedRes.ok) return;
    expect(fixedRes.danglingNodes).toEqual([]);

    // Adding a brand-new unfinished task with no edges triggers `isolated`
    const isolatedRes = simulateGraphDiff(graph, [
      {
        op: "add_node",
        node: {
          id: "Q_ORPHAN",
          parentId: "Q_PDF",
          type: "task",
          title: "未连边孤立任务",
          status: "todo"
        }
      }
    ]);
    expect(isolatedRes.ok).toBe(true);
    if (!isolatedRes.ok) return;
    expect(isolatedRes.danglingNodes).toEqual([
      {
        id: "Q_ORPHAN",
        title: "未连边孤立任务",
        type: "task",
        reason: "isolated"
      }
    ]);
  });

  it("E06: reports touchedTerminalNodes when ops modify or remove done / discarded nodes", () => {
    const graph = makeMultiLaneFixture();

    const res = simulateGraphDiff(graph, [
      { op: "update_node", id: "Q_HIST_1", set: { title: "误改已完成节点" } },
      { op: "remove_node", id: "X_OLD", cascade: false }
    ]);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.touchedTerminalNodes).toEqual([
      { id: "X_OLD", title: "继续续费旧数据源", previousStatus: "discarded" },
      { id: "Q_HIST_1", title: "盘点现有接口", previousStatus: "done" }
    ]);
  });
});
