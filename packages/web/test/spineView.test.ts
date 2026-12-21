import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import ELK from "elkjs/lib/elk.bundled.js";
import {
  applySelectedPatchOps,
  compileDecisionHistory,
  evaluatePatchAgainstGraph,
  extractPatchTouchedTargets,
  getDefaultCollapsed,
  getNodeDecisions,
  hashGraph,
  projectGraph,
  type Graph,
  type PatchFile
} from "@tchain/core";
import { graphRouteSearch, parseGraphRoute } from "../src/graphNavigation.js";
import { buildElkGraph, flattenElkOutput, type ElkNodeOutput } from "../src/layout/elkGraph.js";
import { formatElkEdgeBadge } from "../src/components/ElkEdge.js";
import { DecisionList } from "../src/components/NodeDecisionsSection.js";
import { useWorkbenchStore } from "../src/store.js";

function makeGraphAndPending(): { graph: Graph; pending: PatchFile } {
  const base: Graph = {
    schemaVersion: 1,
    id: "web-spine",
    title: "Web Spine",
    nodes: [
      { id: "G", type: "goal", title: "总目标" },
      { id: "D1", parentId: "G", type: "decision", title: "关键决策", status: "done" },
      { id: "M_DONE", parentId: "G", type: "milestone", title: "已完成里程碑" },
      { id: "MD_T1", parentId: "M_DONE", type: "task", title: "纯执行步骤 1", status: "done" },
      { id: "MD_T2", parentId: "M_DONE", type: "task", title: "纯执行步骤 2", status: "done" },
      { id: "PARKED_BOX", parentId: "G", type: "task", title: "搁置分支" },
      { id: "P1", parentId: "PARKED_BOX", type: "task", title: "搁置任务 1", status: "parked" },
      { id: "V", parentId: "G", type: "task", title: "验收容器" },
      { id: "V_TASK", parentId: "V", type: "task", title: "隐藏执行", status: "todo" },
      { id: "Q4", parentId: "V", type: "milestone", title: "一期交付", status: "todo" }
    ],
    edges: [
      { source: "D1", target: "V_TASK", kind: "flow" },
      { source: "V_TASK", target: "Q4", kind: "depends_on" }
    ]
  };

  const approved: PatchFile = {
    id: "approved-1",
    graphId: base.id,
    title: "已审决定",
    author: "owner",
    state: "pending",
    baseHash: hashGraph(base),
    rationale: "",
    diagnostics: [],
    ops: [],
    recordPlan: {
      requestId: "approved-1",
      groups: [],
      records: [
        {
          key: "dec-v1",
          type: "decision",
          source: "owner",
          occurredAt: "2026-12-18",
          choice: "accept",
          topic: "首展门槛",
          scope: "一期",
          statement: "初版：跑通即可展示",
          needsChanges: false,
          targets: [{ nodeId: "Q4" }]
        },
        {
          key: "dec-v2",
          type: "decision",
          source: "owner",
          occurredAt: "2026-12-19",
          choice: "accept",
          topic: "首展门槛",
          scope: "一期",
          statement: "已审现行：先通过 100 股联合验证",
          reason: "避免展示翻车",
          replaces: "dec-v1",
          needsChanges: false,
          targets: [{ nodeId: "Q4" }]
        }
      ]
    }
  };
  const graph = applySelectedPatchOps(base, approved, [0, 1], {
    now: "2026-12-19T10:00:00.000Z",
    beforeRev: 1
  }).graph;

  const pending: PatchFile = {
    id: "pending-patch-1",
    graphId: graph.id,
    title: "未审提案标题_SECRET",
    author: "agent",
    state: "pending",
    baseHash: hashGraph(graph),
    rationale: "未审理由_SECRET",
    diagnostics: [],
    ops: [],
    recordPlan: {
      requestId: "pending-1",
      groups: [],
      records: [
        {
          key: "p-rec-1",
          type: "decision",
          source: "agent",
          choice: "accept",
          topic: "未审议题_SECRET",
          scope: "一期",
          statement: "未审内容_SECRET",
          needsChanges: false,
          targets: [{ nodeId: "Q4" }]
        },
        {
          key: "p-rec-2",
          type: "basis",
          kind: "estimate",
          source: "estimate",
          statement: "未审估算_SECRET",
          targets: [{ nodeId: "Q4" }]
        }
      ]
    }
  };

  return { graph, pending };
}

beforeEach(() => {
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState());
});

describe("view=spine web route, store, layout, and projection-safe sidebar (B09/B10/B05)", () => {
  it("B09: round-trips ?view=spine route and restores parked/discarded visibility when switching from report to spine", () => {
    const route = {
      workspaceId: "finance-news-flash",
      graphId: "announcement-source-replacement",
      nodeId: "Q4",
      drillRoot: null,
      view: "spine" as const
    };
    const search = graphRouteSearch(route);
    expect(search).toContain("view=spine");
    expect(parseGraphRoute(search)).toEqual(route);

    const { graph } = makeGraphAndPending();
    useWorkbenchStore.setState({
      graph,
      view: "report",
      showDiscarded: false,
      showParked: false,
      collapsedByView: {
        workspace: getDefaultCollapsed(graph, "workspace"),
        focus: getDefaultCollapsed(graph, "focus"),
        report: getDefaultCollapsed(graph, "report"),
        spine: getDefaultCollapsed(graph, "spine")
      }
    });

    useWorkbenchStore.getState().setView("spine");
    const st = useWorkbenchStore.getState();
    expect(st.view).toBe("spine");
    expect(st.showDiscarded).toBe(true);
    expect(st.showParked).toBe(true);
    expect(st.collapsedByView.spine).toEqual(["PARKED_BOX"]);
  });

  it("switches out of spine to workspace when opening patch review", () => {
    const { graph, pending } = makeGraphAndPending();
    useWorkbenchStore.setState({
      graph,
      view: "spine",
      pendingPatches: [
        {
          patch: pending,
          file: "pending.json",
          evaluation: evaluatePatchAgainstGraph(graph, pending),
          touched: extractPatchTouchedTargets(pending.ops, graph),
          overlap: { overlappingPatchIds: [], overlappingNodeIds: [], overlappingEdgeKeys: [] }
        }
      ]
    });
    useWorkbenchStore.getState().openPatchReview(pending.id);
    expect(useWorkbenchStore.getState().view).toBe("workspace");
    expect(useWorkbenchStore.getState().reviewTarget).toEqual({
      kind: "patch",
      patchId: pending.id
    });
  });

  it("renders containers whose children are all hidden execution leaves as cards in ELK layout", async () => {
    const { graph, pending } = makeGraphAndPending();
    const rg = projectGraph(graph, { view: "spine", pendingPatches: [pending] });
    const { elkGraph } = buildElkGraph(rg);
    const elk = new ELK();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const out = (await elk.layout(elkGraph as any)) as ElkNodeOutput;
    const result = flattenElkOutput(rg, out, 0);

    // M_DONE has 2 hidden execution children -> rendered as a leaf card, never an empty container!
    const mDone = result.nodes.find((n) => n.id === "M_DONE");
    expect(mDone?.kind).toBe("leaf");
    expect(mDone?.renderNode?.spineMeta?.hiddenExecutionCount).toBe(2);

    // V has visible child Q4 -> remains a container frame
    const vBox = result.nodes.find((n) => n.id === "V");
    expect(vBox?.kind).toBe("container");

    // PARKED_BOX is collapsed shelved summary card
    const parked = result.nodes.find((n) => n.id === "PARKED_BOX");
    expect(parked?.kind).toBe("leaf");
    expect(parked?.renderNode?.isCollapsed).toBe(true);
    expect(parked?.renderNode?.spineMeta?.isShelvedCollapsedCard).toBe(true);
  });

  it("B10: spine sidebar shows reviewed decisions & evolution while reducing pending records to count-only badge", () => {
    const { graph, pending } = makeGraphAndPending();
    const decisions = getNodeDecisions(graph, "Q4", {
      pendingPatches: [pending],
      expandDecisions: true
    });
    const history = compileDecisionHistory(graph, { nodeId: "Q4" });

    // Spine mode: shows reviewed decision + evolution, count badge `待审 2`, ZERO pending text!
    const spineHtml = renderToStaticMarkup(
      createElement(DecisionList, {
        report: false,
        spine: true,
        workspaceId: "test",
        items: decisions?.items ?? [],
        decisionHistory: history,
        jump() {},
        review() {}
      })
    );
    expect(spineHtml).toContain("已审现行：先通过 100 股联合验证");
    expect(spineHtml).toContain("演进（共 2 版）");
    expect(spineHtml).toContain("待审 2");
    expect(spineHtml).not.toContain("SECRET");
    expect(spineHtml).not.toContain("查看待审提案");
    expect(spineHtml).not.toContain("待审实施");

    // Node with ONLY pending records (0 reviewed decisions) still shows count-only badge in spine
    const onlyPendingItems = (decisions?.items ?? []).filter((i) => i.state === "pending");
    const pendingOnlySpineHtml = renderToStaticMarkup(
      createElement(DecisionList, {
        report: false,
        spine: true,
        workspaceId: "test",
        items: onlyPendingItems,
        jump() {},
        review() {}
      })
    );
    expect(pendingOnlySpineHtml).toContain("待审 2");
    expect(pendingOnlySpineHtml).not.toContain("SECRET");

    // B05: report view stays clean without evolution or pending badges
    const reportHtml = renderToStaticMarkup(
      createElement(DecisionList, {
        report: true,
        spine: false,
        workspaceId: "test",
        items: decisions?.items ?? [],
        decisionHistory: history,
        jump() {},
        review() {}
      })
    );
    expect(reportHtml).toContain("已审现行：先通过 100 股联合验证");
    expect(reportHtml).not.toContain("演进");
    expect(reportHtml).not.toContain("待审");
    expect(reportHtml).not.toContain("SECRET");
  });

  it("formats bypassed execution edge badges as '经过 n 个执行步骤' in spine view while keeping '跳过 n 步' in other views", () => {
    const { graph } = makeGraphAndPending();
    const rgSpine = projectGraph(graph, { view: "spine" });
    const bypassed = rgSpine.edges.find((e) => e.source === "D1" && e.target === "Q4");
    expect(bypassed).toBeDefined();
    expect(bypassed?.bypassedCount).toBe(1);
    expect(formatElkEdgeBadge({ renderEdge: bypassed!, isSpine: true })).toBe("经过 1 个执行步骤");
    expect(formatElkEdgeBadge({ renderEdge: bypassed!, isSpine: false })).toBe("跳过 1 步");
  });
});
