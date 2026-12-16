import { describe, expect, it } from "vitest";
import { deriveGraph, type Graph } from "@tchain/core";
import { buildRelationGroupSummary } from "../src/utils/relations.js";

describe("buildRelationGroupSummary", () => {
  const graph: Graph = {
    schemaVersion: 1,
    id: "rel-test",
    title: "Relations Test",
    nodes: [
      { id: "Root", type: "goal", title: "Root" },
      { id: "DoneDep", parentId: "Root", type: "task", title: "Done upstream", status: "done" },
      { id: "ParkedParent", parentId: "Root", type: "option", title: "Parked container", status: "parked" },
      { id: "InheritedParked", parentId: "ParkedParent", type: "task", title: "Inherited parked task", status: "todo" },
      {
        id: "BlockedDep",
        parentId: "Root",
        type: "task",
        title: "Blocked upstream",
        status: "blocked",
        statusNote: "等待外部接口文档\\n预计周五确认"
      },
      { id: "ActiveDep", parentId: "Root", type: "task", title: "Active upstream", status: "active" },
      { id: "TargetNode", parentId: "Root", type: "task", title: "Target node", status: "todo" },
      { id: "DownstreamTodo", parentId: "Root", type: "task", title: "Downstream task", status: "todo" }
    ],
    edges: [
      { source: "DoneDep", target: "TargetNode", kind: "depends_on" },
      { source: "InheritedParked", target: "TargetNode", kind: "depends_on" },
      { source: "BlockedDep", target: "TargetNode", kind: "depends_on" },
      { source: "ActiveDep", target: "TargetNode", kind: "flow" },
      { source: "TargetNode", target: "DownstreamTodo", kind: "depends_on" }
    ]
  };

  it("resolves incoming dependency effective statuses, inherited origin, normalized statusNote, and counts", () => {
    const derived = deriveGraph(graph);
    const incoming = derived.incomingEdges.get("TargetNode") ?? [];
    const summary = buildRelationGroupSummary(derived, incoming, "incoming");

    expect(summary.items).toHaveLength(4);
    expect(summary.counts).toEqual({
      todo: 0,
      active: 1,
      blocked: 1,
      done: 1,
      parked: 1,
      discarded: 0
    });

    expect(summary.items[0]).toMatchObject({
      peerId: "DoneDep",
      effectiveStatus: "done",
      inheritedFromId: undefined,
      statusNote: undefined
    });
    expect(summary.items[1]).toMatchObject({
      peerId: "InheritedParked",
      effectiveStatus: "parked",
      inheritedFromId: "ParkedParent",
      statusNote: undefined
    });
    expect(summary.items[2]).toMatchObject({
      peerId: "BlockedDep",
      effectiveStatus: "blocked",
      inheritedFromId: undefined,
      statusNote: "等待外部接口文档\n预计周五确认"
    });
    expect(summary.items[3]).toMatchObject({
      peerId: "ActiveDep",
      effectiveStatus: "active"
    });
  });

  it("resolves outgoing dependency statuses and handles dangling edges gracefully", () => {
    const derived = deriveGraph(graph);
    const outgoing = [
      ...(derived.outgoingEdges.get("TargetNode") ?? []),
      { source: "TargetNode", target: "MissingNode", kind: "depends_on" as const }
    ];
    const summary = buildRelationGroupSummary(derived, outgoing, "outgoing");

    expect(summary.items).toHaveLength(2);
    expect(summary.counts.todo).toBe(1);
    expect(summary.items[0]).toMatchObject({
      peerId: "DownstreamTodo",
      effectiveStatus: "todo"
    });
    expect(summary.items[1]).toMatchObject({
      peerId: "MissingNode",
      peerNode: undefined,
      effectiveStatus: undefined
    });
  });
});
