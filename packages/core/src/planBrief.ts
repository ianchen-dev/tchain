import { normalizeAttachmentPath, normalizeIsoTimestamp } from "./canonicalize.js";
import { estimateTokens, type ContextNodeSummary } from "./context.js";
import { deriveGraph, isNonTerminalStatus } from "./derive.js";
import type { EdgeKind, Graph, LinkedGraph, Metric, Node, Status } from "./schema.js";

const DAY_MS = 86_400_000;

export class PlanningBriefError extends Error {
  readonly code: "NODE_NOT_FOUND";
  readonly hint: string;

  constructor(code: "NODE_NOT_FOUND", message: string, hint: string) {
    super(message);
    this.name = "PlanningBriefError";
    this.code = code;
    this.hint = hint;
  }
}

export interface PlanDocMeta {
  exists: boolean;
  path: string;
  updatedAt?: string;
}

export interface CompilePlanningBriefOptions {
  scopeNodeId?: string;
  format?: "md" | "json";
  maxTokens?: number;
  now?: string | Date;
  tzOffsetMinutes?: number;
  includeGuide?: boolean;
  planDoc?: PlanDocMeta;
}

export type PlanningReadiness =
  | "active"
  | "blocked"
  | "ready"
  | "following_active"
  | "waiting";

export interface PlanningTaskItem {
  id: string;
  type: Node["type"];
  title: string;
  parentId?: string;
  breadcrumb: string[];
  status: Status;
  effectiveStatus: Status;
  readiness: PlanningReadiness;
  topoLevel: number;
  directUnblockCount: number;
  transitiveUnblockCount: number;
  unblockedKeyNodes: string[];
  criticalPathDepth: number;
  lastTouchAt?: string;
  daysSinceLastTouch?: number;
  skippedPredIds?: string[];
  description?: string;
  statusNote?: string;
  metrics?: Metric[];
  linkedGraph?: LinkedGraph;
}

export interface PlanningEdgeItem {
  source: string;
  target: string;
  kind: EdgeKind;
}

export interface CompiledPlanningBriefData {
  graphId: string;
  graphTitle: string;
  planDocPath: string;
  attachedPlanNodeIds: string[];
  recommendedAttachNodeId?: string;
  scope?: {
    nodeId: string;
    title: string;
  };
  counts: {
    totalLeaves: number;
    done: number;
    active: number;
    blocked: number;
    todo: number;
    parked: number;
    discarded: number;
    ready: number;
    followingActive: number;
  };
  goals: ContextNodeSummary[];
  completedDecisions: ContextNodeSummary[];
  avoidConstraints: ContextNodeSummary[];
  parkedRoutes: ContextNodeSummary[];
  activeTasks: PlanningTaskItem[];
  blockedTasks: PlanningTaskItem[];
  readyFrontier: PlanningTaskItem[];
  followingActiveFrontier: PlanningTaskItem[];
  externalBlockers: ContextNodeSummary[];
  unfinishedTasks: PlanningTaskItem[];
  edges: PlanningEdgeItem[];
  truncatedSections: string[];
}

export interface CompiledPlanningBriefResult {
  format: "md" | "json";
  text: string;
  data: CompiledPlanningBriefData;
  estimatedTokens: number;
}

export function getCanonicalPlanPath(graphId: string): string {
  return `.thoughtchain/plans/${graphId}.md`;
}

export function findPlanAttachmentNodeIds(graph: Graph): string[] {
  const target = getCanonicalPlanPath(graph.id).toLowerCase();
  const hits: string[] = [];
  for (const node of graph.nodes) {
    if (!node.attachments || node.attachments.length === 0) continue;
    const matched = node.attachments.some((att) => {
      if (!att.path) return false;
      return normalizeAttachmentPath(att.path).toLowerCase() === target;
    });
    if (matched) {
      hits.push(node.id);
    }
  }
  return hits;
}

export function renderPlanningPlaybookGuide(params: {
  graphId: string;
  planDocPath?: string;
  attachedNodeIds?: string[];
  recommendedAttachNodeId?: string;
}): string {
  const planPath = params.planDocPath ?? getCanonicalPlanPath(params.graphId);
  const attached = params.attachedNodeIds ?? [];
  const attachHint =
    attached.length > 0
      ? `该路径已挂载在节点 \`${attached.join("`、`")}\` 的 \`attachments\` 上，后续重排只需直接覆写 \`${planPath}\`，**不要**重复提交图谱 Patch。`
      : `首次生成时，通过 \`propose_graph_patch\` 将 \`{ "path": "${planPath}", "title": "当前执行排期剧本", "note": "可随时重排覆盖的推进波次与止损剧本" }\` 追加到根节点${
          params.recommendedAttachNodeId ? ` \`${params.recommendedAttachNodeId}\`` : ""
        } 的 \`attachments\`（保留原有附件）；后续重排只需直接覆写 \`${planPath}\`。`;

  return [
    "## ⑥ 排期与落盘规约",
    "- **硬约束**：严格遵守上方 `flow` / `depends_on` 依赖顺序，绝不把下游排在未完成上游之前；不得违背已否决（`discarded`）避坑约束。",
    "- **编排策略**：",
    "  - 工程实施期图谱：按「P0 口径/预算门禁 → P1 高风险外部依赖早验证（标明关键止损点）+ 等待空窗并行内部契约 → P2 模块闭环与独立门禁 → P3 主流程汇合与零费用离线回归 → P4 真实全链冒烟与验收」分波次，文末附「建议执行节奏速览」Markdown 表格；",
    "  - 早期探索调研图谱：不强行拉成瀑布排期，改为聚焦「眼前 1–2 步最小决策验证 + 分岔条件」。",
    `- **落盘与挂载**：将完整排期剧本写入 \`${planPath}\`（**不要**把 \`plans/\` 加入 \`.gitignore\`，随 Git 同步避免空索引）。${attachHint}`,
    "- **克制改图**：不要为了记录 `P0/P1/P2` 去批量修改图谱节点的标题、说明或状态备注；仅在用户明确要求开工时，才通过 `propose_graph_patch` 将眼前立刻要做的 1–2 个节点切为 `active`。"
  ].join("\n");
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

function parseNowMs(now?: string | Date): number {
  if (now instanceof Date) {
    const ms = now.getTime();
    if (Number.isFinite(ms)) return ms;
  } else if (typeof now === "string" && now.trim().length > 0) {
    const ms = Date.parse(now);
    if (Number.isFinite(ms)) return ms;
  }
  return Date.now();
}

function getLastTouchIso(node: Node): string | undefined {
  let bestIso: string | undefined;
  let bestMs = -Infinity;
  for (const raw of [node.updatedAt, node.statusChangedAt, node.createdAt]) {
    if (!raw || raw.trim() === "") continue;
    const iso = normalizeIsoTimestamp(raw);
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && ms > bestMs) {
      bestMs = ms;
      bestIso = iso;
    }
  }
  return bestIso;
}

function formatLocalDate(iso: string, tzOffsetMinutes: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso.slice(0, 10);
  const shifted = new Date(ms + tzOffsetMinutes * 60_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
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

interface RenderMutableOptions {
  omitParkedRoutes: boolean;
  compactCompletedDecisions: boolean;
  stripDescriptionAtMinLevel: number; // Infinity means strip none
  edgeMaxTopoLevel: number; // Infinity means strip none
  includeGuide: boolean;
  planDoc?: PlanDocMeta;
  tzOffsetMinutes: number;
}

function renderMarkdown(
  data: CompiledPlanningBriefData,
  opts: RenderMutableOptions,
  truncatedSections: string[]
): string {
  const lines: string[] = [];
  const scopeLabel = data.scope ? `子树 ${data.scope.nodeId} ${data.scope.title}` : "全图";
  lines.push(`# 排期素材：${data.graphTitle}（${data.graphId}）`);
  lines.push("");
  lines.push(
    `- 范围：${scopeLabel} ｜ 叶子总计 ${data.counts.totalLeaves}（完成 ${data.counts.done} / 进行中 ${data.counts.active} / 阻塞 ${data.counts.blocked} / 待办 ${data.counts.todo} / 搁置 ${data.counts.parked} / 否决 ${data.counts.discarded}）`
  );
  lines.push(
    `- 就绪概览：立即可启动 ${data.counts.ready} ｜ 紧随进行中 ${data.counts.followingActive} ｜ 待执行总计 ${data.unfinishedTasks.length}`
  );
  if (opts.planDoc) {
    const attachText =
      data.attachedPlanNodeIds.length > 0
        ? `（已挂载于节点 ${data.attachedPlanNodeIds.join("、")}）`
        : "（尚未挂载至图谱附件）";
    if (opts.planDoc.exists) {
      const updated = opts.planDoc.updatedAt
        ? `，更新于 ${formatLocalDate(opts.planDoc.updatedAt, opts.tzOffsetMinutes)}`
        : "";
      lines.push(`- 执行剧本：已存在 \`${opts.planDoc.path}\`${updated}${attachText}`);
    } else {
      lines.push(`- 执行剧本：暂无（推荐写入 \`${opts.planDoc.path}\`${attachText}）`);
    }
  } else if (data.attachedPlanNodeIds.length > 0) {
    lines.push(
      `- 执行剧本路径：\`${data.planDocPath}\`（已挂载于节点 ${data.attachedPlanNodeIds.join("、")}）`
    );
  }
  lines.push("");

  // ① 全局目标与已拍板前提
  lines.push("## ① 全局目标与已拍板前提");
  if (data.goals.length === 0 && data.completedDecisions.length === 0) {
    lines.push("- （无）");
  } else {
    for (const g of data.goals) {
      lines.push(
        `- **[goal] ${g.id} ${g.title}** \`[${g.effectiveStatus}]\`${formatMetricsInline(g.metrics)}${linkedGraphTag(g)}`
      );
      if (g.conclusion) lines.push(`  - 结论：${g.conclusion}`);
      else if (g.description) lines.push(`  - 说明：${g.description}`);
      if (g.statusNote) lines.push(`  - 备注：${g.statusNote}`);
    }
    for (const d of data.completedDecisions) {
      const base = `- **[${d.type}] ${d.id} ${d.title}** \`[done]\`${formatMetricsInline(d.metrics)}${linkedGraphTag(d)}`;
      if (!opts.compactCompletedDecisions && d.conclusion) {
        lines.push(`${base}：${d.conclusion}`);
      } else {
        lines.push(base);
      }
    }
  }
  lines.push("");

  // ② 避坑约束与已搁置路线
  lines.push("## ② 避坑约束与已搁置路线");
  if (data.avoidConstraints.length === 0) {
    lines.push("- **已否决（避坑，0）**：（无）");
  } else {
    lines.push(`- **已否决（避坑，${data.avoidConstraints.length}）**`);
    for (const a of data.avoidConstraints) {
      const reason = a.statusNote ?? a.conclusion ?? a.description ?? "（未填写否决原因）";
      lines.push(`  - **${a.id} ${a.title}**：${reason}`);
    }
  }
  if (!opts.omitParkedRoutes) {
    if (data.parkedRoutes.length === 0) {
      lines.push("- **已搁置（0）**：（无）");
    } else {
      lines.push(`- **已搁置（${data.parkedRoutes.length}）**`);
      for (const p of data.parkedRoutes) {
        const reason = p.statusNote ?? p.description ?? "（未填写搁置原因）";
        lines.push(`  - **${p.id} ${p.title}**：${reason}`);
      }
    }
  }
  lines.push("");

  // ③ 当前态焦点
  lines.push("## ③ 当前态焦点（进行中 / 阻塞 / 就绪前沿）");
  if (data.unfinishedTasks.length === 0) {
    lines.push("- 当前范围内无待执行任务（全部已完成或已搁置/否决）。");
  } else {
    const renderFocusTask = (item: PlanningTaskItem) => {
      const pathText = item.breadcrumb.length > 0 ? `（路径：\`${item.breadcrumb.join(" > ")}\`）` : "";
      const touchText =
        item.lastTouchAt !== undefined && item.daysSinceLastTouch !== undefined
          ? ` \`上次更新于 ${formatLocalDate(item.lastTouchAt, opts.tzOffsetMinutes)}（${item.daysSinceLastTouch} 天前）\``
          : "";
      lines.push(
        `  - **${item.id} ${item.title}**${pathText} ${formatTopoTag(item)}${touchText}${linkedGraphTag(item)}`
      );
      if (item.statusNote) lines.push(`    - 备注：${item.statusNote}`);
      if (item.skippedPredIds && item.skippedPredIds.length > 0) {
        lines.push(`    - 提示：存在已搁置/已否决前置 ${item.skippedPredIds.join("、")}`);
      }
    };

    lines.push(`- **进行中（${data.activeTasks.length}）**${data.activeTasks.length === 0 ? "：（无）" : ""}`);
    for (const item of data.activeTasks) renderFocusTask(item);

    lines.push(`- **阻塞中（${data.blockedTasks.length}）**${data.blockedTasks.length === 0 ? "：（无）" : ""}`);
    for (const item of data.blockedTasks) renderFocusTask(item);

    lines.push(
      `- **立即可启动前沿（${data.readyFrontier.length}，前置全部已完成）**${
        data.readyFrontier.length === 0 ? "：（无）" : ""
      }`
    );
    for (const item of data.readyFrontier) renderFocusTask(item);

    if (data.followingActiveFrontier.length > 0) {
      lines.push(
        `- **紧随当前进行中的下一步（${data.followingActiveFrontier.length}，前置为进行中叶子）**`
      );
      for (const item of data.followingActiveFrontier) renderFocusTask(item);
    }

    if (data.externalBlockers.length > 0) {
      lines.push(`- **子树外部未完成前置依赖（${data.externalBlockers.length}）**`);
      for (const b of data.externalBlockers) {
        lines.push(`  - **${b.id} ${b.title}** \`[${b.effectiveStatus}]\`${b.statusNote ? `：${b.statusNote}` : ""}`);
      }
    }
  }
  lines.push("");

  // ④ 未完成任务明细（按所属容器分组）
  lines.push(`## ④ 未完成任务明细（${data.unfinishedTasks.length}）`);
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
        if (item.description && item.topoLevel < opts.stripDescriptionAtMinLevel) {
          lines.push(`  - 说明：${item.description}`);
        }
        if (item.statusNote) {
          lines.push(`  - 状态备注：${item.statusNote}`);
        }
      }
    }
  }
  lines.push("");

  // ⑤ 未完成依赖边表
  const topoById = new Map(data.unfinishedTasks.map((t) => [t.id, t.topoLevel]));
  const visibleEdges = data.edges.filter((edge) => {
    if (!Number.isFinite(opts.edgeMaxTopoLevel)) return true;
    const srcLv = topoById.get(edge.source) ?? 0;
    const tgtLv = topoById.get(edge.target) ?? 0;
    return Math.min(srcLv, tgtLv) <= opts.edgeMaxTopoLevel;
  });
  lines.push(`## ⑤ 未完成依赖边表（${visibleEdges.length}${visibleEdges.length < data.edges.length ? `/${data.edges.length}` : ""}）`);
  if (visibleEdges.length === 0) {
    lines.push("- （无）");
  } else {
    for (const edge of visibleEdges) {
      lines.push(`- \`${edge.source} -> ${edge.target}\` (${edge.kind})`);
    }
  }

  if (opts.includeGuide) {
    lines.push("");
    lines.push(
      renderPlanningPlaybookGuide({
        graphId: data.graphId,
        planDocPath: opts.planDoc?.path ?? data.planDocPath,
        attachedNodeIds: data.attachedPlanNodeIds,
        recommendedAttachNodeId: data.recommendedAttachNodeId
      })
    );
  }

  if (truncatedSections.length > 0) {
    lines.push("");
    lines.push(`> 注：受 maxTokens 预算限制，以下分段已按低优先级裁剪：${truncatedSections.join("、")}。`);
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

export function compilePlanningBrief(
  graph: Graph,
  options?: CompilePlanningBriefOptions
): CompiledPlanningBriefResult {
  const format = options?.format ?? "md";
  const maxTokens = options?.maxTokens;
  const includeGuide = options?.includeGuide ?? true;
  const nowMs = parseNowMs(options?.now);
  const tzOffsetMinutes =
    options?.tzOffsetMinutes ?? -new Date(nowMs).getTimezoneOffset();

  const derived = deriveGraph(graph);

  // 1. Validate optional scopeNodeId
  let scope: { nodeId: string; title: string } | undefined;
  const scopedNodeIds = new Set<string>();
  if (options?.scopeNodeId) {
    const scopeNode = derived.nodeMap.get(options.scopeNodeId);
    if (!scopeNode) {
      throw new PlanningBriefError(
        "NODE_NOT_FOUND",
        `目标节点不存在：${options.scopeNodeId}`,
        "请传入当前图谱中存在的节点 ID，或省略 nodeId 以编译全图排期素材"
      );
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
  const counts = {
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

  // Helper: unfinished leaf descendants of a container (globally)
  const containerUnfinishedLeaves = (containerId: string): string[] => {
    const out: string[] = [];
    for (const descId of derived.descendantsMap.get(containerId) ?? []) {
      if (globalUnfinishedLeaves.has(descId)) {
        out.push(descId);
      }
    }
    return out;
  };

  // 3. Build induced DAG over U and determine readiness + external blockers
  const inducedPreds = new Map<string, Set<string>>();
  const inducedSuccs = new Map<string, Set<string>>();
  for (const leaf of unfinishedLeaves) {
    inducedPreds.set(leaf.id, new Set<string>());
    inducedSuccs.set(leaf.id, new Set<string>());
  }

  const readinessMap = new Map<string, PlanningReadiness>();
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
        const subUnfinished = containerUnfinishedLeaves(predId);
        if (subUnfinished.length === 0) {
          // Container has no remaining unfinished leaves -> satisfied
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

  // 4. Compute deterministic graph-theoretic metrics with cycle guards
  const topoMemo = new Map<string, number>();
  const getTopoLevel = (id: string, visiting: Set<string>): number => {
    const cached = topoMemo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let maxPred = -1;
    for (const pred of inducedPreds.get(id) ?? []) {
      const lv = getTopoLevel(pred, visiting);
      if (lv > maxPred) maxPred = lv;
    }
    visiting.delete(id);
    const level = maxPred + 1;
    topoMemo.set(id, level);
    return level;
  };

  const depthMemo = new Map<string, number>();
  const getCriticalDepth = (id: string, visiting: Set<string>): number => {
    const cached = depthMemo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let maxSucc = -1;
    for (const succ of inducedSuccs.get(id) ?? []) {
      const d = getCriticalDepth(succ, visiting);
      if (d > maxSucc) maxSucc = d;
    }
    visiting.delete(id);
    const depth = maxSucc + 1;
    depthMemo.set(id, depth);
    return depth;
  };

  const getTransitiveUnblock = (startId: string): { count: number; keyNodes: string[] } => {
    const visited = new Set<string>();
    const queue = [...(inducedSuccs.get(startId) ?? [])];
    for (const s of queue) visited.add(s);
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++]!;
      for (const nxt of inducedSuccs.get(cur) ?? []) {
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
  };

  // 5. Build PlanningTaskItem list in model order
  const unfinishedTasks: PlanningTaskItem[] = unfinishedLeaves.map((node) => {
    const ancestors = [...(derived.ancestorsMap.get(node.id) ?? [])].reverse();
    const breadcrumb = ancestors.map((ancId) => {
      const anc = derived.nodeMap.get(ancId);
      return anc ? `${anc.id} ${anc.title}` : ancId;
    });
    const status = derived.resolvedStatus.get(node.id) ?? node.status ?? "todo";
    const effectiveStatus = derived.effectiveStatus.get(node.id) ?? status;
    const topoLevel = getTopoLevel(node.id, new Set<string>());
    const criticalPathDepth = getCriticalDepth(node.id, new Set<string>());
    const directUnblockCount = inducedSuccs.get(node.id)?.size ?? 0;
    const transitive = getTransitiveUnblock(node.id);
    const lastTouchAt = getLastTouchIso(node);
    const daysSinceLastTouch =
      lastTouchAt !== undefined
        ? Math.max(0, Math.floor((nowMs - Date.parse(lastTouchAt)) / DAY_MS))
        : undefined;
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
      topoLevel,
      directUnblockCount,
      transitiveUnblockCount: transitive.count,
      unblockedKeyNodes: transitive.keyNodes,
      criticalPathDepth,
      ...(lastTouchAt ? { lastTouchAt } : {}),
      ...(daysSinceLastTouch !== undefined ? { daysSinceLastTouch } : {}),
      ...(skippedPredIds ? { skippedPredIds } : {}),
      ...(node.description ? { description: node.description } : {}),
      ...(node.statusNote ? { statusNote: node.statusNote } : {}),
      ...(node.metrics && node.metrics.length > 0 ? { metrics: node.metrics } : {}),
      ...(node.linkedGraph ? { linkedGraph: node.linkedGraph } : {})
    };
  });

  // 6. Partition & deterministic sorting for focus buckets
  const byImpact = (a: PlanningTaskItem, b: PlanningTaskItem): number => {
    if (b.criticalPathDepth !== a.criticalPathDepth) {
      return b.criticalPathDepth - a.criticalPathDepth;
    }
    if (b.transitiveUnblockCount !== a.transitiveUnblockCount) {
      return b.transitiveUnblockCount - a.transitiveUnblockCount;
    }
    if (a.topoLevel !== b.topoLevel) {
      return a.topoLevel - b.topoLevel;
    }
    return (derived.nodeIndex.get(a.id) ?? 0) - (derived.nodeIndex.get(b.id) ?? 0);
  };

  const byOldestTouch = (a: PlanningTaskItem, b: PlanningTaskItem): number => {
    const aMs = a.lastTouchAt ? Date.parse(a.lastTouchAt) : Infinity;
    const bMs = b.lastTouchAt ? Date.parse(b.lastTouchAt) : Infinity;
    if (aMs !== bMs) return aMs - bMs;
    return byImpact(a, b);
  };

  const activeTasks = unfinishedTasks
    .filter((t) => t.readiness === "active")
    .sort(byImpact);
  const blockedTasks = unfinishedTasks
    .filter((t) => t.readiness === "blocked")
    .sort(byOldestTouch);
  const readyFrontier = unfinishedTasks
    .filter((t) => t.readiness === "ready")
    .sort(byImpact);
  const followingActiveFrontier = unfinishedTasks
    .filter((t) => t.readiness === "following_active")
    .sort(byImpact);

  // 7. Collect goals, completed decisions, avoid constraints, parked routes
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

  // 8. Collect raw edges touching any unfinished node or container with unfinished descendants
  const relevantNodeOrContainer = new Set<string>(unfinishedSet);
  for (const leaf of unfinishedLeaves) {
    for (const anc of derived.ancestorsMap.get(leaf.id) ?? []) {
      relevantNodeOrContainer.add(anc);
    }
  }
  const edges: PlanningEdgeItem[] = graph.edges
    .filter(
      (e) =>
        relevantNodeOrContainer.has(e.source) && relevantNodeOrContainer.has(e.target)
    )
    .map((e) => ({
      source: e.source,
      target: e.target,
      kind: e.kind ?? "flow"
    }));

  // 9. Plan path & recommended attachment anchor
  const planDocPath = options?.planDoc?.path ?? getCanonicalPlanPath(graph.id);
  const attachedPlanNodeIds = findPlanAttachmentNodeIds(graph);
  const topGoal = graph.nodes.find((n) => !n.parentId && n.type === "goal");
  const recommendedAttachNodeId =
    scope?.nodeId ?? topGoal?.id ?? graph.nodes.find((n) => !n.parentId)?.id ?? graph.nodes[0]?.id;

  const data: CompiledPlanningBriefData = {
    graphId: graph.id,
    graphTitle: graph.title,
    planDocPath,
    attachedPlanNodeIds,
    ...(recommendedAttachNodeId ? { recommendedAttachNodeId } : {}),
    ...(scope ? { scope } : {}),
    counts,
    goals,
    completedDecisions,
    avoidConstraints,
    parkedRoutes,
    activeTasks,
    blockedTasks,
    readyFrontier,
    followingActiveFrontier,
    externalBlockers,
    unfinishedTasks,
    edges,
    truncatedSections: []
  };

  // 10. Render Markdown with optional maxTokens budget truncation
  const renderOpts: RenderMutableOptions = {
    omitParkedRoutes: false,
    compactCompletedDecisions: false,
    stripDescriptionAtMinLevel: Infinity,
    edgeMaxTopoLevel: Infinity,
    includeGuide,
    planDoc: options?.planDoc,
    tzOffsetMinutes
  };

  const truncatedSections: string[] = [];
  let mdText = renderMarkdown(data, renderOpts, truncatedSections);

  if (maxTokens && maxTokens > 0 && estimateTokens(mdText) > maxTokens) {
    // Step 1: omit parked routes
    if (data.parkedRoutes.length > 0) {
      renderOpts.omitParkedRoutes = true;
      truncatedSections.push("② 已搁置路线");
      mdText = renderMarkdown(data, renderOpts, truncatedSections);
    }

    // Step 2: compact completed decisions
    if (estimateTokens(mdText) > maxTokens && data.completedDecisions.some((d) => Boolean(d.conclusion))) {
      renderOpts.compactCompletedDecisions = true;
      truncatedSections.push("① 已拍板前提结论");
      mdText = renderMarkdown(data, renderOpts, truncatedSections);
    }

    // Step 3: progressively strip descriptions from highest topoLevel downward
    if (estimateTokens(mdText) > maxTokens && data.unfinishedTasks.length > 0) {
      const levels = [...new Set(data.unfinishedTasks.map((t) => t.topoLevel))].sort((a, b) => b - a);
      let strippedAny = false;
      for (const lv of levels) {
        if (estimateTokens(mdText) <= maxTokens) break;
        renderOpts.stripDescriptionAtMinLevel = lv;
        strippedAny = true;
        mdText = renderMarkdown(
          data,
          renderOpts,
          strippedAny && !truncatedSections.includes("④ 远端任务说明")
            ? [...truncatedSections, "④ 远端任务说明"]
            : truncatedSections
        );
      }
      if (strippedAny && !truncatedSections.includes("④ 远端任务说明")) {
        truncatedSections.push("④ 远端任务说明");
      }
    }

    // Step 4: progressively trim edges from highest topoLevel downward
    if (estimateTokens(mdText) > maxTokens && data.edges.length > 0) {
      const levels = [...new Set(data.unfinishedTasks.map((t) => t.topoLevel))].sort((a, b) => b - a);
      let trimmedEdges = false;
      for (const lv of levels) {
        if (estimateTokens(mdText) <= maxTokens) break;
        renderOpts.edgeMaxTopoLevel = Math.max(0, lv - 1);
        trimmedEdges = true;
        mdText = renderMarkdown(
          data,
          renderOpts,
          trimmedEdges && !truncatedSections.includes("⑤ 远端依赖边")
            ? [...truncatedSections, "⑤ 远端依赖边"]
            : truncatedSections
        );
      }
      if (trimmedEdges && !truncatedSections.includes("⑤ 远端依赖边")) {
        truncatedSections.push("⑤ 远端依赖边");
      }
    }

    data.truncatedSections = [...truncatedSections];
    mdText = renderMarkdown(data, renderOpts, truncatedSections);
  }

  const finalText = format === "json" ? `${JSON.stringify(data, null, 2)}\n` : mdText;
  return {
    format,
    text: finalText,
    data,
    estimatedTokens: estimateTokens(finalText)
  };
}
