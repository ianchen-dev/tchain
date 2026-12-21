import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  applySelectedPatchOps,
  getDefaultCollapsed,
  hashGraph,
  projectGraph,
  type Graph,
  type PatchFile
} from "../src/index.js";

function buildSpineScenarioGraph(): {
  graph: Graph;
  pendingPatch: PatchFile;
} {
  const base: Graph = {
    schemaVersion: 1,
    id: "spine-scenario",
    title: "脉络视图测试图",
    nodes: [
      { id: "G", type: "goal", title: "总目标" },
      // Completed decision container (must stay OPEN by default in spine, unlike workspace/report!)
      { id: "S1", parentId: "G", type: "decision", title: "01 方案选型", status: "done" },
      { id: "OPT_A", parentId: "S1", type: "option", title: "采纳方案 A", status: "done" },
      { id: "OPT_X", parentId: "S1", type: "option", title: "否决方案 X", status: "discarded", statusNote: "维护成本过高" },
      // Shelved container with rolled-up parked status (no explicit status on container itself!)
      { id: "SHELVED_ROLLUP", parentId: "G", type: "task", title: "搁置增强分支（汇总）" },
      { id: "SR_1", parentId: "SHELVED_ROLLUP", type: "task", title: "施工任务 1", status: "parked" },
      { id: "SR_2", parentId: "SHELVED_ROLLUP", type: "task", title: "施工任务 2", status: "parked" },
      // Explicitly parked container containing a decision target inside
      { id: "SHELVED_EXPLICIT", parentId: "G", type: "task", title: "二期混合路线（显式搁置）", status: "parked", statusNote: "二期条件开启" },
      { id: "SE_DEC", parentId: "SHELVED_EXPLICIT", type: "decision", title: "二期子决策", status: "parked" },
      { id: "SE_LEAF", parentId: "SHELVED_EXPLICIT", type: "task", title: "二期施工叶子", status: "todo" },
      // Active execution branch with pure tasks + milestone (tests edgeBypass & backfill non-retention)
      { id: "VERIFY", parentId: "G", type: "task", title: "验收容器" },
      { id: "T_STEP1", parentId: "VERIFY", type: "task", title: "执行步骤 1", status: "done", report: true },
      { id: "T_BACKFILL_GATE", parentId: "VERIFY", type: "task", title: "补录新增门禁（无实施组）", status: "todo" },
      { id: "M_DELIVER", parentId: "VERIFY", type: "milestone", title: "一期交付", status: "todo", report: false },
      // Pure execution container with ONLY task leaves for Step 5 shallowest carrier fallback
      { id: "OPS", parentId: "G", type: "task", title: "运维执行组" },
      { id: "OPS_SUB", parentId: "OPS", type: "task", title: "运维子任务", status: "todo" },
      { id: "OPS_DEEP", parentId: "OPS_SUB", type: "task", title: "运维更深子任务", status: "todo" },
      // Completed milestone whose children are pure execution tasks
      { id: "M_DONE", parentId: "G", type: "milestone", title: "历史里程碑" },
      { id: "MD_T1", parentId: "M_DONE", type: "task", title: "历史施工 1", status: "done" },
      { id: "MD_T2", parentId: "M_DONE", type: "task", title: "历史施工 2", status: "done" }
    ],
    edges: [
      { source: "S1", target: "T_STEP1", kind: "flow" },
      { source: "T_STEP1", target: "T_BACKFILL_GATE", kind: "depends_on" },
      { source: "T_BACKFILL_GATE", target: "M_DELIVER", kind: "depends_on" },
      { source: "S1", target: "SHELVED_ROLLUP", kind: "flow" },
      { source: "S1", target: "SHELVED_EXPLICIT", kind: "flow" }
    ]
  };

  // Patch 1: Backfilled decisions + an implemented decision adding an implementation-group target + replaced v1
  const p1: PatchFile = {
    id: "p-spine-1",
    graphId: base.id,
    title: "录决定并落实关键任务",
    author: "test",
    state: "pending",
    baseHash: hashGraph(base),
    rationale: "测试脉络六步规则",
    diagnostics: [],
    ops: [
      {
        op: "add_node",
        node: { id: "T_IMPL_GATE", parentId: "VERIFY", type: "task", title: "直接落实门槛任务", status: "todo" }
      },
      {
        op: "add_node",
        node: { id: "T_BASIS_ONLY", parentId: "VERIFY", type: "task", title: "纯依据组新增任务", status: "todo" }
      }
    ],
    recordPlan: {
      requestId: "req-spine-1",
      records: [
        {
          key: "b1",
          type: "basis",
          kind: "document",
          source: "document",
          statement: "测算依据",
          targets: [{ nodeId: "G" }]
        },
        // Replaced v1 decision (must NOT be counted as effective!)
        {
          key: "d_old",
          type: "decision",
          source: "owner",
          choice: "accept",
          topic: "首展条件",
          scope: "一期",
          statement: "旧版：两路跑通即可",
          needsChanges: false,
          targets: [{ nodeId: "M_DELIVER" }]
        },
        // Active v2 decision hitting MULTIPLE targets (M_DELIVER, S1, T_BACKFILL_GATE, SE_DEC)
        {
          key: "d_v2",
          type: "decision",
          source: "owner",
          choice: "accept",
          topic: "首展条件",
          scope: "一期",
          statement: "新版：先完成联合验证再展示",
          replaces: "d_old",
          needsChanges: false,
          targets: [
            { nodeId: "M_DELIVER" },
            { nodeId: "S1" },
            { nodeId: "T_BACKFILL_GATE" },
            { nodeId: "SE_DEC" }
          ]
        },
        // Active decision targeting ONLY hidden execution tasks (OPS_SUB depth 2, OPS_DEEP depth 3) -> Step 5 picks OPS_SUB
        {
          key: "d_ops",
          type: "decision",
          source: "owner",
          choice: "accept",
          topic: "运维口径",
          scope: "运维",
          statement: "统一由运维子任务执行",
          needsChanges: false,
          targets: [{ nodeId: "OPS_DEEP" }, { nodeId: "OPS_SUB" }]
        },
        // Active decision with direct implementation group adding T_IMPL_GATE -> Step 6 keeps T_IMPL_GATE
        {
          key: "d_impl",
          type: "decision",
          source: "owner",
          choice: "accept",
          topic: "新增落实门槛",
          scope: "一期",
          statement: "增加直接落实门槛任务",
          needsChanges: true,
          targets: [{ nodeId: "M_DELIVER" }]
        }
      ],
      groups: [
        {
          key: "g_impl",
          kind: "required",
          goal: "新增落实门槛任务",
          recordIds: ["d_impl"],
          opIndices: [0]
        },
        {
          key: "g_basis",
          kind: "optional",
          goal: "依据附带任务",
          recordIds: ["b1"],
          opIndices: [1]
        }
      ]
    }
  };

  const graph = applySelectedPatchOps(base, p1, [0, 1, 2, 3, 4, 5, 6], {
    now: "2026-12-20T10:00:00.000Z",
    beforeRev: 1
  }).graph;

  // Pending patch with unreviewed records (must ONLY show count badge in spine, never alter visibility or expose text!)
  const pendingPatch: PatchFile = {
    id: "p-pending-secret",
    graphId: graph.id,
    title: "绝密待审草案标题_NEVER_SHOW",
    author: "agent",
    state: "pending",
    baseHash: hashGraph(graph),
    rationale: "待审理由_NEVER_SHOW",
    diagnostics: [],
    ops: [],
    recordPlan: {
      requestId: "req-pending-1",
      records: [
        {
          key: "pr1",
          type: "decision",
          source: "agent",
          choice: "accept",
          topic: "待审主题_NEVER_SHOW",
          scope: "一期",
          statement: "待审陈述_NEVER_SHOW",
          needsChanges: false,
          targets: [{ nodeId: "M_DELIVER" }, { nodeId: "T_BACKFILL_GATE" }]
        },
        {
          key: "pr2",
          type: "observation",
          source: "test",
          decisionId: graph.records!.find((r) => r.type === "decision" && r.topic === "新增落实门槛")!.id,
          coverage: "待审覆盖",
          result: "passed",
          statement: "待审验证文本_NEVER_SHOW",
          evidence: { path: "docs/pending.md", revision: "r1", observedAt: "2026-12-20T11:00:00.000Z" },
          targets: [{ nodeId: "T_BASIS_ONLY" }] // hidden pure execution task -> lifts count badge to VERIFY
        },
        {
          key: "pr3",
          type: "basis",
          kind: "reported",
          source: "reported",
          statement: "搁置分支待审依据_NEVER_SHOW",
          targets: [{ nodeId: "SR_1" }, { nodeId: "SHELVED_ROLLUP" }] // both map to collapsed SHELVED_ROLLUP -> counted once!
        }
      ],
      groups: []
    }
  };

  return { graph, pendingPatch };
}

describe("projectGraph() — view=spine six-step deterministic rules (N14_SPINE)", () => {
  it("applies all six deterministic visibility rules, collapses only shelved containers, and bypasses pure execution leaves", () => {
    const { graph } = buildSpineScenarioGraph();

    // Step 4: default collapsed in spine ONLY collapses outermost parked/discarded containers (NOT done containers like S1/M_DONE!)
    const spineCollapsed = getDefaultCollapsed(graph, "spine");
    expect(spineCollapsed.sort()).toEqual(["SHELVED_EXPLICIT", "SHELVED_ROLLUP"]);
    expect(spineCollapsed).not.toContain("S1");
    expect(spineCollapsed).not.toContain("M_DONE");

    const rg = projectGraph(graph, { view: "spine" });
    const ids = new Set(rg.nodes.map((n) => n.id));
    const byId = new Map(rg.nodes.map((n) => [n.id, n]));

    // Step 1: base types visible (ignoring node.report: false on M_DELIVER and report: true on T_STEP1!)
    for (const id of ["G", "S1", "OPT_A", "OPT_X", "M_DELIVER", "M_DONE"]) {
      expect(ids.has(id)).toBe(true);
    }
    expect(ids.has("T_STEP1")).toBe(false);

    // Step 2 & 4: shelved containers visible as collapsed summary cards, construction leaves hidden by default
    expect(ids.has("SHELVED_ROLLUP")).toBe(true);
    expect(byId.get("SHELVED_ROLLUP")?.isCollapsed).toBe(true);
    expect(byId.get("SHELVED_ROLLUP")?.spineMeta?.isShelvedCollapsedCard).toBe(true);
    expect(ids.has("SR_1")).toBe(false);
    expect(ids.has("SR_2")).toBe(false);

    expect(ids.has("SHELVED_EXPLICIT")).toBe(true);
    expect(byId.get("SHELVED_EXPLICIT")?.isCollapsed).toBe(true);
    expect(byId.get("SHELVED_EXPLICIT")?.spineMeta?.isShelvedCollapsedCard).toBe(true);
    expect(ids.has("SE_DEC")).toBe(false);
    expect(ids.has("SE_LEAF")).toBe(false);

    // Clicking / removing a shelved container from collapsed expands its children
    const expandedShelved = projectGraph(graph, {
      view: "spine",
      collapsed: ["SHELVED_EXPLICIT"]
    });
    const expandedIds = new Set(expandedShelved.nodes.map((n) => n.id));
    expect(expandedIds.has("SR_1")).toBe(true);
    expect(expandedIds.has("SR_2")).toBe(true);
    expect(expandedIds.has("SE_LEAF")).toBe(false);

    // Step 5: decision with hidden-only targets reveals ONLY shallowest target (OPS_SUB) + ancestor (OPS), not OPS_DEEP
    expect(ids.has("OPS")).toBe(true);
    expect(ids.has("OPS_SUB")).toBe(true);
    expect(byId.get("OPS_SUB")?.spineMeta?.retentionReason).toBe("decision_carrier");
    expect(ids.has("OPS_DEEP")).toBe(false);

    // Step 6: direct implementation group addedTarget (T_IMPL_GATE) is retained;
    // backfilled node (T_BACKFILL_GATE) and basis-only group node (T_BASIS_ONLY) stay hidden!
    expect(ids.has("T_IMPL_GATE")).toBe(true);
    expect(byId.get("T_IMPL_GATE")?.spineMeta?.retentionReason).toBe("implemented_target");
    expect(ids.has("T_BACKFILL_GATE")).toBe(false);
    expect(ids.has("T_BASIS_ONLY")).toBe(false);

    // Completed milestone M_DONE hides its 2 pure execution children and reports hiddenExecutionCount = 2
    expect(ids.has("MD_T1")).toBe(false);
    expect(ids.has("MD_T2")).toBe(false);
    expect(byId.get("M_DONE")?.spineMeta?.hiddenExecutionCount).toBe(2);

    // edgeBypass bridges S1 -> T_STEP1 -> T_BACKFILL_GATE -> M_DELIVER with bypassedCount = 2
    const bypassed = rg.edges.find((e) => e.source === "S1" && e.target === "M_DELIVER");
    expect(bypassed).toBeDefined();
    expect(bypassed?.bypassedCount).toBe(2);
    expect(bypassed?.kind).toBe("depends_on");

    // B09 deduplication: 3 effective decisions total (d_v2, d_ops, d_impl; d_old replaced & excluded),
    // never double-counted even though d_v2 hits 4 targets!
    expect(rg.spine?.effectiveDecisionCount).toBe(3);
    expect(rg.spine?.carriedDecisionIds.length).toBe(3);
    expect(rg.spine?.collapsedShelvedContainerIds.sort()).toEqual(["SHELVED_EXPLICIT", "SHELVED_ROLLUP"]);
    expect(rg.spine?.carrierAddedNodeIds).toEqual(["OPS_SUB"]);
    expect(rg.spine?.implementedTargetNodeIds).toEqual(["T_IMPL_GATE"]);

    // M_DELIVER carries d_v2 and d_impl (2 distinct decisions); SHELVED_EXPLICIT lifts d_v2 from SE_DEC
    expect(byId.get("M_DELIVER")?.spineMeta?.decisionIds.length).toBe(2);
    expect(byId.get("SHELVED_EXPLICIT")?.spineMeta?.decisionIds.length).toBe(1);
    expect(byId.get("SHELVED_EXPLICIT")?.spineMeta?.liftedDecisionIds.length).toBe(1);
    expect(byId.get("OPS_SUB")?.spineMeta?.decisionIds.length).toBe(1);
  });

  it("B10: counts pending records without changing visibility or leaking pending text", () => {
    const { graph, pendingPatch } = buildSpineScenarioGraph();
    const withoutPending = projectGraph(graph, { view: "spine" });
    const withPending = projectGraph(graph, {
      view: "spine",
      pendingPatches: [pendingPatch]
    });

    // Visibility is 100% invariant to pending patches
    expect(withPending.nodes.map((n) => n.id)).toEqual(withoutPending.nodes.map((n) => n.id));
    expect(withPending.spine?.effectiveDecisionCount).toBe(3);
    expect(withPending.spine?.pendingRecordCount).toBe(3);
    expect(withPending.spine?.pendingPatchCount).toBe(1);

    const byId = new Map(withPending.nodes.map((n) => [n.id, n]));
    // pr1 targets M_DELIVER (rendered) + T_BACKFILL_GATE (hidden) -> M_DELIVER gets 1
    expect(byId.get("M_DELIVER")?.spineMeta?.pendingRecordCount).toBe(1);
    // pr2 targets only T_BASIS_ONLY (hidden under VERIFY) -> lifts count 1 to VERIFY
    expect(byId.get("VERIFY")?.spineMeta?.pendingRecordCount).toBe(1);
    // pr3 targets SR_1 (folded) and SHELVED_ROLLUP (collapsed) -> deduplicated to 1 on SHELVED_ROLLUP
    expect(byId.get("SHELVED_ROLLUP")?.spineMeta?.pendingRecordCount).toBe(1);

    // No pending text anywhere in RenderGraph serialization
    const serialized = JSON.stringify(withPending);
    expect(serialized).not.toContain("NEVER_SHOW");
  });

  it("B05: keeps workspace, focus, and report projections completely free of spine metadata", () => {
    const { graph, pendingPatch } = buildSpineScenarioGraph();
    for (const view of ["workspace", "focus", "report"] as const) {
      const a = projectGraph(graph, { view, collapsed: getDefaultCollapsed(graph, view) });
      const b = projectGraph(graph, {
        view,
        collapsed: getDefaultCollapsed(graph, view),
        pendingPatches: [pendingPatch]
      });
      expect(a.spine).toBeUndefined();
      expect(a.nodes.every((n) => n.spineMeta === undefined)).toBe(true);
      expect(a.renderHash).toBe(b.renderHash);
    }
  });

  it("replays accurately on workspace tchain graph (all effective decisions carried, zero double counting)", () => {
    const tchainPath = path.resolve(import.meta.dirname, "../../../.thoughtchain/graphs/tchain.tgraph.json");
    if (!fs.existsSync(tchainPath)) return;
    const tchainGraph = JSON.parse(fs.readFileSync(tchainPath, "utf8")) as Graph;
    const rg = projectGraph(tchainGraph, { view: "spine" });

    expect(rg.spine).toBeDefined();
    expect(rg.spine!.visibleNodeCount).toBeLessThan(rg.spine!.totalNodeCount);
    expect(rg.spine!.effectiveDecisionCount).toBeGreaterThanOrEqual(2);
    // Every effective decision has at least one visible carrier
    expect(rg.spine!.carriedDecisionIds.length).toBe(rg.spine!.effectiveDecisionCount);
    // No duplicate decision IDs on any single node
    for (const rn of rg.nodes) {
      const ids = rn.spineMeta?.decisionIds ?? [];
      expect(new Set(ids).size).toBe(ids.length);
    }
    // Completed milestones S3 & S4 hide their execution tasks instead of collapsing away the spine
    const s3 = rg.nodes.find((n) => n.id === "S3");
    const s4 = rg.nodes.find((n) => n.id === "S4");
    expect(s3?.isCollapsed).toBe(false);
    expect(s3?.spineMeta?.hiddenExecutionCount).toBeGreaterThan(0);
    expect(s4?.isCollapsed).toBe(false);
    expect(s4?.spineMeta?.hiddenExecutionCount).toBeGreaterThan(0);
  });
});
