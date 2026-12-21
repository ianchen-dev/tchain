import { describe, expect, it } from "vitest";
import type {
  CompiledActivityData,
  CompiledDecouplingBriefData,
  CompiledPlanningBriefData,
  CompiledWorkspaceActivityData,
  CompiledWorkspaceDecouplingBriefData
} from "@tchain/core";
import {
  ACTIVITY_RANGE_OPTIONS,
  formatActivityCopyToast,
  formatDecouplingBriefCopyToast,
  formatPlanBriefCopyToast,
  shouldShowActivityEntry,
  shouldShowScopeSelector
} from "../src/utils/activity.js";

function makeGraphData(
  graphId: string,
  counts: Partial<CompiledActivityData["counts"]>
): CompiledActivityData {
  return {
    graphId,
    graphTitle: graphId,
    window: {
      sinceIso: "2026-11-20T00:00:00.000Z",
      untilIso: "2026-11-27T00:00:00.000Z",
      nowIso: "2026-11-27T00:00:00.000Z",
      sinceExpr: "7d",
      tzOffsetMinutes: 480
    },
    coverage: { totalNodes: 5, timestampedNodes: 5, untrackedNodes: 0 },
    counts: {
      done: 0,
      progressed: 0,
      blockedOrParkedOrDiscarded: 0,
      discarded: 0,
      created: 0,
      ongoingBlocked: 0,
      ongoingActiveUntouched: 0,
      nextReady: 0,
      ...counts
    },
    sections: {
      done: [],
      progressed: [],
      blockedOrParkedOrDiscarded: [],
      created: [],
      ongoingBlocked: [],
      ongoingActiveUntouched: [],
      nextReady: []
    },
    truncatedSections: []
  };
}

describe("Web TopBar activity report helpers", () => {
  it("shows entry in workspace/focus views and hides it in report/spine views", () => {
    expect(shouldShowActivityEntry("workspace")).toBe(true);
    expect(shouldShowActivityEntry("focus")).toBe(true);
    expect(shouldShowActivityEntry("report")).toBe(false);
    expect(shouldShowActivityEntry("spine")).toBe(false);
  });

  it("shows scope selector only when more than 1 valid graph exists", () => {
    expect(shouldShowScopeSelector([{ valid: true }])).toBe(false);
    expect(shouldShowScopeSelector([{ valid: true }, { valid: false }])).toBe(false);
    expect(shouldShowScopeSelector([{ valid: true }, { valid: true }])).toBe(true);
  });

  it("provides the three required range presets", () => {
    expect(ACTIVITY_RANGE_OPTIONS).toEqual([
      { id: "7d", label: "近 7 天" },
      { id: "this-week", label: "本周" },
      { id: "last-week", label: "上周" }
    ]);
  });

  it("formats toast summary for single graph and aggregated workspace responses", () => {
    const singleMsg = formatActivityCopyToast("近 7 天", "current", {
      ok: true,
      format: "md",
      text: "",
      estimatedTokens: 100,
      data: makeGraphData("g1", { done: 2, progressed: 3, ongoingBlocked: 1 })
    });
    expect(singleMsg).toBe("已复制近 7 天周报素材（完成 2 / 推进 3 / 持续阻塞 1）");

    const wsData: CompiledWorkspaceActivityData = {
      window: makeGraphData("g1", {}).window,
      graphCount: 2,
      graphs: [
        makeGraphData("g1", { done: 2, progressed: 1, ongoingBlocked: 1 }),
        makeGraphData("g2", { done: 1, progressed: 4, ongoingBlocked: 2 })
      ],
      truncatedSections: []
    };
    const wsMsg = formatActivityCopyToast("本周", "all", {
      ok: true,
      format: "md",
      text: "",
      estimatedTokens: 200,
      data: wsData
    });
    expect(wsMsg).toBe("已复制全部图谱本周周报素材（完成 3 / 推进 5 / 持续阻塞 3）");

    const withTradeoffs = makeGraphData("g3", { done: 1, progressed: 2, ongoingBlocked: 0 });
    withTradeoffs.keyTradeoffs = {
      audience: "leader",
      counts: { decided: 2, backfilled: 1, implemented: 0, total: 3, conflictOrPending: 0 },
      buckets: { decided: [], backfilled: [], implemented: [] },
      truncatedCounts: { decided: 0, backfilled: 0, implemented: 0 },
      deduplicatedEffects: {
        entries: [],
        totals: {
          addedNodeIds: [],
          removedNodeIds: [],
          addedEdgeKeys: [],
          removedEdgeKeys: [],
          statusChangedNodeIds: [],
          wordingChangedNodeIds: [],
          unlockedNodeIds: []
        },
        excludedNonAttributedCount: 0
      },
      reviewCues: []
    };
    const tradeoffMsg = formatActivityCopyToast("近 7 天", "current", {
      ok: true,
      format: "md",
      text: "",
      estimatedTokens: 120,
      data: withTradeoffs
    });
    expect(tradeoffMsg).toBe("已复制近 7 天周报素材（完成 1 / 推进 2 / 持续阻塞 0 / 取舍 3）");
  });

  it("formats toast summary for planning brief responses", () => {
    const planData: CompiledPlanningBriefData = {
      graphId: "g1",
      graphTitle: "示例图谱",
      planDocPath: ".thoughtchain/plans/g1.md",
      attachedPlanNodeIds: [],
      scope: { nodeId: "Q_CRAWL", title: "爬虫模块" },
      counts: {
        totalLeaves: 10,
        done: 2,
        active: 1,
        blocked: 1,
        todo: 6,
        parked: 0,
        discarded: 0,
        ready: 2,
        followingActive: 1
      },
      goals: [],
      completedDecisions: [],
      avoidConstraints: [],
      parkedRoutes: [],
      activeTasks: [],
      blockedTasks: [],
      readyFrontier: [],
      followingActiveFrontier: [],
      externalBlockers: [],
      unfinishedTasks: [],
      edges: [],
      truncatedSections: []
    };

    const fullMsg = formatPlanBriefCopyToast("graph", {
      ok: true,
      format: "md",
      text: "",
      estimatedTokens: 150,
      data: planData,
      planDoc: { exists: false, path: ".thoughtchain/plans/g1.md", attachedNodeIds: [] }
    });
    expect(fullMsg).toBe("已复制排期素材（进行中 1 / 前沿 3 / 阻塞 1 / 待办 6）");

    const subMsg = formatPlanBriefCopyToast("subtree", {
      ok: true,
      format: "md",
      text: "",
      estimatedTokens: 120,
      data: planData,
      planDoc: { exists: true, path: ".thoughtchain/plans/g1.md", attachedNodeIds: ["Q"] }
    });
    expect(subMsg).toBe("已复制子树 Q_CRAWL 排期素材（进行中 1 / 前沿 3 / 阻塞 1 / 待办 6）");
  });

  it("formats toast summary for decoupling brief single-graph, subtree, and workspace responses", () => {
    const decouplingData: CompiledDecouplingBriefData = {
      graphId: "g1",
      graphTitle: "示例图谱",
      scope: { nodeId: "Q_CRAWL", title: "爬虫模块" },
      summary: {
        totalLeaves: 12,
        done: 2,
        active: 1,
        blocked: 0,
        todo: 9,
        parked: 0,
        discarded: 0,
        unfinishedCount: 10,
        readyCount: 1,
        followingActiveCount: 2,
        currentLaunchableWidth: 2,
        maxCriticalPathLength: 8,
        maxCriticalPathDepth: 7,
        serialRatio: 0.8,
        avgParallelWidth: 1.25,
        peakLayerWidth: 2,
        coarseContainerEdgeCount: 1,
        congestionLevel: "high"
      },
      goals: [],
      completedDecisions: [],
      avoidConstraints: [],
      parkedRoutes: [],
      externalBlockers: [],
      criticalSpines: [],
      bottleneckEdges: [
        {
          source: "Q_CRAWL_4",
          sourceTitle: "冒烟",
          sourceType: "task",
          sourceIsContainer: false,
          target: "Q_CRAWL_5",
          targetTitle: "传输层",
          targetType: "task",
          targetIsContainer: false,
          kind: "flow",
          isCoarseContainerEdge: false,
          onCriticalSpine: true,
          expandedLeafEdgeCount: 1,
          criticalPathReduction: 3,
          targetLevelDrop: 3,
          newlyReadyNodeIds: ["Q_CRAWL_5"],
          shiftedDownstreamCount: 5,
          sourceRiskHint: "implementation_link"
        }
      ],
      coarseContainerEdges: [],
      chokepointNodes: [],
      parallelLanes: [],
      unfinishedTasks: [],
      edges: [],
      truncatedSections: []
    };

    expect(
      formatDecouplingBriefCopyToast("graph", {
        ok: true,
        format: "md",
        text: "",
        estimatedTokens: 300,
        data: decouplingData
      })
    ).toBe("已复制解耦素材（拥堵度 高 ｜ 关键链 8 项 ｜ 瓶颈边 1 条）");

    expect(
      formatDecouplingBriefCopyToast("subtree", {
        ok: true,
        format: "md",
        text: "",
        estimatedTokens: 200,
        data: decouplingData
      })
    ).toBe("已复制子树 Q_CRAWL 解耦素材（拥堵度 高 ｜ 关键链 8 项 ｜ 瓶颈边 1 条）");

    const wsData: CompiledWorkspaceDecouplingBriefData = {
      graphCount: 2,
      graphs: [
        {
          graphId: "g1",
          graphTitle: "G1",
          unfinishedCount: 10,
          currentLaunchableWidth: 1,
          maxCriticalPathLength: 8,
          serialRatio: 0.8,
          coarseContainerEdgeCount: 0,
          congestionLevel: "high"
        },
        {
          graphId: "g2",
          graphTitle: "G2",
          unfinishedCount: 5,
          currentLaunchableWidth: 2,
          maxCriticalPathLength: 3,
          serialRatio: 0.6,
          coarseContainerEdgeCount: 0,
          congestionLevel: "medium"
        }
      ],
      skippedGraphs: []
    };

    expect(
      formatDecouplingBriefCopyToast("all", {
        ok: true,
        format: "md",
        text: "",
        estimatedTokens: 180,
        data: wsData
      })
    ).toBe("已复制全工作区解耦扫描素材（2 张图 ｜ 高拥堵 1 / 中拥堵 1）");
  });
});
