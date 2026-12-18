import { describe, expect, it } from "vitest";
import { applyOps, computeNewlyUnlockedNodes, type Graph } from "../src/index.js";

function baseGraph(
  nodes: Graph["nodes"],
  edges: Graph["edges"] = []
): Graph {
  return {
    schemaVersion: 1,
    id: "unlock-test",
    title: "Unlock Test Graph",
    nodes,
    edges
  };
}

describe("computeNewlyUnlockedNodes (P3)", () => {
  it("unlocks downstream leaves when a single active or todo predecessor becomes done", () => {
    const before = baseGraph(
      [
        { id: "P1", type: "task", title: "Proxy gateway", status: "active" },
        { id: "C1", type: "task", title: "List adapter", status: "todo" },
        { id: "C2", type: "task", title: "Doc fetcher", status: "todo" },
        { id: "C3", type: "task", title: "End-to-end verify", status: "todo" },
        { id: "FREE", type: "task", title: "Already ready task", status: "todo" }
      ],
      [
        { source: "P1", target: "C1", kind: "depends_on" },
        { source: "P1", target: "C2", kind: "flow" },
        { source: "C1", target: "C3", kind: "depends_on" }
      ]
    );

    const { graph: after } = applyOps(before, [
      { op: "update_node", id: "P1", set: { status: "done" } }
    ]);

    expect(computeNewlyUnlockedNodes(before, after)).toEqual([
      { id: "C1", title: "List adapter" },
      { id: "C2", title: "Doc fetcher" }
    ]);
  });

  it("does not report a multi-predecessor node until all blocking predecessors are satisfied", () => {
    const g0 = baseGraph(
      [
        { id: "A", type: "task", title: "Pred A", status: "active" },
        { id: "B", type: "task", title: "Pred B", status: "todo" },
        { id: "C", type: "task", title: "Join task", status: "todo" }
      ],
      [
        { source: "A", target: "C", kind: "depends_on" },
        { source: "B", target: "C", kind: "depends_on" }
      ]
    );

    // Only A finishes -> B still blocks C
    const { graph: g1 } = applyOps(g0, [
      { op: "update_node", id: "A", set: { status: "done" } }
    ]);
    expect(computeNewlyUnlockedNodes(g0, g1)).toEqual([]);

    // Now B finishes -> C unlocks
    const { graph: g2 } = applyOps(g1, [
      { op: "update_node", id: "B", set: { status: "done" } }
    ]);
    expect(computeNewlyUnlockedNodes(g1, g2)).toEqual([
      { id: "C", title: "Join task" }
    ]);
  });

  it("unlocks downstream node when a blocking edge is removed", () => {
    const before = baseGraph(
      [
        { id: "A", type: "task", title: "Blocker", status: "blocked" },
        { id: "B", type: "task", title: "Waiting task", status: "todo" }
      ],
      [{ source: "A", target: "B", kind: "depends_on" }]
    );

    const { graph: after } = applyOps(before, [
      { op: "remove_edge", source: "A", target: "B" }
    ]);

    expect(computeNewlyUnlockedNodes(before, after)).toEqual([
      { id: "B", title: "Waiting task" }
    ]);
  });

  it("never triggers for parked or discarded nodes (including container inheritance)", () => {
    const before = baseGraph(
      [
        { id: "P", type: "task", title: "Predecessor", status: "active" },
        { id: "D_PARKED", type: "task", title: "Parked child", status: "parked" },
        { id: "D_DISCARDED", type: "task", title: "Discarded child", status: "discarded" },
        { id: "G_PARKED", type: "milestone", title: "Parked group", status: "parked" },
        { id: "G_PARKED_LEAF", parentId: "G_PARKED", type: "task", title: "Leaf under parked group", status: "todo" },
        { id: "G_DISC", type: "milestone", title: "Discarded group", status: "discarded" },
        { id: "G_DISC_LEAF", parentId: "G_DISC", type: "task", title: "Leaf under discarded group", status: "todo" },
        { id: "D_BLOCKED", type: "task", title: "Explicitly blocked", status: "blocked" },
        { id: "D_OK", type: "task", title: "Normal todo", status: "todo" }
      ],
      [
        { source: "P", target: "D_PARKED", kind: "depends_on" },
        { source: "P", target: "D_DISCARDED", kind: "depends_on" },
        { source: "P", target: "G_PARKED", kind: "depends_on" },
        { source: "P", target: "G_DISC", kind: "depends_on" },
        { source: "P", target: "D_BLOCKED", kind: "depends_on" },
        { source: "P", target: "D_OK", kind: "depends_on" }
      ]
    );

    const { graph: after } = applyOps(before, [
      { op: "update_node", id: "P", set: { status: "done" } }
    ]);

    expect(computeNewlyUnlockedNodes(before, after)).toEqual([
      { id: "D_OK", title: "Normal todo" }
    ]);
  });

  it("ignores newly added ready nodes, reopened nodes, and revises edges", () => {
    const before = baseGraph(
      [
        { id: "DONE_N", type: "task", title: "Previously done", status: "done" },
        { id: "ACT_N", type: "task", title: "Previously active", status: "active" },
        { id: "REV_SRC", type: "decision", title: "Old decision", status: "active" },
        { id: "REV_TGT", type: "decision", title: "New decision", status: "todo" }
      ],
      [{ source: "REV_SRC", target: "REV_TGT", kind: "revises" }]
    );

    const { graph: after } = applyOps(before, [
      { op: "update_node", id: "DONE_N", set: { status: "todo" } },
      { op: "update_node", id: "ACT_N", set: { status: "todo" } },
      { op: "update_node", id: "REV_SRC", set: { status: "done" } },
      { op: "add_node", node: { id: "BRAND_NEW", type: "task", title: "Fresh task", status: "todo" } }
    ]);

    expect(computeNewlyUnlockedNodes(before, after)).toEqual([]);
  });

  it("propagates container completion and container-targeted edges accurately", () => {
    const before = baseGraph(
      [
        { id: "UP_GRP", type: "milestone", title: "Upstream phase" },
        { id: "U1", parentId: "UP_GRP", type: "task", title: "U1", status: "done" },
        { id: "U2", parentId: "UP_GRP", type: "task", title: "U2", status: "active" },
        { id: "DN_GRP", type: "milestone", title: "Downstream phase" },
        { id: "D1", parentId: "DN_GRP", type: "task", title: "D1", status: "todo" },
        { id: "D2", parentId: "DN_GRP", type: "task", title: "D2", status: "todo" }
      ],
      [{ source: "UP_GRP", target: "DN_GRP", kind: "flow" }]
    );

    const { graph: after } = applyOps(before, [
      { op: "update_node", id: "U2", set: { status: "done" } },
      { op: "update_node", id: "D2", set: { title: "D2 renamed" } }
    ]);

    expect(computeNewlyUnlockedNodes(before, after)).toEqual([
      { id: "D1", title: "D1" },
      { id: "D2", title: "D2 renamed" }
    ]);
  });
});
