import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  compilePlanningBrief,
  findPlanAttachmentNodeIds,
  getCanonicalPlanPath,
  PlanningBriefError,
  type Graph
} from "../src/index.js";

function makeFixtureGraph(): Graph {
  return {
    schemaVersion: 1,
    id: "demo-plan",
    title: "示例替代项目",
    nodes: [
      { id: "G", type: "goal", title: "完成数据源替代", status: "active" },
      {
        id: "D1",
        parentId: "G",
        type: "decision",
        title: "不购买旧服务",
        status: "done",
        conclusion: "确认采用开源爬虫方案"
      },
      {
        id: "X1",
        parentId: "G",
        type: "option",
        title: "自建分类器",
        status: "discarded",
        statusNote: "工作量过大，已否决"
      },
      {
        id: "P_PARK",
        parentId: "G",
        type: "option",
        title: "历史全量回填",
        status: "parked",
        statusNote: "等首期验收后再评估"
      },
      {
        id: "P_PARK_CHILD",
        parentId: "P_PARK",
        type: "task",
        title: "搁置分支内未完成子任务",
        status: "todo"
      },
      {
        id: "T0",
        parentId: "G",
        type: "task",
        title: "冻结预算与窗口",
        status: "active",
        statusNote: "待确认月预算上限",
        updatedAt: "2026-11-28T00:00:00.000Z"
      },
      {
        id: "T_READY",
        parentId: "G",
        type: "task",
        title: "独立零前置调研",
        status: "todo",
        description: "无前置，可立即启动"
      },
      {
        id: "M_A",
        parentId: "G",
        type: "task",
        title: "模块 A 采集"
      },
      {
        id: "A1",
        parentId: "M_A",
        type: "task",
        title: "代理比价",
        status: "todo",
        description: "比较两家支持大PDF下载的代理"
      },
      {
        id: "A2",
        parentId: "M_A",
        type: "task",
        title: "代理真实冒烟",
        status: "todo"
      },
      {
        id: "M_B",
        parentId: "G",
        type: "task",
        title: "模块 B 验收"
      },
      {
        id: "B1",
        parentId: "M_B",
        type: "task",
        title: "联调回归",
        status: "blocked",
        statusNote: "缺少测试账号",
        updatedAt: "2026-11-20T00:00:00.000Z"
      },
      {
        id: "M_END",
        parentId: "M_B",
        type: "milestone",
        title: "端到端验收通过",
        status: "todo"
      }
    ],
    edges: [
      { source: "D1", target: "T0", kind: "flow" },
      { source: "T0", target: "A1", kind: "flow" },
      { source: "A1", target: "A2", kind: "flow" },
      { source: "M_A", target: "M_B", kind: "depends_on" },
      { source: "B1", target: "M_END", kind: "flow" },
      { source: "M_END", target: "A1", kind: "revises" },
      { source: "P_PARK", target: "T_READY", kind: "depends_on" }
    ]
  };
}

describe("compilePlanningBrief", () => {
  it("computes readiness, container-level dependencies, and graph-theoretic metrics deterministically", () => {
    const graph = makeFixtureGraph();
    const result = compilePlanningBrief(graph, {
      now: "2026-12-01T00:00:00.000Z",
      tzOffsetMinutes: 480
    });

    const { data, text } = result;
    expect(data.graphId).toBe("demo-plan");
    expect(data.planDocPath).toBe(".thoughtchain/plans/demo-plan.md");
    expect(data.recommendedAttachNodeId).toBe("G");
    expect(data.attachedPlanNodeIds).toEqual([]);

    // Parked child P_PARK_CHILD inherits parked -> excluded from unfinished tasks
    expect(data.unfinishedTasks.map((t) => t.id)).toEqual([
      "T0",
      "T_READY",
      "A1",
      "A2",
      "B1",
      "M_END"
    ]);
    expect(data.counts).toMatchObject({
      totalLeaves: 9,
      done: 1,
      active: 1,
      blocked: 1,
      todo: 4,
      parked: 1,
      discarded: 1,
      ready: 1,
      followingActive: 1
    });

    // T_READY only has parked predecessor -> skipped -> ready!
    expect(data.readyFrontier.map((t) => t.id)).toEqual(["T_READY"]);
    expect(data.readyFrontier[0]?.skippedPredIds).toEqual(["P_PARK"]);

    // A1 follows active leaf T0 -> following_active!
    expect(data.followingActiveFrontier.map((t) => t.id)).toEqual(["A1"]);

    // Container edge M_A -> M_B induces A1/A2 -> B1/M_END, so M_END is waiting (not ready)
    const byId = new Map(data.unfinishedTasks.map((t) => [t.id, t]));
    expect(byId.get("T0")).toMatchObject({
      readiness: "active",
      topoLevel: 0,
      transitiveUnblockCount: 4,
      unblockedKeyNodes: ["M_END"],
      criticalPathDepth: 4,
      daysSinceLastTouch: 3
    });
    expect(byId.get("A1")).toMatchObject({
      readiness: "following_active",
      topoLevel: 1,
      transitiveUnblockCount: 3,
      unblockedKeyNodes: ["M_END"],
      criticalPathDepth: 3
    });
    expect(byId.get("B1")).toMatchObject({
      readiness: "blocked",
      topoLevel: 3,
      daysSinceLastTouch: 11
    });
    expect(byId.get("M_END")).toMatchObject({
      readiness: "waiting",
      topoLevel: 4,
      criticalPathDepth: 0
    });

    // Markdown includes all 6 sections including default guide
    expect(text).toContain("## ① 全局目标与已拍板前提");
    expect(text).toContain("## ② 避坑约束与已搁置路线");
    expect(text).toContain("## ③ 当前态焦点（进行中 / 阻塞 / 就绪前沿）");
    expect(text).toContain("## ④ 未完成任务明细（6）");
    expect(text).toContain("## ⑤ 未完成依赖边表");
    expect(text).toContain("## ⑥ 排期与落盘规约");
    expect(text).toContain("`M_A -> M_B` (depends_on)");
    expect(text).toContain("`M_END -> A1` (revises)");
  });

  it("does NOT mark downstream ready when a predecessor container is rolled up as active with remaining todo leaves", () => {
    const graph: Graph = {
      schemaVersion: 1,
      id: "container-active-guard",
      title: "容器前置门禁测试",
      nodes: [
        { id: "C1", type: "task", title: "上游模块" },
        { id: "C1_A", parentId: "C1", type: "task", title: "子任务1", status: "active" },
        { id: "C1_B", parentId: "C1", type: "task", title: "子任务2", status: "todo" },
        { id: "NEXT", type: "task", title: "下游验收", status: "todo" }
      ],
      edges: [{ source: "C1", target: "NEXT", kind: "depends_on" }]
    };

    const res = compilePlanningBrief(graph, { includeGuide: false });
    const nextItem = res.data.unfinishedTasks.find((t) => t.id === "NEXT");
    expect(nextItem?.readiness).toBe("waiting");
    expect(res.data.readyFrontier.map((t) => t.id)).toEqual(["C1_B"]);
    expect(res.data.followingActiveFrontier).toEqual([]);
    expect(res.text).not.toContain("## ⑥ 排期与落盘规约");
  });

  it("supports scopeNodeId subtree planning and surfaces external blockers", () => {
    const graph = makeFixtureGraph();
    const res = compilePlanningBrief(graph, { scopeNodeId: "M_B" });

    expect(res.data.scope).toEqual({ nodeId: "M_B", title: "模块 B 验收" });
    expect(res.data.unfinishedTasks.map((t) => t.id)).toEqual(["B1", "M_END"]);
    expect(res.data.externalBlockers.map((b) => b.id)).toEqual(["M_A"]);
    expect(res.data.recommendedAttachNodeId).toBe("M_B");
    expect(res.text).toContain("子树外部未完成前置依赖（1）");
    expect(res.text).toContain("**M_A 模块 A 采集**");
  });

  it("throws structured PlanningBriefError when scopeNodeId does not exist", () => {
    const graph = makeFixtureGraph();
    expect(() => compilePlanningBrief(graph, { scopeNodeId: "MISSING" })).toThrowError(
      PlanningBriefError
    );
  });

  it("detects existing plan attachment on root node and adapts playbook guide wording", () => {
    const graph = makeFixtureGraph();
    graph.nodes[0]!.attachments = [
      { path: ".thoughtchain/plans/demo-plan.md", title: "当前执行排期剧本" }
    ];

    expect(getCanonicalPlanPath("demo-plan")).toBe(".thoughtchain/plans/demo-plan.md");
    expect(findPlanAttachmentNodeIds(graph)).toEqual(["G"]);

    const res = compilePlanningBrief(graph, {
      planDoc: {
        exists: true,
        path: ".thoughtchain/plans/demo-plan.md",
        updatedAt: "2026-12-01T10:00:00.000Z"
      },
      tzOffsetMinutes: 480
    });
    expect(res.data.attachedPlanNodeIds).toEqual(["G"]);
    expect(res.text).toContain("已挂载在节点 `G`");
    expect(res.text).toContain("不要**重复提交图谱 Patch");
  });

  it("handles graphs with zero unfinished tasks cleanly", () => {
    const graph: Graph = {
      schemaVersion: 1,
      id: "all-done",
      title: "全部完成图谱",
      nodes: [
        { id: "G", type: "goal", title: "目标", status: "done", conclusion: "已完成" },
        { id: "T1", parentId: "G", type: "task", title: "任务1", status: "done" }
      ],
      edges: []
    };

    const res = compilePlanningBrief(graph);
    expect(res.data.unfinishedTasks).toEqual([]);
    expect(res.text).toContain("当前范围内无待执行任务");
  });

  it("respects maxTokens budget by truncating low-priority sections first", () => {
    const graph = makeFixtureGraph();
    const full = compilePlanningBrief(graph);
    const budget = Math.max(180, Math.floor(full.estimatedTokens * 0.65));
    const trimmed = compilePlanningBrief(graph, { maxTokens: budget });

    expect(trimmed.data.truncatedSections.length).toBeGreaterThan(0);
    expect(trimmed.estimatedTokens).toBeLessThan(full.estimatedTokens);
    // Focus and avoid constraints remain intact
    expect(trimmed.text).toContain("## ② 避坑约束与已搁置路线");
    expect(trimmed.text).toContain("X1 自建分类器");
    expect(trimmed.text).toContain("## ③ 当前态焦点");
  });

  it("compiles fixture announcement-pipeline.tgraph.json without errors", () => {
    const fixturePath = path.resolve(
      process.cwd(),
      "fixtures/announcement-pipeline.tgraph.json"
    );
    const raw = fs.readFileSync(fixturePath, "utf8");
    const graph = JSON.parse(raw) as Graph;
    const res = compilePlanningBrief(graph, { format: "md" });
    expect(res.data.graphId).toBe("announcement-pipeline");
    expect(res.data.unfinishedTasks.length).toBeGreaterThan(0);
    expect(res.text).toContain("# 排期素材：");
  });

  it("does NOT emit legacy decoupling congestion hints even on long serial chains", () => {
    const graph: Graph = {
      schemaVersion: 1,
      id: "long-serial",
      title: "长串行图",
      nodes: [
        { id: "G", type: "goal", title: "目标", status: "active" },
        { id: "T1", parentId: "G", type: "task", title: "步骤1", status: "todo" },
        { id: "T2", parentId: "G", type: "task", title: "步骤2", status: "todo" },
        { id: "T3", parentId: "G", type: "task", title: "步骤3", status: "todo" },
        { id: "T4", parentId: "G", type: "task", title: "步骤4", status: "todo" },
        { id: "T5", parentId: "G", type: "task", title: "步骤5", status: "todo" },
        { id: "T6", parentId: "G", type: "task", title: "步骤6", status: "todo" },
        { id: "T7", parentId: "G", type: "milestone", title: "验收", status: "todo" }
      ],
      edges: [
        { source: "T1", target: "T2", kind: "flow" },
        { source: "T2", target: "T3", kind: "flow" },
        { source: "T3", target: "T4", kind: "flow" },
        { source: "T4", target: "T5", kind: "flow" },
        { source: "T5", target: "T6", kind: "flow" },
        { source: "T6", target: "T7", kind: "flow" }
      ]
    };

    const res = compilePlanningBrief(graph);
    expect("decouplingHint" in res.data).toBe(false);
    expect(res.text).not.toContain("get_decoupling_brief");
    expect(res.text).not.toContain("结构提示");
  });
});
