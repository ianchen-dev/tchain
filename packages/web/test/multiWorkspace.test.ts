import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Graph } from "@tchain/core";
import { graphRouteSearch, parseGraphRoute } from "../src/graphNavigation.js";
import { useWorkbenchStore } from "../src/store.js";
import { WorkspaceSelector } from "../src/components/WorkspaceSelector.js";
import {
  fetchGraphDetail,
  fetchGraphs,
  fetchPendingPatches,
  fetchWorkspaces,
  type GraphSummaryItem,
  type WorkspaceSummaryItem
} from "../src/api.js";

vi.mock("../src/api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api.js")>()),
  fetchWorkspaces: vi.fn(),
  fetchGraphs: vi.fn(),
  fetchGraphDetail: vi.fn(),
  fetchPendingPatches: vi.fn()
}));

const graphA: Graph = {
  schemaVersion: 1,
  id: "graph-a",
  title: "项目 A 图谱",
  nodes: [
    { id: "RootA", type: "goal", title: "Root A" },
    { id: "BranchA", parentId: "RootA", type: "option", title: "Branch A" },
    { id: "TaskA1", parentId: "BranchA", type: "task", title: "Task A1", status: "active" }
  ],
  edges: []
};

const graphB: Graph = {
  schemaVersion: 1,
  id: "graph-b",
  title: "项目 B 图谱",
  nodes: [
    { id: "RootB", type: "goal", title: "Root B" },
    { id: "BranchB", parentId: "RootB", type: "option", title: "Branch B" },
    { id: "TaskB1", parentId: "BranchB", type: "task", title: "Task B1", status: "todo" }
  ],
  edges: []
};

const wsA: WorkspaceSummaryItem = {
  id: "ws-a",
  name: "项目 A",
  root: "C:/projects/ws-a",
  exists: true,
  graphCount: 1,
  pendingPatchCount: 0,
  hasExternalChange: false,
  watched: true,
  pinned: false,
  addedAt: "2026-12-06T00:00:00.000Z"
};

const wsB: WorkspaceSummaryItem = {
  id: "ws-b",
  name: "项目 B",
  root: "C:/projects/ws-b",
  exists: true,
  graphCount: 1,
  pendingPatchCount: 2,
  hasExternalChange: false,
  watched: true,
  pinned: false,
  addedAt: "2026-12-06T00:00:00.000Z"
};

function makeGraphSummary(graph: Graph): GraphSummaryItem {
  return {
    id: graph.id,
    file: `.thoughtchain/graphs/${graph.id}.tgraph.json`,
    title: graph.title,
    valid: true,
    errorCount: 0,
    warningCount: 0
  };
}

let location: URL;
let history: {
  state: unknown;
  pushState: ReturnType<typeof vi.fn>;
  replaceState: ReturnType<typeof vi.fn>;
};
let storageMap: Map<string, string>;

beforeEach(() => {
  vi.clearAllMocks();
  location = new URL("http://127.0.0.1:4377/");
  history = { state: {}, pushState: vi.fn(), replaceState: vi.fn() };
  storageMap = new Map<string, string>();
  const update = (state: unknown, _unused: string, url: string) => {
    history.state = state;
    const next = new URL(url, location.href);
    location.search = next.search;
  };
  history.pushState.mockImplementation(update);
  history.replaceState.mockImplementation(update);
  vi.stubGlobal("window", {
    location,
    history,
    localStorage: {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => storageMap.set(k, v),
      removeItem: (k: string) => storageMap.delete(k)
    }
  });
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState());

  vi.mocked(fetchWorkspaces).mockResolvedValue({
    ok: true,
    mode: "hub",
    defaultWorkspaceId: "ws-a",
    workspaces: [wsA, wsB]
  });
  vi.mocked(fetchGraphs).mockImplementation(async (wsId) => {
    const g = wsId === "ws-b" ? graphB : graphA;
    return {
      ok: true,
      workspaceId: wsId ?? "ws-a",
      workspaceRoot: wsId === "ws-b" ? wsB.root : wsA.root,
      graphs: [makeGraphSummary(g)]
    };
  });
  vi.mocked(fetchGraphDetail).mockImplementation(async (graphId, wsId) => {
    const g = wsId === "ws-b" || graphId === "graph-b" ? graphB : graphA;
    return {
      ok: true,
      workspaceId: wsId ?? "ws-a",
      graphId: g.id,
      file: `.thoughtchain/graphs/${g.id}.tgraph.json`,
      workspaceRoot: wsId === "ws-b" ? wsB.root : wsA.root,
      graph: g,
      hash: `${g.id}-hash`,
      warnings: [],
      lastError: null,
      pendingExternalChange: null
    };
  });
  vi.mocked(fetchPendingPatches).mockResolvedValue({
    ok: true,
    graphId: "graph-a",
    count: 0,
    patches: []
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Multi-workspace Web routing, state isolation, and selector purification", () => {
  it("encodes and parses ?workspace= alongside graph/node/drill/view", () => {
    const route = {
      workspaceId: "ws-b",
      graphId: "graph-b",
      nodeId: "TaskB1",
      drillRoot: "BranchB",
      view: "report" as const
    };
    const search = graphRouteSearch(route);
    expect(search).toBe("?workspace=ws-b&graph=graph-b&node=TaskB1&drill=BranchB&view=report");
    expect(parseGraphRoute(search)).toEqual(route);
  });

  it("atomically resets transient state on workspace switch while preserving view and isolating collapse memory", async () => {
    await useWorkbenchStore.getState().bootstrap();
    expect(useWorkbenchStore.getState().activeWorkspaceId).toBe("ws-a");
    expect(location.search).toBe("?workspace=ws-a&graph=graph-a");

    // Mutate state in ws-a: collapse BranchA, set report view, populate navStack/undoStack/selection
    useWorkbenchStore.getState().toggleCollapse("BranchA");
    useWorkbenchStore.setState({
      view: "report",
      selectedNodeId: "TaskA1",
      drillRoot: "BranchA",
      graphNavStack: [
        {
          graphId: "graph-a",
          graphTitle: "项目 A 图谱",
          fromNodeId: "TaskA1",
          fromNodeTitle: "Task A1",
          drillRoot: null
        }
      ],
      undoStack: [{ label: "test", inverse: [], forward: [] }],
      reviewTarget: { kind: "external" }
    });

    // Switch to ws-b
    await useWorkbenchStore.getState().selectWorkspace("ws-b");
    const stB = useWorkbenchStore.getState();
    expect(stB.activeWorkspaceId).toBe("ws-b");
    expect(stB.activeGraphId).toBe("graph-b");
    expect(stB.view).toBe("report"); // preserved!
    expect(stB.graphNavStack).toEqual([]);
    expect(stB.undoStack).toEqual([]);
    expect(stB.reviewTarget).toBeNull();
    expect(stB.selectedNodeId).toBeNull();
    expect(stB.drillRoot).toBeNull();
    expect(location.search).toBe("?workspace=ws-b&graph=graph-b&view=report");

    // Switch back to ws-a -> BranchA collapse memory for ws-a:graph-a is restored!
    await useWorkbenchStore.getState().selectWorkspace("ws-a");
    expect(useWorkbenchStore.getState().collapsedByView.workspace).toContain("BranchA");
  });

  it("resolves legacy /?graph=<id> URLs without ?workspace= to the unique workspace containing that graph", async () => {
    location.search = "?graph=graph-b";
    await useWorkbenchStore.getState().bootstrap();
    expect(useWorkbenchStore.getState().activeWorkspaceId).toBe("ws-b");
    expect(useWorkbenchStore.getState().activeGraphId).toBe("graph-b");
    expect(location.search).toBe("?workspace=ws-b&graph=graph-b");
  });

  it("shows cross-workspace pending badge in workspace view and hides it in report view", () => {
    vi.spyOn(React, "useSyncExternalStore").mockImplementation(
      (_subscribe, getSnapshot) => getSnapshot()
    );
    useWorkbenchStore.setState({
      hubMode: "hub",
      workspaces: [wsA, wsB],
      activeWorkspaceId: "ws-a",
      view: "workspace"
    });
    const workspaceHtml = renderToStaticMarkup(createElement(WorkspaceSelector));
    expect(workspaceHtml).toContain("项目 A");
    expect(workspaceHtml).toContain("tc-ws-trigger-badge");
    expect(workspaceHtml).toContain(">2<");

    // Real-time SSE summary update increments ws-b pending count to 3
    useWorkbenchStore.getState().handleWorkspaceSummary({
      workspaceId: "ws-b",
      summary: { ...wsB, pendingPatchCount: 3 }
    });
    const updatedHtml = renderToStaticMarkup(createElement(WorkspaceSelector));
    expect(updatedHtml).toContain(">3<");

    // Report mode purifies trigger: hides pending badge
    useWorkbenchStore.setState({ view: "report" });
    const reportHtml = renderToStaticMarkup(createElement(WorkspaceSelector));
    expect(reportHtml).toContain("项目 A");
    expect(reportHtml).not.toContain("tc-ws-trigger-badge");
  });
});
