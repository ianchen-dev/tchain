import type {
  ExternalStub,
  RenderCapsule,
  RenderEdge,
  RenderGraph,
  RenderNode,
  TaskLanesResult
} from "@tchain/core";
import {
  estimateCapsuleSize,
  estimateNodeSize,
  estimateStubSize,
  getCardWidth,
  getContainerPadding
} from "./sizing.js";

export interface ElkPoint {
  x: number;
  y: number;
}

export interface ElkEdgeSection {
  id: string;
  startPoint: ElkPoint;
  endPoint: ElkPoint;
  bendPoints?: ElkPoint[];
}

export interface ElkEdgeInput {
  id: string;
  sources: string[];
  targets: string[];
  layoutOptions?: Record<string, string>;
}

export interface ElkNodeInput {
  id: string;
  width?: number;
  height?: number;
  layoutOptions?: Record<string, string>;
  children?: ElkNodeInput[];
  edges?: ElkEdgeInput[];
}

export interface ElkEdgeOutput {
  id: string;
  sources: string[];
  targets: string[];
  sections?: ElkEdgeSection[];
}

export interface ElkNodeOutput {
  id: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  children?: ElkNodeOutput[];
  edges?: ElkEdgeOutput[];
}

export interface PositionedNode {
  id: string;
  kind: "leaf" | "container" | "stub" | "capsule";
  x: number;
  y: number;
  width: number;
  height: number;
  depth: number;
  zIndex: number;
  renderNode?: RenderNode;
  stub?: ExternalStub;
  capsule?: RenderCapsule;
}

export interface PositionedEdge {
  id: string;
  edge: RenderEdge;
  points: ElkPoint[];
}

export interface LayoutResult {
  renderHash: string;
  nodes: PositionedNode[];
  edges: PositionedEdge[];
  width: number;
  height: number;
  durationMs: number;
}

/**
 * Finds the Lowest Common Ancestor (LCA) container ID for two rendered item IDs,
 * or `"root"` when they live in the top-level scope.
 */
function findLcaContainer(
  a: string,
  b: string,
  parentMap: Map<string, string | undefined>
): string {
  const ancestorsA = new Set<string>();
  let cur: string | undefined = parentMap.get(a);
  while (cur) {
    ancestorsA.add(cur);
    cur = parentMap.get(cur);
  }

  cur = parentMap.get(b);
  while (cur) {
    if (ancestorsA.has(cur)) return cur;
    cur = parentMap.get(cur);
  }
  return "root";
}

/**
 * Computes per-node `(laneRank, colRank)` ordering hints from `TaskLanesResult`:
 * - Eligible leaves & single-lane containers read directly from `nodeToLaneIndex` / `leafToColumnIndex`.
 * - Multi-lane module containers pick the earliest lane whose `containerId` matches them.
 * - Expanded framing containers inherit the minimum `(laneRank, colRank)` of their rendered descendants.
 * - Unassigned nodes (e.g. parked/discarded) receive `Infinity` so active lanes stay grouped first.
 */
function computeTaskLaneOrderHints(
  renderGraph: RenderGraph,
  taskLanes: TaskLanesResult | null | undefined
): {
  laneRankMap: Map<string, number>;
  colRankMap: Map<string, number>;
} {
  const laneRankMap = new Map<string, number>();
  const colRankMap = new Map<string, number>();
  if (!taskLanes) {
    return { laneRankMap, colRankMap };
  }

  for (const rn of renderGraph.nodes) {
    const laneIdx = taskLanes.nodeToLaneIndex.get(rn.id);
    if (laneIdx !== undefined) {
      laneRankMap.set(rn.id, laneIdx);
    }
    const colIdx = taskLanes.leafToColumnIndex.get(rn.id);
    if (colIdx !== undefined) {
      colRankMap.set(rn.id, colIdx);
    }
  }

  // Collapsed or expanded multi-lane module containers inherit their earliest sub-lane index
  for (const lane of taskLanes.lanes) {
    if (!lane.containerId) continue;
    const prev = laneRankMap.get(lane.containerId);
    if (prev === undefined || lane.laneIndex < prev) {
      laneRankMap.set(lane.containerId, lane.laneIndex);
    }
  }

  const childrenByParent = new Map<string, string[]>();
  for (const rn of renderGraph.nodes) {
    if (!rn.parentId) continue;
    const list = childrenByParent.get(rn.parentId);
    if (list) list.push(rn.id);
    else childrenByParent.set(rn.parentId, [rn.id]);
  }

  const resolveMin = (
    map: Map<string, number>,
    id: string,
    visiting: Set<string>
  ): number => {
    const cached = map.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return Number.POSITIVE_INFINITY;
    visiting.add(id);
    let best = Number.POSITIVE_INFINITY;
    for (const childId of childrenByParent.get(id) ?? []) {
      const rank = resolveMin(map, childId, visiting);
      if (rank < best) best = rank;
    }
    visiting.delete(id);
    map.set(id, best);
    return best;
  };

  for (const rn of renderGraph.nodes) {
    resolveMin(laneRankMap, rn.id, new Set<string>());
    resolveMin(colRankMap, rn.id, new Set<string>());
  }

  return { laneRankMap, colRankMap };
}

/**
 * Builds the hierarchical ELK input graph from a `RenderGraph`:
 * - Uses `INCLUDE_CHILDREN`, `LONGEST_PATH_SOURCE` (aligns parallel starting waves),
 *   start-edge alignment (`TOP` in `DOWN` / `LEFT` in `RIGHT`), and fixed random seed.
 * - When `taskLanes` is provided, orders sibling nodes, external stubs, and edges by
 *   task lane index so parallel streams cluster coherently without breaking container nesting.
 * - Uses `GREEDY_MODEL_ORDER` cycle breaking with higher `priority.direction` on DAG edges
 *   (`flow` / `depends_on`) so lane-ordered children never reverse forward dependencies while
 *   `revises` edges cleanly absorb feedback cycles.
 * - Places every edge on the LCA container of its endpoints so ELK routes cross-layer
 *   edges accurately without violating hierarchy constraints.
 * - Measured heights cover the full card for leaves/collapsed containers, or the
 *   heading and child clearance for expanded containers.
 */
export function buildElkGraph(
  renderGraph: RenderGraph,
  measuredContentHeights?: ReadonlyMap<string, number>,
  taskLanes?: TaskLanesResult | null
): {
  elkGraph: ElkNodeInput;
  edgeLcaMap: Map<string, string>;
} {
  const isReport = renderGraph.view === "report";
  const isSpine = renderGraph.view === "spine";
  const direction = renderGraph.direction;
  const startAlignment = direction === "RIGHT" ? "LEFT" : "TOP";
  const { laneRankMap, colRankMap } = computeTaskLaneOrderHints(renderGraph, taskLanes);
  const renderedChildParents = new Set<string>();
  if (isSpine) {
    for (const rn of renderGraph.nodes) {
      if (rn.parentId) renderedChildParents.add(rn.parentId);
    }
    for (const cap of renderGraph.capsules) {
      if (cap.parentId) renderedChildParents.add(cap.parentId);
    }
  }

  const modelIndexMap = new Map<string, number>();
  renderGraph.nodes.forEach((rn, idx) => modelIndexMap.set(rn.id, idx));

  const parentMap = new Map<string, string | undefined>();
  const elkNodeMap = new Map<string, ElkNodeInput>();
  const childrenOrder = new Map<string, ElkNodeInput[]>();
  const containerNodeBuckets = new Map<string, RenderNode[]>();
  childrenOrder.set("root", []);
  containerNodeBuckets.set("root", []);

  const compareNodes = (a: RenderNode, b: RenderNode): number => {
    if (taskLanes) {
      const la = laneRankMap.get(a.id) ?? Number.POSITIVE_INFINITY;
      const lb = laneRankMap.get(b.id) ?? Number.POSITIVE_INFINITY;
      if (la !== lb) return la - lb;
      const ca = colRankMap.get(a.id) ?? Number.POSITIVE_INFINITY;
      const cb = colRankMap.get(b.id) ?? Number.POSITIVE_INFINITY;
      if (ca !== cb) return ca - cb;
    }
    return (modelIndexMap.get(a.id) ?? 0) - (modelIndexMap.get(b.id) ?? 0);
  };

  // Precompute stub lane hints from connected rendered endpoints
  const stubLaneRank = new Map<string, number>();
  if (taskLanes && renderGraph.externalStubs.length > 0) {
    for (const edge of renderGraph.edges) {
      if (edge.source.startsWith("__ext_in__")) {
        const rank = laneRankMap.get(edge.target) ?? Number.POSITIVE_INFINITY;
        const prev = stubLaneRank.get(edge.source);
        if (prev === undefined || rank < prev) stubLaneRank.set(edge.source, rank);
      }
      if (edge.target.startsWith("__ext_out__")) {
        const rank = laneRankMap.get(edge.source) ?? Number.POSITIVE_INFINITY;
        const prev = stubLaneRank.get(edge.target);
        if (prev === undefined || rank < prev) stubLaneRank.set(edge.target, rank);
      }
    }
  }

  const stubIndexMap = new Map<string, number>();
  renderGraph.externalStubs.forEach((s, idx) => stubIndexMap.set(s.id, idx));
  const sortStubs = (stubs: ExternalStub[]): ExternalStub[] => {
    if (!taskLanes || stubs.length <= 1) return stubs;
    return [...stubs].sort((a, b) => {
      const la = stubLaneRank.get(a.id) ?? Number.POSITIVE_INFINITY;
      const lb = stubLaneRank.get(b.id) ?? Number.POSITIVE_INFINITY;
      if (la !== lb) return la - lb;
      return (stubIndexMap.get(a.id) ?? 0) - (stubIndexMap.get(b.id) ?? 0);
    });
  };

  // 1. Incoming external stubs placed first at root level (so they sit upstream)
  const inStubs = sortStubs(renderGraph.externalStubs.filter((s) => s.direction === "in"));
  for (const stub of inStubs) {
    const size = estimateStubSize(stub, renderGraph.view);
    const elkNode: ElkNodeInput = {
      id: stub.id,
      width: size.width,
      height: size.height,
      layoutOptions: {
        "elk.alignment": startAlignment
      }
    };
    elkNodeMap.set(stub.id, elkNode);
    parentMap.set(stub.id, undefined);
    childrenOrder.get("root")!.push(elkNode);
  }

  // 2. Pre-create all RenderNodes (so parent containers exist regardless of array order)
  for (const rn of renderGraph.nodes) {
    const isExpandedContainer =
      rn.isContainer && !rn.isCollapsed && (!isSpine || renderedChildParents.has(rn.id));
    let elkNode: ElkNodeInput;

    if (isExpandedContainer) {
      const pad = getContainerPadding(rn, renderGraph.view);
      pad.top = Math.max(pad.top, measuredContentHeights?.get(rn.id) ?? 0);
      const minWidth = isReport
        ? Math.max(320, getCardWidth("report", false, rn.node.conclusion))
        : 280;
      const minHeight = isReport ? 120 : 100;
      elkNode = {
        id: rn.id,
        layoutOptions: {
          "elk.padding": `[top=${pad.top},left=${pad.left},bottom=${pad.bottom},right=${pad.right}]`,
          "elk.nodeSize.constraints": "MINIMUM_SIZE",
          "elk.nodeSize.minimum": `(${minWidth}, ${minHeight})`,
          "elk.alignment": startAlignment,
          "elk.layered.layering.strategy": "LONGEST_PATH_SOURCE",
          "elk.layered.crossingMinimization.forceNodeModelOrder": "true",
          "elk.layered.cycleBreaking.strategy": "GREEDY_MODEL_ORDER",
          "elk.spacing.nodeNode": isReport ? "34" : "24",
          "elk.layered.spacing.nodeNodeBetweenLayers": isReport ? "46" : "34"
        },
        children: [],
        edges: []
      };
      childrenOrder.set(rn.id, elkNode.children!);
      containerNodeBuckets.set(rn.id, []);
    } else {
      const size = estimateNodeSize(rn, renderGraph.view);
      elkNode = {
        id: rn.id,
        width: size.width,
        height: Math.max(size.height, measuredContentHeights?.get(rn.id) ?? 0),
        layoutOptions: {
          "elk.alignment": startAlignment
        }
      };
    }

    elkNodeMap.set(rn.id, elkNode);
    parentMap.set(rn.id, rn.parentId);
  }

  // Group RenderNodes under their parent container and sort each sibling list by task lane
  for (const rn of renderGraph.nodes) {
    const parentKey =
      rn.parentId && containerNodeBuckets.has(rn.parentId) ? rn.parentId : "root";
    containerNodeBuckets.get(parentKey)!.push(rn);
  }

  const nodeOrderIdx = new Map<string, number>();
  let orderSeq = 0;
  for (const stub of inStubs) {
    nodeOrderIdx.set(stub.id, orderSeq++);
  }

  const appendSortedChildren = (parentKey: string): void => {
    const bucket = containerNodeBuckets.get(parentKey);
    if (!bucket) return;
    if (taskLanes && bucket.length > 1) {
      bucket.sort(compareNodes);
    }
    const targetChildren = childrenOrder.get(parentKey)!;
    for (const rn of bucket) {
      targetChildren.push(elkNodeMap.get(rn.id)!);
      nodeOrderIdx.set(rn.id, orderSeq++);
      if (containerNodeBuckets.has(rn.id)) {
        appendSortedChildren(rn.id);
      }
    }
  };
  appendSortedChildren("root");

  // 3. Discarded / parked capsules placed inside their visible parent
  for (const cap of renderGraph.capsules) {
    const size = estimateCapsuleSize(cap, renderGraph.view);
    const elkNode: ElkNodeInput = {
      id: cap.id,
      width: size.width,
      height: size.height,
      layoutOptions: {
        "elk.alignment": startAlignment
      }
    };
    elkNodeMap.set(cap.id, elkNode);
    parentMap.set(cap.id, cap.parentId);
    const parentKey = cap.parentId ?? "root";
    const list = childrenOrder.get(parentKey);
    if (list) {
      list.push(elkNode);
    } else {
      childrenOrder.get("root")!.push(elkNode);
    }
    nodeOrderIdx.set(cap.id, orderSeq++);
  }

  // 4. Outgoing external stubs placed last at root level (so they sit downstream)
  const outStubs = sortStubs(renderGraph.externalStubs.filter((s) => s.direction === "out"));
  for (const stub of outStubs) {
    const size = estimateStubSize(stub, renderGraph.view);
    const elkNode: ElkNodeInput = {
      id: stub.id,
      width: size.width,
      height: size.height,
      layoutOptions: {
        "elk.alignment": startAlignment
      }
    };
    elkNodeMap.set(stub.id, elkNode);
    parentMap.set(stub.id, undefined);
    childrenOrder.get("root")!.push(elkNode);
    nodeOrderIdx.set(stub.id, orderSeq++);
  }

  // 5. Place every edge on the LCA of its endpoints (ordered consistently with lane-sorted nodes)
  const orderedEdges = taskLanes
    ? [...renderGraph.edges].sort((a, b) => {
        const sa = nodeOrderIdx.get(a.source) ?? Number.POSITIVE_INFINITY;
        const sb = nodeOrderIdx.get(b.source) ?? Number.POSITIVE_INFINITY;
        if (sa !== sb) return sa - sb;
        const ta = nodeOrderIdx.get(a.target) ?? Number.POSITIVE_INFINITY;
        const tb = nodeOrderIdx.get(b.target) ?? Number.POSITIVE_INFINITY;
        if (ta !== tb) return ta - tb;
        return a.id.localeCompare(b.id);
      })
    : renderGraph.edges;

  const rootEdges: ElkEdgeInput[] = [];
  const edgeLcaMap = new Map<string, string>();

  for (const edge of orderedEdges) {
    if (!elkNodeMap.has(edge.source) || !elkNodeMap.has(edge.target)) continue;
    const lca = findLcaContainer(edge.source, edge.target, parentMap);
    edgeLcaMap.set(edge.id, lca);

    const elkEdge: ElkEdgeInput = {
      id: edge.id,
      sources: [edge.source],
      targets: [edge.target],
      layoutOptions: {
        "elk.layered.priority.direction": edge.kind === "revises" ? "0" : "10"
      }
    };

    if (lca === "root") {
      rootEdges.push(elkEdge);
    } else {
      const container = elkNodeMap.get(lca);
      if (container && container.edges) {
        container.edges.push(elkEdge);
      } else {
        edgeLcaMap.set(edge.id, "root");
        rootEdges.push(elkEdge);
      }
    }
  }

  const elkGraph: ElkNodeInput = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": direction,
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.randomSeed": "42",
      "elk.layered.layering.strategy": "LONGEST_PATH_SOURCE",
      "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
      "elk.layered.crossingMinimization.forceNodeModelOrder": "true",
      "elk.layered.cycleBreaking.strategy": "GREEDY_MODEL_ORDER",
      "elk.spacing.nodeNode": isReport ? "42" : "28",
      "elk.spacing.edgeNode": isReport ? "26" : "20",
      "elk.spacing.edgeEdge": "14",
      "elk.layered.spacing.nodeNodeBetweenLayers": isReport ? "58" : "42",
      "elk.layered.spacing.edgeNodeBetweenLayers": isReport ? "24" : "18",
      "elk.padding": "[top=24,left=24,bottom=24,right=24]"
    },
    children: childrenOrder.get("root")!,
    edges: rootEdges
  };

  return { elkGraph, edgeLcaMap };
}

/**
 * Flattens ELK hierarchical output into absolute coordinates (PRD §8.1 & §8.3):
 * - Containers receive low zIndex (`-100 + depth * 5`) so edges render cleanly above them.
 * - Leaf/stub/capsule nodes receive high zIndex (`200 + depth`).
 * - Every edge's section points are offset by the absolute (x, y) of its LCA container!
 */
export function flattenElkOutput(
  renderGraph: RenderGraph,
  elkOut: ElkNodeOutput,
  durationMs: number
): LayoutResult {
  const renderNodeMap = new Map<string, RenderNode>(
    renderGraph.nodes.map((n) => [n.id, n])
  );
  const isSpine = renderGraph.view === "spine";
  const renderedChildParents = new Set<string>();
  if (isSpine) {
    for (const rn of renderGraph.nodes) {
      if (rn.parentId) renderedChildParents.add(rn.parentId);
    }
    for (const cap of renderGraph.capsules) {
      if (cap.parentId) renderedChildParents.add(cap.parentId);
    }
  }
  const stubMap = new Map<string, ExternalStub>(
    renderGraph.externalStubs.map((s) => [s.id, s])
  );
  const capsuleMap = new Map<string, RenderCapsule>(
    renderGraph.capsules.map((c) => [c.id, c])
  );
  const renderEdgeMap = new Map<string, RenderEdge>(
    renderGraph.edges.map((e) => [e.id, e])
  );

  const absPosMap = new Map<string, ElkPoint>();
  absPosMap.set("root", { x: 0, y: 0 });

  const positionedNodes: PositionedNode[] = [];
  const positionedEdges: PositionedEdge[] = [];

  const walk = (node: ElkNodeOutput, offsetX: number, offsetY: number, depth: number): void => {
    const absX = offsetX + (node.x ?? 0);
    const absY = offsetY + (node.y ?? 0);
    absPosMap.set(node.id, { x: absX, y: absY });

    if (node.id !== "root") {
      const width = node.width ?? 260;
      const height = node.height ?? 90;
      const rn = renderNodeMap.get(node.id);
      const stub = stubMap.get(node.id);
      const capsule = capsuleMap.get(node.id);

      if (rn) {
        const isExpandedContainer =
          rn.isContainer && !rn.isCollapsed && (!isSpine || renderedChildParents.has(rn.id));
        positionedNodes.push({
          id: rn.id,
          kind: isExpandedContainer ? "container" : "leaf",
          x: absX,
          y: absY,
          width,
          height,
          depth,
          zIndex: isExpandedContainer ? -100 + depth * 5 : 200 + depth,
          renderNode: rn
        });
      } else if (stub) {
        positionedNodes.push({
          id: stub.id,
          kind: "stub",
          x: absX,
          y: absY,
          width,
          height,
          depth,
          zIndex: 210,
          stub
        });
      } else if (capsule) {
        positionedNodes.push({
          id: capsule.id,
          kind: "capsule",
          x: absX,
          y: absY,
          width,
          height,
          depth,
          zIndex: 210 + depth,
          capsule
        });
      }
    }

    // Collect edges owned by this ELK container (offset by this container's absolute origin)
    for (const elkEdge of node.edges ?? []) {
      const re = renderEdgeMap.get(elkEdge.id);
      if (!re) continue;
      const sec = elkEdge.sections?.[0];
      const points: ElkPoint[] = [];
      if (sec) {
        points.push({ x: absX + sec.startPoint.x, y: absY + sec.startPoint.y });
        for (const bp of sec.bendPoints ?? []) {
          points.push({ x: absX + bp.x, y: absY + bp.y });
        }
        points.push({ x: absX + sec.endPoint.x, y: absY + sec.endPoint.y });
      }
      positionedEdges.push({
        id: re.id,
        edge: re,
        points
      });
    }

    for (const child of node.children ?? []) {
      walk(child, absX, absY, node.id === "root" ? 0 : depth + 1);
    }
  };

  walk(elkOut, 0, 0, 0);

  // Order containers outer-to-inner first, then leaves/stubs/capsules
  positionedNodes.sort((a, b) => a.zIndex - b.zIndex);

  return {
    renderHash: renderGraph.renderHash,
    nodes: positionedNodes,
    edges: positionedEdges,
    width: elkOut.width ?? 800,
    height: elkOut.height ?? 600,
    durationMs
  };
}
