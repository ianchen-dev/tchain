import { describe, expect, it } from "vitest";
import {
  computePendingPatchOverlaps, extractPatchTouchedTargets, findPendingPatchOverlaps,
  PatchFileSchema, type Graph, type Op, type PatchFile
} from "../src/index.js";

const graph: Graph = {
  schemaVersion: 1, id: "governance", title: "Governance",
  nodes: [
    { id: "Root", type: "goal", title: "Root" },
    { id: "Child", parentId: "Root", type: "task", title: "Child" },
    { id: "Leaf", parentId: "Child", type: "task", title: "Leaf" },
    { id: "Other", type: "task", title: "Other" }
  ], edges: [{ source: "Leaf", target: "Other" }]
};
const patch = (id: string, ops: Op[]): PatchFile => ({
  id, graphId: graph.id, title: id, author: "test", rationale: "", baseHash: "hash",
  state: "pending", diagnostics: [], ops
});
const add = (id: string): Op => ({ op: "add_node", node: { id, parentId: "Root", type: "task", title: id } });
const update = (id: string): Op => ({ op: "update_node", id, set: { title: "Updated" } });

describe("pending patch governance", () => {
  it("parses legacy proposals and optional supersession metadata", () => {
    const legacy = patch("old", [update("Child")]);
    expect(PatchFileSchema.parse(legacy)).toEqual(legacy);
    expect(PatchFileSchema.parse({ ...legacy, state: "superseded", supersededBy: "new",
      supersededAt: "2026-12-02T00:00:00Z", supersedes: ["older"] }).state).toBe("superseded");
  });

  it("extracts sorted unique writes and structural references without treating parents as writes", () => {
    const ops: Op[] = [add("New"), update("Child"),
      { op: "update_node", id: "Child", set: { parentId: "Other", after: "Leaf" } },
      { op: "add_edge", source: "New", target: "Other" }];
    expect(extractPatchTouchedTargets(ops, graph)).toEqual({ nodeIds: ["Child", "New"],
      edgeKeys: ["New->Other"], removedNodeIds: [], referencedNodeIds: ["Leaf", "New", "Other", "Root"] });
    expect(ops[0]).toEqual(add("New"));
  });

  it("allows different sibling additions and unrelated branch edits", () => {
    expect(findPendingPatchOverlaps([add("NewA")], [patch("b", [add("NewB")])], graph)).toEqual([]);
    expect(findPendingPatchOverlaps([update("Child")], [patch("b", [update("Other")])], graph)).toEqual([]);
  });

  it.each([
    [[update("Child")], [update("Child")], ["Child"], []],
    [[add("New")], [add("New")], ["New"], []],
    [[{ op: "add_edge", source: "Leaf", target: "Other" }],
      [{ op: "remove_edge", source: "Leaf", target: "Other" }], [], ["Leaf->Other"]]
  ] as [Op[], Op[], string[], string[]][])("detects same-node, same-ID and same-edge writes", (a, b, nodes, edges) => {
    expect(findPendingPatchOverlaps(a, [patch("b", b)], graph)).toMatchObject([
      { patchId: "b", overlappingNodeIds: nodes, overlappingEdgeKeys: edges }
    ]);
  });

  it.each([
    [update("Leaf")], [add("New")],
    [{ op: "update_node", id: "Other", set: { parentId: "Child" } }],
    [{ op: "update_node", id: "Other", set: { after: "Leaf" } }],
    [{ op: "add_edge", source: "Leaf", target: "Other" }]
  ] as Op[][])("detects cascade deletion against descendant writes and structure references", (...ops) => {
    const remove: Op[] = [{ op: "remove_node", id: "Root", cascade: true }];
    expect(findPendingPatchOverlaps(remove, [patch("b", ops)], graph)).toHaveLength(1);
    expect(findPendingPatchOverlaps(ops, [patch("a", remove)], graph)).toHaveLength(1);
  });

  it("captures incident edges and uses only the root when no base graph is available", () => {
    const ops: Op[] = [{ op: "remove_node", id: "Root", cascade: true }];
    expect(extractPatchTouchedTargets(ops, graph)).toEqual({ nodeIds: ["Child", "Leaf", "Root"],
      removedNodeIds: ["Child", "Leaf", "Root"], edgeKeys: ["Leaf->Other"], referencedNodeIds: [] });
    expect(extractPatchTouchedTargets(ops).nodeIds).toEqual(["Root"]);
    expect(extractPatchTouchedTargets([{ ...ops[0]!, op: "remove_node", id: "Root", cascade: false }], graph).nodeIds).toEqual(["Root"]);
  });

  it("aggregates symmetric overlaps without self entries and with deduplicated targets", () => {
    const patches = [patch("a", [update("Child")]), patch("b", [update("Child")]),
      patch("c", [update("Child")]), patch("d", [update("Other")])];
    const overlaps = computePendingPatchOverlaps(patches, graph);
    expect(overlaps.get("a")).toEqual({ overlappingPatchIds: ["b", "c"], overlappingNodeIds: ["Child"], overlappingEdgeKeys: [] });
    expect(overlaps.get("b")?.overlappingPatchIds).toEqual(["a", "c"]);
    expect(overlaps.get("d")?.overlappingPatchIds).toEqual([]);
  });
});
