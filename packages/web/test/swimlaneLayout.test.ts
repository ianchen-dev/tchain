import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeTaskLanes, type Graph } from "@tchain/core";
import { computeSwimlaneLayout } from "../src/layout/swimlaneLayout.js";

function boxesOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }
): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

describe("computeSwimlaneLayout", () => {
  it("lays out every eligible leaf strictly inside its lane row and stage column without overlaps", () => {
    const fixturePath = path.resolve(
      process.cwd(),
      "fixtures/announcement-pipeline.tgraph.json"
    );
    const graph = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as Graph;
    const taskLanes = computeTaskLanes(graph, { includeDone: true });

    const layout = computeSwimlaneLayout({
      graph,
      taskLanes,
      view: "workspace",
      renderHash: "test-hash"
    });

    expect(layout.renderHash).toBe("swimlane::test-hash::");
    expect(layout.rows).toHaveLength(taskLanes.lanes.length);
    expect(layout.stages).toHaveLength(taskLanes.stages.length);
    expect(layout.nodes).toHaveLength(taskLanes.summary.totalEligibleLeaves);

    // Rows are strictly ordered top-to-bottom without overlap
    for (let i = 1; i < layout.rows.length; i++) {
      const prev = layout.rows[i - 1]!;
      const cur = layout.rows[i]!;
      expect(cur.y).toBeGreaterThan(prev.y + prev.height);
    }

    // Stages are strictly ordered left-to-right without overlap
    for (let i = 1; i < layout.stages.length; i++) {
      const prev = layout.stages[i - 1]!;
      const cur = layout.stages[i]!;
      expect(cur.x).toBeGreaterThan(prev.x + prev.width);
    }

    const rowByLane = new Map(layout.rows.map((r) => [r.lane.laneIndex, r]));
    const stageByCol = new Map(layout.stages.map((s) => [s.stage.columnIndex, s]));

    // Every leaf node sits strictly inside its assigned lane row and stage column
    for (const node of layout.nodes) {
      const laneIdx = taskLanes.leafToLaneIndex.get(node.id)!;
      const colIdx = taskLanes.leafToColumnIndex.get(node.id)!;
      const row = rowByLane.get(laneIdx)!;
      const stage = stageByCol.get(colIdx)!;

      expect(node.x).toBe(stage.x);
      expect(node.width).toBe(stage.width);
      expect(node.y).toBeGreaterThanOrEqual(row.y);
      expect(node.y + node.height).toBeLessThanOrEqual(row.y + row.height);
    }

    // Zero pairwise card overlap
    for (let i = 0; i < layout.nodes.length; i++) {
      for (let j = i + 1; j < layout.nodes.length; j++) {
        expect(boxesOverlap(layout.nodes[i]!, layout.nodes[j]!)).toBe(false);
      }
    }

    // Every routed edge has valid >= 2 orthogonal points
    expect(layout.edges.length).toBeGreaterThan(0);
    for (const edge of layout.edges) {
      expect(edge.points.length).toBeGreaterThanOrEqual(2);
      for (const pt of edge.points) {
        expect(Number.isFinite(pt.x)).toBe(true);
        expect(Number.isFinite(pt.y)).toBe(true);
      }
    }
  });

  it("grows row height dynamically when measuredContentHeights exceeds estimated height", () => {
    const graph: Graph = {
      schemaVersion: 1,
      id: "tall-card",
      title: "Tall Card",
      nodes: [
        { id: "A", type: "task", title: "Task A", status: "todo" },
        { id: "B", type: "task", title: "Task B", status: "todo" }
      ],
      edges: [{ source: "A", target: "B", kind: "flow" }]
    };
    const taskLanes = computeTaskLanes(graph);
    const measured = new Map<string, number>([["A", 260]]);

    const layout = computeSwimlaneLayout({
      graph,
      taskLanes,
      view: "workspace",
      renderHash: "tall",
      measuredContentHeights: measured
    });

    const nodeA = layout.nodes.find((n) => n.id === "A")!;
    expect(nodeA.height).toBe(260);
    expect(layout.rows[0]!.height).toBeGreaterThanOrEqual(260 + 36);
  });

  it("collapses owned module containers into summary cards, lifts edges, and compacts empty columns", () => {
    const graph: Graph = {
      schemaVersion: 1,
      id: "fold-mod",
      title: "Fold Module",
      nodes: [
        { id: "Root", type: "goal", title: "Root" },
        { id: "ModA", parentId: "Root", type: "task", title: "Module A" },
        { id: "A1", parentId: "ModA", type: "task", title: "A1", status: "todo" },
        { id: "A2", parentId: "ModA", type: "task", title: "A2", status: "todo" },
        { id: "A3", parentId: "ModA", type: "task", title: "A3", status: "todo" },
        { id: "ModB", parentId: "Root", type: "task", title: "Module B" },
        { id: "B1", parentId: "ModB", type: "task", title: "B1", status: "todo" },
        { id: "B2", parentId: "ModB", type: "task", title: "B2", status: "todo" }
      ],
      edges: [
        { source: "A1", target: "A2", kind: "flow" },
        { source: "A2", target: "A3", kind: "flow" },
        { source: "A3", target: "B1", kind: "depends_on" },
        { source: "B1", target: "B2", kind: "flow" }
      ]
    };

    const taskLanes = computeTaskLanes(graph);
    const expanded = computeSwimlaneLayout({
      graph,
      taskLanes,
      view: "workspace",
      renderHash: "fold"
    });
    expect(expanded.nodes).toHaveLength(5);
    expect(expanded.stages).toHaveLength(5); // L0..L4
    expect(expanded.collapsibleContainerIds.sort()).toEqual(["ModA", "ModB"]);

    const collapsed = computeSwimlaneLayout({
      graph,
      taskLanes,
      view: "workspace",
      renderHash: "fold",
      collapsed: ["ModA"]
    });
    expect(collapsed.nodes.map((n) => n.id)).toEqual(["ModA", "B1", "B2"]);
    const modACard = collapsed.nodes.find((n) => n.id === "ModA")!;
    expect(modACard.renderNode?.isContainer).toBe(true);
    expect(modACard.renderNode?.isCollapsed).toBe(true);
    expect(modACard.renderNode?.descendantCount).toBe(3);

    // Empty L1 & L2 columns compacted away -> 3 stages left (L0, L3, L4)
    expect(collapsed.stages).toHaveLength(3);
    // Edge A3 -> B1 lifted to ModA -> B1, internal A1->A2 & A2->A3 dropped
    expect(collapsed.edges.map((e) => `${e.edge.source}->${e.edge.target}`)).toEqual([
      "ModA->B1",
      "B1->B2"
    ]);
    expect(collapsed.edges[0]!.edge.lifted).toBe(true);
    expect(collapsed.rows.find((r) => r.collapsibleContainerId === "ModA")?.isModuleCollapsed).toBe(true);
  });
});
