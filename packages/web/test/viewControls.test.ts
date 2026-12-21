import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDefaultCollapsed, projectGraph, type Graph, type ViewMode } from "@tchain/core";
import { getCollapseAllContainerIds, isAllExpanded, useWorkbenchStore } from "../src/store.js";
import { fetchGraphDetail, fetchPendingPatches } from "../src/api.js";

vi.mock("../src/api.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/api.js")>(),
  fetchGraphDetail: vi.fn(),
  fetchPendingPatches: vi.fn()
}));

const graph: Graph = {
  schemaVersion: 1, id: "view-controls", title: "View controls",
  nodes: [
    { id: "Root", type: "goal", title: "Root" },
    { id: "Done", parentId: "Root", type: "option", title: "Done" },
    { id: "Child", parentId: "Done", type: "task", title: "Child", status: "done" },
    { id: "Pending", parentId: "Root", type: "task", title: "Pending", status: "todo" }
  ], edges: []
};
const views: ViewMode[] = ["workspace", "focus", "report"];

beforeEach(() => {
  vi.clearAllMocks();
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState());
});

describe("default completed-container collapse", () => {
  it.each(["parked", "discarded"] as const)("defaults %s branches to collapsed and allows expansion", async (status) => {
    const branchGraph: Graph = { ...graph, nodes: [...graph.nodes,
      { id: "Branch", parentId: "Root", type: "option", title: "Branch", status },
      { id: "Nested", parentId: "Branch", type: "option", title: "Nested", status: "todo" },
      { id: "NestedChild", parentId: "Nested", type: "task", title: "Nested child", status: "todo" },
      { id: "RolledUp", parentId: "Root", type: "option", title: "Rolled up" },
      { id: "StatusChild", parentId: "RolledUp", type: "task", title: "Status child", status }
    ] };
    vi.mocked(fetchGraphDetail).mockResolvedValue({
      ok: true, graphId: graph.id, file: "view-controls.tgraph.json",
      graph: branchGraph, hash: "test-hash", workspaceRoot: "test", warnings: [],
      lastError: null, pendingExternalChange: null
    });
    vi.mocked(fetchPendingPatches).mockResolvedValue({ ok: true, graphId: graph.id, count: 0, patches: [] });
    await useWorkbenchStore.getState().selectGraph(graph.id);
    for (const view of views) {
      const state = useWorkbenchStore.getState();
      expect(state.collapsedByView[view]).toContain("Branch");
      expect(state.collapsedByView[view]).toContain("RolledUp");
      expect(state.collapsedByView[view]).not.toContain("Nested");
      expect(state.collapsedByView[view]).not.toContain("StatusChild");
      const rendered = projectGraph(branchGraph, { view, collapsed: state.collapsedByView[view],
        showParked: true, showDiscarded: true });
      expect(rendered.nodes.find((n) => n.id === "Branch")?.isCollapsed).toBe(true);
      expect(rendered.nodes.map((n) => n.id)).not.toContain("NestedChild");
    }
    useWorkbenchStore.getState().toggleCollapse("Branch");
    expect(useWorkbenchStore.getState().collapsedByView.workspace).not.toContain("Branch");
    useWorkbenchStore.getState().expandAll();
    const state = useWorkbenchStore.getState();
    const expanded = projectGraph(branchGraph, { view: "workspace", collapsed: state.collapsedByView.workspace,
      showParked: state.showParked, showDiscarded: state.showDiscarded });
    expect(expanded.nodes.map((n) => n.id)).toContain("NestedChild");
    expect(expanded.nodes.map((n) => n.id)).toContain("StatusChild");
    expect(expanded.nodes.every((n) => !n.isCollapsed)).toBe(true);
  });

  it("initializes every view when opening a graph", async () => {
    vi.mocked(fetchGraphDetail).mockResolvedValue({
      ok: true, graphId: graph.id, file: "view-controls.tgraph.json",
      graph, hash: "test-hash", workspaceRoot: "test", warnings: [],
      lastError: null, pendingExternalChange: null
    });
    vi.mocked(fetchPendingPatches).mockResolvedValue({ ok: true, graphId: graph.id, count: 0, patches: [] });
    await useWorkbenchStore.getState().selectGraph(graph.id);
    for (const view of views) {
      const state = useWorkbenchStore.getState();
      expect(state.collapsedByView[view]).toEqual(getDefaultCollapsed(graph, view));
      expect(state.collapsedByView[view]).toContain("Done");
    }
    const state = useWorkbenchStore.getState();
    const rendered = projectGraph(graph, { view: "workspace", collapsed: state.collapsedByView.workspace });
    expect(rendered.nodes.map((n) => n.id)).toEqual(["Root", "Done", "Pending"]);
    expect(rendered.nodes.find((n) => n.id === "Done")?.isCollapsed).toBe(true);
  });

  it.each(views)("preserves manual expansion when returning to %s", (view) => {
    useWorkbenchStore.setState({ graph, view, collapsedByView: {
      workspace: ["Done"], focus: ["Done"], report: ["Done"], spine: []
    } });
    useWorkbenchStore.getState().toggleCollapse("Done");
    useWorkbenchStore.getState().setView(view === "workspace" ? "focus" : "workspace");
    useWorkbenchStore.getState().setView(view);
    expect(useWorkbenchStore.getState().collapsedByView[view]).toEqual([]);
  });
});

describe("expand all", () => {
  it.each(views)("expands nested containers and resets visibility in %s", (view) => {
    const withHidden: Graph = { ...graph, nodes: [...graph.nodes,
      { id: "Parked", parentId: "Root", type: "task", title: "Parked", status: "parked" },
      { id: "Discarded", parentId: "Root", type: "task", title: "Discarded", status: "discarded" }
    ] };
    const collapsedByView = { workspace: ["Root", "Done"], focus: ["Root", "Done"], report: ["Root", "Done"], spine: ["Root", "Done"] };
    useWorkbenchStore.setState({ graph: withHidden, view, collapsedByView, drillRoot: "Done",
      showParked: false, showDiscarded: false, focusHideDimmed: true,
      fitViewTarget: { nonce: 0, nodeIds: ["Child"] } });
    const nonce = useWorkbenchStore.getState().fitViewNonce;
    useWorkbenchStore.getState().expandAll();
    const state = useWorkbenchStore.getState();
    expect(state.collapsedByView[view]).toEqual([]);
    for (const other of views.filter((v) => v !== view)) {
      expect(state.collapsedByView[other]).toEqual(collapsedByView[other]);
    }
    expect(state.drillRoot).toBeNull();
    expect(state.showParked).toBe(true);
    expect(state.showDiscarded).toBe(true);
    expect(state.focusHideDimmed).toBe(false);
    expect(state.fitViewTarget).toBeNull();
    expect(state.fitViewNonce).toBe(nonce + 1);
    const rendered = projectGraph(withHidden, { view, collapsed: state.collapsedByView[view],
      showParked: state.showParked, showDiscarded: state.showDiscarded, focusHideDimmed: state.focusHideDimmed });
    expect(rendered.nodes.every((n) => !n.isCollapsed)).toBe(true);
    if (view !== "report") {
      expect(rendered.nodes.map((n) => n.id).sort()).toEqual(withHidden.nodes.map((n) => n.id).sort());
    }
    useWorkbenchStore.getState().setView(view === "workspace" ? "focus" : "workspace");
    useWorkbenchStore.getState().setView(view);
    expect(useWorkbenchStore.getState().collapsedByView[view]).toEqual([]);
  });

  it("does nothing before a graph is loaded", () => {
    const before = useWorkbenchStore.getState();
    before.expandAll();
    expect(useWorkbenchStore.getState()).toBe(before);
  });
});


describe("expand/collapse all toggle", () => {
  it.each(views)("cycles and keeps sole outer container open in %s", (view) => {
    const collapsedByView = { workspace: ["Done"], focus: ["Done"], report: ["Done"], spine: ["Done"] };
    useWorkbenchStore.setState({ graph, view, collapsedByView, drillRoot: "Done" });
    const toggle = () => useWorkbenchStore.getState().toggleExpandAll();
    const expanded = () => isAllExpanded(useWorkbenchStore.getState());
    expect(expanded()).toBe(false);
    toggle();
    expect(expanded()).toBe(true);
    const nonce = useWorkbenchStore.getState().fitViewNonce;
    toggle();
    let state = useWorkbenchStore.getState();
    expect(expanded()).toBe(false);
    expect(state.collapsedByView[view]).toEqual(["Done"]);
    expect(state.showDiscarded).toBe(false);
    expect(state.showParked).toBe(false);
    expect(state.drillRoot).toBeNull();
    expect(state.fitViewTarget).toBeNull();
    expect(state.fitViewNonce).toBe(nonce + 1);
    for (const other of views.filter((v) => v !== view)) {
      expect(state.collapsedByView[other]).toEqual(collapsedByView[other]);
    }
    const rendered = projectGraph(graph, { view, collapsed: state.collapsedByView[view] });
    expect(rendered.nodes.find((n) => n.id === "Root")?.isCollapsed).toBe(false);
    expect(rendered.nodes.find((n) => n.id === "Done")?.isCollapsed).toBe(true);
    toggle();
    expect(expanded()).toBe(true);
    useWorkbenchStore.getState().toggleCollapse("Root");
    expect(expanded()).toBe(false);
    toggle();
    expect(expanded()).toBe(true);
    useWorkbenchStore.getState().toggleCollapse("Done");
    expect(expanded()).toBe(false);
    toggle();
    expect(expanded()).toBe(true);
    useWorkbenchStore.getState().drillInto("Done");
    expect(expanded()).toBe(false);
    toggle();
    useWorkbenchStore.getState().setShowParked(false);
    expect(expanded()).toBe(false);
    toggle();
    expect(expanded()).toBe(true);
  });

  it("keeps nested containers collapsed inside sole outer container and collapses all when multiple outer containers exist", () => {
    const nestedSingleRoot: Graph = {
      schemaVersion: 1, id: "nested-single-root", title: "Nested single root",
      nodes: [
        { id: "Outer", type: "goal", title: "Outer" },
        { id: "Group", parentId: "Outer", type: "decision", title: "Group" },
        { id: "Inner", parentId: "Group", type: "option", title: "Inner" },
        { id: "Leaf", parentId: "Inner", type: "task", title: "Leaf", status: "todo" },
        { id: "TopLeaf", type: "milestone", title: "Top leaf", status: "todo" }
      ], edges: []
    };
    expect(getCollapseAllContainerIds(nestedSingleRoot).sort()).toEqual(["Group", "Inner"]);

    useWorkbenchStore.setState({ graph: nestedSingleRoot, view: "workspace" });
    useWorkbenchStore.getState().toggleExpandAll();
    let state = useWorkbenchStore.getState();
    expect(state.collapsedByView.workspace.sort()).toEqual(["Group", "Inner"]);
    state.toggleCollapse("Group");
    state = useWorkbenchStore.getState();
    const afterExpandGroup = projectGraph(nestedSingleRoot, {
      view: "workspace",
      collapsed: state.collapsedByView.workspace
    });
    expect(afterExpandGroup.nodes.find((n) => n.id === "Outer")?.isCollapsed).toBe(false);
    expect(afterExpandGroup.nodes.find((n) => n.id === "Group")?.isCollapsed).toBe(false);
    expect(afterExpandGroup.nodes.find((n) => n.id === "Inner")?.isCollapsed).toBe(true);

    const multiRoot: Graph = {
      schemaVersion: 1, id: "multi-root", title: "Multi root",
      nodes: [
        { id: "RootA", type: "decision", title: "Root A" },
        { id: "SubA", parentId: "RootA", type: "option", title: "Sub A" },
        { id: "LeafA", parentId: "SubA", type: "task", title: "Leaf A", status: "todo" },
        { id: "RootB", type: "decision", title: "Root B" },
        { id: "LeafB", parentId: "RootB", type: "task", title: "Leaf B", status: "todo" }
      ], edges: []
    };
    expect(getCollapseAllContainerIds(multiRoot).sort()).toEqual(["RootA", "RootB", "SubA"]);

    useWorkbenchStore.setState(useWorkbenchStore.getInitialState());
    useWorkbenchStore.setState({ graph: multiRoot, view: "workspace" });
    useWorkbenchStore.getState().toggleExpandAll();
    state = useWorkbenchStore.getState();
    expect(state.collapsedByView.workspace.sort()).toEqual(["RootA", "RootB", "SubA"]);
    state.toggleCollapse("RootA");
    state = useWorkbenchStore.getState();
    const afterExpandRootA = projectGraph(multiRoot, {
      view: "workspace",
      collapsed: state.collapsedByView.workspace
    });
    expect(afterExpandRootA.nodes.find((n) => n.id === "SubA")?.isCollapsed).toBe(true);

    const flatSingleContainer: Graph = {
      schemaVersion: 1, id: "flat-single", title: "Flat single",
      nodes: [
        { id: "Only", type: "goal", title: "Only" },
        { id: "Task1", parentId: "Only", type: "task", title: "Task 1", status: "todo" }
      ], edges: []
    };
    expect(getCollapseAllContainerIds(flatSingleContainer)).toEqual(["Only"]);
  });

  it("does nothing without a graph", () => {
    const before = useWorkbenchStore.getState();
    before.toggleExpandAll();
    expect(useWorkbenchStore.getState()).toBe(before);
    expect(isAllExpanded(before)).toBe(false);
  });
});

describe("swimlane mode controls", () => {
  it("opens floating legend by default, folds/expands modules independently from free topology, and cleans up on exit", () => {
    const modGraph: Graph = {
      schemaVersion: 1,
      id: "swimlane-ctrl",
      title: "Swimlane controls",
      nodes: [
        { id: "Root", type: "goal", title: "Root" },
        { id: "ModA", parentId: "Root", type: "task", title: "Module A" },
        { id: "A1", parentId: "ModA", type: "task", title: "A1", status: "todo" },
        { id: "A2", parentId: "ModA", type: "task", title: "A2", status: "todo" },
        { id: "ModB", parentId: "Root", type: "task", title: "Module B" },
        { id: "B1", parentId: "ModB", type: "task", title: "B1", status: "done" },
        { id: "B2", parentId: "ModB", type: "task", title: "B2", status: "done" }
      ],
      edges: [
        { source: "A1", target: "A2", kind: "flow" },
        { source: "B1", target: "B2", kind: "flow" }
      ]
    };

    useWorkbenchStore.setState({
      graph: modGraph,
      view: "workspace",
      collapsedByView: { workspace: ["ModB"], focus: ["ModB"], report: ["ModA", "ModB"], spine: [] },
      taskLaneLegendCollapsed: true
    });

    const store = useWorkbenchStore.getState();
    expect(store.swimlaneMode).toBe(false);

    // Entering swimlane opens floating legend by default and starts with all modules expanded
    store.setSwimlaneMode(true);
    let state = useWorkbenchStore.getState();
    expect(state.swimlaneMode).toBe(true);
    expect(state.taskLaneLegendCollapsed).toBe(false);
    expect(state.swimlaneCollapsed).toEqual([]);
    expect(isAllExpanded(state)).toBe(true);

    // Toggle individual module collapse inside swimlane without mutating free topology collapsedByView
    store.toggleCollapse("ModA");
    state = useWorkbenchStore.getState();
    expect(state.swimlaneCollapsed).toEqual(["ModA"]);
    expect(state.collapsedByView.workspace).toEqual(["ModB"]);
    expect(isAllExpanded(state)).toBe(false);

    // Focusing a lane whose module is collapsed targets the collapsed container card
    store.focusTaskLaneNodes(["A1", "A2"], 1);
    state = useWorkbenchStore.getState();
    expect(state.activeTaskLaneIndex).toBe(1);
    expect(state.fitViewTarget?.nodeIds).toEqual(["ModA"]);

    // Global expand-all expands swimlane modules, then second click collapses all swimlane modules
    store.toggleExpandAll();
    expect(useWorkbenchStore.getState().swimlaneCollapsed).toEqual([]);
    expect(isAllExpanded(useWorkbenchStore.getState())).toBe(true);

    store.toggleExpandAll();
    expect(useWorkbenchStore.getState().swimlaneCollapsed.sort()).toEqual(["ModA", "ModB"]);
    expect(isAllExpanded(useWorkbenchStore.getState())).toBe(false);

    // Lane filter toggle & exit swimlane cleanup
    store.toggleTaskLaneFilter(2);
    expect(useWorkbenchStore.getState().activeTaskLaneIndex).toBe(2);
    store.setSwimlaneMode(false);
    state = useWorkbenchStore.getState();
    expect(state.swimlaneMode).toBe(false);
    expect(state.activeTaskLaneIndex).toBeNull();
    // Free topology collapsedByView remained untouched throughout
    expect(state.collapsedByView.workspace).toEqual(["ModB"]);
    expect(state.collapsedByView.report).toEqual(["ModA", "ModB"]);
  });
});
