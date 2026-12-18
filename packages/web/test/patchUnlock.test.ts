import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyOps,
  evaluatePatchAgainstGraph,
  extractPatchTouchedTargets,
  hashGraph,
  preparePatchOps,
  type Graph,
  type PatchFile
} from "@tchain/core";
import type { PendingPatchItem } from "../src/api.js";
import { resolveUnlockedBannerItems } from "../src/components/PatchUnlockBanner.js";
import { useWorkbenchStore } from "../src/store.js";

const beforeGraph: Graph = {
  schemaVersion: 1,
  id: "p3-web",
  title: "P3 Web Unlock Test",
  nodes: [
    { id: "P1", type: "task", title: "Proxy gateway", status: "active" },
    { id: "C1", type: "task", title: "List adapter", status: "todo" },
    { id: "C2", type: "task", title: "Doc fetcher", status: "todo" }
  ],
  edges: [
    { source: "P1", target: "C1", kind: "depends_on" },
    { source: "P1", target: "C2", kind: "depends_on" }
  ]
};

const afterGraph = applyOps(beforeGraph, [
  { op: "update_node", id: "P1", set: { status: "done" } }
]).graph;

const prepared = preparePatchOps(beforeGraph, [
  { op: "update_node", id: "P1", set: { status: "done" } }
]);

const patch: PatchFile = {
  id: "patch-p1-done",
  graphId: beforeGraph.id,
  title: "完成代理网关",
  rationale: "完成前置任务",
  author: "test",
  state: "pending",
  baseHash: hashGraph(beforeGraph),
  ops: prepared.ops,
  diagnostics: []
};

const pendingItem: PendingPatchItem = {
  patch,
  file: "patch-p1-done.patch.json",
  evaluation: evaluatePatchAgainstGraph(beforeGraph, patch),
  touched: extractPatchTouchedTargets(patch.ops, beforeGraph),
  overlap: { overlappingPatchIds: [], overlappingNodeIds: [], overlappingEdgeKeys: [] }
};

beforeEach(() => {
  useWorkbenchStore.setState({
    ...useWorkbenchStore.getInitialState(),
    activeWorkspaceId: "ws-demo",
    activeGraphId: beforeGraph.id,
    graph: beforeGraph,
    graphHash: hashGraph(beforeGraph),
    loading: false,
    pendingPatches: [pendingItem],
    reviewTarget: { kind: "patch", patchId: patch.id },
    reviewSelectedIndices: [0]
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("web patch unlock linkage (P3)", () => {
  it("stores patchUnlockNotice after applyActivePatch returns newlyUnlockedNodes and clears on dismiss", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            graph: afterGraph,
            hash: hashGraph(afterGraph),
            inverse: [],
            warnings: [],
            patch: { ...patch, state: "applied" },
            appliedIndices: [0],
            skippedIndices: [],
            savedRev: { rev: 1, at: "2026-12-18T12:00:00.000Z", source: "patch", title: "snap", counts: { addNode: 0, updateNode: 1, removeNode: 0, addEdge: 0, removeEdge: 0 }, hash: hashGraph(beforeGraph) },
            newlyUnlockedNodes: [
              { id: "C1", title: "List adapter" },
              { id: "C2", title: "Doc fetcher" }
            ]
          })
        )
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, graphId: beforeGraph.id, count: 0, patches: [] })));
    vi.stubGlobal("fetch", fetchMock);

    await useWorkbenchStore.getState().applyActivePatch();

    expect(useWorkbenchStore.getState().patchUnlockNotice).toEqual({
      patchId: patch.id,
      patchTitle: patch.title,
      graphId: beforeGraph.id,
      workspaceId: "ws-demo",
      nodes: [
        { id: "C1", title: "List adapter" },
        { id: "C2", title: "Doc fetcher" }
      ]
    });

    useWorkbenchStore.getState().dismissPatchUnlockNotice();
    expect(useWorkbenchStore.getState().patchUnlockNotice).toBeNull();
  });

  it("clears previous patchUnlockNotice when next applied patch unlocks no nodes", async () => {
    useWorkbenchStore.setState({
      patchUnlockNotice: {
        patchId: "earlier-patch",
        patchTitle: "Old",
        graphId: beforeGraph.id,
        workspaceId: "ws-demo",
        nodes: [{ id: "C1", title: "List adapter" }]
      }
    });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            graph: afterGraph,
            hash: hashGraph(afterGraph),
            inverse: [],
            warnings: [],
            patch: { ...patch, state: "applied" },
            appliedIndices: [0],
            skippedIndices: [],
            savedRev: { rev: 2, at: "2026-12-18T12:01:00.000Z", source: "patch", title: "snap", counts: { addNode: 0, updateNode: 1, removeNode: 0, addEdge: 0, removeEdge: 0 }, hash: hashGraph(beforeGraph) },
            newlyUnlockedNodes: []
          })
        )
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, graphId: beforeGraph.id, count: 0, patches: [] })));
    vi.stubGlobal("fetch", fetchMock);

    await useWorkbenchStore.getState().applyActivePatch();
    expect(useWorkbenchStore.getState().patchUnlockNotice).toBeNull();
  });

  it("resolves live status and dispatchability for unlocked banner items", () => {
    const mutatedGraph = applyOps(afterGraph, [
      { op: "update_node", id: "C1", set: { title: "List adapter (live)" } },
      { op: "update_node", id: "C2", set: { status: "done" } }
    ]).graph;

    const items = resolveUnlockedBannerItems(mutatedGraph, {
      patchId: patch.id,
      patchTitle: patch.title,
      graphId: beforeGraph.id,
      workspaceId: "ws-demo",
      nodes: [
        { id: "C1", title: "List adapter" },
        { id: "C2", title: "Doc fetcher" },
        { id: "REMOVED", title: "Gone" }
      ]
    });

    expect(items).toEqual([
      {
        id: "C1",
        title: "List adapter (live)",
        exists: true,
        dispatchable: true,
        status: "todo"
      },
      {
        id: "C2",
        title: "Doc fetcher",
        exists: true,
        dispatchable: false,
        status: "done"
      },
      {
        id: "REMOVED",
        title: "Gone",
        exists: false,
        dispatchable: false
      }
    ]);

    expect(
      resolveUnlockedBannerItems(mutatedGraph, {
        patchId: patch.id,
        patchTitle: patch.title,
        graphId: "other-graph",
        workspaceId: "ws-demo",
        nodes: [{ id: "C1", title: "List adapter" }]
      })
    ).toEqual([]);
  });
});
