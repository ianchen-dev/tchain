import { edgeKey, deriveGraph, isNonTerminalStatus, type DerivedGraph } from "./derive.js";
import type { EdgeKind, Graph, Node, Status } from "./schema.js";

export type TaskReadiness =
  | "active"
  | "blocked"
  | "ready"
  | "following_active"
  | "waiting";

export interface ScopedLeafCounts {
  totalLeaves: number;
  done: number;
  active: number;
  blocked: number;
  todo: number;
  parked: number;
  discarded: number;
  ready: number;
  followingActive: number;
}

export interface InducedPair {
  source: string;
  target: string;
}

export interface RawEdgeProjection {
  key: string;
  source: string;
  target: string;
  kind: EdgeKind;
  isCoarseContainerEdge: boolean;
  sourceLeaves: string[];
  targetLeaves: string[];
  inducedPairs: InducedPair[];
}

export interface UnfinishedDagResult {
  derived: DerivedGraph;
  scope?: {
    nodeId: string;
    title: string;
  };
  scopedNodeIds: Set<string>;
  counts: ScopedLeafCounts;
  unfinishedLeaves: Node[];
  unfinishedSet: Set<string>;
  globalUnfinishedLeaves: Set<string>;
  inducedPreds: Map<string, Set<string>>;
  inducedSuccs: Map<string, Set<string>>;
  rawEdgeProjections: RawEdgeProjection[];
  inducedSupportCount: Map<string, number>;
  readinessMap: Map<string, TaskReadiness>;
  skippedPredsMap: Map<string, string[]>;
  externalBlockerIds: Set<string>;
  topoLevelMap: Map<string, number>;
  criticalDepthMap: Map<string, number>;
  transitiveUnblockMap: Map<string, { count: number; keyNodes: string[] }>;
  relevantRawEdges: Array<{ source: string; target: string; kind: EdgeKind }>;
}

export function computeTopoLevels(
  nodeIds: Iterable<string>,
  preds: Map<string, Set<string>>
): Map<string, number> {
  const memo = new Map<string, number>();
  const getLevel = (id: string, visiting: Set<string>): number => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let maxPred = -1;
    for (const pred of preds.get(id) ?? []) {
      const lv = getLevel(pred, visiting);
      if (lv > maxPred) maxPred = lv;
    }
    visiting.delete(id);
    const level = maxPred + 1;
    memo.set(id, level);
    return level;
  };

  for (const id of nodeIds) {
    getLevel(id, new Set<string>());
  }
  return memo;
}

export function computeCriticalDepths(
  nodeIds: Iterable<string>,
  succs: Map<string, Set<string>>
): Map<string, number> {
  const memo = new Map<string, number>();
  const getDepth = (id: string, visiting: Set<string>): number => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let maxSucc = -1;
    for (const succ of succs.get(id) ?? []) {
      const d = getDepth(succ, visiting);
      if (d > maxSucc) maxSucc = d;
    }
    visiting.delete(id);
    const depth = maxSucc + 1;
    memo.set(id, depth);
    return depth;
  };

  for (const id of nodeIds) {
    getDepth(id, new Set<string>());
  }
  return memo;
}

export function computeTransitiveUnblock(
  graph: Graph,
  succs: Map<string, Set<string>>,
  startId: string
): { count: number; keyNodes: string[] } {
  const visited = new Set<string>();
  const queue = [...(succs.get(startId) ?? [])];
  for (const s of queue) visited.add(s);
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++]!;
    for (const nxt of succs.get(cur) ?? []) {
      if (!visited.has(nxt)) {
        visited.add(nxt);
        queue.push(nxt);
      }
    }
  }
  const keyNodes = graph.nodes
    .filter((n) => visited.has(n.id) && (n.type === "milestone" || n.type === "decision"))
    .map((n) => n.id);
  return { count: visited.size, keyNodes };
}

export function buildUnfinishedDag(
  graph: Graph,
  options?: { scopeNodeId?: string }
): UnfinishedDagResult | { error: "NODE_NOT_FOUND"; nodeId: string } {
  const derived = deriveGraph(graph);

  // 1. Resolve scope
  let scope: { nodeId: string; title: string } | undefined;
  const scopedNodeIds = new Set<string>();
  if (options?.scopeNodeId) {
    const scopeNode = derived.nodeMap.get(options.scopeNodeId);
    if (!scopeNode) {
      return { error: "NODE_NOT_FOUND", nodeId: options.scopeNodeId };
    }
    scope = { nodeId: scopeNode.id, title: scopeNode.title };
    scopedNodeIds.add(scopeNode.id);
    for (const desc of derived.descendantsMap.get(scopeNode.id) ?? []) {
      scopedNodeIds.add(desc);
    }
  } else {
    for (const node of graph.nodes) {
      scopedNodeIds.add(node.id);
    }
  }

  // 2. Collect scoped leaf counts and unfinished leaves U
  const counts: ScopedLeafCounts = {
    totalLeaves: 0,
    done: 0,
    active: 0,
    blocked: 0,
    todo: 0,
    parked: 0,
    discarded: 0,
    ready: 0,
    followingActive: 0
  };

  const unfinishedLeaves: Node[] = [];
  const unfinishedSet = new Set<string>();
  const globalUnfinishedLeaves = new Set<string>();

  for (const node of graph.nodes) {
    if (derived.isContainer.has(node.id)) continue;
    const eff = derived.effectiveStatus.get(node.id) ?? "todo";
    if (isNonTerminalStatus(eff)) {
      globalUnfinishedLeaves.add(node.id);
    }
    if (!scopedNodeIds.has(node.id)) continue;
    counts.totalLeaves += 1;
    counts[eff] += 1;
    if (isNonTerminalStatus(eff)) {
      unfinishedLeaves.push(node);
      unfinishedSet.add(node.id);
    }
  }

  const containerUnfinishedLeavesGlobal = (containerId: string): string[] => {
    const out: string[] = [];
    for (const descId of derived.descendantsMap.get(containerId) ?? []) {
      if (globalUnfinishedLeaves.has(descId)) {
        out.push(descId);
      }
    }
    return out;
  };

  const nodeUnfinishedLeavesInScope = (nodeId: string): string[] => {
    if (!derived.isContainer.has(nodeId)) {
      return unfinishedSet.has(nodeId) ? [nodeId] : [];
    }
    const out: string[] = [];
    for (const descId of derived.descendantsMap.get(nodeId) ?? []) {
      if (unfinishedSet.has(descId)) {
        out.push(descId);
      }
    }
    return out;
  };

  // 3. Build induced DAG over U, readiness, and external blockers
  const inducedPreds = new Map<string, Set<string>>();
  const inducedSuccs = new Map<string, Set<string>>();
  for (const leaf of unfinishedLeaves) {
    inducedPreds.set(leaf.id, new Set<string>());
    inducedSuccs.set(leaf.id, new Set<string>());
  }

  const readinessMap = new Map<string, TaskReadiness>();
  const skippedPredsMap = new Map<string, string[]>();
  const externalBlockerIds = new Set<string>();

  for (const leaf of unfinishedLeaves) {
    const eff = derived.effectiveStatus.get(leaf.id) ?? "todo";
    const rawPredSet = new Set<string>();
    const chain = [leaf.id, ...(derived.ancestorsMap.get(leaf.id) ?? [])];
    for (const targetId of chain) {
      for (const edge of derived.dagIncoming.get(targetId) ?? []) {
        if (edge.source !== leaf.id && !chain.includes(edge.source)) {
          rawPredSet.add(edge.source);
        }
      }
    }

    const skippedPreds: string[] = [];
    let hasUnsatisfiedNonActivePred = false;
    let hasActiveLeafPred = false;

    for (const predId of rawPredSet) {
      const predEff = derived.effectiveStatus.get(predId) ?? "todo";
      if (predEff === "parked" || predEff === "discarded") {
        skippedPreds.push(predId);
        continue;
      }

      if (!derived.isContainer.has(predId)) {
        if (predEff === "done") {
          continue;
        }
        if (predEff === "active") {
          hasActiveLeafPred = true;
        } else {
          hasUnsatisfiedNonActivePred = true;
        }
        if (unfinishedSet.has(predId)) {
          inducedPreds.get(leaf.id)!.add(predId);
          inducedSuccs.get(predId)!.add(leaf.id);
        } else {
          externalBlockerIds.add(predId);
        }
      } else {
        const subUnfinished = containerUnfinishedLeavesGlobal(predId);
        if (subUnfinished.length === 0) {
          continue;
        }
        hasUnsatisfiedNonActivePred = true;
        let hasExternalInContainer = false;
        for (const subLeafId of subUnfinished) {
          if (unfinishedSet.has(subLeafId)) {
            inducedPreds.get(leaf.id)!.add(subLeafId);
            inducedSuccs.get(subLeafId)!.add(leaf.id);
          } else {
            hasExternalInContainer = true;
          }
        }
        if (hasExternalInContainer) {
          externalBlockerIds.add(predId);
        }
      }
    }

    if (skippedPreds.length > 0) {
      skippedPredsMap.set(leaf.id, skippedPreds);
    }

    if (eff === "active") {
      readinessMap.set(leaf.id, "active");
    } else if (eff === "blocked") {
      readinessMap.set(leaf.id, "blocked");
    } else if (!hasUnsatisfiedNonActivePred && !hasActiveLeafPred) {
      readinessMap.set(leaf.id, "ready");
      counts.ready += 1;
    } else if (!hasUnsatisfiedNonActivePred && hasActiveLeafPred) {
      readinessMap.set(leaf.id, "following_active");
      counts.followingActive += 1;
    } else {
      readinessMap.set(leaf.id, "waiting");
    }
  }

  // 4. Project raw non-revises edges to induced pairs for counterfactual analysis
  const rawEdgeProjections: RawEdgeProjection[] = [];
  const inducedSupportCount = new Map<string, number>();

  for (const edge of graph.edges) {
    const kind: EdgeKind = edge.kind ?? "flow";
    if (kind === "revises") continue;
    if (!derived.nodeMap.has(edge.source) || !derived.nodeMap.has(edge.target)) continue;

    const srcEff = derived.effectiveStatus.get(edge.source) ?? "todo";
    if (srcEff === "parked" || srcEff === "discarded") continue;

    const sourceLeaves = nodeUnfinishedLeavesInScope(edge.source);
    if (sourceLeaves.length === 0) continue;
    const targetLeaves = nodeUnfinishedLeavesInScope(edge.target);
    if (targetLeaves.length === 0) continue;

    const inducedPairs: InducedPair[] = [];
    for (const u of sourceLeaves) {
      for (const v of targetLeaves) {
        if (u === v) continue;
        // Skip if source was somehow an ancestor of target leaf (should be forbidden by schema)
        const targetAncestors = derived.ancestorsMap.get(v) ?? [];
        if (edge.source === v || targetAncestors.includes(edge.source)) continue;
        inducedPairs.push({ source: u, target: v });
        const pairKey = edgeKey(u, v);
        inducedSupportCount.set(pairKey, (inducedSupportCount.get(pairKey) ?? 0) + 1);
      }
    }

    if (inducedPairs.length === 0) continue;
    rawEdgeProjections.push({
      key: edgeKey(edge.source, edge.target),
      source: edge.source,
      target: edge.target,
      kind,
      isCoarseContainerEdge:
        derived.isContainer.has(edge.source) || derived.isContainer.has(edge.target),
      sourceLeaves,
      targetLeaves,
      inducedPairs
    });
  }

  // 5. Graph-theoretic metrics on induced DAG
  const unfinishedIds = unfinishedLeaves.map((n) => n.id);
  const topoLevelMap = computeTopoLevels(unfinishedIds, inducedPreds);
  const criticalDepthMap = computeCriticalDepths(unfinishedIds, inducedSuccs);
  const transitiveUnblockMap = new Map<string, { count: number; keyNodes: string[] }>();
  for (const id of unfinishedIds) {
    transitiveUnblockMap.set(id, computeTransitiveUnblock(graph, inducedSuccs, id));
  }

  // 6. Relevant raw edges touching unfinished leaves or their ancestor containers
  const relevantNodeOrContainer = new Set<string>(unfinishedSet);
  for (const leaf of unfinishedLeaves) {
    for (const anc of derived.ancestorsMap.get(leaf.id) ?? []) {
      relevantNodeOrContainer.add(anc);
    }
  }
  const relevantRawEdges = graph.edges
    .filter(
      (e) =>
        relevantNodeOrContainer.has(e.source) && relevantNodeOrContainer.has(e.target)
    )
    .map((e) => ({
      source: e.source,
      target: e.target,
      kind: (e.kind ?? "flow") as EdgeKind
    }));

  return {
    derived,
    ...(scope ? { scope } : {}),
    scopedNodeIds,
    counts,
    unfinishedLeaves,
    unfinishedSet,
    globalUnfinishedLeaves,
    inducedPreds,
    inducedSuccs,
    rawEdgeProjections,
    inducedSupportCount,
    readinessMap,
    skippedPredsMap,
    externalBlockerIds,
    topoLevelMap,
    criticalDepthMap,
    transitiveUnblockMap,
    relevantRawEdges
  };
}

export function getEffectiveStatus(derived: DerivedGraph, nodeId: string): Status {
  return derived.effectiveStatus.get(nodeId) ?? derived.resolvedStatus.get(nodeId) ?? "todo";
}

export interface NewlyUnlockedNode {
  id: string;
  title: string;
}

/**
 * Computes leaf nodes that transitioned from dependency-blocked (`waiting` or
 * `following_active`) to `ready` between `beforeGraph` and `afterGraph`.
 *
 * Excludes nodes that were already `ready`, newly added without prior blocking
 * dependencies, reopened from terminal/active states, or parked/discarded.
 */
export function computeNewlyUnlockedNodes(
  beforeGraph: Graph,
  afterGraph: Graph
): NewlyUnlockedNode[] {
  const beforeDag = buildUnfinishedDag(beforeGraph);
  const afterDag = buildUnfinishedDag(afterGraph);
  if ("error" in beforeDag || "error" in afterDag) {
    return [];
  }

  const unlocked: NewlyUnlockedNode[] = [];
  for (const leaf of afterDag.unfinishedLeaves) {
    if (afterDag.readinessMap.get(leaf.id) !== "ready") continue;
    const prevReadiness = beforeDag.readinessMap.get(leaf.id);
    if (prevReadiness === "waiting" || prevReadiness === "following_active") {
      unlocked.push({ id: leaf.id, title: leaf.title });
    }
  }
  return unlocked;
}
