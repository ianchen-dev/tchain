import { deriveGraph, type DerivedGraph } from "./derive.js";
import { decisionMarkdown, executionMarkdown, getNodeDecisions, verificationMarkdown, type DecisionContextOptions, type NodeDecisions } from "./decisionContext.js";
import {
  compileDecisionHistory,
  type DecisionHistoryData,
  type HistorySnapshotEntry,
  type SnapshotCoverageInfo
} from "./decisionHistory.js";
import type { Attachment, EdgeKind, Graph, LinkedGraph, Metric, Node, Status } from "./schema.js";

export interface CompileContextOptions extends DecisionContextOptions {
  format?: "md" | "json";
  maxTokens?: number;
  workspaceId?: string;
  collapseRemoteEvidence?: boolean;
  remoteEvidenceThreshold?: number;
  /** Optional retained history snapshots for Inspector decision-evolution panel (N14_SURFACE). */
  snapshots?: readonly HistorySnapshotEntry[];
  snapshotCoverage?: SnapshotCoverageInfo;
  /** Explicitly include `decisionHistory` in CompiledContextData (defaults to `expandDecisions`). */
  includeDecisionHistory?: boolean;
}

export interface CompileNodeAnchorOptions {
  format?: "md" | "json";
  workspaceId?: string;
}

export interface CompileDispatchPromptOptions {
  workspaceId?: string;
  customNote?: string;
}

export interface CompiledDispatchPromptData {
  workspaceId?: string;
  graphId: string;
  graphTitle: string;
  nodeId: string;
  nodeTitle: string;
  nodeType: Node["type"];
  status: Status;
  effectiveStatus: Status;
  dispatchAnchor?: string;
  customNote?: string;
}

export interface CompiledDispatchPromptResult {
  text: string;
  data: CompiledDispatchPromptData;
  estimatedTokens: number;
}

export interface ContextNodeSummary {
  id: string;
  type: Node["type"];
  title: string;
  status: Status;
  effectiveStatus: Status;
  inheritedStatusFrom?: string;
  statusNote?: string;
  description?: string;
  conclusion?: string;
  metrics?: Metric[];
  linkedGraph?: LinkedGraph;
}

export interface ContextEvidenceEntry {
  nodeId: string;
  nodeTitle: string;
  distance: number;
  path?: string;
  url?: string;
  title?: string;
  note?: string;
}

export interface ContextNeighbor {
  id: string;
  title: string;
  type: Node["type"];
  effectiveStatus: Status;
  edgeKind: EdgeKind;
  conclusion?: string;
  linkedGraph?: LinkedGraph;
}

export interface SubtreeExternalEdge {
  innerNodeId: string;
  innerNodeTitle: string;
  externalNodeId: string;
  externalNodeTitle: string;
  externalStatus: Status;
  edgeKind: EdgeKind;
}

export interface SubtreeExternalEdges {
  incoming: SubtreeExternalEdge[];
  outgoing: SubtreeExternalEdge[];
}

export interface CompiledContextData {
  decisions?: NodeDecisions;
  decisionHistory?: DecisionHistoryData;
  workspaceId?: string;
  graphId: string;
  graphTitle: string;
  targetNodeId: string;
  goals: ContextNodeSummary[];
  decisionPath: {
    containmentChain: ContextNodeSummary[];
    upstreamDecisions: ContextNodeSummary[];
  };
  avoidConstraints: ContextNodeSummary[];
  parkedRoutes: ContextNodeSummary[];
  currentAndNeighbors: {
    target: ContextNodeSummary;
    predecessors: ContextNeighbor[];
    successors: ContextNeighbor[];
    children: ContextNodeSummary[];
    revisesIncoming: ContextNeighbor[];
    revisesOutgoing: ContextNeighbor[];
    subtreeExternalEdges: SubtreeExternalEdges;
  };
  evidencePaths: ContextEvidenceEntry[];
  truncatedSections: string[];
}

export interface CompiledContextResult {
  format: "md" | "json";
  text: string;
  data: CompiledContextData;
  estimatedTokens: number;
}

export interface CompiledNodeAnchorData {
  workspaceId?: string;
  graphId: string;
  graphTitle: string;
  targetNodeId: string;
  target: ContextNodeSummary;
  containmentChain: Array<{
    id: string;
    title: string;
    effectiveStatus: Status;
    linkedGraph?: LinkedGraph;
  }>;
  predecessors: ContextNeighbor[];
  successors: ContextNeighbor[];
  children: ContextNodeSummary[];
  revisesIncoming: ContextNeighbor[];
  revisesOutgoing: ContextNeighbor[];
  subtreeExternalEdges: SubtreeExternalEdges;
  attachments: ContextEvidenceEntry[];
}

export interface CompiledNodeAnchorResult {
  format: "md" | "json";
  text: string;
  data: CompiledNodeAnchorData;
  estimatedTokens: number;
}

export function estimateTokens(text: string): number {
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.ceil(cjk * 1.2 + other / 4);
}

function summarizeNode(
  node: Node,
  derived: ReturnType<typeof deriveGraph>
): ContextNodeSummary {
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

function formatMetricsInline(metrics?: Metric[]): string {
  if (!metrics || metrics.length === 0) return "";
  return ` [${metrics.map((m) => `${m.label}: ${m.value}`).join(" | ")}]`;
}

function linkedGraphTag(node: { linkedGraph?: LinkedGraph }): string {
  const link = node.linkedGraph;
  return link ? ` [子图谱: ${link.graphId}${link.nodeId ? `#${link.nodeId}` : ""}]` : "";
}

function normalizeWorkspaceId(workspaceId?: string): string | undefined {
  const trimmed = workspaceId?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function formatNodeMetadataLine(
  workspaceId: string | undefined,
  graphId: string,
  target: ContextNodeSummary
): string {
  const parts: string[] = [];
  if (workspaceId) {
    parts.push(`\`workspace\`: \`${workspaceId}\``);
  }
  const statusText = target.inheritedStatusFrom
    ? `${target.effectiveStatus} (inherited from ${target.inheritedStatusFrom})`
    : target.effectiveStatus;
  parts.push(`\`graphId\`: \`${graphId}\``);
  parts.push(`\`nodeId\`: \`${target.id}\``);
  parts.push(`\`type\`: \`${target.type}\``);
  parts.push(`\`status\`: \`${statusText}\``);
  return `> ${parts.join(" | ")}`;
}

export function computeSubtreeExternalEdges(
  derived: DerivedGraph,
  nodeId: string
): SubtreeExternalEdges {
  const descendantSet = derived.descendantsMap.get(nodeId);
  if (!descendantSet || descendantSet.size === 0) {
    return { incoming: [], outgoing: [] };
  }

  const subtreeSet = new Set<string>([nodeId, ...descendantSet]);
  const sortedDescendants = [...descendantSet].sort(
    (a, b) => (derived.nodeIndex.get(a) ?? 0) - (derived.nodeIndex.get(b) ?? 0)
  );

  const incoming: SubtreeExternalEdge[] = [];
  const outgoing: SubtreeExternalEdge[] = [];
  const seenIncoming = new Set<string>();
  const seenOutgoing = new Set<string>();

  for (const descId of sortedDescendants) {
    const innerNode = derived.nodeMap.get(descId);
    if (!innerNode) continue;

    for (const edge of derived.incomingEdges.get(descId) ?? []) {
      if (subtreeSet.has(edge.source)) continue;
      const extNode = derived.nodeMap.get(edge.source);
      if (!extNode) continue;
      const edgeKind: EdgeKind = edge.kind ?? "flow";
      const key = `${extNode.id}->${descId}::${edgeKind}`;
      if (seenIncoming.has(key)) continue;
      seenIncoming.add(key);
      incoming.push({
        innerNodeId: descId,
        innerNodeTitle: innerNode.title,
        externalNodeId: extNode.id,
        externalNodeTitle: extNode.title,
        externalStatus: derived.effectiveStatus.get(extNode.id) ?? "todo",
        edgeKind
      });
    }

    for (const edge of derived.outgoingEdges.get(descId) ?? []) {
      if (subtreeSet.has(edge.target)) continue;
      const extNode = derived.nodeMap.get(edge.target);
      if (!extNode) continue;
      const edgeKind: EdgeKind = edge.kind ?? "flow";
      const key = `${descId}->${extNode.id}::${edgeKind}`;
      if (seenOutgoing.has(key)) continue;
      seenOutgoing.add(key);
      outgoing.push({
        innerNodeId: descId,
        innerNodeTitle: innerNode.title,
        externalNodeId: extNode.id,
        externalNodeTitle: extNode.title,
        externalStatus: derived.effectiveStatus.get(extNode.id) ?? "todo",
        edgeKind
      });
    }
  }

  const compareEdges = (a: SubtreeExternalEdge, b: SubtreeExternalEdge): number => {
    const innerDiff =
      (derived.nodeIndex.get(a.innerNodeId) ?? 0) - (derived.nodeIndex.get(b.innerNodeId) ?? 0);
    if (innerDiff !== 0) return innerDiff;
    const extDiff =
      (derived.nodeIndex.get(a.externalNodeId) ?? 0) -
      (derived.nodeIndex.get(b.externalNodeId) ?? 0);
    if (extDiff !== 0) return extDiff;
    return a.edgeKind.localeCompare(b.edgeKind);
  };

  incoming.sort(compareEdges);
  outgoing.sort(compareEdges);

  return { incoming, outgoing };
}

function appendSubtreeExternalEdgesMarkdown(
  lines: string[],
  subtreeExternalEdges: SubtreeExternalEdges
): void {
  if (subtreeExternalEdges.incoming.length === 0 && subtreeExternalEdges.outgoing.length === 0) {
    return;
  }
  lines.push("- **子树对外边摘要（子节点跨容器连线）**：");
  for (const edge of subtreeExternalEdges.incoming) {
    lines.push(
      `  - 输入：\`${edge.externalNodeId} ${edge.externalNodeTitle} [${edge.externalStatus}]\` --\`${edge.edgeKind}\`--> \`${edge.innerNodeId} ${edge.innerNodeTitle}\``
    );
  }
  for (const edge of subtreeExternalEdges.outgoing) {
    lines.push(
      `  - 输出：\`${edge.innerNodeId} ${edge.innerNodeTitle}\` --\`${edge.edgeKind}\`--> \`${edge.externalNodeId} ${edge.externalNodeTitle} [${edge.externalStatus}]\``
    );
  }
}

const MAX_COLLAPSED_REMOTE_EVIDENCE = 10;

interface RenderMarkdownOptions {
  collapseRemoteEvidence?: boolean;
  remoteEvidenceThreshold?: number;
}

function renderMarkdown(data: CompiledContextData, renderOpts?: RenderMarkdownOptions): string {
  const lines: string[] = [];
  lines.push(`# 上下文包：${data.graphTitle}（目标节点：${data.targetNodeId}）`);
  lines.push("");
  lines.push(formatNodeMetadataLine(data.workspaceId, data.graphId, data.currentAndNeighbors.target));
  lines.push("");

  // ① 全局目标
  lines.push("## ① 全局目标");
  if (data.goals.length === 0) {
    lines.push("- （未定义 goal 节点）");
  } else {
    for (const g of data.goals) {
      lines.push(`- **${g.id} ${g.title}** \`[${g.effectiveStatus}]\``);
      if (g.description) lines.push(`  - 说明：${g.description}`);
      if (g.statusNote) lines.push(`  - 状态备注：${g.statusNote}`);
      if (g.conclusion) lines.push(`  - 结论：${g.conclusion}`);
    }
  }
  lines.push("");

  // ② 决策来路
  lines.push("## ② 决策来路");
  if (data.decisions) lines.push(...decisionMarkdown(data.decisions));
  if (data.decisionPath.containmentChain.length > 0) {
    const breadcrumb = data.decisionPath.containmentChain
      .map((n) => `${n.id} ${n.title} [${n.effectiveStatus}]${linkedGraphTag(n)}`)
      .join(" > ");
    lines.push(`- **所属层级**：${breadcrumb}`);
  }
  if (data.decisionPath.upstreamDecisions.length === 0) {
    lines.push("- **上游关键决策/里程碑**：（无）");
  } else {
    lines.push("- **上游关键决策 / 里程碑**：");
    for (const d of data.decisionPath.upstreamDecisions) {
      lines.push(
        `  - **${d.id} ${d.title}** \`[${d.type} / ${d.effectiveStatus}]\`${formatMetricsInline(d.metrics)}${linkedGraphTag(d)}`
      );
      if (d.conclusion) lines.push(`    - 结论：${d.conclusion}`);
      else if (d.description) lines.push(`    - 说明：${d.description}`);
      if (d.statusNote) lines.push(`    - 状态备注：${d.statusNote}`);
    }
  }
  lines.push("");

  // ③ 避坑约束
  lines.push("## ③ 避坑约束（已否决方案）");
  for (const item of data.decisions?.items ?? []) {
    if (item.state === "active" && item.choice === "reject") lines.push(`- [${item.id}] 已否决：${item.topic}`);
  }
  if (data.avoidConstraints.length === 0) {
    if (!data.decisions) lines.push("- （无已否决方案）");
    else lines.push("- （没有另行标记 discarded 的节点）");
  } else {
    for (const a of data.avoidConstraints) {
      lines.push(`- **${a.id} ${a.title}** \`[discarded]\``);
      if (a.statusNote) lines.push(`  - 否决原因：${a.statusNote}`);
      else if (a.conclusion) lines.push(`  - 结论：${a.conclusion}`);
    }
  }
  lines.push("");

  // ④ 可恢复路线
  lines.push("## ④ 可恢复路线（已搁置方案）");
  if (data.parkedRoutes.length === 0) {
    lines.push("- （无已搁置路线）");
  } else {
    for (const p of data.parkedRoutes) {
      const inheritTag = p.inheritedStatusFrom
        ? `（继承自 ${p.inheritedStatusFrom}，原状态 ${p.status}）`
        : "";
      lines.push(`- **${p.id} ${p.title}** \`[parked]\`${inheritTag}`);
      if (p.statusNote) lines.push(`  - 搁置原因/恢复条件：${p.statusNote}`);
    }
  }
  lines.push("");

  // ⑤ 当前任务与邻接节点
  const cur = data.currentAndNeighbors;
  lines.push("## ⑤ 当前任务与邻接节点");
  lines.push(
    `- **当前节点**：**${cur.target.id} ${cur.target.title}** \`[${cur.target.type} / ${cur.target.effectiveStatus}]\`${formatMetricsInline(cur.target.metrics)}`
  );
  if (cur.target.inheritedStatusFrom) {
    lines.push(
      `  - 状态继承：有效状态为 \`${cur.target.effectiveStatus}\`（继承自 ${cur.target.inheritedStatusFrom}，自身状态为 \`${cur.target.status}\`）`
    );
  }
  if (cur.target.description) lines.push(`  - 任务说明：${cur.target.description}`);
  if (cur.target.conclusion) lines.push(`  - 已有结论：${cur.target.conclusion}`);
  if (cur.target.statusNote) lines.push(`  - 状态备注：${cur.target.statusNote}`);
  for (const item of data.decisions?.items ?? []) lines.push(...executionMarkdown(item));
  if (cur.target.linkedGraph) {
    const { graphId, nodeId } = cur.target.linkedGraph;
    lines.push(`  - 关联子图谱：\`${graphId}\`${nodeId ? `（锚点：\`${nodeId}\`）` : ""} — 可调用 \`get_graph_overview("${graphId}")\`${nodeId ? ` 或 \`get_node_context("${graphId}", "${nodeId}")\`` : ""} 获取子图详情`);
  }

  if (cur.predecessors.length > 0) {
    lines.push("- **前置依赖**：");
    for (const p of cur.predecessors) {
      lines.push(
        `  - ${p.id} ${p.title} \`[${p.effectiveStatus} via ${p.edgeKind}]\`${linkedGraphTag(p)}${p.conclusion ? ` — ${p.conclusion}` : ""}`
      );
    }
  }
  if (cur.successors.length > 0) {
    lines.push("- **直接后续**：");
    for (const s of cur.successors) {
      lines.push(`  - ${s.id} ${s.title} \`[${s.effectiveStatus} via ${s.edgeKind}]\`${linkedGraphTag(s)}`);
    }
  }
  if (cur.children.length > 0) {
    lines.push("- **包含子节点**：");
    for (const c of cur.children) {
      lines.push(`  - ${c.id} ${c.title} \`[${c.type} / ${c.effectiveStatus}]\`${linkedGraphTag(c)}`);
    }
  }
  if (cur.revisesIncoming.length > 0) {
    lines.push("- **回流修正（输入）**：");
    for (const r of cur.revisesIncoming) {
      lines.push(`  - ${r.id} ${r.title} \`[${r.effectiveStatus}]\`${linkedGraphTag(r)}`);
    }
  }
  if (cur.revisesOutgoing.length > 0) {
    lines.push("- **回流修正（输出）**：");
    for (const r of cur.revisesOutgoing) {
      lines.push(`  - ${r.id} ${r.title} \`[${r.effectiveStatus}]\`${linkedGraphTag(r)}`);
    }
  }
  appendSubtreeExternalEdgesMarkdown(lines, cur.subtreeExternalEdges);
  lines.push("");

  // ⑥ 关联证据路径
  lines.push("## ⑥ 关联证据路径");
  const reports = data.decisions?.items.flatMap(verificationMarkdown) ?? [];
  if (data.decisions) lines.push("- 仅列本节点关联版本的证据。判断其他节点的交付条件，请从对应节点查询。");
  lines.push(...reports);
  if (data.evidencePaths.length === 0 && !reports.length) {
    lines.push("- （无挂载证据）");
  } else if (renderOpts?.collapseRemoteEvidence) {
    const threshold = Math.max(1, Math.floor(renderOpts.remoteEvidenceThreshold ?? 2));
    const nearEvidence = data.evidencePaths.filter((ev) => ev.distance < threshold);
    const remoteEvidence = data.evidencePaths.filter((ev) => ev.distance >= threshold);

    for (const ev of nearEvidence) {
      const loc = ev.path ?? ev.url ?? "";
      const titlePart = ev.title ? `${ev.title} — ` : "";
      lines.push(`- [${ev.nodeId}] ${titlePart}\`${loc}\`${ev.note ? `（${ev.note}）` : ""}`);
    }

    if (remoteEvidence.length > 0) {
      lines.push(
        `- **远端参考证据（距离 ≥ ${threshold}，已省略备注，共 ${remoteEvidence.length} 条）**：`
      );
      const visibleRemote = remoteEvidence.slice(0, MAX_COLLAPSED_REMOTE_EVIDENCE);
      for (const ev of visibleRemote) {
        const loc = ev.path ?? ev.url ?? "";
        const titlePart = ev.title ? `${ev.title} — ` : "";
        lines.push(`  - [${ev.nodeId}] ${titlePart}\`${loc}\``);
      }
      const hiddenCount = remoteEvidence.length - visibleRemote.length;
      if (hiddenCount > 0) {
        lines.push(`  - …其余 ${hiddenCount} 条远端附件已折叠，可通过 get_node_context 查看`);
      }
    }
  } else {
    for (const ev of data.evidencePaths) {
      const loc = ev.path ?? ev.url ?? "";
      const titlePart = ev.title ? `${ev.title} — ` : "";
      lines.push(`- [${ev.nodeId}] ${titlePart}\`${loc}\`${ev.note ? `（${ev.note}）` : ""}`);
    }
  }

  if (data.truncatedSections.length > 0) {
    lines.push("");
    lines.push(
      `> 注：已按 maxTokens 限制裁剪部分远端内容（涉及分段：${data.truncatedSections.join("、")}）。`
    );
  }

  return `${lines.join("\n")}\n`;
}

export function compileContext(
  graph: Graph,
  nodeId: string,
  options?: CompileContextOptions
): CompiledContextResult {
  const derived = deriveGraph(graph);
  const targetNode = derived.nodeMap.get(nodeId);
  if (!targetNode) {
    throw new Error(`Node not found in graph "${graph.id}": ${nodeId}`);
  }

  // BFS upstream from targetNode + its containment ancestors (along DAG incoming edges + parentId),
  // WITHOUT skipping parked/discarded so we can discover the full historical decision chain,
  // parked alternatives, and rejected dead-ends.
  const upstreamDistance = new Map<string, number>();
  const queue: Array<{ id: string; dist: number }> = [];

  const enqueue = (id: string, dist: number) => {
    const existing = upstreamDistance.get(id);
    if (existing !== undefined && existing <= dist) return;
    upstreamDistance.set(id, dist);
    queue.push({ id, dist });
  };

  enqueue(nodeId, 0);
  const containmentAncestors = derived.ancestorsMap.get(nodeId) ?? [];
  for (let i = 0; i < containmentAncestors.length; i++) {
    enqueue(containmentAncestors[i]!, i + 1);
  }

  let head = 0;
  while (head < queue.length) {
    const { id, dist } = queue[head++]!;

    for (const edge of derived.dagIncoming.get(id) ?? []) {
      enqueue(edge.source, dist + 1);
    }

    const parentId = derived.nodeMap.get(id)?.parentId;
    if (parentId) {
      enqueue(parentId, dist + 1);
    }

    // Also include direct children of visited decision/option containers when scanning upstream
    // so rejected/parked alternatives (like C, D, X1, X2, I) under visited decisions (B, G) are discovered.
    const node = derived.nodeMap.get(id);
    if (node && (node.type === "decision" || node.type === "option")) {
      for (const childId of derived.childrenMap.get(id) ?? []) {
        const childEff = derived.effectiveStatus.get(childId);
        if (childEff === "discarded" || childEff === "parked") {
          enqueue(childId, dist + 1);
        }
      }
    }
  }

  // Also inspect siblings of targetNode and siblings of its containment ancestors
  const siblingScopeIds = new Set<string>([nodeId, ...containmentAncestors]);
  for (const id of siblingScopeIds) {
    const parentId = derived.nodeMap.get(id)?.parentId ?? null;
    for (const sibId of derived.childrenMap.get(parentId) ?? []) {
      if (sibId === id) continue;
      const sibEff = derived.effectiveStatus.get(sibId);
      if (sibEff === "discarded" || sibEff === "parked") {
        enqueue(sibId, (upstreamDistance.get(id) ?? 0) + 1);
      }
    }
  }

  // Expand inside any upstream discarded/parked containers to surface explicit discarded dead-ends (e.g., X1, X2 inside D)
  for (const [id, dist] of [...upstreamDistance.entries()]) {
    for (const descId of derived.descendantsMap.get(id) ?? []) {
      const desc = derived.nodeMap.get(descId);
      if (desc?.status === "discarded" || desc?.status === "blocked") {
        enqueue(descId, dist + 1);
      }
    }
  }

  // ① Goals: upstream goal nodes, or fallback to all top-level goal nodes
  const goalNodes = graph.nodes.filter(
    (n) => n.type === "goal" && (upstreamDistance.has(n.id) || n.parentId === undefined)
  );
  const goals = goalNodes.map((n) => summarizeNode(n, derived));

  // ② Decision path: containment chain (top-down) + upstream decision/milestone nodes (excluding target itself)
  const containmentChain = [...containmentAncestors]
    .reverse()
    .map((id) => summarizeNode(derived.nodeMap.get(id)!, derived));

  const containmentSet = new Set(containmentAncestors);
  const upstreamDecisions = graph.nodes
    .filter(
      (n) =>
        n.id !== nodeId &&
        !containmentSet.has(n.id) &&
        upstreamDistance.has(n.id) &&
        (n.type === "decision" || n.type === "milestone")
    )
    .map((n) => summarizeNode(n, derived));

  // ③ Avoid constraints: all discovered nodes with effectiveStatus === "discarded"
  const avoidConstraints = graph.nodes
    .filter(
      (n) =>
        n.id !== nodeId &&
        upstreamDistance.has(n.id) &&
        derived.effectiveStatus.get(n.id) === "discarded"
    )
    .map((n) => summarizeNode(n, derived));

  // ④ Parked routes: discovered nodes that are explicitly parked, or notable blocked nodes inheriting parked
  const parkedRoutes = graph.nodes
    .filter((n) => {
      if (n.id === nodeId || !upstreamDistance.has(n.id)) return false;
      const eff = derived.effectiveStatus.get(n.id);
      if (eff !== "parked") return false;
      // Avoid listing every done/todo child inside an already-parked container unless it has explicit parked/blocked status
      const inheritedFrom = derived.inheritedStatusFrom.get(n.id);
      if (inheritedFrom && upstreamDistance.has(inheritedFrom)) {
        return n.status === "blocked";
      }
      return true;
    })
    .map((n) => summarizeNode(n, derived));

  // ⑤ Current node & neighbors
  const toNeighbor = (id: string, kind: EdgeKind | undefined): ContextNeighbor => {
    const n = derived.nodeMap.get(id)!;
    return {
      id: n.id,
      title: n.title,
      type: n.type,
      effectiveStatus: derived.effectiveStatus.get(n.id) ?? "todo",
      edgeKind: kind ?? "flow",
      ...(n.linkedGraph ? { linkedGraph: n.linkedGraph } : {}),
      ...(n.conclusion ? { conclusion: n.conclusion } : {})
    };
  };

  const predecessors = (derived.dagIncoming.get(nodeId) ?? []).map((e) =>
    toNeighbor(e.source, e.kind)
  );
  const successors = (derived.dagOutgoing.get(nodeId) ?? []).map((e) =>
    toNeighbor(e.target, e.kind)
  );
  const children = (derived.childrenMap.get(nodeId) ?? []).map((cid) =>
    summarizeNode(derived.nodeMap.get(cid)!, derived)
  );
  const revisesIncoming = (derived.incomingEdges.get(nodeId) ?? [])
    .filter((e) => e.kind === "revises")
    .map((e) => toNeighbor(e.source, e.kind));
  const revisesOutgoing = (derived.outgoingEdges.get(nodeId) ?? [])
    .filter((e) => e.kind === "revises")
    .map((e) => toNeighbor(e.target, e.kind));
  const subtreeExternalEdges = computeSubtreeExternalEdges(derived, nodeId);

  // ⑥ Evidence paths: sorted by distance from targetNode (closest first so truncation trims farthest first!)
  const evidenceNodeCandidates = [...upstreamDistance.entries()]
    .sort((a, b) => a[1] - b[1])
    .map(([id, distance]) => ({ node: derived.nodeMap.get(id), distance }))
    .filter(
      (entry): entry is { node: Node; distance: number } =>
        Boolean(entry.node && entry.node.attachments && entry.node.attachments.length > 0)
    );

  const seenEvidenceKeys = new Set<string>();
  const evidencePaths: ContextEvidenceEntry[] = [];
  for (const { node: n, distance } of evidenceNodeCandidates) {
    for (const att of n.attachments as Attachment[]) {
      const key = `${n.id}::${att.path ?? att.url ?? ""}`;
      if (seenEvidenceKeys.has(key)) continue;
      seenEvidenceKeys.add(key);
      evidencePaths.push({
        nodeId: n.id,
        nodeTitle: n.title,
        distance,
        ...(att.path ? { path: att.path } : {}),
        ...(att.url ? { url: att.url } : {}),
        ...(att.title ? { title: att.title } : {}),
        ...(att.note ? { note: att.note } : {})
      });
    }
  }

  const workspaceId = normalizeWorkspaceId(options?.workspaceId);

  const decisions = getNodeDecisions(graph, nodeId, options);
  const wantDecisionHistory = options?.includeDecisionHistory ?? Boolean(options?.expandDecisions);
  let decisionHistory: DecisionHistoryData | undefined;
  if (
    wantDecisionHistory &&
    graph.schemaVersion === 2 &&
    graph.records?.some((r) => r.type === "decision")
  ) {
    const compiledHistory = compileDecisionHistory(graph, {
      nodeId,
      snapshots: options?.snapshots,
      snapshotCoverage: options?.snapshotCoverage,
      fileExists: options?.fileExists
    });
    if (compiledHistory.hasDecisionHistory) {
      decisionHistory = compiledHistory;
    }
  }
  const data: CompiledContextData = {
    ...(decisions ? { decisions } : {}),
    ...(decisionHistory ? { decisionHistory } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    graphId: graph.id,
    graphTitle: graph.title,
    targetNodeId: nodeId,
    goals,
    decisionPath: {
      containmentChain,
      upstreamDecisions
    },
    avoidConstraints,
    parkedRoutes,
    currentAndNeighbors: {
      target: summarizeNode(targetNode, derived),
      predecessors,
      successors,
      children,
      revisesIncoming,
      revisesOutgoing,
      subtreeExternalEdges
    },
    evidencePaths,
    truncatedSections: []
  };

  const format = options?.format ?? "md";
  const renderOpts: RenderMarkdownOptions = {
    collapseRemoteEvidence: options?.collapseRemoteEvidence,
    remoteEvidenceThreshold: options?.remoteEvidenceThreshold
  };
  const render = (): string =>
    format === "json" ? `${JSON.stringify(data, null, 2)}\n` : renderMarkdown(data, renderOpts);

  // Enforce maxTokens truncation strictly in PRD §7.5 order: ⑥ → ④ → ②
  const maxTokens = options?.maxTokens;
  if (maxTokens !== undefined && maxTokens > 0) {
    const addTruncated = (label: string) => {
      if (!data.truncatedSections.includes(label)) {
        data.truncatedSections.push(label);
      }
    };

    // Trim ⑥ evidencePaths (farthest from target are at the end)
    while (estimateTokens(render()) > maxTokens && data.evidencePaths.length > 0) {
      data.evidencePaths.pop();
      addTruncated("⑥ 关联证据路径");
    }

    // Trim ④ parkedRoutes (farthest first: sort by distance descending on copy? Pop from start = earliest/farthest!)
    while (estimateTokens(render()) > maxTokens && data.parkedRoutes.length > 0) {
      data.parkedRoutes.shift();
      addTruncated("④ 可恢复路线");
    }

    // Trim ② upstreamDecisions (earliest/farthest first)
    while (
      estimateTokens(render()) > maxTokens &&
      data.decisionPath.upstreamDecisions.length > 0
    ) {
      data.decisionPath.upstreamDecisions.shift();
      addTruncated("② 决策来路");
    }
    // Keep conflict counts, record IDs and the lookup instruction even below
    // the minimum size of the six mandatory sections.
    while (decisions?.items.length && estimateTokens(render()) > maxTokens) {
      decisions.items.pop();
      addTruncated("② 相关记录");
    }
  }

  const text = render();
  return {
    format,
    text,
    data,
    estimatedTokens: estimateTokens(text)
  };
}

function renderNodeAnchorMarkdown(data: CompiledNodeAnchorData): string {
  const lines: string[] = [];
  const t = data.target;
  lines.push(`# 节点锚点：${t.id} ${t.title}（${data.graphTitle}）`);
  lines.push("");
  lines.push(formatNodeMetadataLine(data.workspaceId, data.graphId, t));
  lines.push("");

  if (data.containmentChain.length > 0) {
    const breadcrumb = data.containmentChain
      .map((n) => `${n.id} ${n.title} [${n.effectiveStatus}]${linkedGraphTag(n)}`)
      .join(" > ");
    lines.push(`- **所属层级**：${breadcrumb}`);
  }
  if (t.inheritedStatusFrom) {
    lines.push(
      `- **状态继承**：有效状态 \`${t.effectiveStatus}\`（继承自 ${t.inheritedStatusFrom}，自身状态 \`${t.status}\`）`
    );
  }
  if (t.metrics && t.metrics.length > 0) {
    lines.push(`- **量化指标**：${t.metrics.map((m) => `${m.label}: ${m.value}`).join(" | ")}`);
  }
  if (t.description) lines.push(`- **任务说明**：${t.description}`);
  if (t.conclusion) lines.push(`- **已有结论**：${t.conclusion}`);
  if (t.statusNote) lines.push(`- **状态备注**：${t.statusNote}`);
  if (t.linkedGraph) {
    const { graphId, nodeId } = t.linkedGraph;
    lines.push(
      `- **关联子图谱**：\`${graphId}\`${nodeId ? `（锚点：\`${nodeId}\`）` : ""}`
    );
  }

  if (data.children.length > 0) {
    lines.push("- **包含子节点**：");
    for (const c of data.children) {
      lines.push(`  - ${c.id} ${c.title} \`[${c.type} / ${c.effectiveStatus}]\`${linkedGraphTag(c)}`);
    }
  }
  if (data.predecessors.length > 0) {
    lines.push("- **前置依赖**：");
    for (const p of data.predecessors) {
      lines.push(`  - ${p.id} ${p.title} \`[${p.effectiveStatus} via ${p.edgeKind}]\`${linkedGraphTag(p)}`);
    }
  }
  if (data.successors.length > 0) {
    lines.push("- **直接后续**：");
    for (const s of data.successors) {
      lines.push(`  - ${s.id} ${s.title} \`[${s.effectiveStatus} via ${s.edgeKind}]\`${linkedGraphTag(s)}`);
    }
  }
  if (data.revisesIncoming.length > 0) {
    lines.push("- **回流修正（输入）**：");
    for (const r of data.revisesIncoming) {
      lines.push(`  - ${r.id} ${r.title} \`[${r.effectiveStatus}]\`${linkedGraphTag(r)}`);
    }
  }
  if (data.revisesOutgoing.length > 0) {
    lines.push("- **回流修正（输出）**：");
    for (const r of data.revisesOutgoing) {
      lines.push(`  - ${r.id} ${r.title} \`[${r.effectiveStatus}]\`${linkedGraphTag(r)}`);
    }
  }
  appendSubtreeExternalEdgesMarkdown(lines, data.subtreeExternalEdges);

  if (data.attachments.length > 0) {
    lines.push("- **当前节点附件**：");
    for (const ev of data.attachments) {
      const loc = ev.path ?? ev.url ?? "";
      const titlePart = ev.title ? `${ev.title} — ` : "";
      lines.push(`  - ${titlePart}\`${loc}\`${ev.note ? `（${ev.note}）` : ""}`);
    }
  }

  lines.push("", "请先调用 `get_node_context` 读取该节点的决定、待审分歧与验证缺口。");
  return `${lines.join("\n")}\n`;
}

export function compileNodeAnchor(
  graph: Graph,
  nodeId: string,
  options?: CompileNodeAnchorOptions
): CompiledNodeAnchorResult {
  const derived = deriveGraph(graph);
  const targetNode = derived.nodeMap.get(nodeId);
  if (!targetNode) {
    throw new Error(`Node not found in graph "${graph.id}": ${nodeId}`);
  }

  const toNeighbor = (id: string, kind: EdgeKind | undefined): ContextNeighbor => {
    const n = derived.nodeMap.get(id)!;
    return {
      id: n.id,
      title: n.title,
      type: n.type,
      effectiveStatus: derived.effectiveStatus.get(n.id) ?? "todo",
      edgeKind: kind ?? "flow",
      ...(n.linkedGraph ? { linkedGraph: n.linkedGraph } : {}),
      ...(n.conclusion ? { conclusion: n.conclusion } : {})
    };
  };

  const containmentAncestors = derived.ancestorsMap.get(nodeId) ?? [];
  const containmentChain = [...containmentAncestors].reverse().map((id) => {
    const n = derived.nodeMap.get(id)!;
    return {
      id: n.id,
      title: n.title,
      effectiveStatus: derived.effectiveStatus.get(n.id) ?? "todo",
      ...(n.linkedGraph ? { linkedGraph: n.linkedGraph } : {})
    };
  });

  const predecessors = (derived.dagIncoming.get(nodeId) ?? []).map((e) =>
    toNeighbor(e.source, e.kind)
  );
  const successors = (derived.dagOutgoing.get(nodeId) ?? []).map((e) =>
    toNeighbor(e.target, e.kind)
  );
  const children = (derived.childrenMap.get(nodeId) ?? []).map((cid) =>
    summarizeNode(derived.nodeMap.get(cid)!, derived)
  );
  const revisesIncoming = (derived.incomingEdges.get(nodeId) ?? [])
    .filter((e) => e.kind === "revises")
    .map((e) => toNeighbor(e.source, e.kind));
  const revisesOutgoing = (derived.outgoingEdges.get(nodeId) ?? [])
    .filter((e) => e.kind === "revises")
    .map((e) => toNeighbor(e.target, e.kind));
  const subtreeExternalEdges = computeSubtreeExternalEdges(derived, nodeId);

  const seenAttachmentKeys = new Set<string>();
  const attachments: ContextEvidenceEntry[] = [];
  for (const att of (targetNode.attachments ?? []) as Attachment[]) {
    const key = `${targetNode.id}::${att.path ?? att.url ?? ""}`;
    if (seenAttachmentKeys.has(key)) continue;
    seenAttachmentKeys.add(key);
    attachments.push({
      nodeId: targetNode.id,
      nodeTitle: targetNode.title,
      distance: 0,
      ...(att.path ? { path: att.path } : {}),
      ...(att.url ? { url: att.url } : {}),
      ...(att.title ? { title: att.title } : {}),
      ...(att.note ? { note: att.note } : {})
    });
  }

  const workspaceId = normalizeWorkspaceId(options?.workspaceId);
  const data: CompiledNodeAnchorData = {
    ...(workspaceId ? { workspaceId } : {}),
    graphId: graph.id,
    graphTitle: graph.title,
    targetNodeId: nodeId,
    target: summarizeNode(targetNode, derived),
    containmentChain,
    predecessors,
    successors,
    children,
    revisesIncoming,
    revisesOutgoing,
    subtreeExternalEdges,
    attachments
  };

  const format = options?.format ?? "md";
  const text =
    format === "json" ? `${JSON.stringify(data, null, 2)}\n` : renderNodeAnchorMarkdown(data);

  return {
    format,
    text,
    data,
    estimatedTokens: estimateTokens(text)
  };
}

export function compileDispatchPrompt(
  graph: Graph,
  nodeId: string,
  options?: CompileDispatchPromptOptions
): CompiledDispatchPromptResult {
  const derived = deriveGraph(graph);
  const targetNode = derived.nodeMap.get(nodeId);
  if (!targetNode) {
    throw new Error(`Node not found in graph "${graph.id}": ${nodeId}`);
  }

  const workspaceId = normalizeWorkspaceId(options?.workspaceId);
  const customNote = options?.customNote?.trim() || undefined;
  const target = summarizeNode(targetNode, derived);
  const dispatchAnchor = workspaceId
    ? `> \`tchain-dispatch\`: \`${workspaceId}\` / \`${graph.id}\` / \`${target.id}\``
    : undefined;

  const mcpArgs = workspaceId
    ? `workspace="${workspaceId}", graphId="${graph.id}", nodeId="${target.id}"`
    : `graphId="${graph.id}", nodeId="${target.id}"`;

  const lines: string[] = [];
  if (dispatchAnchor) {
    lines.push(dispatchAnchor);
  } else {
    lines.push(formatNodeMetadataLine(undefined, graph.id, target));
  }
  lines.push("");
  lines.push(`请推进 tchain 节点任务：**${target.id}**（${target.title}）`);
  lines.push("");
  lines.push("执行约定：");
  lines.push(
    `1. 先调用 \`tchain\` MCP 工具 \`get_node_context(${mcpArgs})\` 读取全局目标、上游决策与避坑红线，核对已审决定、待审分歧、执行图和验证缺口。`
  );
  lines.push("2. 先给出简短的接口/改动计划并按约束实现，补齐必要单元测试并运行验证。");
  lines.push(
    "3. 完成后不要直接编辑 `.tgraph.json`，请调用 `propose_graph_patch` 提交节点状态与结论更新提案，并在回复末尾附工作台审查链接。"
  );

  if (customNote) {
    lines.push("");
    lines.push("补充说明：");
    lines.push(customNote);
  }

  const text = `${lines.join("\n")}\n`;
  const data: CompiledDispatchPromptData = {
    ...(workspaceId ? { workspaceId } : {}),
    graphId: graph.id,
    graphTitle: graph.title,
    nodeId: target.id,
    nodeTitle: target.title,
    nodeType: target.type,
    status: target.status,
    effectiveStatus: target.effectiveStatus,
    ...(dispatchAnchor ? { dispatchAnchor } : {}),
    ...(customNote ? { customNote } : {})
  };

  return {
    text,
    data,
    estimatedTokens: estimateTokens(text)
  };
}
