import { describe, expect, it } from "vitest";
import {
  applyOps, canonicalizeGraph, compileContext, diffGraphs, evaluatePatchAgainstGraph,
  getGraphOverview, hashGraph, preparePatchOps, projectGraph, serializeGraph, validateGraph,
  type Graph, type LinkedGraph, type Op, type PatchFile
} from "../src/index.js";

const original: Graph = { schemaVersion: 1, id: "parent", title: "Parent", nodes: [
  { id: "A", type: "decision", title: "Decision", status: "active" },
  { id: "B", type: "task", title: "Task", status: "todo" }
], edges: [{ source: "A", target: "B" }] };
const link: LinkedGraph = { graphId: "child", nodeId: "Task1", label: "专项" };
const linked = (): Graph => ({ ...original, nodes: original.nodes.map((n) => ({ ...n, linkedGraph: link })) });

describe("linked graph schema, operations and single-graph boundaries", () => {
  it.each([{ graphId: "child" }, link])("accepts valid references and canonicalizes key order", (reference) => {
    const graph: Graph = { ...original, nodes: [{ ...original.nodes[0]!, linkedGraph: reference }] , edges: [] };
    expect(validateGraph(graph).ok).toBe(true);
    const canonical = canonicalizeGraph(graph);
    expect(Object.keys(canonical.nodes[0]!.linkedGraph!)).toEqual(Object.keys(reference));
    expect(serializeGraph(canonicalizeGraph(canonical))).toBe(serializeGraph(canonical));
    const ordered = canonicalizeGraph({ ...graph, nodes: [{ ...graph.nodes[0]!, linkedGraph: { label: "入口", nodeId: "T", graphId: "child" }, report: true }] });
    expect(Object.keys(ordered.nodes[0]!.linkedGraph!)).toEqual(["graphId", "nodeId", "label"]);
    expect(Object.keys(ordered.nodes[0]!)).toEqual(["id", "type", "title", "status", "linkedGraph", "report"]);
  });

  it.each([{ graphId: "../child" }, { graphId: "child", nodeId: "bad node" },
    { graphId: "child", unknown: true }, { graphId: "child", label: "" }])("rejects malformed references %j", (reference) => {
    const result = validateGraph({ ...original, nodes: [{ ...original.nodes[0], linkedGraph: reference }], edges: [] });
    expect(result.ok).toBe(false);
    expect(result.errors[0]?.code).toBe("SCHEMA_ERROR");
  });

  it("sets, modifies and clears links with exact timestamp-preserving inverse and diff", () => {
    let graph = original;
    const operations: Op[] = [
      { op: "update_node", id: "A", set: { linkedGraph: link } },
      { op: "update_node", id: "A", set: { linkedGraph: { graphId: "other" } } },
      { op: "update_node", id: "A", set: { linkedGraph: null } },
      { op: "update_node", id: "A", set: { linkedGraph: link } },
      { op: "update_node", id: "A", unset: ["linkedGraph"] }
    ];
    operations.forEach((op, i) => {
      const now = `2026-12-01T00:00:0${i}.000Z`;
      const applied = applyOps(graph, [op], { now });
      expect(applied.graph.nodes[0]!.updatedAt).toBe(now);
      expect(applied.graph.nodes[0]!.statusChangedAt).toBeUndefined();
      expect(serializeGraph(applyOps(applied.graph, applied.inverse).graph)).toBe(serializeGraph(graph));
      const diff = diffGraphs(graph, applied.graph);
      expect(serializeGraph(applyOps(graph, diff, { now }).graph)).toBe(serializeGraph(applied.graph));
      if (i === 2 || i === 4) expect(applied.graph.nodes[0]!).not.toHaveProperty("linkedGraph");
      graph = applied.graph;
    });
  });

  it("records patch before snapshots and detects concurrent reference changes", () => {
    const graph = linked();
    const prepared = preparePatchOps(graph, [
      { op: "update_node", id: "A", set: { linkedGraph: null } },
      { op: "update_node", id: "A", set: { linkedGraph: { graphId: "next" } } }
    ]);
    expect(prepared.ops[0]!.before?.linkedGraph).toEqual(link);
    expect(prepared.ops[1]!.before?.linkedGraph).toBeNull();
    const patch: PatchFile = { id: "p", graphId: graph.id, baseHash: hashGraph(graph), author: "test", title: "link", rationale: "", state: "pending", ops: [prepared.ops[0]!], diagnostics: [] };
    const modified = applyOps(graph, [{ op: "update_node", id: "A", set: { linkedGraph: { graphId: "elsewhere" } } }]).graph;
    expect(evaluatePatchAgainstGraph(modified, patch).hasConflicts).toBe(true);
  });

  it.each([
    ["SELF_LINKED_GRAPH", "parent", { exists: true, valid: true, hasNode: () => true }],
    ["MISSING_LINKED_GRAPH", "child", { exists: false, valid: false }],
    ["INVALID_LINKED_GRAPH", "child", { exists: true, valid: false }],
    ["MISSING_LINKED_NODE", "child", { exists: true, valid: true, hasNode: () => false }]
  ] as const)("only warns for %s", (code, graphId, result) => {
    const graph = linked();
    graph.nodes[0]!.linkedGraph = { graphId, nodeId: "Absent" };
    const validation = validateGraph(graph, { resolveLinkedGraph: () => result });
    expect(validation.ok).toBe(true);
    expect(validation.warnings).toContainEqual(expect.objectContaining({ code, level: "warning" }));
    if (code !== "SELF_LINKED_GRAPH") expect(validateGraph(graph).warnings.some((w) => w.code === code)).toBe(false);
  });

  it("exposes references in overview, JSON context, Markdown target and adjacent nodes", () => {
    const graph = linked();
    const context = compileContext(graph, "B");
    expect(context.data.currentAndNeighbors.target.linkedGraph).toEqual(link);
    expect(context.data.currentAndNeighbors.predecessors[0]!.linkedGraph).toEqual(link);
    expect(context.text).toContain('get_graph_overview("child")');
    expect(context.text).toContain('get_node_context("child", "Task1")');
    expect(context.text).toContain("[子图谱: child#Task1]");
    expect(compileContext(graph, "A", { format: "json" }).text).toContain('"linkedGraph"');
    expect(getGraphOverview(graph).tree[0]!.linkedGraph).toEqual(link);
    expect(getGraphOverview(graph).keyDecisions[0]!.linkedGraph).toEqual(link);
  });

  it("updates layout hash for portal changes and reveals report anchors without changing view", () => {
    const base = projectGraph(original, { view: "workspace" });
    const withPortal = projectGraph(linked(), { view: "workspace" });
    expect(withPortal.renderHash).not.toBe(base.renderHash);
    expect(projectGraph(original, { view: "report" }).nodes.some((n) => n.id === "B")).toBe(false);
    const revealed = projectGraph(original, { view: "report", revealNodeIds: ["B"] });
    expect(revealed.view).toBe("report");
    expect(revealed.nodes.some((n) => n.id === "B")).toBe(true);
  });
});
