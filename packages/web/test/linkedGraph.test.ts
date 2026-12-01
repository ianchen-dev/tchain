import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { projectGraph, type Graph, type Status } from "@tchain/core";
import { graphRouteSearch, parseGraphRoute } from "../src/graphNavigation.js";
import { linkedGraphProgress, linkedGraphWarnings } from "../src/linkedGraph.js";
import { useWorkbenchStore } from "../src/store.js";
import { LinkedGraphPortal } from "../src/components/LinkedGraphPortal.js";
import { estimateNodeSize } from "../src/layout/sizing.js";
import { fetchGraphDetail, fetchGraphs, fetchPendingPatches, postGraphOps, type GraphSummaryItem } from "../src/api.js";

vi.mock("../src/api.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/api.js")>(),
  fetchGraphDetail: vi.fn(), fetchGraphs: vi.fn(), fetchPendingPatches: vi.fn(), postGraphOps: vi.fn()
}));

const parent: Graph = { schemaVersion: 1, id: "parent", title: "项目总图", nodes: [
  { id: "Root", type: "goal", title: "Root" },
  { id: "Branch", parentId: "Root", type: "option", title: "Branch" },
  { id: "Entry", parentId: "Branch", type: "task", title: "专项入口", status: "todo", linkedGraph: { graphId: "child", nodeId: "X" } }
], edges: [] };
const child: Graph = { schemaVersion: 1, id: "child", title: "专项图谱", nodes: [
  { id: "C", type: "goal", title: "C" },
  { id: "X", parentId: "C", type: "task", title: "X", status: "done", linkedGraph: { graphId: "parent", nodeId: "Entry" } }
], edges: [] };
function summary(id: string, counts: Partial<NonNullable<GraphSummaryItem["counts"]>> = {}): GraphSummaryItem {
  return { id, file: `${id}.tgraph.json`, title: id, valid: true, errorCount: 0, warningCount: 0,
    derivedStatus: "active", counts: { todo: 0, active: 1, blocked: 0, done: 2, parked: 0, discarded: 1,
      total: 4, leafTotal: 4, containerTotal: 0, ...counts } };
}
let location: URL;
let history: { state: unknown; pushState: ReturnType<typeof vi.fn>; replaceState: ReturnType<typeof vi.fn> };

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  location = new URL("http://localhost/?graph=parent");
  history = { state: {}, pushState: vi.fn(), replaceState: vi.fn() };
  const update = (state: unknown, _unused: string, url: string) => {
    history.state = state;
    const next = new URL(url, location.href);
    location.search = next.search;
  };
  history.pushState.mockImplementation(update);
  history.replaceState.mockImplementation(update);
  vi.stubGlobal("window", { location, history });
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState());
  useWorkbenchStore.setState({ graph: parent, activeGraphId: parent.id, graphHash: "parent-hash", loading: false,
    graphs: [summary("parent"), summary("child")], drillRoot: "Branch" });
  vi.mocked(fetchGraphDetail).mockImplementation(async (id) => ({
    ok: true, workspaceRoot: "test", graphId: id, file: `${id}.tgraph.json`,
    graph: id === "child" ? child : parent, hash: `${id}-hash`, warnings: [], lastError: null, pendingExternalChange: null
  }));
  vi.mocked(fetchPendingPatches).mockResolvedValue({ ok: true, graphId: "test", count: 0, patches: [] });
  vi.mocked(fetchGraphs).mockResolvedValue({ ok: true, workspaceRoot: "test", graphs: [summary("parent"), summary("child")] });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("linked progress and presentation", () => {
  it("excludes discarded effective leaves and handles empty and invalid targets", () => {
    expect(linkedGraphProgress(summary("child"))).toMatchObject({ total: 3, done: 2, ratio: 2 / 3 });
    expect(linkedGraphProgress(summary("child", { done: 0, active: 0, discarded: 4 }))).toMatchObject({ total: 0, ratio: 0 });
    expect(linkedGraphProgress({ ...summary("child"), valid: false })).toBeNull();
  });
  it.each([
    ["done", { active: 1 }, "子图谱仍有未完成事项"],
    ["todo", { active: 1 }, "子图谱已启动推进"],
    ["active", { done: 3, active: 0 }, "子图谱已全部完成"],
    ["todo", { blocked: 1, active: 0 }, "子图谱当前处于阻塞态"]
  ] as const)("warns for %s", (status, counts, message) => {
    expect(linkedGraphWarnings(status, summary("child", counts))).toContain(message);
  });
  it.each(["parked", "discarded"] as Status[])("honors effective %s overrides", (status) => {
    expect(linkedGraphWarnings(status, summary("child", { blocked: 1, active: 0 }))).toEqual([]);
  });
  it("keeps the portal in report mode while hiding review and divergence hints", () => {
    // Render using the client snapshot instead of Zustand's empty SSR snapshot.
    vi.spyOn(React, "useSyncExternalStore").mockImplementation((_subscribe, getSnapshot) => getSnapshot());
    useWorkbenchStore.setState({ graphs: [{ ...summary("child"), pendingPatchCount: 3, hasExternalChange: true }] });
    const node = parent.nodes[2]!;
    const workspace = renderToStaticMarkup(createElement(LinkedGraphPortal, { node, effectiveStatus: "todo" }));
    expect(workspace).toContain("待审 Patch");
    expect(workspace).toContain("子图谱已启动推进");
    useWorkbenchStore.setState({ view: "report" });
    const report = renderToStaticMarkup(createElement(LinkedGraphPortal, { node, effectiveStatus: "todo" }));
    expect(report).toContain("2/3 完成");
    expect(report).not.toContain("待审 Patch");
    expect(report).not.toContain("子图谱已启动推进");
    expect(report).not.toContain("外部变更");
  });

  it("reserves portal height before layout in workspace and report views", () => {
    for (const view of ["workspace", "report"] as const) {
      const rendered = projectGraph(parent, { view, collapsed: [], revealNodeIds: ["Entry"] }).nodes.find((n) => n.id === "Entry")!;
      const without = { ...rendered, node: { ...rendered.node, linkedGraph: undefined } };
      expect(estimateNodeSize(rendered, view).height - estimateNodeSize(without, view).height).toBe(view === "report" ? 44 : 38);
    }
  });
});

describe("graph navigation and browser routes", () => {
  it("round-trips encoded routes, omits defaults and preserves unrelated parameters", () => {
    const route = { graphId: "child", nodeId: "X", drillRoot: "C", view: "report" as const };
    expect(parseGraphRoute(graphRouteSearch(route))).toEqual(route);
    expect(graphRouteSearch({ ...route, nodeId: null, drillRoot: null, view: "workspace" }, "?node=old&view=focus&debug=1"))
      .toBe("?debug=1&graph=child");
    expect(parseGraphRoute("?view=unknown").view).toBe("workspace");
  });

  it("inherits report mode, reveals collapsed anchors, pushes history and returns to the source drill", async () => {
    useWorkbenchStore.setState({ view: "report" });
    await useWorkbenchStore.getState().openLinkedGraph("Entry");
    let state = useWorkbenchStore.getState();
    expect(state.activeGraphId).toBe("child");
    expect(state.view).toBe("report");
    expect(state.selectedNodeId).toBe("X");
    expect(state.collapsedByView.report).not.toContain("C");
    expect(state.graphNavStack[0]).toMatchObject({ graphId: "parent", fromNodeId: "Entry", drillRoot: "Branch" });
    expect(location.search).toBe("?graph=child&node=X&view=report");
    expect(history.pushState).toHaveBeenCalledTimes(1);
    expect(projectGraph(state.graph!, { view: state.view, collapsed: state.collapsedByView.report, revealNodeIds: state.fitViewTarget?.nodeIds }).nodes.some((n) => n.id === "X")).toBe(true);
    await state.returnToGraph();
    state = useWorkbenchStore.getState();
    expect(state.view).toBe("report");
    expect(state.activeGraphId).toBe("parent");
    expect(state.drillRoot).toBe("Branch");
    expect(state.selectedNodeId).toBe("Entry");
    expect(state.graphNavStack).toEqual([]);
    expect(history.pushState).toHaveBeenCalledTimes(2);
  });

  it("replaces ordinary selection history and restores URL with its navigation stack", async () => {
    useWorkbenchStore.getState().selectNode("Entry");
    expect(location.search).toContain("node=Entry");
    expect(history.pushState).not.toHaveBeenCalled();
    await useWorkbenchStore.getState().openLinkedGraph("Entry");
    const stack = useWorkbenchStore.getState().graphNavStack;
    location.search = "?graph=child&node=X&view=focus";
    await useWorkbenchStore.getState().restoreGraphRoute(stack);
    expect(useWorkbenchStore.getState()).toMatchObject({ activeGraphId: "child", selectedNodeId: "X", view: "focus", graphNavStack: stack });
    expect(history.pushState).toHaveBeenCalledTimes(1);
    await useWorkbenchStore.getState().selectGraph("parent");
    expect(useWorkbenchStore.getState().graphNavStack).toEqual([]);
  });

  it("restores the return stack after a reload inside a linked graph", async () => {
    await useWorkbenchStore.getState().openLinkedGraph("Entry");
    const stack = useWorkbenchStore.getState().graphNavStack;
    useWorkbenchStore.setState(useWorkbenchStore.getInitialState());
    await useWorkbenchStore.getState().bootstrap();
    expect(useWorkbenchStore.getState()).toMatchObject({ activeGraphId: "child", selectedNodeId: "X", graphNavStack: stack });
  });

  it("caps cyclic navigation at twenty entries", async () => {
    for (let i = 0; i < 25; i++) await useWorkbenchStore.getState().openLinkedGraph(i % 2 === 0 ? "Entry" : "X");
    expect(useWorkbenchStore.getState().graphNavStack).toHaveLength(20);
  });

  it("opens the root for a missing anchor and falls back from a missing URL graph", async () => {
    await useWorkbenchStore.getState().selectGraph("child", { nodeId: "Gone" });
    expect(useWorkbenchStore.getState()).toMatchObject({ activeGraphId: "child", drillRoot: null, selectedNodeId: null });
    expect(useWorkbenchStore.getState().toast?.message).toContain("目标节点 Gone 不存在");
    location.search = "?graph=gone&node=Gone&view=report";
    await useWorkbenchStore.getState().bootstrap();
    expect(useWorkbenchStore.getState()).toMatchObject({ activeGraphId: "parent", view: "report" });
    expect(useWorkbenchStore.getState().toast?.message).toContain("图谱 gone 不存在");
  });

  it("degrades missing or broken targets without discarding the source", async () => {
    useWorkbenchStore.setState({ graphs: [{ ...summary("child"), valid: false }] });
    await useWorkbenchStore.getState().openLinkedGraph("Entry");
    expect(fetchGraphDetail).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().activeGraphId).toBe("parent");
    expect(useWorkbenchStore.getState().toast?.message).toBe("目标图谱存在错误");
    useWorkbenchStore.setState({ graphs: [] });
    await useWorkbenchStore.getState().openLinkedGraph("Entry");
    expect(useWorkbenchStore.getState().toast?.message).toBe("目标图谱缺失");
  });

  it("preserves the source if a target becomes invalid during navigation", async () => {
    vi.mocked(fetchGraphDetail).mockResolvedValueOnce({ ok: true, graphId: "child", file: "child.tgraph.json", workspaceRoot: "test", graph: child, hash: "stale", warnings: [], pendingExternalChange: null, lastError: { message: "目标图谱存在错误", errors: [], at: "2026-12-01T00:00:00Z" } });
    await useWorkbenchStore.getState().openLinkedGraph("Entry");
    expect(useWorkbenchStore.getState()).toMatchObject({ activeGraphId: "parent", graph: parent, graphNavStack: [], loading: false });
    expect(history.pushState).not.toHaveBeenCalled();
  });

  it("still loads diagnostics when selecting an invalid graph directly", async () => {
    const lastError = { message: "Invalid graph", errors: [], at: "2026-12-01T00:00:00Z" };
    vi.mocked(fetchGraphDetail).mockResolvedValueOnce({ ok: false, graphId: "child", file: "child.tgraph.json", workspaceRoot: "test", graph: null, hash: null, warnings: [], pendingExternalChange: null, lastError });
    await useWorkbenchStore.getState().selectGraph("child", { stack: [], history: "replace" });
    expect(useWorkbenchStore.getState()).toMatchObject({ activeGraphId: "child", graph: null, lastError, loading: false });
  });

  it("ignores stale loads after a newer graph selection", async () => {
    const nextDetail = vi.mocked(fetchGraphDetail).getMockImplementation()!;
    let resolve!: (detail: Awaited<ReturnType<typeof fetchGraphDetail>>) => void;
    vi.mocked(fetchGraphDetail).mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    const slow = useWorkbenchStore.getState().selectGraph("child");
    await useWorkbenchStore.getState().selectGraph("parent");
    resolve(await nextDetail("child"));
    await slow;
    expect(useWorkbenchStore.getState().activeGraphId).toBe("parent");
    expect(useWorkbenchStore.getState().graph?.id).toBe("parent");
  });

  it("refreshes child summaries without switching away from the parent", async () => {
    vi.mocked(fetchGraphs).mockResolvedValue({ ok: true, workspaceRoot: "test", graphs: [summary("parent"), summary("child", { active: 0, done: 3 })] });
    await useWorkbenchStore.getState().refreshActiveGraph();
    expect(useWorkbenchStore.getState().activeGraphId).toBe("parent");
    expect(linkedGraphProgress(useWorkbenchStore.getState().graphs[1])?.ratio).toBe(1);
  });

  it("ignores stale SSE refreshes when a later refresh has already completed", async () => {
    const oldList = { ok: true, workspaceRoot: "test", graphs: [summary("parent"), summary("child")] };
    let resolve!: (list: typeof oldList) => void;
    vi.mocked(fetchGraphs).mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    const slow = useWorkbenchStore.getState().refreshActiveGraph();
    vi.mocked(fetchGraphs).mockResolvedValueOnce({ ...oldList, graphs: [summary("parent"), summary("child", { active: 0, done: 3 })] });
    await useWorkbenchStore.getState().refreshActiveGraph();
    resolve(oldList);
    await slow;
    expect(linkedGraphProgress(useWorkbenchStore.getState().graphs[1])?.ratio).toBe(1);
  });

  it("records explicit status synchronization in the normal undo stack", async () => {
    const graph = { ...parent, nodes: parent.nodes.map((n) => n.id === "Entry" ? { ...n, status: "active" as const } : n) };
    const inverse = [{ op: "update_node" as const, id: "Entry", set: { status: "todo" as const } }];
    vi.mocked(postGraphOps).mockResolvedValueOnce({ ok: true, graphId: parent.id, graph, hash: "changed", warnings: [], inverse, savedRev: null });
    expect(await useWorkbenchStore.getState().submitOps([{ op: "update_node", id: "Entry", set: { status: "active" } }])).toBe(true);
    expect(useWorkbenchStore.getState().undoStack[0]!.inverse).toEqual(inverse);
    vi.mocked(postGraphOps).mockResolvedValueOnce({ ok: true, graphId: parent.id, graph: parent, hash: "original", warnings: [], inverse: [], savedRev: null });
    await useWorkbenchStore.getState().undo();
    expect(useWorkbenchStore.getState().graph?.nodes.find((n) => n.id === "Entry")?.status).toBe("todo");
  });
});
