import { applyOps, ApplyError } from "./apply.js";
import { normalizeAttachmentPath } from "./canonicalize.js";
import { estimateTokens } from "./context.js";
import {
  deriveGraph,
  edgeKey,
  isNonTerminalStatus,
  type DerivedGraph
} from "./derive.js";
import { summarizeOps, type OpSummaryCounts } from "./patch.js";
import type { Diagnostic, EdgeKind, Graph, Node, Op, Status } from "./schema.js";
import {
  computeTaskLanes,
  type TaskLaneCounts,
  type TaskLaneItem,
  type TaskLaneParallelRole,
  type TaskLanesResult
} from "./taskLanes.js";
import {
  buildUnfinishedDag,
  getEffectiveStatus,
  type TaskReadiness,
  type UnfinishedDagResult
} from "./unfinishedDag.js";

const DEFAULT_MAX_CHAINS = 3;
const MIN_MAX_CHAINS = 1;
const MAX_MAX_CHAINS = 10;

export class GraphTopologyError extends Error {
  readonly code: "NODE_NOT_FOUND";
  readonly hint: string;

  constructor(code: "NODE_NOT_FOUND", message: string, hint: string) {
    super(message);
    this.name = "GraphTopologyError";
    this.code = code;
    this.hint = hint;
  }
}

export interface CompileGraphTopologyOptions {
  scopeNodeId?: string;
  format?: "md" | "json";
  maxTokens?: number;
  maxChains?: number;
}

export interface TopologySummary {
  totalLeaves: number;
  done: number;
  active: number;
  blocked: number;
  todo: number;
  parked: number;
  discarded: number;
  unfinishedCount: number;
  launchableNowCount: number;
  maxChainLength: number;
  peakWaveWidth: number;
  laneCounts: {
    total: number;
    independent: number;
    headStart: number;
    waiting: number;
    join: number;
    done: number;
  };
}

export interface TopologyWaveItem {
  id: string;
  title: string;
  type: Node["type"];
  status: Status;
  readiness: TaskReadiness;
  parentId?: string;
  laneIndex?: number;
  laneTitle?: string;
}

export interface TopologyWave {
  level: number;
  nodes: TopologyWaveItem[];
}

export interface TopologySwimlane {
  laneIndex: number;
  title: string;
  containerId?: string;
  parallelRole: TaskLaneParallelRole;
  blockedByLaneIndices: number[];
  unblocksLaneIndices: number[];
  counts: TaskLaneCounts;
  unfinishedNodeIds: string[];
}

export interface TopologySwimlaneCrossEdge {
  source: string;
  sourceTitle: string;
  sourceLaneIndex: number;
  target: string;
  targetTitle: string;
  targetLaneIndex: number;
  kind: EdgeKind;
}

export interface TopologyChain {
  rank: number;
  length: number;
  nodes: Array<{ id: string; title: string; type: Node["type"]; status: Status }>;
}

export interface TopologyEdgeItem {
  source: string;
  sourceTitle: string;
  target: string;
  targetTitle: string;
  kind: EdgeKind;
  isCoarseContainerEdge: boolean;
}

export interface TopologyAttachmentItem {
  nodeId: string;
  nodeTitle: string;
  path: string;
  title?: string;
  note?: string;
}

export interface CompiledGraphTopologyData {
  graphId: string;
  graphTitle: string;
  scope?: { nodeId: string; title: string };
  summary: TopologySummary;
  waves: TopologyWave[];
  swimlanes: TopologySwimlane[];
  swimlaneCrossEdges: TopologySwimlaneCrossEdge[];
  longestChains: TopologyChain[];
  unfinishedEdges: TopologyEdgeItem[];
  externalBlockers: Array<{
    id: string;
    title: string;
    type: Node["type"];
    effectiveStatus: Status;
  }>;
  nodeAttachments: TopologyAttachmentItem[];
  truncatedSections: string[];
}

export interface CompiledGraphTopologyResult {
  format: "md" | "json";
  text: string;
  data: CompiledGraphTopologyData;
  estimatedTokens: number;
}

export interface SimulateGraphDiffOptions {
  scopeNodeId?: string;
  maxChains?: number;
}

export interface WaveShiftItem {
  id: string;
  title: string;
  beforeLevel: number;
  afterLevel: number;
  delta: number;
}

export interface LaneRoleChangeItem {
  title: string;
  containerId?: string;
  beforeRole?: TaskLaneParallelRole;
  afterRole?: TaskLaneParallelRole;
  beforeBlockedBy?: number[];
  afterBlockedBy?: number[];
}

export interface DanglingNodeItem {
  id: string;
  title: string;
  type: Node["type"];
  reason: "lost_all_downstream" | "isolated";
}

export interface SimulatedGraphDiffFailure {
  ok: false;
  validDag: false;
  errors: Diagnostic[];
  warnings: Diagnostic[];
}

export interface SimulatedGraphDiffSuccess {
  ok: true;
  validDag: true;
  warnings: Diagnostic[];
  opsSummary: OpSummaryCounts;
  touchedTerminalNodes: Array<{ id: string; title: string; previousStatus: Status }>;
  danglingNodes: DanglingNodeItem[];
  wavesBeforeAfter: {
    beforeWaveCount: number;
    afterWaveCount: number;
    beforeLaunchableNow: number;
    afterLaunchableNow: number;
    newlyLaunchable: Array<{ id: string; title: string }>;
    noLongerLaunchable: Array<{ id: string; title: string }>;
    shiftedNodes: WaveShiftItem[];
    addedUnfinished: Array<{ id: string; title: string; afterLevel: number }>;
    removedOrTerminalUnfinished: Array<{ id: string; title: string; beforeLevel: number }>;
  };
  lanesBeforeAfter: {
    before: TopologySummary["laneCounts"];
    after: TopologySummary["laneCounts"];
    roleChanges: LaneRoleChangeItem[];
  };
  longestChainBeforeAfter: {
    beforeLength: number;
    afterLength: number;
    delta: number;
    beforePrimary?: TopologyChain;
    afterPrimary?: TopologyChain;
  };
}

export type SimulatedGraphDiffResult =
  | SimulatedGraphDiffFailure
  | SimulatedGraphDiffSuccess;

function clampMaxChains(value?: number): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_MAX_CHAINS;
  return Math.max(MIN_MAX_CHAINS, Math.min(MAX_MAX_CHAINS, Math.trunc(value)));
}

function emptyTaskLanesResult(scope?: { nodeId: string; title: string }): TaskLanesResult {
  return {
    ...(scope ? { scope } : {}),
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

function computeScopedTaskLanes(
  graph: Graph,
  built: UnfinishedDagResult,
  scopeNodeId?: string
): TaskLanesResult {
  if (!scopeNodeId || built.derived.isContainer.has(scopeNodeId)) {
    return computeTaskLanes(graph, { scopeNodeId, includeDone: true });
  }

  // Leaf scope fallback: computeTaskLanes only scopes container nodes, so build
  // an exact single-leaf lane representation without leaking out-of-scope lanes.
  const leaf = built.derived.nodeMap.get(scopeNodeId);
  if (!leaf) return emptyTaskLanesResult(built.scope);

  const eff = getEffectiveStatus(built.derived, leaf.id);
  if (eff === "parked" || eff === "discarded") {
    return emptyTaskLanesResult(built.scope);
  }

  const isDone = eff === "done";
  const readiness = built.readinessMap.get(leaf.id);
  const isLaunchable = !isDone && (readiness === "active" || readiness === "ready");
  const parallelRole: TaskLaneParallelRole = isDone
    ? "done"
    : isLaunchable
      ? "independent"
      : "waiting";
  const kind = isDone
    ? "done"
    : eff === "active"
      ? "active"
      : readiness === "ready"
        ? "ready"
        : eff === "blocked"
          ? "blocked"
          : "waiting";

  const lane: TaskLaneItem = {
    laneIndex: 1,
    id: `stream:${leaf.id}`,
    title: leaf.title,
    kind,
    parallelRole,
    isParallelizable: isLaunchable,
    isIndependentBranch: !isDone,
    onCriticalPath: false,
    nodeIds: [leaf.id],
    ownedContainerIds: [],
    entryNodeIds: [leaf.id],
    exitNodeIds: [leaf.id],
    blockedByLaneIndices: [],
    unblocksLaneIndices: [],
    counts: {
      total: 1,
      done: isDone ? 1 : 0,
      active: eff === "active" ? 1 : 0,
      blocked: eff === "blocked" ? 1 : 0,
      todo: eff === "todo" ? 1 : 0,
      ready: readiness === "ready" ? 1 : 0,
      unfinished: isDone ? 0 : 1
    },
    unfinishedDepth: isDone ? 0 : 1
  };

  return {
    ...(built.scope ? { scope: built.scope } : {}),
    lanes: [lane],
    stages: [],
    nodeToLaneIndex: new Map([[leaf.id, 1]]),
    leafToLaneIndex: new Map([[leaf.id, 1]]),
    leafToColumnIndex: new Map([[leaf.id, 0]]),
    leafEdges: [],
    summary: {
      totalLanes: 1,
      activeOrPendingLanes: isDone ? 0 : 1,
      parallelLanes: isLaunchable ? 1 : 0,
      independentParallelLanes: isLaunchable ? 1 : 0,
      headStartLanes: 0,
      joinLanes: 0,
      waitingLanes: !isDone && !isLaunchable ? 1 : 0,
      doneLanes: isDone ? 1 : 0,
      launchableNowCount: isLaunchable ? 1 : 0,
      peakParallelWidth: isDone ? 0 : 1,
      maxCriticalPathLength: isDone ? 0 : 1,
      totalEligibleLeaves: 1,
      unfinishedLeaves: isDone ? 0 : 1,
      doneLeaves: isDone ? 1 : 0
    }
  };
}

function buildLongestChains(
  built: UnfinishedDagResult,
  maxChains: number
): TopologyChain[] {
  const {
    derived,
    unfinishedLeaves,
    inducedPreds,
    inducedSuccs,
    topoLevelMap,
    criticalDepthMap,
    transitiveUnblockMap
  } = built;
  const unfinishedIds = unfinishedLeaves.map((n) => n.id);
  if (unfinishedIds.length === 0) return [];

  const byPriority = (a: string, b: string): number => {
    const da = criticalDepthMap.get(a) ?? 0;
    const db = criticalDepthMap.get(b) ?? 0;
    if (db !== da) return db - da;
    const ua = transitiveUnblockMap.get(a)?.count ?? 0;
    const ub = transitiveUnblockMap.get(b)?.count ?? 0;
    if (ub !== ua) return ub - ua;
    return (derived.nodeIndex.get(a) ?? 0) - (derived.nodeIndex.get(b) ?? 0);
  };

  const traceLongestPath = (startId: string): string[] => {
    const path: string[] = [startId];
    const seen = new Set<string>([startId]);
    let cur = startId;
    while (true) {
      const curDepth = criticalDepthMap.get(cur) ?? 0;
      if (curDepth <= 0) break;
      const succs = [...(inducedSuccs.get(cur) ?? [])].filter((s) => !seen.has(s));
      if (succs.length === 0) break;
      succs.sort(byPriority);
      const next = succs[0]!;
      path.push(next);
      seen.add(next);
      cur = next;
    }
    return path;
  };

  const candidatePaths: string[][] = [];
  const l0Starts = unfinishedIds
    .filter((id) => (topoLevelMap.get(id) ?? 0) === 0)
    .sort(byPriority);

  for (const start of l0Starts) {
    candidatePaths.push(traceLongestPath(start));
  }

  // Also inspect L1 fan-out entries prefixed with their primary L0 gate so
  // single-root graphs can surface multiple distinct downstream branches.
  const l1Starts = unfinishedIds
    .filter((id) => (topoLevelMap.get(id) ?? 0) === 1)
    .sort(byPriority);
  for (const start of l1Starts) {
    const tail = traceLongestPath(start);
    const l0Preds = [...(inducedPreds.get(start) ?? [])]
      .filter((p) => (topoLevelMap.get(p) ?? 0) === 0)
      .sort(byPriority);
    candidatePaths.push(l0Preds.length > 0 ? [l0Preds[0]!, ...tail] : tail);
  }

  candidatePaths.sort((a, b) => {
    if (b.length !== a.length) return b.length - a.length;
    const minLen = Math.min(a.length, b.length);
    for (let i = 0; i < minLen; i++) {
      if (a[i] !== b[i]) {
        return byPriority(a[i]!, b[i]!);
      }
    }
    return 0;
  });

  const selected: string[][] = [];
  const selectedSets: Set<string>[] = [];

  for (const candidate of candidatePaths) {
    if (selected.length >= maxChains) break;
    const minLength = selected.length === 0 ? 1 : 2;
    if (candidate.length < minLength) continue;

    let tooSimilar = false;
    for (const existing of selectedSets) {
      let overlap = 0;
      for (const id of candidate) {
        if (existing.has(id)) overlap += 1;
      }
      if (overlap / candidate.length >= 0.7) {
        tooSimilar = true;
        break;
      }
    }
    if (tooSimilar) continue;

    selected.push(candidate);
    selectedSets.push(new Set(candidate));
  }

  return selected.map((ids, idx) => ({
    rank: idx + 1,
    length: ids.length,
    nodes: ids.map((id) => {
      const node = derived.nodeMap.get(id)!;
      return {
        id: node.id,
        title: node.title,
        type: node.type,
        status: getEffectiveStatus(derived, node.id)
      };
    })
  }));
}

function buildSwimlaneCrossEdges(
  built: UnfinishedDagResult,
  taskLanes: TaskLanesResult
): TopologySwimlaneCrossEdge[] {
  const { derived, unfinishedSet, inducedPreds, inducedSuccs, rawEdgeProjections } = built;
  const crossEdgeMap = new Map<string, TopologySwimlaneCrossEdge>();
  const coveredLanePairs = new Set<string>();

  const addCrossEdge = (source: string, target: string, kind: EdgeKind): void => {
    const sourceLaneIndex = taskLanes.leafToLaneIndex.get(source);
    const targetLaneIndex = taskLanes.leafToLaneIndex.get(target);
    if (
      sourceLaneIndex === undefined ||
      targetLaneIndex === undefined ||
      sourceLaneIndex === targetLaneIndex
    ) {
      return;
    }
    const key = `${edgeKey(source, target)}::${kind}`;
    coveredLanePairs.add(`${sourceLaneIndex}->${targetLaneIndex}`);
    if (crossEdgeMap.has(key)) return;
    const srcNode = derived.nodeMap.get(source);
    const tgtNode = derived.nodeMap.get(target);
    if (!srcNode || !tgtNode) return;
    crossEdgeMap.set(key, {
      source,
      sourceTitle: srcNode.title,
      sourceLaneIndex,
      target,
      targetTitle: tgtNode.title,
      targetLaneIndex,
      kind
    });
  };

  for (const edge of taskLanes.leafEdges) {
    if (edge.isIntraLane || edge.kind === "revises") continue;
    if (!unfinishedSet.has(edge.source) || !unfinishedSet.has(edge.target)) continue;
    addCrossEdge(edge.source, edge.target, edge.kind);
  }

  // Fallback for coarse container edges whose done boundary leaf masked an active
  // cross-lane dependency in taskLanes.leafEdges (keeping parity with blockedByLaneIndices).
  const getUnfinishedBoundaryLeaves = (
    leaves: string[],
    boundary: "entry" | "exit"
  ): string[] => {
    if (leaves.length <= 1) return leaves;
    const set = new Set(leaves);
    const boundaryLeaves = leaves.filter((id) => {
      const neighbors = boundary === "entry" ? inducedPreds.get(id) : inducedSuccs.get(id);
      for (const n of neighbors ?? []) {
        if (set.has(n)) return false;
      }
      return true;
    });
    return boundaryLeaves.length > 0
      ? boundaryLeaves
      : [boundary === "entry" ? leaves[0]! : leaves[leaves.length - 1]!];
  };

  for (const proj of rawEdgeProjections) {
    if (!proj.isCoarseContainerEdge) continue;
    const srcBoundary = getUnfinishedBoundaryLeaves(proj.sourceLeaves, "exit");
    const tgtBoundary = getUnfinishedBoundaryLeaves(proj.targetLeaves, "entry");
    for (const u of srcBoundary) {
      const uLane = taskLanes.leafToLaneIndex.get(u);
      if (uLane === undefined) continue;
      for (const v of tgtBoundary) {
        const vLane = taskLanes.leafToLaneIndex.get(v);
        if (vLane === undefined || uLane === vLane) continue;
        if (!coveredLanePairs.has(`${uLane}->${vLane}`)) {
          addCrossEdge(u, v, proj.kind);
        }
      }
    }
  }

  return [...crossEdgeMap.values()].sort((a, b) => {
    if (a.sourceLaneIndex !== b.sourceLaneIndex) {
      return a.sourceLaneIndex - b.sourceLaneIndex;
    }
    if (a.targetLaneIndex !== b.targetLaneIndex) {
      return a.targetLaneIndex - b.targetLaneIndex;
    }
    const ai = derived.nodeIndex.get(a.source) ?? 0;
    const bi = derived.nodeIndex.get(b.source) ?? 0;
    if (ai !== bi) return ai - bi;
    return (derived.nodeIndex.get(a.target) ?? 0) - (derived.nodeIndex.get(b.target) ?? 0);
  });
}

function collectNodeAttachments(
  graph: Graph,
  built: UnfinishedDagResult
): TopologyAttachmentItem[] {
  const { derived, scopedNodeIds, unfinishedLeaves, scope } = built;
  const candidateIds = new Set<string>();

  for (const leaf of unfinishedLeaves) {
    candidateIds.add(leaf.id);
    for (const ancId of derived.ancestorsMap.get(leaf.id) ?? []) {
      if (!scopedNodeIds.has(ancId)) continue;
      if (isNonTerminalStatus(getEffectiveStatus(derived, ancId))) {
        candidateIds.add(ancId);
      }
    }
  }

  if (scope && isNonTerminalStatus(getEffectiveStatus(derived, scope.nodeId))) {
    candidateIds.add(scope.nodeId);
  }

  const seen = new Set<string>();
  const items: TopologyAttachmentItem[] = [];

  for (const node of graph.nodes) {
    if (!candidateIds.has(node.id)) continue;
    if (!node.attachments || node.attachments.length === 0) continue;

    for (const att of node.attachments) {
      const rawPath = att.path?.trim();
      if (!rawPath) continue;
      const normalized = normalizeAttachmentPath(rawPath);
      const dedupeKey = `${node.id}::${normalized.toLowerCase()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      items.push({
        nodeId: node.id,
        nodeTitle: node.title,
        path: normalized,
        ...(att.title ? { title: att.title } : {}),
        ...(att.note ? { note: att.note } : {})
      });
    }
  }

  return items;
}

function buildUnfinishedEdges(
  graph: Graph,
  built: UnfinishedDagResult
): TopologyEdgeItem[] {
  const { derived, scopedNodeIds, unfinishedSet } = built;

  const hasUnfinishedInScope = (nodeId: string): boolean => {
    if (!derived.isContainer.has(nodeId)) {
      return unfinishedSet.has(nodeId);
    }
    for (const desc of derived.descendantsMap.get(nodeId) ?? []) {
      if (unfinishedSet.has(desc)) return true;
    }
    return false;
  };

  const items: TopologyEdgeItem[] = [];
  for (const edge of graph.edges) {
    if (!scopedNodeIds.has(edge.source) || !scopedNodeIds.has(edge.target)) continue;
    const srcNode = derived.nodeMap.get(edge.source);
    const tgtNode = derived.nodeMap.get(edge.target);
    if (!srcNode || !tgtNode) continue;

    const srcEff = getEffectiveStatus(derived, edge.source);
    if (srcEff === "parked" || srcEff === "discarded") continue;
    if (!hasUnfinishedInScope(edge.source) || !hasUnfinishedInScope(edge.target)) continue;

    items.push({
      source: srcNode.id,
      sourceTitle: srcNode.title,
      target: tgtNode.id,
      targetTitle: tgtNode.title,
      kind: (edge.kind ?? "flow") as EdgeKind,
      isCoarseContainerEdge:
        derived.isContainer.has(edge.source) || derived.isContainer.has(edge.target)
    });
  }

  return items;
}

function parallelRoleLabel(role: TaskLaneParallelRole): string {
  switch (role) {
    case "independent":
      return "真独立并行";
    case "head_start":
      return "可先起跑·中途汇合";
    case "waiting":
      return "待上游/阻塞";
    case "join":
      return "汇合收口";
    case "done":
      return "已完结";
  }
}

interface RenderTopologyOptions {
  omitAttachmentNotes: boolean;
  keepOnlyPrimaryChain: boolean;
  omitDoneSwimlanes: boolean;
}

function renderTopologyMarkdown(
  data: CompiledGraphTopologyData,
  opts: RenderTopologyOptions,
  truncatedSections: string[]
): string {
  const lines: string[] = [];
  const s = data.summary;
  const scopeLabel = data.scope ? `子树 ${data.scope.nodeId} ${data.scope.title}` : "全图";

  lines.push(`# 图谱拓扑快照：${data.graphTitle}（${data.graphId}）`);
  lines.push("");
  lines.push(
    `- 范围：${scopeLabel} ｜ 叶子总计 ${s.totalLeaves}（完成 ${s.done} / 进行中 ${s.active} / 阻塞 ${s.blocked} / 待办 ${s.todo} / 搁置 ${s.parked} / 否决 ${s.discarded}）`
  );
  lines.push(
    `- 拓扑事实：未完成 ${s.unfinishedCount} ｜ 当前可开工 ${s.launchableNowCount} ｜ 最长未完成链 ${s.maxChainLength} 项 ｜ 单波次峰值宽度 ${s.peakWaveWidth}`
  );
  lines.push(
    `- 泳道五态（共 ${s.laneCounts.total} 条）：真独立并行 ${s.laneCounts.independent} / 可先起跑·中途汇合 ${s.laneCounts.headStart} / 待上游·阻塞 ${s.laneCounts.waiting} / 汇合收口 ${s.laneCounts.join} / 已完结 ${s.laneCounts.done}`
  );
  lines.push("");

  // ① 波次分布
  lines.push(`## ① 执行波次（${data.waves.length} 层）`);
  if (data.waves.length === 0) {
    lines.push("- 当前范围内无未完成任务（全部已完成或已搁置/否决）。");
  } else {
    for (const wave of data.waves) {
      const waveLabel = wave.level === 0 ? "L0（零未完成前置）" : `L${wave.level}`;
      lines.push(`### ${waveLabel}（${wave.nodes.length}）`);
      for (const item of wave.nodes) {
        const lanePart =
          item.laneIndex !== undefined
            ? ` · 泳道 #${item.laneIndex}${item.laneTitle ? ` ${item.laneTitle}` : ""}`
            : "";
        lines.push(
          `- **${item.id}** ${item.title} \`[${item.type} / ${item.status} / ${item.readiness}]\`${lanePart}`
        );
      }
    }
  }
  lines.push("");

  // ② 泳道五态与跨泳道依赖
  const visibleLanes = opts.omitDoneSwimlanes
    ? data.swimlanes.filter((lane) => lane.parallelRole !== "done")
    : data.swimlanes;
  lines.push(
    `## ② 泳道五态与跨泳道依赖（${visibleLanes.length}${
      visibleLanes.length < data.swimlanes.length ? `/${data.swimlanes.length}` : ""
    }）`
  );
  if (visibleLanes.length === 0) {
    lines.push("- （无）");
  } else {
    for (const lane of visibleLanes) {
      const containerPart = lane.containerId ? `（容器 \`${lane.containerId}\`）` : "";
      const blockedPart =
        lane.blockedByLaneIndices.length > 0
          ? ` ｜ 依赖泳道 ${lane.blockedByLaneIndices.map((i) => `#${i}`).join("、")}`
          : "";
      const unblocksPart =
        lane.unblocksLaneIndices.length > 0
          ? ` ｜ 解锁泳道 ${lane.unblocksLaneIndices.map((i) => `#${i}`).join("、")}`
          : "";
      const unfinishedPart =
        lane.unfinishedNodeIds.length > 0
          ? ` ｜ 未完成：${lane.unfinishedNodeIds.join("、")}`
          : "";
      lines.push(
        `- **#${lane.laneIndex} ${lane.title}** \`[${lane.parallelRole} · ${parallelRoleLabel(
          lane.parallelRole
        )}]\`${containerPart} ｜ 完成 ${lane.counts.done}/${lane.counts.total}${blockedPart}${unblocksPart}${unfinishedPart}`
      );
    }
  }

  lines.push(`### 跨泳道未完成依赖边（${data.swimlaneCrossEdges.length}）`);
  if (data.swimlaneCrossEdges.length === 0) {
    lines.push("- （无）");
  } else {
    for (const edge of data.swimlaneCrossEdges) {
      lines.push(
        `- \`${edge.source}\`（${edge.sourceTitle}，#${edge.sourceLaneIndex}） -> \`${edge.target}\`（${edge.targetTitle}，#${edge.targetLaneIndex}） \`(${edge.kind})\``
      );
    }
  }
  lines.push("");

  // ③ 最长未完成链
  const visibleChains = opts.keepOnlyPrimaryChain
    ? data.longestChains.slice(0, 1)
    : data.longestChains;
  lines.push(
    `## ③ 最长未完成链（${visibleChains.length}${
      visibleChains.length < data.longestChains.length ? `/${data.longestChains.length}` : ""
    }）`
  );
  if (visibleChains.length === 0) {
    lines.push("- （无）");
  } else {
    for (const chain of visibleChains) {
      const chainText = chain.nodes.map((n) => `\`${n.id}\`（${n.title}）`).join(" -> ");
      lines.push(`- **#${chain.rank}（长 ${chain.length}）**：${chainText}`);
    }
  }
  lines.push("");

  // ④ 未完成原始边表
  lines.push(`## ④ 未完成原始边表（${data.unfinishedEdges.length}）`);
  if (data.unfinishedEdges.length === 0) {
    lines.push("- （无）");
  } else {
    for (const edge of data.unfinishedEdges) {
      const coarseTag = edge.isCoarseContainerEdge ? ", 容器边" : "";
      lines.push(
        `- \`${edge.source}\`（${edge.sourceTitle}） -> \`${edge.target}\`（${edge.targetTitle}） \`(${edge.kind}${coarseTag})\``
      );
    }
  }
  if (data.externalBlockers.length > 0) {
    lines.push(`### 子树外部未完成前置（${data.externalBlockers.length}）`);
    for (const blocker of data.externalBlockers) {
      lines.push(
        `- **${blocker.id}** ${blocker.title} \`[${blocker.type} / ${blocker.effectiveStatus}]\``
      );
    }
  }
  lines.push("");

  // ⑤ 未完成节点关联文件
  lines.push(`## ⑤ 未完成节点关联文件（${data.nodeAttachments.length}）`);
  if (data.nodeAttachments.length === 0) {
    lines.push("- （无）");
  } else {
    for (const att of data.nodeAttachments) {
      const titlePart = att.title ? ` — ${att.title}` : "";
      const notePart = !opts.omitAttachmentNotes && att.note ? `（${att.note}）` : "";
      lines.push(`- \`${att.nodeId}\`（${att.nodeTitle}）：\`${att.path}\`${titlePart}${notePart}`);
    }
  }

  if (truncatedSections.length > 0) {
    lines.push("");
    lines.push(
      `> 注：受 maxTokens 预算限制，以下内容已裁剪：${truncatedSections.join("、")}。`
    );
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

interface InternalTopologySnapshot {
  built: UnfinishedDagResult;
  taskLanes: TaskLanesResult;
  data: CompiledGraphTopologyData;
}

function buildTopologySnapshot(
  graph: Graph,
  options?: { scopeNodeId?: string; maxChains?: number }
): InternalTopologySnapshot {
  const maxChains = clampMaxChains(options?.maxChains);
  const built = buildUnfinishedDag(graph, { scopeNodeId: options?.scopeNodeId });
  if ("error" in built) {
    throw new GraphTopologyError(
      "NODE_NOT_FOUND",
      `目标节点不存在：${built.nodeId}`,
      "请传入当前图谱中存在的节点 ID，或省略 nodeId 以获取全图拓扑快照"
    );
  }

  const taskLanes = computeScopedTaskLanes(graph, built, options?.scopeNodeId);
  const laneByIndex = new Map<number, TaskLaneItem>(
    taskLanes.lanes.map((lane) => [lane.laneIndex, lane])
  );

  const { derived, scope, counts, unfinishedLeaves, unfinishedSet, readinessMap, topoLevelMap } =
    built;

  const waveBuckets = new Map<number, TopologyWaveItem[]>();
  let maxLevel = -1;
  for (const leaf of unfinishedLeaves) {
    const level = topoLevelMap.get(leaf.id) ?? 0;
    if (level > maxLevel) maxLevel = level;
    const laneIndex = taskLanes.leafToLaneIndex.get(leaf.id);
    const laneTitle = laneIndex !== undefined ? laneByIndex.get(laneIndex)?.title : undefined;
    const item: TopologyWaveItem = {
      id: leaf.id,
      title: leaf.title,
      type: leaf.type,
      status: getEffectiveStatus(derived, leaf.id),
      readiness: readinessMap.get(leaf.id) ?? "waiting",
      ...(leaf.parentId ? { parentId: leaf.parentId } : {}),
      ...(laneIndex !== undefined ? { laneIndex } : {}),
      ...(laneTitle !== undefined ? { laneTitle } : {})
    };
    const list = waveBuckets.get(level);
    if (list) list.push(item);
    else waveBuckets.set(level, [item]);
  }

  const waves: TopologyWave[] = [...waveBuckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([level, items]) => ({
      level,
      nodes: items.sort((a, b) => {
        const la = a.laneIndex ?? Number.MAX_SAFE_INTEGER;
        const lb = b.laneIndex ?? Number.MAX_SAFE_INTEGER;
        if (la !== lb) return la - lb;
        return (derived.nodeIndex.get(a.id) ?? 0) - (derived.nodeIndex.get(b.id) ?? 0);
      })
    }));

  let peakWaveWidth = 0;
  for (const wave of waves) {
    if (wave.nodes.length > peakWaveWidth) peakWaveWidth = wave.nodes.length;
  }

  const maxChainLength = unfinishedLeaves.length === 0 ? 0 : maxLevel + 1;
  const launchableNowCount = counts.active + counts.ready;

  const summary: TopologySummary = {
    totalLeaves: counts.totalLeaves,
    done: counts.done,
    active: counts.active,
    blocked: counts.blocked,
    todo: counts.todo,
    parked: counts.parked,
    discarded: counts.discarded,
    unfinishedCount: unfinishedLeaves.length,
    launchableNowCount,
    maxChainLength,
    peakWaveWidth,
    laneCounts: {
      total: taskLanes.summary.totalLanes,
      independent: taskLanes.summary.independentParallelLanes,
      headStart: taskLanes.summary.headStartLanes,
      waiting: taskLanes.summary.waitingLanes,
      join: taskLanes.summary.joinLanes,
      done: taskLanes.summary.doneLanes
    }
  };

  const swimlanes: TopologySwimlane[] = taskLanes.lanes.map((lane) => ({
    laneIndex: lane.laneIndex,
    title: lane.title,
    ...(lane.containerId ? { containerId: lane.containerId } : {}),
    parallelRole: lane.parallelRole,
    blockedByLaneIndices: [...lane.blockedByLaneIndices],
    unblocksLaneIndices: [...lane.unblocksLaneIndices],
    counts: { ...lane.counts },
    unfinishedNodeIds: lane.nodeIds.filter((id) => unfinishedSet.has(id))
  }));

  const swimlaneCrossEdges = buildSwimlaneCrossEdges(built, taskLanes);
  const longestChains = buildLongestChains(built, maxChains);
  const unfinishedEdges = buildUnfinishedEdges(graph, built);
  const externalBlockers = graph.nodes
    .filter((n) => built.externalBlockerIds.has(n.id))
    .map((n) => ({
      id: n.id,
      title: n.title,
      type: n.type,
      effectiveStatus: getEffectiveStatus(derived, n.id)
    }));
  const nodeAttachments = collectNodeAttachments(graph, built);

  return {
    built,
    taskLanes,
    data: {
      graphId: graph.id,
      graphTitle: graph.title,
      ...(scope ? { scope } : {}),
      summary,
      waves,
      swimlanes,
      swimlaneCrossEdges,
      longestChains,
      unfinishedEdges,
      externalBlockers,
      nodeAttachments,
      truncatedSections: []
    }
  };
}

export function compileGraphTopology(
  graph: Graph,
  options?: CompileGraphTopologyOptions
): CompiledGraphTopologyResult {
  const format = options?.format ?? "md";
  const maxTokens = options?.maxTokens;
  const snapshot = buildTopologySnapshot(graph, {
    scopeNodeId: options?.scopeNodeId,
    maxChains: options?.maxChains
  });
  const { data } = snapshot;

  const renderOpts: RenderTopologyOptions = {
    omitAttachmentNotes: false,
    keepOnlyPrimaryChain: false,
    omitDoneSwimlanes: false
  };
  const truncatedSections: string[] = [];
  let mdText = renderTopologyMarkdown(data, renderOpts, truncatedSections);

  if (maxTokens && maxTokens > 0 && estimateTokens(mdText) > maxTokens) {
    // ① Omit attachment notes
    if (data.nodeAttachments.some((att) => Boolean(att.note))) {
      renderOpts.omitAttachmentNotes = true;
      truncatedSections.push("⑤ 附件备注");
      mdText = renderTopologyMarkdown(data, renderOpts, truncatedSections);
    }

    // ② Keep only primary longest chain (Top 1)
    if (estimateTokens(mdText) > maxTokens && data.longestChains.length > 1) {
      renderOpts.keepOnlyPrimaryChain = true;
      truncatedSections.push("③ 次要最长链");
      mdText = renderTopologyMarkdown(data, renderOpts, truncatedSections);
    }

    // ③ Omit completed swimlanes
    if (
      estimateTokens(mdText) > maxTokens &&
      data.swimlanes.some((lane) => lane.parallelRole === "done")
    ) {
      renderOpts.omitDoneSwimlanes = true;
      truncatedSections.push("② 已完结泳道");
      mdText = renderTopologyMarkdown(data, renderOpts, truncatedSections);
    }

    data.truncatedSections = [...truncatedSections];
    mdText = renderTopologyMarkdown(data, renderOpts, truncatedSections);
  }

  const finalText = format === "json" ? `${JSON.stringify(data, null, 2)}\n` : mdText;
  return {
    format,
    text: finalText,
    data,
    estimatedTokens: estimateTokens(finalText)
  };
}

function collectTouchedTerminalNodes(
  beforeGraph: Graph,
  beforeDerived: DerivedGraph,
  ops: Op[]
): Array<{ id: string; title: string; previousStatus: Status }> {
  const touchedIds = new Set<string>();
  for (const op of ops) {
    if (op.op === "update_node") {
      touchedIds.add(op.id);
    } else if (op.op === "remove_node") {
      touchedIds.add(op.id);
      if (op.cascade) {
        for (const desc of beforeDerived.descendantsMap.get(op.id) ?? []) {
          touchedIds.add(desc);
        }
      }
    }
  }

  const result: Array<{ id: string; title: string; previousStatus: Status }> = [];
  for (const node of beforeGraph.nodes) {
    if (!touchedIds.has(node.id)) continue;
    const prev = getEffectiveStatus(beforeDerived, node.id);
    if (prev === "done" || prev === "discarded") {
      result.push({ id: node.id, title: node.title, previousStatus: prev });
    }
  }
  return result;
}

function sameNumberArray(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function computeLaneRoleChanges(
  beforeLanes: TaskLaneItem[],
  afterLanes: TaskLaneItem[]
): LaneRoleChangeItem[] {
  const matchedAfterIds = new Set<string>();
  const paired: Array<{ before?: TaskLaneItem; after?: TaskLaneItem }> = [];

  const afterById = new Map<string, TaskLaneItem>(afterLanes.map((l) => [l.id, l]));
  const beforeByContainerCount = new Map<string, number>();
  const afterByContainerCount = new Map<string, number>();
  for (const l of beforeLanes) {
    if (l.containerId) {
      beforeByContainerCount.set(l.containerId, (beforeByContainerCount.get(l.containerId) ?? 0) + 1);
    }
  }
  for (const l of afterLanes) {
    if (l.containerId) {
      afterByContainerCount.set(l.containerId, (afterByContainerCount.get(l.containerId) ?? 0) + 1);
    }
  }

  for (const b of beforeLanes) {
    let match = afterById.get(b.id);
    if (match && matchedAfterIds.has(match.id)) {
      match = undefined;
    }
    if (
      !match &&
      b.containerId &&
      beforeByContainerCount.get(b.containerId) === 1 &&
      afterByContainerCount.get(b.containerId) === 1
    ) {
      const byContainer = afterLanes.find(
        (a) => a.containerId === b.containerId && !matchedAfterIds.has(a.id)
      );
      if (byContainer) match = byContainer;
    }
    if (match) {
      matchedAfterIds.add(match.id);
      paired.push({ before: b, after: match });
    } else {
      paired.push({ before: b });
    }
  }

  for (const a of afterLanes) {
    if (!matchedAfterIds.has(a.id)) {
      paired.push({ after: a });
    }
  }

  const changes: LaneRoleChangeItem[] = [];
  for (const { before, after } of paired) {
    if (before && after) {
      const roleChanged = before.parallelRole !== after.parallelRole;
      const blockersChanged = !sameNumberArray(
        before.blockedByLaneIndices,
        after.blockedByLaneIndices
      );
      if (!roleChanged && !blockersChanged) continue;
      changes.push({
        title: after.title,
        ...(after.containerId ? { containerId: after.containerId } : {}),
        beforeRole: before.parallelRole,
        afterRole: after.parallelRole,
        beforeBlockedBy: [...before.blockedByLaneIndices],
        afterBlockedBy: [...after.blockedByLaneIndices]
      });
    } else if (before) {
      changes.push({
        title: before.title,
        ...(before.containerId ? { containerId: before.containerId } : {}),
        beforeRole: before.parallelRole,
        beforeBlockedBy: [...before.blockedByLaneIndices]
      });
    } else if (after) {
      changes.push({
        title: after.title,
        ...(after.containerId ? { containerId: after.containerId } : {}),
        afterRole: after.parallelRole,
        afterBlockedBy: [...after.blockedByLaneIndices]
      });
    }
  }

  return changes;
}

function isLaunchable(readiness?: TaskReadiness): boolean {
  return readiness === "active" || readiness === "ready";
}

export function simulateGraphDiff(
  graph: Graph,
  ops: Op[],
  options?: SimulateGraphDiffOptions
): SimulatedGraphDiffResult {
  const scopeNodeId = options?.scopeNodeId;
  const maxChains = clampMaxChains(options?.maxChains);

  // Validate scopeNodeId on base graph upfront (throws GraphTopologyError if missing)
  const beforeSnap = buildTopologySnapshot(graph, { scopeNodeId, maxChains });

  let applied: ReturnType<typeof applyOps>;
  try {
    applied = applyOps(graph, ops);
  } catch (err) {
    if (err instanceof ApplyError) {
      return {
        ok: false,
        validDag: false,
        errors: err.diagnostics,
        warnings: []
      };
    }
    return {
      ok: false,
      validDag: false,
      errors: [
        {
          level: "error",
          path: "ops",
          code: "SIMULATION_ERROR",
          message: err instanceof Error ? err.message : String(err)
        }
      ],
      warnings: []
    };
  }

  const afterGraph = applied.graph;
  const afterDerived = deriveGraph(afterGraph);
  const scopeRemoved = Boolean(scopeNodeId && !afterDerived.nodeMap.has(scopeNodeId));

  const afterSnap: InternalTopologySnapshot | null = scopeRemoved
    ? null
    : buildTopologySnapshot(afterGraph, { scopeNodeId, maxChains });

  const beforeBuilt = beforeSnap.built;
  const afterBuilt = afterSnap?.built;

  const emptyLaneCounts: TopologySummary["laneCounts"] = {
    total: 0,
    independent: 0,
    headStart: 0,
    waiting: 0,
    join: 0,
    done: 0
  };

  // Dangling node detection (comparing induced unfinished DAG before vs after)
  const danglingNodes: DanglingNodeItem[] = [];
  if (afterBuilt) {
    for (const leaf of afterBuilt.unfinishedLeaves) {
      if (leaf.type === "milestone" || leaf.type === "goal") continue;
      const inBefore = beforeBuilt.unfinishedSet.has(leaf.id);
      const beforePredCount = beforeBuilt.inducedPreds.get(leaf.id)?.size ?? 0;
      const beforeSuccCount = beforeBuilt.inducedSuccs.get(leaf.id)?.size ?? 0;
      const afterPredCount = afterBuilt.inducedPreds.get(leaf.id)?.size ?? 0;
      const afterSuccCount = afterBuilt.inducedSuccs.get(leaf.id)?.size ?? 0;

      if (inBefore && beforeSuccCount > 0 && afterSuccCount === 0) {
        danglingNodes.push({
          id: leaf.id,
          title: leaf.title,
          type: leaf.type,
          reason: "lost_all_downstream"
        });
      } else if (afterPredCount === 0 && afterSuccCount === 0) {
        const wasIsolatedBefore = inBefore && beforePredCount === 0 && beforeSuccCount === 0;
        if (!wasIsolatedBefore) {
          danglingNodes.push({
            id: leaf.id,
            title: leaf.title,
            type: leaf.type,
            reason: "isolated"
          });
        }
      }
    }
  }

  // Waves before/after comparison
  const newlyLaunchable: Array<{ id: string; title: string }> = [];
  const noLongerLaunchable: Array<{ id: string; title: string }> = [];
  const shiftedNodes: WaveShiftItem[] = [];
  const addedUnfinished: Array<{ id: string; title: string; afterLevel: number }> = [];
  const removedOrTerminalUnfinished: Array<{ id: string; title: string; beforeLevel: number }> = [];

  if (afterBuilt) {
    for (const leaf of afterBuilt.unfinishedLeaves) {
      const afterLevel = afterBuilt.topoLevelMap.get(leaf.id) ?? 0;
      const afterLaunchable = isLaunchable(afterBuilt.readinessMap.get(leaf.id));

      if (!beforeBuilt.unfinishedSet.has(leaf.id)) {
        addedUnfinished.push({ id: leaf.id, title: leaf.title, afterLevel });
        if (afterLaunchable) {
          newlyLaunchable.push({ id: leaf.id, title: leaf.title });
        }
      } else {
        const beforeLevel = beforeBuilt.topoLevelMap.get(leaf.id) ?? 0;
        if (beforeLevel !== afterLevel) {
          shiftedNodes.push({
            id: leaf.id,
            title: leaf.title,
            beforeLevel,
            afterLevel,
            delta: afterLevel - beforeLevel
          });
        }
        const beforeLaunchable = isLaunchable(beforeBuilt.readinessMap.get(leaf.id));
        if (!beforeLaunchable && afterLaunchable) {
          newlyLaunchable.push({ id: leaf.id, title: leaf.title });
        } else if (beforeLaunchable && !afterLaunchable) {
          noLongerLaunchable.push({ id: leaf.id, title: leaf.title });
        }
      }
    }
  }

  for (const leaf of beforeBuilt.unfinishedLeaves) {
    if (!afterBuilt || !afterBuilt.unfinishedSet.has(leaf.id)) {
      const beforeLevel = beforeBuilt.topoLevelMap.get(leaf.id) ?? 0;
      removedOrTerminalUnfinished.push({ id: leaf.id, title: leaf.title, beforeLevel });
      if (isLaunchable(beforeBuilt.readinessMap.get(leaf.id))) {
        noLongerLaunchable.push({ id: leaf.id, title: leaf.title });
      }
    }
  }

  const beforeSummary = beforeSnap.data.summary;
  const afterSummary = afterSnap?.data.summary;

  const beforePrimary = beforeSnap.data.longestChains[0];
  const afterPrimary = afterSnap?.data.longestChains[0];
  const beforeLength = beforeSummary.maxChainLength;
  const afterLength = afterSummary?.maxChainLength ?? 0;

  return {
    ok: true,
    validDag: true,
    warnings: applied.warnings,
    opsSummary: summarizeOps(ops),
    touchedTerminalNodes: collectTouchedTerminalNodes(graph, beforeBuilt.derived, ops),
    danglingNodes,
    wavesBeforeAfter: {
      beforeWaveCount: beforeSnap.data.waves.length,
      afterWaveCount: afterSnap?.data.waves.length ?? 0,
      beforeLaunchableNow: beforeSummary.launchableNowCount,
      afterLaunchableNow: afterSummary?.launchableNowCount ?? 0,
      newlyLaunchable,
      noLongerLaunchable,
      shiftedNodes,
      addedUnfinished,
      removedOrTerminalUnfinished
    },
    lanesBeforeAfter: {
      before: beforeSummary.laneCounts,
      after: afterSummary?.laneCounts ?? emptyLaneCounts,
      roleChanges: computeLaneRoleChanges(
        beforeSnap.taskLanes.lanes,
        afterSnap?.taskLanes.lanes ?? []
      )
    },
    longestChainBeforeAfter: {
      beforeLength,
      afterLength,
      delta: afterLength - beforeLength,
      ...(beforePrimary ? { beforePrimary } : {}),
      ...(afterPrimary ? { afterPrimary } : {})
    }
  };
}
