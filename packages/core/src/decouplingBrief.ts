import { estimateTokens, type ContextNodeSummary } from "./context.js";
import { edgeKey, type DerivedGraph } from "./derive.js";
import type {
  PlanDocMeta,
  PlanningEdgeItem,
  PlanningTaskItem
} from "./planBrief.js";
import type { EdgeKind, Graph, LinkedGraph, Metric, Node, Status } from "./schema.js";
import {
  buildUnfinishedDag,
  computeTopoLevels,
  type RawEdgeProjection
} from "./unfinishedDag.js";

const MAX_COUNTERFACTUAL_CANDIDATES = 160;
const DEFAULT_TOP_EDGES = 8;
const MAX_TOP_EDGES = 30;
const MAX_SPINES = 3;
const MAX_CHOKEPOINTS = 6;

export class DecouplingBriefError extends Error {
  readonly code: "NODE_NOT_FOUND";
  readonly hint: string;

  constructor(code: "NODE_NOT_FOUND", message: string, hint: string) {
    super(message);
    this.name = "DecouplingBriefError";
    this.code = code;
    this.hint = hint;
  }
}

export type CongestionLevel = "low" | "medium" | "high";
export type DecouplingRiskHint = "decision_gate" | "milestone_gate" | "implementation_link";

export interface CompileDecouplingBriefOptions {
  scopeNodeId?: string;
  format?: "md" | "json";
  maxTokens?: number;
  topEdges?: number;
  includeGuide?: boolean;
  planDoc?: PlanDocMeta;
}

export interface DecouplingSummary {
  totalLeaves: number;
  done: number;
  active: number;
  blocked: number;
  todo: number;
  parked: number;
  discarded: number;
  unfinishedCount: number;
  readyCount: number;
  followingActiveCount: number;
  currentLaunchableWidth: number;
  maxCriticalPathLength: number;
  maxCriticalPathDepth: number;
  serialRatio: number;
  avgParallelWidth: number;
  peakLayerWidth: number;
  coarseContainerEdgeCount: number;
  congestionLevel: CongestionLevel;
}

export interface CriticalSpineItem {
  rank: number;
  length: number;
  nodeIds: string[];
}

export interface BottleneckEdgeCandidate {
  source: string;
  sourceTitle: string;
  sourceType: Node["type"];
  sourceIsContainer: boolean;
  target: string;
  targetTitle: string;
  targetType: Node["type"];
  targetIsContainer: boolean;
  kind: EdgeKind;
  isCoarseContainerEdge: boolean;
  onCriticalSpine: boolean;
  expandedLeafEdgeCount: number;
  criticalPathReduction: number;
  targetLevelDrop: number;
  newlyReadyNodeIds: string[];
  shiftedDownstreamCount: number;
  sourceRiskHint: DecouplingRiskHint;
}

export interface CoarseContainerEdgeItem {
  source: string;
  sourceTitle: string;
  sourceIsContainer: boolean;
  sourceUnfinishedCount: number;
  sourceTailLeafIds: string[];
  target: string;
  targetTitle: string;
  targetIsContainer: boolean;
  targetUnfinishedCount: number;
  targetEntryLeafIds: string[];
  kind: EdgeKind;
  expandedLeafEdgeCount: number;
  criticalPathReduction: number;
  shiftedDownstreamCount: number;
  sourceRiskHint: DecouplingRiskHint;
}

export interface ChokepointNodeItem {
  id: string;
  title: string;
  type: Node["type"];
  effectiveStatus: Status;
  topoLevel: number;
  strictlyGatedCount: number;
  transitiveUnblockCount: number;
  criticalPathDepth: number;
  riskHint: DecouplingRiskHint;
}

export interface ParallelLaneItem {
  laneIndex: number;
  nodeIds: string[];
  entryNodeIds: string[];
  exitNodeIds: string[];
  maxLength: number;
  sharedGateIds?: string[];
}

export interface CompiledDecouplingBriefData {
  graphId: string;
  graphTitle: string;
  planDoc?: PlanDocMeta;
  scope?: { nodeId: string; title: string };
  summary: DecouplingSummary;
  goals: ContextNodeSummary[];
  completedDecisions: ContextNodeSummary[];
  avoidConstraints: ContextNodeSummary[];
  parkedRoutes: ContextNodeSummary[];
  externalBlockers: ContextNodeSummary[];
  criticalSpines: CriticalSpineItem[];
  bottleneckEdges: BottleneckEdgeCandidate[];
  coarseContainerEdges: CoarseContainerEdgeItem[];
  chokepointNodes: ChokepointNodeItem[];
  parallelLanes: ParallelLaneItem[];
  postGateLanes?: {
    sharedGateIds: string[];
    lanes: ParallelLaneItem[];
  };
  unfinishedTasks: PlanningTaskItem[];
  edges: PlanningEdgeItem[];
  truncatedSections: string[];
}

export interface CompiledDecouplingBriefResult {
  format: "md" | "json";
  text: string;
  data: CompiledDecouplingBriefData;
  estimatedTokens: number;
}

export interface WorkspaceDecouplingGraphItem {
  graphId: string;
  graphTitle: string;
  unfinishedCount: number;
  currentLaunchableWidth: number;
  maxCriticalPathLength: number;
  serialRatio: number;
  coarseContainerEdgeCount: number;
  congestionLevel: CongestionLevel;
  topBottleneckEdge?: {
    source: string;
    target: string;
    criticalPathReduction: number;
    shiftedDownstreamCount: number;
    sourceRiskHint: DecouplingRiskHint;
  };
  pendingPatchCount?: number;
}

export interface CompileWorkspaceDecouplingBriefOptions {
  format?: "md" | "json";
  maxTokens?: number;
  includeGuide?: boolean;
  pendingPatchCounts?: Record<string, number>;
  skippedGraphs?: Array<{ file: string; reason: string }>;
}

export interface CompiledWorkspaceDecouplingBriefData {
  graphCount: number;
  graphs: WorkspaceDecouplingGraphItem[];
  skippedGraphs: Array<{ file: string; reason: string }>;
}

export interface CompiledWorkspaceDecouplingBriefResult {
  format: "md" | "json";
  text: string;
  data: CompiledWorkspaceDecouplingBriefData;
  estimatedTokens: number;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function summarizeNode(node: Node, derived: DerivedGraph): ContextNodeSummary {
  const status = derived.resolvedStatus.get(node.id) ?? node.status ?? "todo";
  const effectiveStatus = derived.effectiveStatus.get(node.id) ?? status;
  const inheritedStatusFrom = derived.inheritedStatusFrom.get(node.id);
  return {
    id: node.id,
    type: node.type,
    title: node.title,
    status,
    effectiveStatus,
    ...(node.linkedGraph ? { linkedGraph: node.linkedGraph } : {}),
    ...(inheritedStatusFrom ? { inheritedStatusFrom } : {}),
    ...(node.statusNote ? { statusNote: node.statusNote } : {}),
    ...(node.description ? { description: node.description } : {}),
    ...(node.conclusion ? { conclusion: node.conclusion } : {}),
    ...(node.metrics && node.metrics.length > 0 ? { metrics: node.metrics } : {})
  };
}

function resolveRiskHint(
  nodeId: string,
  derived: DerivedGraph,
  unfinishedSet: Set<string>
): DecouplingRiskHint {
  const node = derived.nodeMap.get(nodeId);
  if (!node) return "implementation_link";
  if (node.type === "decision" || node.type === "goal") {
    return "decision_gate";
  }

  let hasMilestone = node.type === "milestone";
  if (derived.isContainer.has(nodeId)) {
    for (const descId of derived.descendantsMap.get(nodeId) ?? []) {
      if (!unfinishedSet.has(descId)) continue;
      const desc = derived.nodeMap.get(descId);
      if (!desc) continue;
      if (desc.type === "decision" || desc.type === "goal") {
        return "decision_gate";
      }
      if (desc.type === "milestone") {
        hasMilestone = true;
      }
    }
  }

  return hasMilestone ? "milestone_gate" : "implementation_link";
}

function formatRiskHintLabel(hint: DecouplingRiskHint): string {
  switch (hint) {
    case "decision_gate":
      return "decision_gate（上游含决策/目标，严查是否属生死门禁）";
    case "milestone_gate":
      return "milestone_gate（上游为阶段里程碑，核查是否属整体门禁或可局部验收）";
    case "implementation_link":
      return "implementation_link（实现/执行节点，高概率可契约/替身解耦）";
  }
}

function formatCongestionLabel(level: CongestionLevel): string {
  switch (level) {
    case "high":
      return "高";
    case "medium":
      return "中";
    case "low":
      return "低";
  }
}

function congestionRank(level: CongestionLevel): number {
  switch (level) {
    case "high":
      return 3;
    case "medium":
      return 2;
    case "low":
      return 1;
  }
}

function formatMetricsInline(metrics?: Metric[]): string {
  if (!metrics || metrics.length === 0) return "";
  return ` [${metrics.map((m) => `${m.label}: ${m.value}`).join(" | ")}]`;
}

function linkedGraphTag(node: { linkedGraph?: LinkedGraph }): string {
  const link = node.linkedGraph;
  return link ? ` [子图谱: ${link.graphId}${link.nodeId ? `#${link.nodeId}` : ""}]` : "";
}

function formatTopoTag(item: PlanningTaskItem): string {
  const parts = [`L${item.topoLevel}`, `解锁 ${item.transitiveUnblockCount}`, `关键链 ${item.criticalPathDepth}`];
  if (item.unblockedKeyNodes.length > 0) {
    parts.push(`触达关键点 ${item.unblockedKeyNodes.join("/")}`);
  }
  return `\`[${parts.join(" | ")}]\``;
}

export function renderDecouplingGuide(): string {
  return [
    "## ⑦ 任务与架构解耦自审与两阶段提案规约",
    "- **铁律 1 · 边级两问测试（区分“排期止损点”与“不可拆生死门禁”）**：",
    "  - 判定对象是**每条依赖边 `A -> B`**而非单个节点（同一上游 `A` 对下游 `B` 可能可解耦，对生产汇合门禁 `C` 则不可解耦）。对每条瓶颈边执行两问测试：",
    "    1. **沉没成本测试**：若上游 `A` 否决、失败或换方案，下游 `B` 提前完成的产出是否会整体作废？",
    "    2. **接口替换测试**：下游 `B` 真正需要的是 `A` 的最终实体，还是只需接口契约/配置注入位/本地替身，并能将真实校验安全延后至汇合门禁？",
    "  - **严禁解耦（必须保留串行）**：高沉没成本且无法接口隔离的方向性/生死级门禁（范围与预算口径冻结、路线选型拍板、决定项目有无的底层可行性验证）；标有 `decision_gate` 的边须从严审查。",
    "  - **优先解耦（高价值并行）**：即使上游自身属外部高风险/待验证卡点（排期需早止损），只要方向已锁定且**下游可通过接口契约/本地替身隔离复用**（翻车可换替代实现而不作废下游工程），依然优先解耦。既有排期剧本（如有）仅作只读参考，不得把排期的“外部止损点”直接等同于不可解耦。",
    "- **铁律 2 · 解耦三要素完备（严禁只删边不善后）**：每条解耦建议必须写清：① **解除的软依赖**（哪条边、为何可拆）；② **接口/替身契约**（下游提前开工依赖什么抽象接口、配置注入位、Mock 或小样本前提）；③ **汇合门禁（Join Gate）与安全护栏**（并行线在哪汇合联调，以及汇合/切换失败时的安全兜底约束）。",
    "- **铁律 3 · 多人 / 多 Agent 隔离边界与成本自审**：写明拆出的每条独立支流的交付边界与上下文隔离范围；评估是否存在共享核心文件/不稳定 Schema 的写冲突风险。若契约维护与汇合返工成本高于并行收益，应主动否决该解耦想法。",
    "- **铁律 4 · 允许零提案，强制列出保留卡点**：严禁为凑数强行拆边。回复中必须单列「经审查决定保留串行的关键卡点」及理由；若当前图谱并行结构已合理，直接结论“暂无高收益解耦机会”。",
    "- **铁律 5 · 严格两阶段人机协作（禁止抢跑提 Patch）**：",
    "  - **阶段 1（仅输出提案供审阅）**：输出结构化《任务与架构解耦提案》（含编号提案明细、局部 Mermaid 拓扑前后对照图、收益与返工风险、保留卡点清单），**等待用户审阅并明确同意后再进入阶段 2，严禁在本轮直接调用 `propose_graph_patch`**。",
    "  - **局部 Mermaid 拓扑前后对照规范（每条改边提案必带）**：",
    "    - 每条涉及加/删/改边的提案，必须紧邻附带 **两张独立的 Mermaid `flowchart LR` 代码块**——先画 **「改前」**、紧接着画 **「改后」**。只画受影响的局部子图（变动边 + 上下游 1 跳邻接与汇合门禁，通常 4–10 个节点，不要把整张全图塞进一张图）；若多条提案共同重塑主干，可在顶部额外补一组精简的全局关键链前后对比。",
    "    - **线型语义**：`-->` 表示保留的硬依赖；`-. \"待解除 / 倒挂说明\" .->` 在改前图标注拟拆解或问题边；`==>|\"新增 / 翻转 / 汇合门禁\"|` 在改后图标注新增或改向边。",
    "    - **语法与可读性护栏**：节点一律写作 `节点ID[\"节点ID 简短标题\"]`（双引号包裹防括号/冒号/斜杠/`&` 渲染报错，禁用 HTML 标签）。仅当明确处于不支持 Mermaid 的纯文本终端时，再退化为简洁 ASCII 拓扑。",
    "  - **提案可读性要求（禁止只写裸编号）**：提案正文、标题、依赖边描述、Mermaid 节点标签与保留卡点清单中，**凡提及任意任务节点编号，均须附带任务标题**（正文统一写作 `节点ID（任务标题）`，例如 `T1（接口定义） -> T2（适配器开发）`），严禁只列裸编号，确保人工审阅无需对照图谱即可直观理解。",
    "  - **阶段 2（用户批准后提交 Patch）**：仅按用户批准的方案编号执行；提交前先调用 `list_pending_patches` 检查重叠，再调用 `propose_graph_patch`（同步补全节点 `description` 中的接口契约、替身前提与汇合护栏），并在回复末尾提醒用户前往工作台审阅应用，以及在应用后可重跑 `get_planning_brief` 刷新排期剧本。",
    "- **铁律 6 · 零 Schema 膨胀**：不发明自定义字段，不改动已完成（`done`）或已否决（`discarded`）历史节点，一切结构调整严格使用标准节点与 `flow` / `depends_on` 边表达。"
  ].join("\n");
}

function buildCriticalSpines(
  unfinishedIds: string[],
  inducedPreds: Map<string, Set<string>>,
  inducedSuccs: Map<string, Set<string>>,
  topoLevelMap: Map<string, number>,
  criticalDepthMap: Map<string, number>,
  transitiveUnblockMap: Map<string, { count: number; keyNodes: string[] }>,
  nodeIndex: Map<string, number>
): CriticalSpineItem[] {
  if (unfinishedIds.length === 0) return [];

  const byPriority = (a: string, b: string): number => {
    const da = criticalDepthMap.get(a) ?? 0;
    const db = criticalDepthMap.get(b) ?? 0;
    if (db !== da) return db - da;
    const ua = transitiveUnblockMap.get(a)?.count ?? 0;
    const ub = transitiveUnblockMap.get(b)?.count ?? 0;
    if (ub !== ua) return ub - ua;
    return (nodeIndex.get(a) ?? 0) - (nodeIndex.get(b) ?? 0);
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

  const l0Starts = unfinishedIds
    .filter((id) => (topoLevelMap.get(id) ?? 0) === 0)
    .sort(byPriority);

  const spines: CriticalSpineItem[] = [];
  const spineSets: Set<string>[] = [];

  const tryAddSpine = (path: string[], minLength: number): void => {
    if (spines.length >= MAX_SPINES) return;
    if (path.length < minLength) return;
    for (const existing of spineSets) {
      let overlap = 0;
      for (const id of path) {
        if (existing.has(id)) overlap += 1;
      }
      if (overlap / path.length >= 0.7) {
        return;
      }
    }
    spines.push({
      rank: spines.length + 1,
      length: path.length,
      nodeIds: path
    });
    spineSets.push(new Set(path));
  };

  // Primary spine from highest-priority L0 start
  if (l0Starts.length > 0) {
    const primary = traceLongestPath(l0Starts[0]!);
    tryAddSpine(primary, 1);
  }

  // Secondary distinct spines from remaining L0 starts
  for (let i = 1; i < l0Starts.length && spines.length < MAX_SPINES; i++) {
    const candidate = traceLongestPath(l0Starts[i]!);
    tryAddSpine(candidate, 3);
  }

  // If still fewer than MAX_SPINES (e.g., single L0 root fanning out into multiple branches),
  // inspect L1 branch entries (prefixed with their primary L0 gate) to surface distinct long chains
  if (spines.length < MAX_SPINES) {
    const l1Starts = unfinishedIds
      .filter((id) => (topoLevelMap.get(id) ?? 0) === 1)
      .sort(byPriority);
    for (const start of l1Starts) {
      if (spines.length >= MAX_SPINES) break;
      const tail = traceLongestPath(start);
      const l0Preds = [...(inducedPreds.get(start) ?? [])]
        .filter((p) => (topoLevelMap.get(p) ?? 0) === 0)
        .sort(byPriority);
      const candidate = l0Preds.length > 0 ? [l0Preds[0]!, ...tail] : tail;
      tryAddSpine(candidate, 3);
    }
  }

  return spines;
}

function buildParallelLanes(
  nodeIds: string[],
  inducedPreds: Map<string, Set<string>>,
  inducedSuccs: Map<string, Set<string>>,
  nodeIndex: Map<string, number>,
  sharedGateIds?: string[]
): ParallelLaneItem[] {
  const allowed = new Set<string>(nodeIds);
  const visited = new Set<string>();
  const rawLanes: Array<{
    nodeIds: string[];
    entryNodeIds: string[];
    exitNodeIds: string[];
    maxLength: number;
    firstIndex: number;
  }> = [];

  const sortedSeed = [...nodeIds].sort(
    (a, b) => (nodeIndex.get(a) ?? 0) - (nodeIndex.get(b) ?? 0)
  );

  for (const seed of sortedSeed) {
    if (visited.has(seed)) continue;
    const comp: string[] = [];
    const queue = [seed];
    visited.add(seed);
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++]!;
      comp.push(cur);
      for (const nxt of inducedSuccs.get(cur) ?? []) {
        if (allowed.has(nxt) && !visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
      for (const prev of inducedPreds.get(cur) ?? []) {
        if (allowed.has(prev) && !visited.has(prev)) {
          visited.add(prev);
          queue.push(prev);
        }
      }
    }

    const compSet = new Set(comp);
    const localPreds = new Map<string, Set<string>>();
    const entryNodeIds: string[] = [];
    const exitNodeIds: string[] = [];
    for (const id of comp) {
      const pSet = new Set<string>();
      for (const p of inducedPreds.get(id) ?? []) {
        if (compSet.has(p)) pSet.add(p);
      }
      localPreds.set(id, pSet);
      if (pSet.size === 0) entryNodeIds.push(id);

      let hasLocalSucc = false;
      for (const s of inducedSuccs.get(id) ?? []) {
        if (compSet.has(s)) {
          hasLocalSucc = true;
          break;
        }
      }
      if (!hasLocalSucc) exitNodeIds.push(id);
    }

    const localLevels = computeTopoLevels(comp, localPreds);
    let maxLocalLevel = 0;
    for (const lv of localLevels.values()) {
      if (lv > maxLocalLevel) maxLocalLevel = lv;
    }

    const byOrder = (a: string, b: string) => {
      const la = localLevels.get(a) ?? 0;
      const lb = localLevels.get(b) ?? 0;
      if (la !== lb) return la - lb;
      return (nodeIndex.get(a) ?? 0) - (nodeIndex.get(b) ?? 0);
    };

    comp.sort(byOrder);
    entryNodeIds.sort(byOrder);
    exitNodeIds.sort(byOrder);

    const firstIndex = Math.min(...comp.map((id) => nodeIndex.get(id) ?? 0));
    rawLanes.push({
      nodeIds: comp,
      entryNodeIds,
      exitNodeIds,
      maxLength: maxLocalLevel + 1,
      firstIndex
    });
  }

  rawLanes.sort((a, b) => {
    if (b.nodeIds.length !== a.nodeIds.length) {
      return b.nodeIds.length - a.nodeIds.length;
    }
    if (b.maxLength !== a.maxLength) {
      return b.maxLength - a.maxLength;
    }
    return a.firstIndex - b.firstIndex;
  });

  return rawLanes.map((lane, idx) => ({
    laneIndex: idx + 1,
    nodeIds: lane.nodeIds,
    entryNodeIds: lane.entryNodeIds,
    exitNodeIds: lane.exitNodeIds,
    maxLength: lane.maxLength,
    ...(sharedGateIds && sharedGateIds.length > 0 ? { sharedGateIds } : {})
  }));
}

interface RenderDecouplingMutableOptions {
  omitParkedRoutes: boolean;
  compactCompletedDecisions: boolean;
  stripNonKeyDescriptions: boolean;
  stripDescriptionAtMinLevel: number;
  edgeMaxTopoLevel: number;
  includeGuide: boolean;
}

function renderSingleMarkdown(
  data: CompiledDecouplingBriefData,
  opts: RenderDecouplingMutableOptions,
  truncatedSections: string[]
): string {
  const lines: string[] = [];
  const scopeLabel = data.scope ? `子树 ${data.scope.nodeId} ${data.scope.title}` : "全图";
  const s = data.summary;

  lines.push(`# 解耦诊断素材：${data.graphTitle}（${data.graphId}）`);
  lines.push("");
  lines.push(
    `- 范围：${scopeLabel} ｜ 未完成 ${s.unfinishedCount} 项（进行中 ${s.active} / 阻塞 ${s.blocked} / 待办 ${s.todo}）｜ 完成 ${s.done} / 搁置 ${s.parked} / 否决 ${s.discarded}`
  );
  lines.push(
    `- 并行度体检：拥堵度 **${formatCongestionLabel(s.congestionLevel)}** ｜ 关键链长 ${s.maxCriticalPathLength} 项（串行占比 ${Math.round(s.serialRatio * 100)}%）｜ 当前可启动宽度 ${s.currentLaunchableWidth} ｜ 平均并行宽度 ${s.avgParallelWidth} ｜ 峰值层宽 ${s.peakLayerWidth} ｜ 容器级大坝边 ${s.coarseContainerEdgeCount}`
  );
  if (data.planDoc?.exists) {
    lines.push(
      `- 既有执行剧本（可选参考）：\`${data.planDoc.path}\`（仅供参照，不得把排期止损点直接等同于不可解耦）`
    );
  }
  lines.push("");

  // ① 全局目标、已拍板前提与避坑约束
  lines.push("## ① 全局目标、已拍板前提与避坑约束");
  if (
    data.goals.length === 0 &&
    data.completedDecisions.length === 0 &&
    data.avoidConstraints.length === 0 &&
    (opts.omitParkedRoutes || data.parkedRoutes.length === 0)
  ) {
    lines.push("- （无）");
  } else {
    for (const g of data.goals) {
      lines.push(
        `- **[goal] ${g.id} ${g.title}** \`[${g.effectiveStatus}]\`${formatMetricsInline(g.metrics)}${linkedGraphTag(g)}`
      );
      if (g.conclusion) lines.push(`  - 结论：${g.conclusion}`);
      else if (g.description) lines.push(`  - 说明：${g.description}`);
    }

    if (data.completedDecisions.length > 0) {
      lines.push(`- **已拍板前提（${data.completedDecisions.length}）**`);
      for (const d of data.completedDecisions) {
        const base = `  - **[${d.type}] ${d.id} ${d.title}** \`[done]\`${formatMetricsInline(d.metrics)}${linkedGraphTag(d)}`;
        if (!opts.compactCompletedDecisions && d.conclusion) {
          lines.push(`${base}：${d.conclusion}`);
        } else {
          lines.push(base);
        }
      }
    }

    if (data.avoidConstraints.length > 0) {
      lines.push(`- **已否决避坑（${data.avoidConstraints.length}）**`);
      for (const a of data.avoidConstraints) {
        const reason = a.statusNote ?? a.conclusion ?? a.description ?? "（未填写否决原因）";
        lines.push(`  - **${a.id} ${a.title}**：${reason}`);
      }
    }

    if (!opts.omitParkedRoutes && data.parkedRoutes.length > 0) {
      lines.push(`- **已搁置路线（${data.parkedRoutes.length}）**`);
      for (const p of data.parkedRoutes) {
        const reason = p.statusNote ?? p.description ?? "（未填写搁置原因）";
        lines.push(`  - **${p.id} ${p.title}**：${reason}`);
      }
    }
  }
  if (data.externalBlockers.length > 0) {
    lines.push(`- **子树外部未完成前置依赖（${data.externalBlockers.length}）**`);
    for (const b of data.externalBlockers) {
      lines.push(`  - **${b.id} ${b.title}** \`[${b.effectiveStatus}]\`${b.statusNote ? `：${b.statusNote}` : ""}`);
    }
  }
  lines.push("");

  // ② 并行度体检与关键路径骨架
  lines.push("## ② 并行度体检与关键路径骨架");
  if (s.unfinishedCount === 0) {
    lines.push("- 当前范围内无待执行任务（全部已完成或已搁置/否决），无需解耦。");
  } else if (data.criticalSpines.length === 0) {
    lines.push("- （无有效关键路径骨架）");
  } else {
    const taskById = new Map(data.unfinishedTasks.map((t) => [t.id, t]));
    for (const spine of data.criticalSpines) {
      const chain = spine.nodeIds
        .map((id) => {
          const t = taskById.get(id);
          return t ? `\`${id}[${t.effectiveStatus}/${t.type}]\`` : `\`${id}\``;
        })
        .join(" -> ");
      const label = spine.rank === 1 ? "主关键路径" : `次要长链 #${spine.rank}`;
      lines.push(`- **骨架 #${spine.rank}（${label}，长 ${spine.length} 项）**：${chain}`);
    }
  }
  lines.push("");

  // ③ 高杠杆瓶颈边与单点门神
  lines.push("## ③ 高杠杆瓶颈边与单点门神（反事实增益排行）");
  if (s.unfinishedCount === 0) {
    lines.push("- 当前无待执行任务。");
  } else {
    lines.push(`### 高杠杆瓶颈边（${data.bottleneckEdges.length}）`);
    if (data.bottleneckEdges.length === 0) {
      lines.push("- 当前无明显串行瓶颈边。");
    } else {
      data.bottleneckEdges.forEach((edge, index) => {
        const badges = [
          `关键链 -${edge.criticalPathReduction} 跳`,
          `立即释放 ${edge.newlyReadyNodeIds.length} 项`,
          `提前下游 ${edge.shiftedDownstreamCount} 项`,
          `目标提前 ${edge.targetLevelDrop} 层`
        ];
        if (edge.isCoarseContainerEdge) badges.push(`容器级边（展开 ${edge.expandedLeafEdgeCount} 条）`);
        if (edge.onCriticalSpine) badges.push("主关键链");
        badges.push(formatRiskHintLabel(edge.sourceRiskHint));
        lines.push(
          `${index + 1}. **\`${edge.source} -> ${edge.target}\`** \`(${edge.kind})\` \`[${badges.join(" | ")}]\``
        );
        lines.push(
          `   - 上游：${edge.source}（${edge.sourceTitle}，${edge.sourceIsContainer ? "容器" : edge.sourceType}）`
        );
        lines.push(
          `   - 下游：${edge.target}（${edge.targetTitle}，${edge.targetIsContainer ? "容器" : edge.targetType}）`
        );
        if (edge.newlyReadyNodeIds.length > 0) {
          lines.push(`   - 拆解后立即晋升 L0：${edge.newlyReadyNodeIds.join("、")}`);
        }
      });
    }

    lines.push("");
    lines.push(`### 容器级粗粒度大坝边（${data.coarseContainerEdges.length}）`);
    if (data.coarseContainerEdges.length === 0) {
      lines.push("- （无）");
    } else {
      for (const ce of data.coarseContainerEdges) {
        lines.push(
          `- **\`${ce.source} -> ${ce.target}\`** \`(${ce.kind})\` \`[展开锁 ${ce.expandedLeafEdgeCount} 条 | 关键链 -${ce.criticalPathReduction} 跳 | 提前下游 ${ce.shiftedDownstreamCount} 项 | ${ce.sourceRiskHint}]\``
        );
        lines.push(
          `  - 上游 ${ce.source}（${ce.sourceIsContainer ? `容器，含 ${ce.sourceUnfinishedCount} 项未完成，最深拖尾：${ce.sourceTailLeafIds.join("、")}` : "叶子"}）`
        );
        lines.push(
          `  - 下游 ${ce.target}（${ce.targetIsContainer ? `容器，整块锁定 ${ce.targetUnfinishedCount} 项，最早入口：${ce.targetEntryLeafIds.join("、")}` : "叶子"}）`
        );
      }
    }

    lines.push("");
    lines.push(`### 单点门神节点（${data.chokepointNodes.length}）`);
    if (data.chokepointNodes.length === 0) {
      lines.push("- （无）");
    } else {
      for (const cp of data.chokepointNodes) {
        lines.push(
          `- **${cp.id}** \`[${cp.type} / ${cp.effectiveStatus}]\` ${cp.title} \`[严格独锁 ${cp.strictlyGatedCount} 项 | 总解锁 ${cp.transitiveUnblockCount} 项 | L${cp.topoLevel} | ${cp.riskHint}]\``
        );
      }
    }
  }
  lines.push("");

  // ④ 现有并行支流画像
  lines.push("## ④ 现有并行支流画像");
  if (data.parallelLanes.length === 0) {
    lines.push("- （无）");
  } else {
    lines.push(`- 原生弱连通支流（${data.parallelLanes.length} 条）：`);
    for (const lane of data.parallelLanes) {
      const preview =
        lane.nodeIds.length <= 8
          ? lane.nodeIds.join("、")
          : `${lane.nodeIds.slice(0, 6).join("、")} … 等 ${lane.nodeIds.length} 项`;
      lines.push(
        `  - **支流 ${lane.laneIndex}**（${lane.nodeIds.length} 项，最长串行 ${lane.maxLength} 项，入口：${lane.entryNodeIds.join("、")}，出口：${lane.exitNodeIds.join("、")}）：${preview}`
      );
    }
    if (data.postGateLanes) {
      lines.push(
        `- 跨过公共 L0 门禁 \`${data.postGateLanes.sharedGateIds.join("`、`")}\` 后的准独立支流（${data.postGateLanes.lanes.length} 条）：`
      );
      for (const lane of data.postGateLanes.lanes) {
        const preview =
          lane.nodeIds.length <= 8
            ? lane.nodeIds.join("、")
            : `${lane.nodeIds.slice(0, 6).join("、")} … 等 ${lane.nodeIds.length} 项`;
        lines.push(
          `  - **准支流 ${lane.laneIndex}**（${lane.nodeIds.length} 项，最长串行 ${lane.maxLength} 项，入口：${lane.entryNodeIds.join("、")}）：${preview}`
        );
      }
    }
  }
  lines.push("");

  // ⑤ 未完成任务明细（按所属容器分组）
  const keyNodeIds = new Set<string>();
  for (const spine of data.criticalSpines) {
    for (const id of spine.nodeIds) keyNodeIds.add(id);
  }
  for (const edge of data.bottleneckEdges) {
    keyNodeIds.add(edge.source);
    keyNodeIds.add(edge.target);
    for (const id of edge.newlyReadyNodeIds) keyNodeIds.add(id);
  }
  for (const cp of data.chokepointNodes) keyNodeIds.add(cp.id);

  lines.push(`## ⑤ 未完成任务明细（${data.unfinishedTasks.length}）`);
  if (data.unfinishedTasks.length === 0) {
    lines.push("- （无）");
  } else {
    const groups = new Map<string, PlanningTaskItem[]>();
    for (const item of data.unfinishedTasks) {
      const groupKey = item.breadcrumb.length > 0 ? item.breadcrumb.join(" > ") : "顶层";
      const list = groups.get(groupKey);
      if (list) list.push(item);
      else groups.set(groupKey, [item]);
    }
    for (const [groupName, items] of groups.entries()) {
      lines.push(`### ${groupName}`);
      for (const item of items) {
        lines.push(
          `- **${item.id}** \`[${item.type} / ${item.effectiveStatus}]\` ${item.title} ${formatTopoTag(item)}${formatMetricsInline(item.metrics)}${linkedGraphTag(item)}`
        );
        const keepDesc =
          Boolean(item.description) &&
          item.topoLevel < opts.stripDescriptionAtMinLevel &&
          (!opts.stripNonKeyDescriptions || keyNodeIds.has(item.id));
        if (keepDesc && item.description) {
          lines.push(`  - 说明：${item.description}`);
        }
        if (item.statusNote) {
          lines.push(`  - 状态备注：${item.statusNote}`);
        }
      }
    }
  }
  lines.push("");

  // ⑥ 未完成原始依赖边表
  const topoById = new Map(data.unfinishedTasks.map((t) => [t.id, t.topoLevel]));
  const bottleneckKeys = new Set(data.bottleneckEdges.map((e) => edgeKey(e.source, e.target)));
  const visibleEdges = data.edges.filter((edge) => {
    if (!Number.isFinite(opts.edgeMaxTopoLevel)) return true;
    if (bottleneckKeys.has(edgeKey(edge.source, edge.target))) return true;
    const srcLv = topoById.get(edge.source) ?? 0;
    const tgtLv = topoById.get(edge.target) ?? 0;
    return Math.min(srcLv, tgtLv) <= opts.edgeMaxTopoLevel;
  });
  lines.push(
    `## ⑥ 未完成原始依赖边表（${visibleEdges.length}${visibleEdges.length < data.edges.length ? `/${data.edges.length}` : ""}）`
  );
  if (visibleEdges.length === 0) {
    lines.push("- （无）");
  } else {
    for (const edge of visibleEdges) {
      lines.push(`- \`${edge.source} -> ${edge.target}\` (${edge.kind})`);
    }
  }

  // ⑦ 规约
  if (opts.includeGuide) {
    lines.push("");
    lines.push(renderDecouplingGuide());
  }

  if (truncatedSections.length > 0) {
    lines.push("");
    lines.push(`> 注：受 maxTokens 预算限制，以下分段已按低优先级裁剪：${truncatedSections.join("、")}。`);
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

export function compileDecouplingBrief(
  graph: Graph,
  options?: CompileDecouplingBriefOptions
): CompiledDecouplingBriefResult {
  const format = options?.format ?? "md";
  const maxTokens = options?.maxTokens;
  const includeGuide = options?.includeGuide ?? true;
  const topEdges = Math.max(
    1,
    Math.min(MAX_TOP_EDGES, Math.floor(options?.topEdges ?? DEFAULT_TOP_EDGES))
  );

  const built = buildUnfinishedDag(graph, { scopeNodeId: options?.scopeNodeId });
  if ("error" in built) {
    throw new DecouplingBriefError(
      "NODE_NOT_FOUND",
      `目标节点不存在：${built.nodeId}`,
      "请传入当前图谱中存在的节点 ID，或省略 nodeId 以诊断全图"
    );
  }

  const {
    derived,
    scope,
    counts,
    unfinishedLeaves,
    unfinishedSet,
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
  } = built;

  const unfinishedIds = unfinishedLeaves.map((n) => n.id);
  const unfinishedCount = unfinishedIds.length;

  // Base summary metrics (congestionLevel computed after bottleneck/chokepoint analysis)
  let maxCriticalPathDepth = 0;
  const layerCounts = new Map<number, number>();
  for (const id of unfinishedIds) {
    const lv = topoLevelMap.get(id) ?? 0;
    if (lv > maxCriticalPathDepth) maxCriticalPathDepth = lv;
    layerCounts.set(lv, (layerCounts.get(lv) ?? 0) + 1);
  }
  const maxCriticalPathLength = unfinishedCount === 0 ? 0 : maxCriticalPathDepth + 1;
  let peakLayerWidth = 0;
  for (const cnt of layerCounts.values()) {
    if (cnt > peakLayerWidth) peakLayerWidth = cnt;
  }
  const serialRatio =
    unfinishedCount > 0 ? round2(maxCriticalPathLength / unfinishedCount) : 0;
  const avgParallelWidth =
    maxCriticalPathLength > 0 ? round2(unfinishedCount / maxCriticalPathLength) : 0;
  const currentLaunchableWidth = counts.active + counts.ready;
  const coarseContainerEdgeCount = rawEdgeProjections.filter((p) => p.isCoarseContainerEdge).length;

  // Critical path spines
  const criticalSpines = buildCriticalSpines(
    unfinishedIds,
    inducedPreds,
    inducedSuccs,
    topoLevelMap,
    criticalDepthMap,
    transitiveUnblockMap,
    derived.nodeIndex
  );
  const primarySpinePairs = new Set<string>();
  if (criticalSpines.length > 0) {
    const spine = criticalSpines[0]!.nodeIds;
    for (let i = 0; i + 1 < spine.length; i++) {
      primarySpinePairs.add(edgeKey(spine[i]!, spine[i + 1]!));
    }
  }

  // Select candidates for counterfactual simulation (capped for large graphs)
  const projectionOnSpine = (proj: RawEdgeProjection): boolean =>
    proj.inducedPairs.some((p) => primarySpinePairs.has(edgeKey(p.source, p.target)));

  const projectionPriorityScore = (proj: RawEdgeProjection): number => {
    let maxUnblock = 0;
    for (const u of proj.sourceLeaves) {
      const cnt = transitiveUnblockMap.get(u)?.count ?? 0;
      if (cnt > maxUnblock) maxUnblock = cnt;
    }
    return maxUnblock;
  };

  let evalProjections = rawEdgeProjections;
  if (evalProjections.length > MAX_COUNTERFACTUAL_CANDIDATES) {
    evalProjections = [...rawEdgeProjections]
      .sort((a, b) => {
        const sa = projectionOnSpine(a) ? 1 : 0;
        const sb = projectionOnSpine(b) ? 1 : 0;
        if (sb !== sa) return sb - sa;
        const ca = a.isCoarseContainerEdge ? 1 : 0;
        const cb = b.isCoarseContainerEdge ? 1 : 0;
        if (cb !== ca) return cb - ca;
        const ua = projectionPriorityScore(a);
        const ub = projectionPriorityScore(b);
        if (ub !== ua) return ub - ua;
        if (b.inducedPairs.length !== a.inducedPairs.length) {
          return b.inducedPairs.length - a.inducedPairs.length;
        }
        const aSrc = derived.nodeIndex.get(a.source) ?? 0;
        const bSrc = derived.nodeIndex.get(b.source) ?? 0;
        if (aSrc !== bSrc) return aSrc - bSrc;
        return (derived.nodeIndex.get(a.target) ?? 0) - (derived.nodeIndex.get(b.target) ?? 0);
      })
      .slice(0, MAX_COUNTERFACTUAL_CANDIDATES);
  }

  // Run counterfactual What-If simulation per raw edge
  const counterfactualByKey = new Map<string, BottleneckEdgeCandidate>();
  for (const proj of evalProjections) {
    const srcNode = derived.nodeMap.get(proj.source)!;
    const tgtNode = derived.nodeMap.get(proj.target)!;
    const onCriticalSpine = projectionOnSpine(proj);
    const sourceRiskHint = resolveRiskHint(proj.source, derived, unfinishedSet);

    const solePairs = proj.inducedPairs.filter(
      (p) => (inducedSupportCount.get(edgeKey(p.source, p.target)) ?? 0) === 1
    );

    let criticalPathReduction = 0;
    let targetLevelDrop = 0;
    const newlyReadyNodeIds: string[] = [];
    let shiftedDownstreamCount = 0;

    if (solePairs.length > 0) {
      // Clone only predecessor sets affected by solePairs
      const cfPreds = new Map<string, Set<string>>(inducedPreds);
      const removedByTarget = new Map<string, string[]>();
      for (const pair of solePairs) {
        const list = removedByTarget.get(pair.target);
        if (list) list.push(pair.source);
        else removedByTarget.set(pair.target, [pair.source]);
      }
      for (const [tgt, srcs] of removedByTarget.entries()) {
        const cloned = new Set<string>(inducedPreds.get(tgt));
        for (const src of srcs) cloned.delete(src);
        cfPreds.set(tgt, cloned);
      }

      const cfLevels = computeTopoLevels(unfinishedIds, cfPreds);
      let cfMaxDepth = 0;
      for (const id of unfinishedIds) {
        const origLv = topoLevelMap.get(id) ?? 0;
        const cfLv = cfLevels.get(id) ?? 0;
        if (cfLv > cfMaxDepth) cfMaxDepth = cfLv;
        if (cfLv < origLv) {
          shiftedDownstreamCount += 1;
          if (origLv > 0 && cfLv === 0) {
            newlyReadyNodeIds.push(id);
          }
        }
      }
      criticalPathReduction = Math.max(0, maxCriticalPathDepth - cfMaxDepth);
      for (const tLeaf of proj.targetLeaves) {
        const drop = (topoLevelMap.get(tLeaf) ?? 0) - (cfLevels.get(tLeaf) ?? 0);
        if (drop > targetLevelDrop) targetLevelDrop = drop;
      }
      newlyReadyNodeIds.sort(
        (a, b) => (derived.nodeIndex.get(a) ?? 0) - (derived.nodeIndex.get(b) ?? 0)
      );
    }

    counterfactualByKey.set(proj.key, {
      source: proj.source,
      sourceTitle: srcNode.title,
      sourceType: srcNode.type,
      sourceIsContainer: derived.isContainer.has(proj.source),
      target: proj.target,
      targetTitle: tgtNode.title,
      targetType: tgtNode.type,
      targetIsContainer: derived.isContainer.has(proj.target),
      kind: proj.kind,
      isCoarseContainerEdge: proj.isCoarseContainerEdge,
      onCriticalSpine,
      expandedLeafEdgeCount: proj.inducedPairs.length,
      criticalPathReduction,
      targetLevelDrop,
      newlyReadyNodeIds,
      shiftedDownstreamCount,
      sourceRiskHint
    });
  }

  const bottleneckEdges = [...counterfactualByKey.values()]
    .filter((item) => item.shiftedDownstreamCount > 0)
    .sort((a, b) => {
      if (b.criticalPathReduction !== a.criticalPathReduction) {
        return b.criticalPathReduction - a.criticalPathReduction;
      }
      if (b.newlyReadyNodeIds.length !== a.newlyReadyNodeIds.length) {
        return b.newlyReadyNodeIds.length - a.newlyReadyNodeIds.length;
      }
      if (b.shiftedDownstreamCount !== a.shiftedDownstreamCount) {
        return b.shiftedDownstreamCount - a.shiftedDownstreamCount;
      }
      if (b.targetLevelDrop !== a.targetLevelDrop) {
        return b.targetLevelDrop - a.targetLevelDrop;
      }
      const ca = a.isCoarseContainerEdge ? 1 : 0;
      const cb = b.isCoarseContainerEdge ? 1 : 0;
      if (cb !== ca) return cb - ca;
      const aSrc = derived.nodeIndex.get(a.source) ?? 0;
      const bSrc = derived.nodeIndex.get(b.source) ?? 0;
      if (aSrc !== bSrc) return aSrc - bSrc;
      return (derived.nodeIndex.get(a.target) ?? 0) - (derived.nodeIndex.get(b.target) ?? 0);
    })
    .slice(0, topEdges);

  // Coarse container edges overview
  const coarseContainerEdges: CoarseContainerEdgeItem[] = rawEdgeProjections
    .filter((proj) => proj.isCoarseContainerEdge)
    .map((proj) => {
      const srcNode = derived.nodeMap.get(proj.source)!;
      const tgtNode = derived.nodeMap.get(proj.target)!;
      const cf = counterfactualByKey.get(proj.key);
      const sourceTailLeafIds = [...proj.sourceLeaves]
        .sort((a, b) => {
          const la = topoLevelMap.get(a) ?? 0;
          const lb = topoLevelMap.get(b) ?? 0;
          if (lb !== la) return lb - la;
          return (derived.nodeIndex.get(a) ?? 0) - (derived.nodeIndex.get(b) ?? 0);
        })
        .slice(0, 3);
      const targetEntryLeafIds = [...proj.targetLeaves]
        .sort((a, b) => {
          const la = topoLevelMap.get(a) ?? 0;
          const lb = topoLevelMap.get(b) ?? 0;
          if (la !== lb) return la - lb;
          return (derived.nodeIndex.get(a) ?? 0) - (derived.nodeIndex.get(b) ?? 0);
        })
        .slice(0, 3);
      return {
        source: proj.source,
        sourceTitle: srcNode.title,
        sourceIsContainer: derived.isContainer.has(proj.source),
        sourceUnfinishedCount: proj.sourceLeaves.length,
        sourceTailLeafIds,
        target: proj.target,
        targetTitle: tgtNode.title,
        targetIsContainer: derived.isContainer.has(proj.target),
        targetUnfinishedCount: proj.targetLeaves.length,
        targetEntryLeafIds,
        kind: proj.kind,
        expandedLeafEdgeCount: proj.inducedPairs.length,
        criticalPathReduction: cf?.criticalPathReduction ?? 0,
        shiftedDownstreamCount: cf?.shiftedDownstreamCount ?? 0,
        sourceRiskHint:
          cf?.sourceRiskHint ?? resolveRiskHint(proj.source, derived, unfinishedSet)
      };
    })
    .sort((a, b) => {
      if (b.criticalPathReduction !== a.criticalPathReduction) {
        return b.criticalPathReduction - a.criticalPathReduction;
      }
      if (b.shiftedDownstreamCount !== a.shiftedDownstreamCount) {
        return b.shiftedDownstreamCount - a.shiftedDownstreamCount;
      }
      if (b.expandedLeafEdgeCount !== a.expandedLeafEdgeCount) {
        return b.expandedLeafEdgeCount - a.expandedLeafEdgeCount;
      }
      const aSrc = derived.nodeIndex.get(a.source) ?? 0;
      const bSrc = derived.nodeIndex.get(b.source) ?? 0;
      if (aSrc !== bSrc) return aSrc - bSrc;
      return (derived.nodeIndex.get(a.target) ?? 0) - (derived.nodeIndex.get(b.target) ?? 0);
    });

  // Chokepoint nodes: strictly gated downstream count via BFS without v
  const l0Ids = unfinishedIds.filter((id) => (topoLevelMap.get(id) ?? 0) === 0);
  const chokepointNodes: ChokepointNodeItem[] = [];
  for (const node of unfinishedLeaves) {
    const trans = transitiveUnblockMap.get(node.id) ?? { count: 0, keyNodes: [] };
    if (trans.count < 2) continue;

    const visited = new Set<string>();
    const queue: string[] = [];
    for (const rootId of l0Ids) {
      if (rootId === node.id) continue;
      visited.add(rootId);
      queue.push(rootId);
    }
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++]!;
      for (const nxt of inducedSuccs.get(cur) ?? []) {
        if (nxt === node.id || visited.has(nxt)) continue;
        visited.add(nxt);
        queue.push(nxt);
      }
    }

    const strictlyGatedCount = Math.max(0, unfinishedCount - 1 - visited.size);
    if (strictlyGatedCount <= 0) continue;

    const effectiveStatus = derived.effectiveStatus.get(node.id) ?? node.status ?? "todo";
    chokepointNodes.push({
      id: node.id,
      title: node.title,
      type: node.type,
      effectiveStatus,
      topoLevel: topoLevelMap.get(node.id) ?? 0,
      strictlyGatedCount,
      transitiveUnblockCount: trans.count,
      criticalPathDepth: criticalDepthMap.get(node.id) ?? 0,
      riskHint: resolveRiskHint(node.id, derived, unfinishedSet)
    });
  }
  chokepointNodes.sort((a, b) => {
    if (b.strictlyGatedCount !== a.strictlyGatedCount) {
      return b.strictlyGatedCount - a.strictlyGatedCount;
    }
    if (b.transitiveUnblockCount !== a.transitiveUnblockCount) {
      return b.transitiveUnblockCount - a.transitiveUnblockCount;
    }
    if (b.criticalPathDepth !== a.criticalPathDepth) {
      return b.criticalPathDepth - a.criticalPathDepth;
    }
    return (derived.nodeIndex.get(a.id) ?? 0) - (derived.nodeIndex.get(b.id) ?? 0);
  });
  const topChokepoints = chokepointNodes.slice(0, MAX_CHOKEPOINTS);

  // Parallel lanes + optional post-gate view
  const parallelLanes = buildParallelLanes(
    unfinishedIds,
    inducedPreds,
    inducedSuccs,
    derived.nodeIndex
  );
  let postGateLanes: { sharedGateIds: string[]; lanes: ParallelLaneItem[] } | undefined;
  if (parallelLanes.length === 1) {
    const sharedGateIds = l0Ids.filter((id) => (inducedSuccs.get(id)?.size ?? 0) >= 2);
    if (sharedGateIds.length > 0 && sharedGateIds.length < unfinishedIds.length) {
      const gateSet = new Set(sharedGateIds);
      const remaining = unfinishedIds.filter((id) => !gateSet.has(id));
      const subLanes = buildParallelLanes(
        remaining,
        inducedPreds,
        inducedSuccs,
        derived.nodeIndex,
        sharedGateIds
      );
      if (subLanes.length >= 2) {
        postGateLanes = { sharedGateIds, lanes: subLanes };
      }
    }
  }

  // Final congestionLevel classification
  let congestionLevel: CongestionLevel;
  if (unfinishedCount < 4 || maxCriticalPathLength <= 2) {
    congestionLevel = "low";
  } else if (
    maxCriticalPathLength >= 5 &&
    (serialRatio >= 0.45 ||
      bottleneckEdges.some((e) => e.criticalPathReduction >= 2) ||
      topChokepoints.some(
        (cp) => cp.riskHint !== "decision_gate" && cp.strictlyGatedCount >= 4
      ))
  ) {
    congestionLevel = "high";
  } else {
    congestionLevel = "medium";
  }

  const summary: DecouplingSummary = {
    totalLeaves: counts.totalLeaves,
    done: counts.done,
    active: counts.active,
    blocked: counts.blocked,
    todo: counts.todo,
    parked: counts.parked,
    discarded: counts.discarded,
    unfinishedCount,
    readyCount: counts.ready,
    followingActiveCount: counts.followingActive,
    currentLaunchableWidth,
    maxCriticalPathLength,
    maxCriticalPathDepth,
    serialRatio,
    avgParallelWidth,
    peakLayerWidth,
    coarseContainerEdgeCount,
    congestionLevel
  };

  // Unfinished task items in model order
  const unfinishedTasks: PlanningTaskItem[] = unfinishedLeaves.map((node) => {
    const ancestors = [...(derived.ancestorsMap.get(node.id) ?? [])].reverse();
    const breadcrumb = ancestors.map((ancId) => {
      const anc = derived.nodeMap.get(ancId);
      return anc ? `${anc.id} ${anc.title}` : ancId;
    });
    const status = derived.resolvedStatus.get(node.id) ?? node.status ?? "todo";
    const effectiveStatus = derived.effectiveStatus.get(node.id) ?? status;
    const transitive = transitiveUnblockMap.get(node.id) ?? { count: 0, keyNodes: [] };
    const skippedPredIds = skippedPredsMap.get(node.id);
    return {
      id: node.id,
      type: node.type,
      title: node.title,
      ...(node.parentId ? { parentId: node.parentId } : {}),
      breadcrumb,
      status,
      effectiveStatus,
      readiness: readinessMap.get(node.id) ?? "waiting",
      topoLevel: topoLevelMap.get(node.id) ?? 0,
      directUnblockCount: inducedSuccs.get(node.id)?.size ?? 0,
      transitiveUnblockCount: transitive.count,
      unblockedKeyNodes: transitive.keyNodes,
      criticalPathDepth: criticalDepthMap.get(node.id) ?? 0,
      ...(skippedPredIds ? { skippedPredIds } : {}),
      ...(node.description ? { description: node.description } : {}),
      ...(node.statusNote ? { statusNote: node.statusNote } : {}),
      ...(node.metrics && node.metrics.length > 0 ? { metrics: node.metrics } : {}),
      ...(node.linkedGraph ? { linkedGraph: node.linkedGraph } : {})
    };
  });

  const goals = graph.nodes
    .filter((n) => n.type === "goal")
    .map((n) => summarizeNode(n, derived));
  const completedDecisions = graph.nodes
    .filter(
      (n) =>
        (n.type === "decision" || n.type === "milestone") &&
        derived.effectiveStatus.get(n.id) === "done"
    )
    .map((n) => summarizeNode(n, derived));
  const avoidConstraints = graph.nodes
    .filter((n) => n.status === "discarded")
    .map((n) => summarizeNode(n, derived));
  const parkedRoutes = graph.nodes
    .filter((n) => n.status === "parked")
    .map((n) => summarizeNode(n, derived));
  const externalBlockers = graph.nodes
    .filter((n) => externalBlockerIds.has(n.id))
    .map((n) => summarizeNode(n, derived));

  const data: CompiledDecouplingBriefData = {
    graphId: graph.id,
    graphTitle: graph.title,
    ...(options?.planDoc?.exists ? { planDoc: options.planDoc } : {}),
    ...(scope ? { scope } : {}),
    summary,
    goals,
    completedDecisions,
    avoidConstraints,
    parkedRoutes,
    externalBlockers,
    criticalSpines,
    bottleneckEdges,
    coarseContainerEdges,
    chokepointNodes: topChokepoints,
    parallelLanes,
    ...(postGateLanes ? { postGateLanes } : {}),
    unfinishedTasks,
    edges: relevantRawEdges,
    truncatedSections: []
  };

  // Render Markdown with maxTokens budget truncation
  const renderOpts: RenderDecouplingMutableOptions = {
    omitParkedRoutes: false,
    compactCompletedDecisions: false,
    stripNonKeyDescriptions: false,
    stripDescriptionAtMinLevel: Infinity,
    edgeMaxTopoLevel: Infinity,
    includeGuide
  };

  const truncatedSections: string[] = [];
  let mdText = renderSingleMarkdown(data, renderOpts, truncatedSections);

  if (maxTokens && maxTokens > 0 && estimateTokens(mdText) > maxTokens) {
    // 1. Omit parked routes
    if (data.parkedRoutes.length > 0) {
      renderOpts.omitParkedRoutes = true;
      truncatedSections.push("① 已搁置路线");
      mdText = renderSingleMarkdown(data, renderOpts, truncatedSections);
    }

    // 2. Compact completed decision conclusions
    if (
      estimateTokens(mdText) > maxTokens &&
      data.completedDecisions.some((d) => Boolean(d.conclusion))
    ) {
      renderOpts.compactCompletedDecisions = true;
      truncatedSections.push("① 已拍板前提结论");
      mdText = renderSingleMarkdown(data, renderOpts, truncatedSections);
    }

    // 3a. Strip descriptions of non-key tasks first
    if (estimateTokens(mdText) > maxTokens && data.unfinishedTasks.length > 0) {
      renderOpts.stripNonKeyDescriptions = true;
      truncatedSections.push("⑤ 非关键节点说明");
      mdText = renderSingleMarkdown(data, renderOpts, truncatedSections);
    }

    // 3b. Progressively strip remaining descriptions from highest topoLevel downward
    if (estimateTokens(mdText) > maxTokens && data.unfinishedTasks.length > 0) {
      const levels = [...new Set(data.unfinishedTasks.map((t) => t.topoLevel))].sort(
        (a, b) => b - a
      );
      let strippedAny = false;
      for (const lv of levels) {
        if (estimateTokens(mdText) <= maxTokens) break;
        renderOpts.stripDescriptionAtMinLevel = lv;
        strippedAny = true;
        mdText = renderSingleMarkdown(
          data,
          renderOpts,
          !truncatedSections.includes("⑤ 远端任务说明")
            ? [...truncatedSections, "⑤ 远端任务说明"]
            : truncatedSections
        );
      }
      if (strippedAny && !truncatedSections.includes("⑤ 远端任务说明")) {
        truncatedSections.push("⑤ 远端任务说明");
      }
    }

    // 4. Progressively trim non-bottleneck distant edges
    if (estimateTokens(mdText) > maxTokens && data.edges.length > 0) {
      const levels = [...new Set(data.unfinishedTasks.map((t) => t.topoLevel))].sort(
        (a, b) => b - a
      );
      let trimmedEdges = false;
      for (const lv of levels) {
        if (estimateTokens(mdText) <= maxTokens) break;
        renderOpts.edgeMaxTopoLevel = Math.max(0, lv - 1);
        trimmedEdges = true;
        mdText = renderSingleMarkdown(
          data,
          renderOpts,
          !truncatedSections.includes("⑥ 远端依赖边")
            ? [...truncatedSections, "⑥ 远端依赖边"]
            : truncatedSections
        );
      }
      if (trimmedEdges && !truncatedSections.includes("⑥ 远端依赖边")) {
        truncatedSections.push("⑥ 远端依赖边");
      }
    }

    data.truncatedSections = [...truncatedSections];
    mdText = renderSingleMarkdown(data, renderOpts, truncatedSections);
  }

  const finalText = format === "json" ? `${JSON.stringify(data, null, 2)}\n` : mdText;
  return {
    format,
    text: finalText,
    data,
    estimatedTokens: estimateTokens(finalText)
  };
}

export function compileWorkspaceDecouplingBrief(
  graphs: Graph[],
  options?: CompileWorkspaceDecouplingBriefOptions
): CompiledWorkspaceDecouplingBriefResult {
  const format = options?.format ?? "md";
  const includeGuide = options?.includeGuide ?? true;
  const skippedGraphs = options?.skippedGraphs ?? [];
  const pendingPatchCounts = options?.pendingPatchCounts ?? {};

  const items: WorkspaceDecouplingGraphItem[] = graphs.map((graph) => {
    const single = compileDecouplingBrief(graph, {
      format: "json",
      includeGuide: false,
      topEdges: 1
    });
    const topEdge = single.data.bottleneckEdges[0];
    const pendingCount = pendingPatchCounts[graph.id];
    return {
      graphId: graph.id,
      graphTitle: graph.title,
      unfinishedCount: single.data.summary.unfinishedCount,
      currentLaunchableWidth: single.data.summary.currentLaunchableWidth,
      maxCriticalPathLength: single.data.summary.maxCriticalPathLength,
      serialRatio: single.data.summary.serialRatio,
      coarseContainerEdgeCount: single.data.summary.coarseContainerEdgeCount,
      congestionLevel: single.data.summary.congestionLevel,
      ...(topEdge
        ? {
            topBottleneckEdge: {
              source: topEdge.source,
              target: topEdge.target,
              criticalPathReduction: topEdge.criticalPathReduction,
              shiftedDownstreamCount: topEdge.shiftedDownstreamCount,
              sourceRiskHint: topEdge.sourceRiskHint
            }
          }
        : {}),
      ...(pendingCount !== undefined && pendingCount > 0
        ? { pendingPatchCount: pendingCount }
        : {})
    };
  });

  items.sort((a, b) => {
    const cr = congestionRank(b.congestionLevel) - congestionRank(a.congestionLevel);
    if (cr !== 0) return cr;
    if (b.maxCriticalPathLength !== a.maxCriticalPathLength) {
      return b.maxCriticalPathLength - a.maxCriticalPathLength;
    }
    const ra = a.topBottleneckEdge?.criticalPathReduction ?? 0;
    const rb = b.topBottleneckEdge?.criticalPathReduction ?? 0;
    if (rb !== ra) return rb - ra;
    if (b.unfinishedCount !== a.unfinishedCount) {
      return b.unfinishedCount - a.unfinishedCount;
    }
    return a.graphId.localeCompare(b.graphId);
  });

  const data: CompiledWorkspaceDecouplingBriefData = {
    graphCount: items.length,
    graphs: items,
    skippedGraphs
  };

  const lines: string[] = [];
  lines.push(`# 工作区解耦拥堵扫描（共 ${items.length} 张有效图谱）`);
  lines.push("");

  if (items.length === 0) {
    lines.push("- 当前工作区暂无有效思维链图谱。");
  } else {
    lines.push(
      "| 图谱 | 拥堵度 | 未完成 | 关键链长 | 串行占比 | 当前并行宽度 | 容器大坝边 | Top 瓶颈边（反事实增益） |"
    );
    lines.push("| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |");
    for (const item of items) {
      const pendingTag = item.pendingPatchCount ? `（待审 Patch ${item.pendingPatchCount}）` : "";
      const topEdgeCell = item.topBottleneckEdge
        ? `\`${item.topBottleneckEdge.source} -> ${item.topBottleneckEdge.target}\`（关键链 -${item.topBottleneckEdge.criticalPathReduction} / 提前 ${item.topBottleneckEdge.shiftedDownstreamCount} 项 / ${item.topBottleneckEdge.sourceRiskHint}）`
        : "（无明显瓶颈边）";
      lines.push(
        `| **${item.graphId}** ${item.graphTitle}${pendingTag} | **${formatCongestionLabel(item.congestionLevel)}** | ${item.unfinishedCount} | ${item.maxCriticalPathLength} | ${Math.round(item.serialRatio * 100)}% | ${item.currentLaunchableWidth} | ${item.coarseContainerEdgeCount} | ${topEdgeCell} |`
      );
    }
  }

  if (skippedGraphs.length > 0) {
    lines.push("");
    lines.push(`## 已跳过损坏图谱（${skippedGraphs.length}）`);
    for (const s of skippedGraphs) {
      lines.push(`- \`${s.file}\`：${s.reason}`);
    }
  }

  if (includeGuide) {
    const highOrMed = items.filter((g) => g.congestionLevel !== "low");
    lines.push("");
    lines.push("## 下一步诊断指引");
    if (highOrMed.length > 0) {
      lines.push(
        `- 建议优先对拥堵度较高的图谱（如 ${highOrMed
          .slice(0, 3)
          .map((g) => `\`${g.graphId}\``)
          .join("、")}）调用 \`get_decoupling_brief({ graphId })\` 获取完整关键路径骨架、节点说明与自审规约。`
      );
    } else {
      lines.push(
        "- 当前工作区所有图谱的串行拥堵度均为 **低**，可告知用户暂无高紧迫度解耦瓶颈，或按用户指定针对特定图谱调用 `get_decoupling_brief({ graphId })` 做细粒度核查。"
      );
    }
    lines.push(
      "- 深入诊断单图时，务必先输出《任务与架构解耦提案》供人工审阅（含边级两问测试、三要素、每条改边提案紧邻附带改前/改后两张局部 Mermaid `flowchart LR` 对照图及保留卡点；提及任务编号须附带标题），**严禁未经用户确认直接调用 `propose_graph_patch`**。"
    );
  }

  const mdText = `${lines.join("\n").trimEnd()}\n`;
  const finalText = format === "json" ? `${JSON.stringify(data, null, 2)}\n` : mdText;
  return {
    format,
    text: finalText,
    data,
    estimatedTokens: estimateTokens(finalText)
  };
}
