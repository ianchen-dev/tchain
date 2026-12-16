import { deriveGraph, edgeKey, isNonTerminalStatus, type DerivedGraph } from "./derive.js";
import type { EdgeKind, Graph, Node, NodeType, Status } from "./schema.js";
import { buildUnfinishedDag, computeTopoLevels } from "./unfinishedDag.js";

export type TaskLaneKind =
  | "active"
  | "ready"
  | "blocked"
  | "join"
  | "waiting"
  | "done";

/**
 * Honest parallelism classification for a swimlane:
 * - "independent": has active/ready work now AND zero unfinished cross-lane incoming dependencies
 * - "head_start": has active/ready work now, but mid/late tasks depend on other unfinished lanes
 * - "waiting": non-join lane currently blocked/waiting on upstream (cannot start now)
 * - "join": multi-lane convergence/closing lane waiting on upstream (cannot start now)
 * - "done": all eligible leaves completed
 */
export type TaskLaneParallelRole =
  | "independent"
  | "head_start"
  | "waiting"
  | "join"
  | "done";

export interface TaskLaneCounts {
  total: number;
  done: number;
  active: number;
  blocked: number;
  todo: number;
  ready: number;
  unfinished: number;
}

export interface TaskLaneItem {
  /** 1-based display index (#1, #2, ...) */
  laneIndex: number;
  /** Deterministic identifier */
  id: string;
  /** Human-readable lane name */
  title: string;
  /** Semantic source container ID when derived from a module container */
  containerId?: string;
  /** Operational state classification */
  kind: TaskLaneKind;
  /** Honest parallelism role distinguishing true independent lanes, head-start mid-join lanes, and non-parallel lanes */
  parallelRole: TaskLaneParallelRole;
  /** True when this lane currently has active or ready tasks and can start/advance now (independent or head_start) */
  isParallelizable: boolean;
  /** True when this lane has unfinished work, is not a multi-lane join gate, and blocks no other unfinished lane */
  isIndependentBranch: boolean;
  /** True when at least one unfinished node in this lane lies on a primary critical path */
  onCriticalPath: boolean;
  /** Eligible leaf node IDs in topological / model order */
  nodeIds: string[];
  /** Containers whose eligible leaf descendants all belong exclusively to this lane */
  ownedContainerIds: string[];
  /** Entry leaf node IDs (no predecessors inside this lane) */
  entryNodeIds: string[];
  /** Exit leaf node IDs (no successors inside this lane) */
  exitNodeIds: string[];
  /** Upstream lane indices with unfinished tasks blocking this lane */
  blockedByLaneIndices: number[];
  /** Downstream lane indices blocked by unfinished tasks in this lane */
  unblocksLaneIndices: number[];
  /** Progress point counts */
  counts: TaskLaneCounts;
  /** Longest unfinished serial length within this lane (0 when all done) */
  unfinishedDepth: number;
}

export interface TaskLanesSummary {
  totalLanes: number;
  activeOrPendingLanes: number;
  /** Number of lanes currently actionable now (independentParallelLanes + headStartLanes) */
  parallelLanes: number;
  /** True independent parallel lanes: actionable now with zero unfinished cross-lane incoming dependencies */
  independentParallelLanes: number;
  /** Head-start mid-join lanes: actionable now at L0, but mid/late tasks wait on other unfinished lanes */
  headStartLanes: number;
  /** Number of convergence/closing lanes waiting for >=2 upstream lanes (kind === "join") */
  joinLanes: number;
  /** Number of non-join lanes currently waiting on upstream or blocked (kind === "waiting" | "blocked") */
  waitingLanes: number;
  doneLanes: number;
  launchableNowCount: number;
  peakParallelWidth: number;
  maxCriticalPathLength: number;
  totalEligibleLeaves: number;
  unfinishedLeaves: number;
  doneLeaves: number;
}

export interface TaskLaneStage {
  /** 0-based column index from left to right */
  columnIndex: number;
  /** "done" for completed historical columns, "topo" for unfinished L0..Lk waves */
  kind: "done" | "topo";
  /** 0-based level within its kind */
  level: number;
  /** Short header label, e.g. "已完成" / "L0 可开工" / "L1" */
  label: string;
  /** Total eligible leaves placed in this column */
  nodeCount: number;
  /** Count of active + ready leaves in this column */
  launchableCount: number;
}

export interface TaskLaneLeafEdge {
  id: string;
  source: string;
  target: string;
  kind: EdgeKind;
  isIntraLane: boolean;
}

export interface TaskLanesResult {
  scope?: { nodeId: string; title: string };
  lanes: TaskLaneItem[];
  /** Left-to-right stage columns (done columns followed by L0..Lk unfinished waves) */
  stages: TaskLaneStage[];
  /** Maps eligible leaf IDs and exclusively-owned container IDs -> 1-based laneIndex */
  nodeToLaneIndex: Map<string, number>;
  /** Maps eligible leaf IDs -> 1-based laneIndex */
  leafToLaneIndex: Map<string, number>;
  /** Maps eligible leaf IDs -> 0-based columnIndex in `stages` */
  leafToColumnIndex: Map<string, number>;
  /** Deduplicated leaf-level dependency edges for swimlane layout rendering */
  leafEdges: TaskLaneLeafEdge[];
  summary: TaskLanesSummary;
}

export interface ComputeTaskLanesOptions {
  scopeNodeId?: string | null;
  includeDone?: boolean;
}

const FRAMING_CONTAINER_TYPES = new Set<NodeType>(["goal", "decision", "option"]);
const DECISION_GATE_TYPES = new Set<NodeType>(["decision", "option"]);

interface DraftLane {
  id: string;
  title: string;
  containerId?: string;
  nodeIds: string[];
  isGroupedDecisions?: boolean;
  isGroupedDoneBaseline?: boolean;
}

function sortByModelOrder(ids: Iterable<string>, nodeIndex: Map<string, number>): string[] {
  return [...ids].sort((a, b) => (nodeIndex.get(a) ?? 0) - (nodeIndex.get(b) ?? 0));
}

function getWeakComponents(
  nodeIds: string[],
  preds: Map<string, Set<string>>,
  succs: Map<string, Set<string>>,
  nodeIndex: Map<string, number>
): string[][] {
  const allowed = new Set(nodeIds);
  const visited = new Set<string>();
  const comps: string[][] = [];

  for (const seed of sortByModelOrder(nodeIds, nodeIndex)) {
    if (visited.has(seed)) continue;
    const comp: string[] = [];
    const queue = [seed];
    visited.add(seed);
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++]!;
      comp.push(cur);
      for (const nxt of succs.get(cur) ?? []) {
        if (allowed.has(nxt) && !visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
      for (const prev of preds.get(cur) ?? []) {
        if (allowed.has(prev) && !visited.has(prev)) {
          visited.add(prev);
          queue.push(prev);
        }
      }
    }
    comps.push(sortByModelOrder(comp, nodeIndex));
  }

  return comps;
}

function cutCrossStreamJoins(
  componentIds: string[],
  preds: Map<string, Set<string>>,
  succs: Map<string, Set<string>>,
  nodeIndex: Map<string, number>
): string[][] {
  if (componentIds.length <= 2) return [componentIds];
  const compSet = new Set(componentIds);

  const localPreds = new Map<string, Set<string>>();
  const localSuccs = new Map<string, Set<string>>();
  const roots: string[] = [];

  for (const id of componentIds) {
    const pSet = new Set<string>();
    for (const p of preds.get(id) ?? []) {
      if (compSet.has(p)) pSet.add(p);
    }
    localPreds.set(id, pSet);
    if (pSet.size === 0) roots.push(id);

    const sSet = new Set<string>();
    for (const s of succs.get(id) ?? []) {
      if (compSet.has(s)) sSet.add(s);
    }
    localSuccs.set(id, sSet);
  }

  // Single-root fan-out: if a single root fans out into multiple multi-step branches,
  // separate the root from the branches so independent downstream streams can be distinguished.
  if (roots.length === 1 && componentIds.length >= 5) {
    const rootId = roots[0]!;
    if ((localSuccs.get(rootId)?.size ?? 0) >= 2) {
      const withoutRoot = componentIds.filter((id) => id !== rootId);
      const subParts = cutCrossStreamJoins(withoutRoot, localPreds, localSuccs, nodeIndex);
      const nonTrivialBranches = subParts.filter((part) => part.length >= 2);
      if (nonTrivialBranches.length >= 2) {
        return [[rootId], ...subParts];
      }
    }
  }

  if (roots.length < 2) {
    return [componentIds];
  }

  // Compute root reachability signatures
  const reachRoots = new Map<string, Set<string>>();
  const computeRoots = (id: string, visiting: Set<string>): Set<string> => {
    const cached = reachRoots.get(id);
    if (cached) return cached;
    if (visiting.has(id)) return new Set<string>();
    visiting.add(id);
    const pSet = localPreds.get(id) ?? new Set<string>();
    const out = new Set<string>();
    if (pSet.size === 0) {
      out.add(id);
    } else {
      for (const p of pSet) {
        for (const r of computeRoots(p, visiting)) {
          out.add(r);
        }
      }
    }
    visiting.delete(id);
    reachRoots.set(id, out);
    return out;
  };

  for (const id of componentIds) {
    computeRoots(id, new Set<string>());
  }

  const sigOf = (id: string): string =>
    sortByModelOrder(reachRoots.get(id) ?? [], nodeIndex).join("|");

  // Cut incoming edges to any node whose predecessors do not share the same root signature.
  const cutPreds = new Map<string, Set<string>>();
  const cutSuccs = new Map<string, Set<string>>();
  for (const id of componentIds) {
    cutPreds.set(id, new Set<string>());
    cutSuccs.set(id, new Set<string>());
  }

  for (const id of componentIds) {
    const pList = [...(localPreds.get(id) ?? [])];
    let isCrossStreamJoin = false;
    if (pList.length >= 2) {
      const firstSig = sigOf(pList[0]!);
      for (let i = 1; i < pList.length; i++) {
        if (sigOf(pList[i]!) !== firstSig) {
          isCrossStreamJoin = true;
          break;
        }
      }
    }
    if (!isCrossStreamJoin) {
      for (const p of pList) {
        cutPreds.get(id)!.add(p);
        cutSuccs.get(p)!.add(id);
      }
    }
  }

  return getWeakComponents(componentIds, cutPreds, cutSuccs, nodeIndex);
}

function summarizeContainerTitle(node: Node): string {
  const title = node.title.trim();
  const bracketMatch = title.match(/【([^】]+)】/);
  if (bracketMatch && bracketMatch[1]) {
    const inner = bracketMatch[1].trim();
    // Preserve short leading numbering if present, e.g. "01 爬虫与隔离出口采集"
    const numMatch = title.match(/^(\d{2})\s+/);
    if (numMatch && inner.length <= 20) {
      return `${numMatch[1]} ${inner}`;
    }
    if (inner.length >= 2 && inner.length <= 24) {
      return inner;
    }
  }
  return title;
}

function buildSubLaneTitle(
  container: Node | undefined,
  nodeIds: string[],
  derived: DerivedGraph,
  isSplitFromContainer: boolean
): string {
  if (!isSplitFromContainer && container) {
    return summarizeContainerTitle(container);
  }
  if (nodeIds.length === 1) {
    const onlyNode = derived.nodeMap.get(nodeIds[0]!);
    if (onlyNode) return onlyNode.title;
  }
  const firstNode = derived.nodeMap.get(nodeIds[0]!);
  if (container && firstNode) {
    const prefix = summarizeContainerTitle(container);
    const bracketTag = firstNode.title.match(/^【([^】]+)】/);
    if (bracketTag && bracketTag[1]) {
      return `${prefix} · ${bracketTag[1].trim()}`;
    }
    return `${prefix}（${nodeIds.length} 项）`;
  }
  return firstNode?.title ?? nodeIds[0] ?? "未命名任务线";
}

function buildEligibleLeafDag(
  graph: Graph,
  derived: DerivedGraph,
  eligibleLeafIds: string[],
  scopeNodeId: string | null
): {
  preds: Map<string, Set<string>>;
  succs: Map<string, Set<string>>;
} {
  const eligibleSet = new Set(eligibleLeafIds);
  const preds = new Map<string, Set<string>>();
  const succs = new Map<string, Set<string>>();

  for (const id of eligibleLeafIds) {
    preds.set(id, new Set<string>());
    succs.set(id, new Set<string>());
  }

  const expandEligibleLeaves = (nodeId: string): string[] => {
    if (!derived.isContainer.has(nodeId)) {
      return eligibleSet.has(nodeId) ? [nodeId] : [];
    }
    const out: string[] = [];
    for (const desc of derived.descendantsMap.get(nodeId) ?? []) {
      if (eligibleSet.has(desc)) {
        out.push(desc);
      }
    }
    return out;
  };

  for (const leafId of eligibleLeafIds) {
    const chain: string[] = [leafId];
    for (const anc of derived.ancestorsMap.get(leafId) ?? []) {
      if (anc === scopeNodeId) break;
      chain.push(anc);
    }
    const chainSet = new Set(chain);

    for (const targetId of chain) {
      for (const edge of derived.dagIncoming.get(targetId) ?? []) {
        if (chainSet.has(edge.source)) continue;
        const srcEff = derived.effectiveStatus.get(edge.source) ?? "todo";
        if (srcEff === "parked" || srcEff === "discarded") continue;

        for (const srcLeaf of expandEligibleLeaves(edge.source)) {
          if (srcLeaf === leafId) continue;
          preds.get(leafId)!.add(srcLeaf);
          succs.get(srcLeaf)!.add(leafId);
        }
      }
    }
  }

  return { preds, succs };
}

/**
 * Computes deterministic, human-intuitive parallel task lanes ("独立任务线 / 泳道")
 * for the given graph (or drilled scope):
 * - Excludes parked / discarded branches.
 * - Includes done leaves by default so completed progress points remain visible.
 * - Separates multi-module workstreams, splits disconnected sub-streams inside a
 *   module (while keeping twin fork-join siblings together), isolates convergence
 *   join stages, and falls back to cross-stream join cutting on flat DAGs.
 */
export function computeTaskLanes(
  graph: Graph,
  options?: ComputeTaskLanesOptions
): TaskLanesResult {
  const includeDone = options?.includeDone ?? true;
  const requestedScopeId = options?.scopeNodeId ?? null;
  const derived = deriveGraph(graph);

  const validScopeId =
    requestedScopeId &&
    derived.nodeMap.has(requestedScopeId) &&
    derived.isContainer.has(requestedScopeId)
      ? requestedScopeId
      : null;

  const scopeNode = validScopeId ? derived.nodeMap.get(validScopeId) : undefined;
  const unfinishedDag = buildUnfinishedDag(
    graph,
    validScopeId ? { scopeNodeId: validScopeId } : undefined
  );

  // Guard: validScopeId was already checked, so error won't trigger
  if ("error" in unfinishedDag) {
    return {
      lanes: [],
      stages: [],
      nodeToLaneIndex: new Map(),
      leafToLaneIndex: new Map(),
      leafToColumnIndex: new Map(),
      leafEdges: [],
      summary: {
        totalLanes: 0,
        activeOrPendingLanes: 0,
        parallelLanes: 0,
        independentParallelLanes: 0,
        headStartLanes: 0,
        joinLanes: 0,
        waitingLanes: 0,
        doneLanes: 0,
        launchableNowCount: 0,
        peakParallelWidth: 0,
        maxCriticalPathLength: 0,
        totalEligibleLeaves: 0,
        unfinishedLeaves: 0,
        doneLeaves: 0
      }
    };
  }

  const scopedSet = unfinishedDag.scopedNodeIds;

  // 1. Collect eligible leaves in scope
  const eligibleLeafIds: string[] = [];
  for (const node of graph.nodes) {
    if (!scopedSet.has(node.id)) continue;
    if (derived.isContainer.has(node.id)) continue;
    const eff: Status = derived.effectiveStatus.get(node.id) ?? "todo";
    if (eff === "parked" || eff === "discarded") continue;
    if (!includeDone && eff === "done") continue;
    eligibleLeafIds.push(node.id);
  }
  const eligibleLeafSet = new Set(eligibleLeafIds);

  if (eligibleLeafIds.length === 0) {
    return {
      ...(scopeNode ? { scope: { nodeId: scopeNode.id, title: scopeNode.title } } : {}),
      lanes: [],
      stages: [],
      nodeToLaneIndex: new Map(),
      leafToLaneIndex: new Map(),
      leafToColumnIndex: new Map(),
      leafEdges: [],
      summary: {
        totalLanes: 0,
        activeOrPendingLanes: 0,
        parallelLanes: 0,
        independentParallelLanes: 0,
        headStartLanes: 0,
        joinLanes: 0,
        waitingLanes: 0,
        doneLanes: 0,
        launchableNowCount: 0,
        peakParallelWidth: 0,
        maxCriticalPathLength: 0,
        totalEligibleLeaves: 0,
        unfinishedLeaves: 0,
        doneLeaves: 0
      }
    };
  }

  // 2. Build induced leaf DAG over all eligible leaves
  const { preds: allPreds, succs: allSuccs } = buildEligibleLeafDag(
    graph,
    derived,
    eligibleLeafIds,
    validScopeId
  );

  // Helper: eligible descendant leaves of a node
  const containerEligibleLeaves = new Map<string, string[]>();
  for (const cid of derived.isContainer) {
    if (!scopedSet.has(cid)) continue;
    const leaves: string[] = [];
    for (const desc of derived.descendantsMap.get(cid) ?? []) {
      if (eligibleLeafSet.has(desc)) leaves.push(desc);
    }
    if (leaves.length > 0) {
      containerEligibleLeaves.set(cid, sortByModelOrder(leaves, derived.nodeIndex));
    }
  }

  const getEligibleChildren = (parentId: string | null): string[] => {
    const raw = derived.childrenMap.get(parentId) ?? [];
    return raw.filter((cid) => {
      if (!scopedSet.has(cid)) return false;
      if (derived.isContainer.has(cid)) {
        return (containerEligibleLeaves.get(cid)?.length ?? 0) > 0;
      }
      return eligibleLeafSet.has(cid);
    });
  };

  // 3. Unwrap outer single-child wrappers and framing containers to discover module containers
  let effectiveRoot: string | null = validScopeId;
  while (true) {
    const kids = getEligibleChildren(effectiveRoot);
    if (kids.length === 1 && derived.isContainer.has(kids[0]!)) {
      effectiveRoot = kids[0]!;
    } else {
      break;
    }
  }

  const moduleContainers: string[] = [];
  const rootLeafPool: Array<{ leafId: string; ownerContainerId?: string }> = [];

  const collectModules = (parentId: string | null): void => {
    for (const cid of getEligibleChildren(parentId)) {
      if (!derived.isContainer.has(cid)) {
        rootLeafPool.push({ leafId: cid });
        continue;
      }

      // Unwrap single-eligible-child container chain
      let cur = cid;
      while (true) {
        const sub = getEligibleChildren(cur);
        if (sub.length === 1 && derived.isContainer.has(sub[0]!)) {
          cur = sub[0]!;
        } else {
          break;
        }
      }

      const curNode = derived.nodeMap.get(cur)!;
      const subChildren = getEligibleChildren(cur);
      const hasSubContainers = subChildren.some((id) => derived.isContainer.has(id));
      const leaves = containerEligibleLeaves.get(cur) ?? [];

      // Unwrap framing containers (goal / decision / option) that wrap nested module containers
      if (FRAMING_CONTAINER_TYPES.has(curNode.type) && hasSubContainers) {
        collectModules(cur);
      } else if (leaves.length === 1) {
        // Single-leaf container (e.g., Q6 -> Q6_1, Q7 -> Q7_1, Q0 -> Q0_FREEZE_ESTIMATE)
        rootLeafPool.push({ leafId: leaves[0]!, ownerContainerId: cur });
      } else if (leaves.length >= 2) {
        moduleContainers.push(cur);
      }
    }
  };

  collectModules(effectiveRoot);

  // 4. Partition each module container into cohesive workstreams
  const draftLanes: DraftLane[] = [];

  for (const containerId of moduleContainers) {
    const containerNode = derived.nodeMap.get(containerId)!;
    const leaves = containerEligibleLeaves.get(containerId) ?? [];
    const comps = getWeakComponents(leaves, allPreds, allSuccs, derived.nodeIndex);

    // Merge disconnected sibling components within the same module when they share the exact
    // same external predecessor & successor signature and same completion bucket (twin fork-join siblings).
    const leafSetOfContainer = new Set(leaves);
    const mergedComps: string[][] = [];
    const signatureIndex = new Map<string, number>();

    for (const comp of comps) {
      const extPreds = new Set<string>();
      const extSuccs = new Set<string>();
      let hasUnfinished = false;
      for (const id of comp) {
        if (unfinishedDag.unfinishedSet.has(id)) hasUnfinished = true;
        for (const p of allPreds.get(id) ?? []) {
          if (!leafSetOfContainer.has(p)) extPreds.add(p);
        }
        for (const s of allSuccs.get(id) ?? []) {
          if (!leafSetOfContainer.has(s)) extSuccs.add(s);
        }
      }

      const hasExternalAnchor = extPreds.size > 0 || extSuccs.size > 0;
      const canTwinMerge =
        hasExternalAnchor &&
        (extPreds.size > 0 && extSuccs.size > 0 ? true : !hasUnfinished);

      if (canTwinMerge) {
        const sig = `${hasUnfinished ? "U" : "D"}::P[${sortByModelOrder(extPreds, derived.nodeIndex).join(",")}]::S[${sortByModelOrder(extSuccs, derived.nodeIndex).join(",")}]`;
        const existingIdx = signatureIndex.get(sig);
        if (existingIdx !== undefined) {
          mergedComps[existingIdx] = sortByModelOrder(
            [...mergedComps[existingIdx]!, ...comp],
            derived.nodeIndex
          );
          continue;
        }
        signatureIndex.set(sig, mergedComps.length);
      }
      mergedComps.push(comp);
    }

    const isSplit = mergedComps.length > 1;
    mergedComps.forEach((comp, idx) => {
      draftLanes.push({
        id: isSplit ? `${containerId}#${idx + 1}` : containerId,
        title: buildSubLaneTitle(containerNode, comp, derived, isSplit),
        containerId,
        nodeIds: comp
      });
    });
  }

  // 5. Partition root-level leaves & 1-leaf containers
  // Separate completed baseline leaves from unfinished leaves first so historical
  // done edges (e.g., Q1 -> Q6_1 or F -> H) don't glue unrelated active tasks together.
  if (rootLeafPool.length > 0) {
    const ownerByLeaf = new Map<string, string>();
    const doneRootLeaves: string[] = [];
    const unfinishedRootLeaves: string[] = [];
    for (const entry of rootLeafPool) {
      if (entry.ownerContainerId) {
        ownerByLeaf.set(entry.leafId, entry.ownerContainerId);
      }
      if (unfinishedDag.unfinishedSet.has(entry.leafId)) {
        unfinishedRootLeaves.push(entry.leafId);
      } else {
        doneRootLeaves.push(entry.leafId);
      }
    }

    const hasStructuredModules = draftLanes.length >= 2;

    if (doneRootLeaves.length > 0) {
      if (hasStructuredModules) {
        const sortedDone = sortByModelOrder(doneRootLeaves, derived.nodeIndex);
        if (sortedDone.length === 1) {
          const onlyId = sortedDone[0]!;
          const ownerId = ownerByLeaf.get(onlyId);
          const titleNode = ownerId ? derived.nodeMap.get(ownerId) : derived.nodeMap.get(onlyId);
          draftLanes.push({
            id: ownerId ?? onlyId,
            title: titleNode ? summarizeContainerTitle(titleNode) : onlyId,
            ...(ownerId ? { containerId: ownerId } : {}),
            nodeIds: sortedDone
          });
        } else {
          draftLanes.push({
            id: "__done_baseline__",
            title: "前置基线（已完成）",
            nodeIds: sortedDone,
            isGroupedDoneBaseline: true
          });
        }
      } else {
        const doneComps = getWeakComponents(doneRootLeaves, allPreds, allSuccs, derived.nodeIndex);
        for (const comp of doneComps) {
          const parts = cutCrossStreamJoins(comp, allPreds, allSuccs, derived.nodeIndex);
          parts.forEach((part, idx) => {
            const sortedPart = sortByModelOrder(part, derived.nodeIndex);
            const firstId = sortedPart[0]!;
            const ownerId = sortedPart.length === 1 ? ownerByLeaf.get(firstId) : undefined;
            const firstNode = ownerId ? derived.nodeMap.get(ownerId) : derived.nodeMap.get(firstId);
            draftLanes.push({
              id: parts.length > 1 ? `done:${firstId}#${idx + 1}` : (ownerId ?? `done:${firstId}`),
              title: firstNode ? summarizeContainerTitle(firstNode) : firstId,
              ...(ownerId ? { containerId: ownerId } : {}),
              nodeIds: sortedPart
            });
          });
        }
      }
    }

    if (unfinishedRootLeaves.length > 0) {
      const unfinishedComps = getWeakComponents(
        unfinishedRootLeaves,
        unfinishedDag.inducedPreds,
        unfinishedDag.inducedSuccs,
        derived.nodeIndex
      );

      const standaloneDecisionLeaves: string[] = [];
      const remainingComps: string[][] = [];

      for (const comp of unfinishedComps) {
        if (
          hasStructuredModules &&
          comp.length === 1 &&
          DECISION_GATE_TYPES.has(derived.nodeMap.get(comp[0]!)!.type)
        ) {
          standaloneDecisionLeaves.push(comp[0]!);
          continue;
        }
        remainingComps.push(comp);
      }

      if (standaloneDecisionLeaves.length >= 2) {
        draftLanes.push({
          id: "__decision_gates__",
          title: "业务决策与口径门禁",
          nodeIds: sortByModelOrder(standaloneDecisionLeaves, derived.nodeIndex),
          isGroupedDecisions: true
        });
      } else if (standaloneDecisionLeaves.length === 1) {
        const onlyId = standaloneDecisionLeaves[0]!;
        const ownerId = ownerByLeaf.get(onlyId);
        const titleNode = ownerId ? derived.nodeMap.get(ownerId) : derived.nodeMap.get(onlyId);
        draftLanes.push({
          id: ownerId ?? onlyId,
          title: titleNode ? summarizeContainerTitle(titleNode) : onlyId,
          ...(ownerId ? { containerId: ownerId } : {}),
          nodeIds: [onlyId]
        });
      }

      for (const comp of remainingComps) {
        const splitParts = cutCrossStreamJoins(
          comp,
          unfinishedDag.inducedPreds,
          unfinishedDag.inducedSuccs,
          derived.nodeIndex
        );
        splitParts.forEach((part, idx) => {
          const sortedPart = sortByModelOrder(part, derived.nodeIndex);
          const firstId = sortedPart[0]!;
          const ownerId = sortedPart.length === 1 ? ownerByLeaf.get(firstId) : undefined;
          const firstNode = ownerId ? derived.nodeMap.get(ownerId) : derived.nodeMap.get(firstId);
          draftLanes.push({
            id: splitParts.length > 1 ? `stream:${firstId}#${idx + 1}` : (ownerId ?? `stream:${firstId}`),
            title: firstNode ? summarizeContainerTitle(firstNode) : firstId,
            ...(ownerId ? { containerId: ownerId } : {}),
            nodeIds: sortedPart
          });
        });
      }
    }
  }

  // 6. Compute critical-path nodes and per-lane internal metrics before sorting
  let maxCriticalDepth = 0;
  const layerWidthMap = new Map<number, number>();
  for (const leaf of unfinishedDag.unfinishedLeaves) {
    const lv = unfinishedDag.topoLevelMap.get(leaf.id) ?? 0;
    if (lv > maxCriticalDepth) maxCriticalDepth = lv;
    layerWidthMap.set(lv, (layerWidthMap.get(lv) ?? 0) + 1);
  }
  const maxCriticalPathLength =
    unfinishedDag.unfinishedLeaves.length === 0 ? 0 : maxCriticalDepth + 1;
  let peakParallelWidth = 0;
  for (const w of layerWidthMap.values()) {
    if (w > peakParallelWidth) peakParallelWidth = w;
  }

  const criticalNodeSet = new Set<string>();
  if (maxCriticalPathLength > 1) {
    for (const leaf of unfinishedDag.unfinishedLeaves) {
      const lv = unfinishedDag.topoLevelMap.get(leaf.id) ?? 0;
      const cd = unfinishedDag.criticalDepthMap.get(leaf.id) ?? 0;
      if (lv + cd === maxCriticalDepth) {
        criticalNodeSet.add(leaf.id);
      }
    }
  }

  // Temporary draft-index lookup for inter-lane graph
  const leafToDraftIdx = new Map<string, number>();
  draftLanes.forEach((lane, idx) => {
    for (const id of lane.nodeIds) leafToDraftIdx.set(id, idx);
  });

  interface EnrichedDraft {
    draft: DraftLane;
    nodeIds: string[];
    entryNodeIds: string[];
    exitNodeIds: string[];
    counts: TaskLaneCounts;
    unfinishedDepth: number;
    onCriticalPath: boolean;
    minTopoLevel: number;
    firstIndex: number;
    blockedByDrafts: Set<number>;
    unblocksDrafts: Set<number>;
    kind: TaskLaneKind;
    parallelRole: TaskLaneParallelRole;
    isParallelizable: boolean;
    isIndependentBranch: boolean;
  }

  const enriched: EnrichedDraft[] = draftLanes.map((draft, draftIdx) => {
    const laneSet = new Set(draft.nodeIds);
    const localPreds = new Map<string, Set<string>>();
    const entryNodeIds: string[] = [];
    const exitNodeIds: string[] = [];

    for (const id of draft.nodeIds) {
      const pSet = new Set<string>();
      for (const p of allPreds.get(id) ?? []) {
        if (laneSet.has(p)) pSet.add(p);
      }
      localPreds.set(id, pSet);
      if (pSet.size === 0) entryNodeIds.push(id);

      let hasLocalSucc = false;
      for (const s of allSuccs.get(id) ?? []) {
        if (laneSet.has(s)) {
          hasLocalSucc = true;
          break;
        }
      }
      if (!hasLocalSucc) exitNodeIds.push(id);
    }

    const localLevels = computeTopoLevels(draft.nodeIds, localPreds);
    const byLocalTopo = (a: string, b: string) => {
      const la = localLevels.get(a) ?? 0;
      const lb = localLevels.get(b) ?? 0;
      if (la !== lb) return la - lb;
      return (derived.nodeIndex.get(a) ?? 0) - (derived.nodeIndex.get(b) ?? 0);
    };

    const orderedNodes = [...draft.nodeIds].sort(byLocalTopo);
    entryNodeIds.sort(byLocalTopo);
    exitNodeIds.sort(byLocalTopo);

    const counts: TaskLaneCounts = {
      total: orderedNodes.length,
      done: 0,
      active: 0,
      blocked: 0,
      todo: 0,
      ready: 0,
      unfinished: 0
    };

    const unfinishedInLane: string[] = [];
    let onCriticalPath = false;
    let minTopoLevel = Infinity;

    for (const id of orderedNodes) {
      const eff = derived.effectiveStatus.get(id) ?? "todo";
      if (eff === "done") counts.done += 1;
      else if (eff === "active") counts.active += 1;
      else if (eff === "blocked") counts.blocked += 1;
      else if (eff === "todo") counts.todo += 1;

      if (isNonTerminalStatus(eff)) {
        counts.unfinished += 1;
        unfinishedInLane.push(id);
        if (unfinishedDag.readinessMap.get(id) === "ready") {
          counts.ready += 1;
        }
        if (criticalNodeSet.has(id)) {
          onCriticalPath = true;
        }
        const lv = unfinishedDag.topoLevelMap.get(id) ?? 0;
        if (lv < minTopoLevel) minTopoLevel = lv;
      }
    }

    let unfinishedDepth = 0;
    if (unfinishedInLane.length > 0) {
      const uSet = new Set(unfinishedInLane);
      const uLocalPreds = new Map<string, Set<string>>();
      for (const id of unfinishedInLane) {
        const pSet = new Set<string>();
        for (const p of unfinishedDag.inducedPreds.get(id) ?? []) {
          if (uSet.has(p)) pSet.add(p);
        }
        uLocalPreds.set(id, pSet);
      }
      const uLevels = computeTopoLevels(unfinishedInLane, uLocalPreds);
      for (const lv of uLevels.values()) {
        if (lv + 1 > unfinishedDepth) unfinishedDepth = lv + 1;
      }
    }

    const blockedByDrafts = new Set<number>();
    const entryBlockedByDrafts = new Set<number>();
    const unblocksDrafts = new Set<number>();
    const unfinishedInLaneSet = new Set(unfinishedInLane);
    const unfinishedEntrySet = new Set<string>();
    for (const id of unfinishedInLane) {
      let hasLocalUnfinishedPred = false;
      for (const p of unfinishedDag.inducedPreds.get(id) ?? []) {
        if (unfinishedInLaneSet.has(p)) {
          hasLocalUnfinishedPred = true;
          break;
        }
      }
      if (!hasLocalUnfinishedPred) unfinishedEntrySet.add(id);
    }
    for (const id of unfinishedInLane) {
      const isEntry = unfinishedEntrySet.has(id);
      for (const p of unfinishedDag.inducedPreds.get(id) ?? []) {
        const pDraft = leafToDraftIdx.get(p);
        if (pDraft !== undefined && pDraft !== draftIdx) {
          blockedByDrafts.add(pDraft);
          if (isEntry) entryBlockedByDrafts.add(pDraft);
        }
      }
      for (const s of unfinishedDag.inducedSuccs.get(id) ?? []) {
        const sDraft = leafToDraftIdx.get(s);
        if (sDraft !== undefined && sDraft !== draftIdx) {
          unblocksDrafts.add(sDraft);
        }
      }
    }

    const firstIndex = Math.min(...orderedNodes.map((id) => derived.nodeIndex.get(id) ?? 0));

    let kind: TaskLaneKind;
    if (counts.unfinished === 0) {
      kind = "done";
    } else if (
      (entryBlockedByDrafts.size >= 2 ||
        (blockedByDrafts.size >= 2 && unblocksDrafts.size === 0)) &&
      counts.active === 0 &&
      counts.ready === 0
    ) {
      kind = "join";
    } else if (counts.active > 0) {
      kind = "active";
    } else if (counts.ready > 0) {
      kind = "ready";
    } else if (counts.blocked > 0) {
      kind = "blocked";
    } else {
      kind = "waiting";
    }

    const isParallelizable = kind === "active" || kind === "ready";
    const parallelRole: TaskLaneParallelRole =
      kind === "done"
        ? "done"
        : kind === "join"
          ? "join"
          : isParallelizable
            ? blockedByDrafts.size === 0
              ? "independent"
              : "head_start"
            : "waiting";

    const isIndependentBranch =
      counts.unfinished > 0 &&
      unblocksDrafts.size === 0 &&
      kind !== "join" &&
      !draft.isGroupedDecisions;

    return {
      draft,
      nodeIds: orderedNodes,
      entryNodeIds,
      exitNodeIds,
      counts,
      unfinishedDepth,
      onCriticalPath,
      minTopoLevel: Number.isFinite(minTopoLevel) ? minTopoLevel : 999,
      firstIndex,
      blockedByDrafts,
      unblocksDrafts,
      kind,
      parallelRole,
      isParallelizable,
      isIndependentBranch
    };
  });

  // Refine join detection: if a lane has >=2 upstream unfinished lanes converging into it
  // and its only downstream target is an independent optional branch (like Q_VERIFY_2 -> Q_LONG_PDF_4),
  // ensure it is still recognized as a convergence join lane (not an independent branch).
  const isJoinDraft = new Set<number>();
  enriched.forEach((item, idx) => {
    if (item.kind === "join") isJoinDraft.add(idx);
  });

  // 7. Sort lanes deterministically so #1..#N follow intuitive execution & manpower order
  const groupRank = (item: EnrichedDraft): number => {
    if (item.kind === "done") return 4;
    if (item.isIndependentBranch) return 3;
    if (item.kind === "join") return 2;
    if (item.draft.isGroupedDecisions) return 0;
    if (item.kind === "active" || item.kind === "ready") return 0;
    return 1;
  };

  const indexedOrder = enriched.map((item, origIdx) => ({ item, origIdx }));
  indexedOrder.sort((a, b) => {
    const ga = groupRank(a.item);
    const gb = groupRank(b.item);
    if (ga !== gb) return ga - gb;

    if (ga === 0) {
      // Grouped decision gates first, then critical / active / ready main lanes
      if (Boolean(a.item.draft.isGroupedDecisions) !== Boolean(b.item.draft.isGroupedDecisions)) {
        return a.item.draft.isGroupedDecisions ? -1 : 1;
      }
      if (a.item.onCriticalPath !== b.item.onCriticalPath) {
        return a.item.onCriticalPath ? -1 : 1;
      }
      if (a.item.counts.unfinished !== b.item.counts.unfinished) {
        return b.item.counts.unfinished - a.item.counts.unfinished;
      }
    } else if (ga === 1 || ga === 2) {
      if (a.item.minTopoLevel !== b.item.minTopoLevel) {
        return a.item.minTopoLevel - b.item.minTopoLevel;
      }
      if (a.item.counts.unfinished !== b.item.counts.unfinished) {
        return b.item.counts.unfinished - a.item.counts.unfinished;
      }
    } else if (ga === 3) {
      const ra = a.item.counts.ready + a.item.counts.active > 0 ? 1 : 0;
      const rb = b.item.counts.ready + b.item.counts.active > 0 ? 1 : 0;
      if (rb !== ra) return rb - ra;
      if (a.item.counts.unfinished !== b.item.counts.unfinished) {
        return b.item.counts.unfinished - a.item.counts.unfinished;
      }
    }

    return a.item.firstIndex - b.item.firstIndex;
  });

  const draftIdxToLaneIndex = new Map<number, number>();
  indexedOrder.forEach(({ origIdx }, pos) => {
    draftIdxToLaneIndex.set(origIdx, pos + 1);
  });

  const leafToLaneIndex = new Map<string, number>();
  const nodeToLaneIndex = new Map<string, number>();

  const lanes: TaskLaneItem[] = indexedOrder.map(({ item, origIdx }, pos) => {
    const laneIndex = pos + 1;
    for (const nid of item.nodeIds) {
      leafToLaneIndex.set(nid, laneIndex);
      nodeToLaneIndex.set(nid, laneIndex);
    }

    const blockedByLaneIndices = [...item.blockedByDrafts]
      .map((d) => draftIdxToLaneIndex.get(d)!)
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => a - b);

    const unblocksLaneIndices = [...item.unblocksDrafts]
      .map((d) => draftIdxToLaneIndex.get(d)!)
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => a - b);

    // Avoid marking a convergence gate as independent even if its only downstream is optional
    const isIndependentBranch = item.isIndependentBranch && !isJoinDraft.has(origIdx);

    return {
      laneIndex,
      id: item.draft.id,
      title: item.draft.title,
      ...(item.draft.containerId ? { containerId: item.draft.containerId } : {}),
      kind: item.kind,
      parallelRole: item.parallelRole,
      isParallelizable: item.isParallelizable,
      isIndependentBranch,
      onCriticalPath: item.onCriticalPath,
      nodeIds: item.nodeIds,
      ownedContainerIds: [],
      entryNodeIds: item.entryNodeIds,
      exitNodeIds: item.exitNodeIds,
      blockedByLaneIndices,
      unblocksLaneIndices,
      counts: item.counts,
      unfinishedDepth: item.unfinishedDepth
    };
  });

  // 8. Assign exclusively owned containers (so collapsed containers & single-lane containers show lane badges)
  const laneByIndex = new Map<number, TaskLaneItem>(lanes.map((l) => [l.laneIndex, l]));
  for (const [cid, leaves] of containerEligibleLeaves.entries()) {
    if (cid === validScopeId) continue;
    let soleLane: number | null = null;
    let mixed = false;
    for (const lid of leaves) {
      const li = leafToLaneIndex.get(lid);
      if (li === undefined) continue;
      if (soleLane === null) soleLane = li;
      else if (soleLane !== li) {
        mixed = true;
        break;
      }
    }
    if (!mixed && soleLane !== null) {
      nodeToLaneIndex.set(cid, soleLane);
      laneByIndex.get(soleLane)?.ownedContainerIds.push(cid);
    }
  }

  // 9. Compute stage columns (done columns on the left, followed by L0..Lk unfinished waves)
  const doneLeafIds = eligibleLeafIds.filter((id) => !unfinishedDag.unfinishedSet.has(id));
  const doneLeafSet = new Set(doneLeafIds);
  const doneOnlyPreds = new Map<string, Set<string>>();
  for (const id of doneLeafIds) {
    const pSet = new Set<string>();
    for (const p of allPreds.get(id) ?? []) {
      if (doneLeafSet.has(p)) pSet.add(p);
    }
    doneOnlyPreds.set(id, pSet);
  }
  const doneLevelMap = computeTopoLevels(doneLeafIds, doneOnlyPreds);
  let maxDoneLevel = -1;
  for (const lv of doneLevelMap.values()) {
    if (lv > maxDoneLevel) maxDoneLevel = lv;
  }
  const doneColumnCount = maxDoneLevel + 1;

  const leafToColumnIndex = new Map<string, number>();
  for (const id of doneLeafIds) {
    leafToColumnIndex.set(id, doneLevelMap.get(id) ?? 0);
  }
  for (const leaf of unfinishedDag.unfinishedLeaves) {
    const lv = unfinishedDag.topoLevelMap.get(leaf.id) ?? 0;
    leafToColumnIndex.set(leaf.id, doneColumnCount + lv);
  }

  const stages: TaskLaneStage[] = [];
  for (let d = 0; d < doneColumnCount; d++) {
    let count = 0;
    for (const id of doneLeafIds) {
      if ((doneLevelMap.get(id) ?? 0) === d) count += 1;
    }
    stages.push({
      columnIndex: d,
      kind: "done",
      level: d,
      label: doneColumnCount === 1 ? "已完成" : `已完成 ${d + 1}`,
      nodeCount: count,
      launchableCount: 0
    });
  }
  for (let lv = 0; lv < maxCriticalPathLength; lv++) {
    let count = 0;
    let launchable = 0;
    for (const leaf of unfinishedDag.unfinishedLeaves) {
      if ((unfinishedDag.topoLevelMap.get(leaf.id) ?? 0) === lv) {
        count += 1;
        const readiness = unfinishedDag.readinessMap.get(leaf.id);
        if (readiness === "active" || readiness === "ready") {
          launchable += 1;
        }
      }
    }
    stages.push({
      columnIndex: doneColumnCount + lv,
      kind: "topo",
      level: lv,
      label: lv === 0 ? "L0 可开工" : `L${lv}`,
      nodeCount: count,
      launchableCount: launchable
    });
  }

  // 10. Build clean deduplicated leaf-level dependency edges for swimlane routing
  const getContainerBoundaryLeaves = (
    containerId: string,
    boundary: "entry" | "exit"
  ): string[] => {
    const leaves = containerEligibleLeaves.get(containerId) ?? [];
    if (leaves.length <= 1) return leaves;
    const leafSet = new Set(leaves);
    const result = leaves.filter((id) => {
      const neighbors = boundary === "entry" ? allPreds.get(id) : allSuccs.get(id);
      for (const n of neighbors ?? []) {
        if (leafSet.has(n)) return false;
      }
      return true;
    });
    return result.length > 0 ? result : [boundary === "entry" ? leaves[0]! : leaves[leaves.length - 1]!];
  };

  const leafEdgeMap = new Map<string, TaskLaneLeafEdge>();
  for (const edge of graph.edges) {
    const kind: EdgeKind = edge.kind ?? "flow";
    if (!scopedSet.has(edge.source) || !scopedSet.has(edge.target)) continue;
    const srcEff = derived.effectiveStatus.get(edge.source) ?? "todo";
    const tgtEff = derived.effectiveStatus.get(edge.target) ?? "todo";
    if (
      srcEff === "parked" ||
      srcEff === "discarded" ||
      tgtEff === "parked" ||
      tgtEff === "discarded"
    ) {
      continue;
    }

    const srcLeaves = derived.isContainer.has(edge.source)
      ? getContainerBoundaryLeaves(edge.source, "exit")
      : eligibleLeafSet.has(edge.source)
        ? [edge.source]
        : [];
    const tgtLeaves = derived.isContainer.has(edge.target)
      ? getContainerBoundaryLeaves(edge.target, "entry")
      : eligibleLeafSet.has(edge.target)
        ? [edge.target]
        : [];

    for (const u of srcLeaves) {
      for (const v of tgtLeaves) {
        if (u === v) continue;
        const k = `${edgeKey(u, v)}::${kind}`;
        if (leafEdgeMap.has(k)) continue;
        const uLane = leafToLaneIndex.get(u);
        const vLane = leafToLaneIndex.get(v);
        leafEdgeMap.set(k, {
          id: `sl::${k}`,
          source: u,
          target: v,
          kind,
          isIntraLane: uLane !== undefined && uLane === vLane
        });
      }
    }
  }
  const leafEdges = [...leafEdgeMap.values()];

  // 11. Build summary
  const doneLanes = lanes.filter((l) => l.parallelRole === "done").length;
  const independentParallelLanes = lanes.filter(
    (l) => l.parallelRole === "independent"
  ).length;
  const headStartLanes = lanes.filter((l) => l.parallelRole === "head_start").length;
  const parallelLanes = independentParallelLanes + headStartLanes;
  const joinLanes = lanes.filter((l) => l.parallelRole === "join").length;
  const waitingLanes = lanes.filter((l) => l.parallelRole === "waiting").length;
  const doneLeaves = doneLeafIds.length;

  return {
    ...(scopeNode ? { scope: { nodeId: scopeNode.id, title: scopeNode.title } } : {}),
    lanes,
    stages,
    nodeToLaneIndex,
    leafToLaneIndex,
    leafToColumnIndex,
    leafEdges,
    summary: {
      totalLanes: lanes.length,
      activeOrPendingLanes: lanes.length - doneLanes,
      parallelLanes,
      independentParallelLanes,
      headStartLanes,
      joinLanes,
      waitingLanes,
      doneLanes,
      launchableNowCount: unfinishedDag.counts.active + unfinishedDag.counts.ready,
      peakParallelWidth,
      maxCriticalPathLength,
      totalEligibleLeaves: eligibleLeafIds.length,
      unfinishedLeaves: unfinishedDag.unfinishedLeaves.length,
      doneLeaves
    }
  };
}
