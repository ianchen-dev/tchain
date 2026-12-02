import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applyOps, evaluatePatchAgainstGraph, extractPatchTouchedTargets, hashGraph, preparePatchOps, type Graph, type PatchFile } from "@tchain/core";
import { isFullyConflictedPatch, type PendingPatchItem } from "../src/api.js";
import { useWorkbenchStore } from "../src/store.js";
import { formatShortLocalTime } from "../src/utils/time.js";

const graph: Graph = { schemaVersion: 1, id: "gov-web", title: "Review", nodes: [
  { id: "A", type: "task", title: "A", status: "todo" }, { id: "B", type: "task", title: "B", status: "todo" }
], edges: [] };
const prepared = preparePatchOps(graph, [
  { op: "update_node", id: "A", set: { title: "Updated A" } },
  { op: "update_node", id: "B", set: { title: "Updated B" } }
]);
const patch: PatchFile = { id: "old", graphId: graph.id, title: "Old", rationale: "", author: "test",
  state: "pending", baseHash: hashGraph(graph), ops: prepared.ops, diagnostics: [] };
function item(current: Graph, candidate = patch): PendingPatchItem {
  return { patch: candidate, file: "old.patch.json", evaluation: evaluatePatchAgainstGraph(current, candidate),
    touched: extractPatchTouchedTargets(candidate.ops, current),
    overlap: { overlappingPatchIds: [], overlappingNodeIds: [], overlappingEdgeKeys: [] } };
}
const fullyChanged = applyOps(graph, [
  { op: "update_node", id: "A", set: { title: "Human A" } },
  { op: "update_node", id: "B", set: { title: "Human B" } }
]).graph;

beforeEach(() => useWorkbenchStore.setState({ ...useWorkbenchStore.getInitialState(), graph,
  activeGraphId: graph.id, loading: false }));
afterEach(() => vi.unstubAllGlobals());

it("marks only completely conflicted proposals as eligible for batch rejection", () => {
  const partial = applyOps(graph, [{ op: "update_node", id: "A", set: { title: "Human A" } }]).graph;
  expect(isFullyConflictedPatch(item(graph))).toBe(false);
  expect(isFullyConflictedPatch(item(partial))).toBe(false);
  expect(isFullyConflictedPatch(item(fullyChanged))).toBe(true);
  expect(isFullyConflictedPatch({ ...item(graph), evaluation: null })).toBe(false);
});

it("sends exactly the fully conflicted IDs on explicit cleanup and refreshes the review queue", async () => {
  const stale = item(fullyChanged);
  const safe = item(graph, { ...patch, id: "safe" });
  const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, graphId: graph.id,
    rejectedIds: ["old"], skippedIds: [] }))).mockResolvedValueOnce(new Response(JSON.stringify({ patches: [safe] })));
  vi.stubGlobal("fetch", fetch);
  useWorkbenchStore.setState({ pendingPatches: [stale, safe], reviewTarget: { kind: "patch", patchId: "old" } });
  expect(fetch).not.toHaveBeenCalled();
  await useWorkbenchStore.getState().rejectInvalidPatches();
  expect(fetch.mock.calls[0]![0]).toBe(`/api/graphs/${graph.id}/patches/reject-batch`);
  expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({ patchIds: ["old"] });
  expect(useWorkbenchStore.getState()).toMatchObject({ pendingPatches: [safe], reviewTarget: null,
    mutating: false, toast: { message: "已批量驳回并归档 1 份失效提案" } });
});

it("does not submit cleanup in report mode, while mutating, or for partially safe proposals", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  useWorkbenchStore.setState({ pendingPatches: [item(fullyChanged)], view: "report" });
  await useWorkbenchStore.getState().rejectInvalidPatches();
  useWorkbenchStore.setState({ view: "workspace", mutating: true });
  await useWorkbenchStore.getState().rejectInvalidPatches();
  useWorkbenchStore.setState({ mutating: false, pendingPatches: [item(graph)] });
  await useWorkbenchStore.getState().rejectInvalidPatches();
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps the queue intact and restores controls when batch rejection fails", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unavailable")));
  const stale = item(fullyChanged);
  useWorkbenchStore.setState({ pendingPatches: [stale] });
  await useWorkbenchStore.getState().rejectInvalidPatches();
  expect(useWorkbenchStore.getState()).toMatchObject({ pendingPatches: [stale], mutating: false,
    toast: { kind: "error", message: "Unavailable" } });
});

it("formats local queue timestamps for today, earlier dates and prior years", () => {
  const now = new Date(2026, 11, 2, 12).getTime();
  expect(formatShortLocalTime(new Date(2026, 11, 2, 9, 43).toISOString(), now)).toBe("09:43");
  expect(formatShortLocalTime(new Date(2026, 11, 1, 23, 43).toISOString(), now)).toBe("12-01 23:43");
  expect(formatShortLocalTime(new Date(2025, 11, 1, 23, 43).toISOString(), now)).toBe("2025-12-01 23:43");
  expect(formatShortLocalTime("invalid", now)).toBe("invalid");
});
