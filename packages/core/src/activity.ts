import { estimateTokens } from "./context.js";
import { decisionSources } from "./decisionContext.js";
import {
  ATTRIBUTION_LABELS,
  compileDecisionHistory,
  type DecisionEffectEntry,
  type DecisionVersionHistory,
  type DeduplicatedImplementedSummary,
  type HistorySnapshotEntry,
  type ReasonStatus,
  type SnapshotCoverageInfo,
  type VerificationSummary,
  type WindowDecisionEntry
} from "./decisionHistory.js";
import { deriveGraph } from "./derive.js";
import { computeFocus } from "./focus.js";
import type { GraphRecord } from "./recordSchema.js";
import type { Attachment, Graph, Metric, Node, Status } from "./schema.js";

const DEFAULT_TIME_RANGE_HINT =
  "支持格式：since 可填 <N>h / <N>d / <N>w（如 24h、7d、4w）、this-week、last-week、YYYY-MM-DD 或带时区的 ISO-8601；until 可填 YYYY-MM-DD 或带时区的 ISO-8601，且需满足 since <= until。";

export class ActivityTimeRangeError extends Error {
  readonly code = "INVALID_TIME_RANGE" as const;
  readonly hint: string;

  constructor(message: string, hint = DEFAULT_TIME_RANGE_HINT) {
    super(message);
    this.name = "ActivityTimeRangeError";
    this.hint = hint;
  }
}

export interface ActivityWindow {
  sinceIso: string;
  untilIso: string;
  nowIso: string;
  sinceExpr: string;
  untilExpr?: string;
  tzOffsetMinutes: number;
}

export type ActivityAudience = "leader" | "agent";

export interface CompileActivityOptions {
  since?: string;
  until?: string;
  now?: string | Date;
  tzOffsetMinutes?: number;
  format?: "md" | "json";
  maxTokens?: number;
  includeNext?: boolean;
  /** Wording mode for key tradeoffs: "leader" (default, no attribution jargon) or "agent" (includes attribution tiers). */
  audience?: ActivityAudience;
  /** Optional retained history snapshots for decision evolution & concurrent diff checks. */
  snapshots?: readonly HistorySnapshotEntry[];
  snapshotCoverage?: SnapshotCoverageInfo;
  fileExists?: (path: string) => boolean;
}

export interface ActivityTradeoffReviewCue {
  kind: "missing_or_restatement_reason";
  decisionId: string;
  topic: string;
  reasonStatus: "missing" | "restatement";
  message: string;
}

export interface ActivityKeyTradeoffItem {
  topicKey: string;
  topic: string;
  scope: string;
  decisionId: string;
  versionNumber: number;
  changeKind: "new" | "revised" | "rejected";
  source: GraphRecord["source"];
  statement: string;
  previousStatement?: string;
  choice: "accept" | "reject";
  needsChanges: boolean;
  sync: DecisionVersionHistory["sync"];
  hasConflict: boolean;
  occurredAt?: string;
  recordedAt: string;
  implementedAt?: string;
  reason?: string;
  reasonStatus: ReasonStatus;
  reasonText: string;
  basisOnlyEstimates: boolean;
  effectText: string;
  verificationText: string;
  effects: DecisionEffectEntry[];
  verification: VerificationSummary;
}

export interface ActivityKeyTradeoffs {
  audience: ActivityAudience;
  counts: {
    decided: number;
    backfilled: number;
    implemented: number;
    total: number;
    conflictOrPending: number;
  };
  buckets: {
    decided: ActivityKeyTradeoffItem[];
    backfilled: ActivityKeyTradeoffItem[];
    implemented: ActivityKeyTradeoffItem[];
  };
  truncatedCounts: {
    decided: number;
    backfilled: number;
    implemented: number;
  };
  deduplicatedEffects: DeduplicatedImplementedSummary;
  reviewCues: ActivityTradeoffReviewCue[];
}

export interface ActivityNodeItem {
  id: string;
  type: Node["type"];
  title: string;
  breadcrumb: string[];
  status: Status;
  effectiveStatus: Status;
  eventAt?: string;
  daysSinceLastTouch?: number;
  tags: string[];
  description?: string;
  conclusion?: string;
  statusNote?: string;
  metrics?: Metric[];
  attachments?: Attachment[];
}

export interface CompiledActivityData {
  graphId: string;
  graphTitle: string;
  window: ActivityWindow;
  coverage: {
    totalNodes: number;
    timestampedNodes: number;
    untrackedNodes: number;
  };
  counts: {
    done: number;
    progressed: number;
    blockedOrParkedOrDiscarded: number;
    discarded: number;
    created: number;
    ongoingBlocked: number;
    ongoingActiveUntouched: number;
    nextReady: number;
  };
  sections: {
    done: ActivityNodeItem[];
    progressed: ActivityNodeItem[];
    blockedOrParkedOrDiscarded: ActivityNodeItem[];
    created: ActivityNodeItem[];
    ongoingBlocked: ActivityNodeItem[];
    ongoingActiveUntouched: ActivityNodeItem[];
    nextReady: ActivityNodeItem[];
  };
  keyTradeoffs?: ActivityKeyTradeoffs;
  truncatedSections: string[];
}

export interface CompiledActivityResult {
  format: "md" | "json";
  text: string;
  data: CompiledActivityData;
  estimatedTokens: number;
}

export interface SkippedGraphNotice {
  id: string;
  file: string;
  reason: string;
}

export interface CompiledWorkspaceActivityData {
  window: ActivityWindow;
  graphCount: number;
  graphs: CompiledActivityData[];
  skippedGraphs?: SkippedGraphNotice[];
  truncatedSections: string[];
}

export interface CompiledWorkspaceActivityResult {
  format: "md" | "json";
  text: string;
  data: CompiledWorkspaceActivityData;
  estimatedTokens: number;
}

export interface CompileWorkspaceActivityOptions extends CompileActivityOptions {
  skippedGraphs?: SkippedGraphNotice[];
  snapshotsByGraph?: Readonly<
    Record<
      string,
      {
        snapshots: readonly HistorySnapshotEntry[];
        snapshotCoverage?: SnapshotCoverageInfo;
      }
    >
  >;
}

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const LOCAL_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const RELATIVE_RE = /^([1-9]\d*)([hdw])$/i;
const STRICT_ISO_RE =
  /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;

const NEGATIVE_STATUSES = new Set<Status>(["blocked", "parked", "discarded"]);

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function parseStrictIsoMs(raw: string, label: string): number {
  const m = STRICT_ISO_RE.exec(raw);
  if (!m) {
    throw new ActivityTimeRangeError(`无法解析 ${label} 的 ISO-8601 时间格式：${raw}`);
  }
  const year = Number.parseInt(m[1]!, 10);
  const month = Number.parseInt(m[2]!, 10);
  const day = Number.parseInt(m[3]!, 10);
  const hour = Number.parseInt(m[4]!, 10);
  const minute = Number.parseInt(m[5]!, 10);
  const second = m[6] !== undefined ? Number.parseInt(m[6], 10) : 0;

  if (!isValidCalendarDate(year, month, day)) {
    throw new ActivityTimeRangeError(`日期不存在（${label}）：${raw}`);
  }
  if (hour > 23 || minute > 59 || second > 59) {
    throw new ActivityTimeRangeError(`时间部分非法（${label}）：${raw}`);
  }
  if (m[8] !== undefined) {
    const offHour = Number.parseInt(m[9]!, 10);
    const offMin = Number.parseInt(m[10]!, 10);
    if (offHour > 14 || offMin > 59 || (offHour === 14 && offMin > 0)) {
      throw new ActivityTimeRangeError(`时区偏移超出合法范围（${label}）：${raw}`);
    }
  }

  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) {
    throw new ActivityTimeRangeError(`无效的 ISO-8601 时间（${label}）：${raw}`);
  }
  return ms;
}

function parseLocalDateMs(
  raw: string,
  offsetMs: number,
  boundary: "start" | "end",
  label: string
): number | null {
  const m = LOCAL_DATE_RE.exec(raw);
  if (!m) return null;
  const year = Number.parseInt(m[1]!, 10);
  const month = Number.parseInt(m[2]!, 10);
  const day = Number.parseInt(m[3]!, 10);
  if (!isValidCalendarDate(year, month, day)) {
    throw new ActivityTimeRangeError(`日期不存在（${label}）：${raw}`);
  }
  const utcMs =
    boundary === "start"
      ? Date.UTC(year, month - 1, day, 0, 0, 0, 0)
      : Date.UTC(year, month - 1, day, 23, 59, 59, 999);
  return utcMs - offsetMs;
}

function parseUntilExpr(raw: string, offsetMs: number): number {
  const localEnd = parseLocalDateMs(raw, offsetMs, "end", "until");
  if (localEnd !== null) return localEnd;
  if (STRICT_ISO_RE.test(raw)) {
    return parseStrictIsoMs(raw, "until");
  }
  throw new ActivityTimeRangeError(`无法识别的 until 时间参数：${raw}`);
}

export function parseActivityWindow(opts?: {
  since?: string;
  until?: string;
  now?: string | Date;
  tzOffsetMinutes?: number;
}): ActivityWindow {
  let nowMs: number;
  if (opts?.now === undefined) {
    nowMs = Date.now();
  } else if (opts.now instanceof Date) {
    nowMs = opts.now.getTime();
    if (!Number.isFinite(nowMs)) {
      throw new ActivityTimeRangeError("无效的基准时间 now");
    }
  } else if (typeof opts.now === "string") {
    nowMs = parseStrictIsoMs(opts.now.trim(), "now");
  } else {
    throw new ActivityTimeRangeError("无效的基准时间 now");
  }

  let tzOffsetMinutes: number;
  if (opts?.tzOffsetMinutes !== undefined) {
    if (
      typeof opts.tzOffsetMinutes !== "number" ||
      !Number.isFinite(opts.tzOffsetMinutes) ||
      Math.abs(opts.tzOffsetMinutes) > 14 * 60
    ) {
      throw new ActivityTimeRangeError(`非法的时区偏移 tzOffsetMinutes：${String(opts.tzOffsetMinutes)}`);
    }
    const truncated = Math.trunc(opts.tzOffsetMinutes);
    tzOffsetMinutes = truncated === 0 ? 0 : truncated;
  } else {
    const raw = -new Date(nowMs).getTimezoneOffset();
    tzOffsetMinutes = raw === 0 ? 0 : raw;
  }
  const offsetMs = tzOffsetMinutes * 60_000;

  if (opts?.since !== undefined && opts.since.trim() === "") {
    throw new ActivityTimeRangeError("since 参数不能为空字符串");
  }
  const sinceRaw = (opts?.since ?? "7d").trim();
  const untilRaw = opts?.until?.trim() || undefined;

  const localNow = new Date(nowMs + offsetMs);
  const daysSinceMonday = (localNow.getUTCDay() + 6) % 7; // Mon=0 .. Sun=6
  const thisWeekMondayMs =
    Date.UTC(
      localNow.getUTCFullYear(),
      localNow.getUTCMonth(),
      localNow.getUTCDate() - daysSinceMonday,
      0,
      0,
      0,
      0
    ) - offsetMs;

  let sinceMs: number;
  let untilMs: number;
  let sinceExpr = sinceRaw;

  const lowerSince = sinceRaw.toLowerCase();
  const relMatch = RELATIVE_RE.exec(sinceRaw);

  if (lowerSince === "last-week") {
    sinceExpr = "last-week";
    sinceMs = thisWeekMondayMs - 7 * DAY_MS;
    untilMs = untilRaw ? parseUntilExpr(untilRaw, offsetMs) : thisWeekMondayMs - 1;
  } else if (lowerSince === "this-week") {
    sinceExpr = "this-week";
    sinceMs = thisWeekMondayMs;
    untilMs = untilRaw ? parseUntilExpr(untilRaw, offsetMs) : nowMs;
  } else if (relMatch) {
    const n = Number.parseInt(relMatch[1]!, 10);
    const unit = relMatch[2]!.toLowerCase();
    sinceExpr = `${n}${unit}`;
    untilMs = untilRaw ? parseUntilExpr(untilRaw, offsetMs) : nowMs;
    const stepMs = unit === "h" ? HOUR_MS : unit === "d" ? DAY_MS : 7 * DAY_MS;
    sinceMs = untilMs - n * stepMs;
  } else {
    const localStart = parseLocalDateMs(sinceRaw, offsetMs, "start", "since");
    if (localStart !== null) {
      sinceMs = localStart;
      untilMs = untilRaw ? parseUntilExpr(untilRaw, offsetMs) : nowMs;
    } else if (STRICT_ISO_RE.test(sinceRaw)) {
      sinceMs = parseStrictIsoMs(sinceRaw, "since");
      untilMs = untilRaw ? parseUntilExpr(untilRaw, offsetMs) : nowMs;
    } else {
      throw new ActivityTimeRangeError(`无法识别的 since 时间参数：${sinceRaw}`);
    }
  }

  if (sinceMs > untilMs) {
    throw new ActivityTimeRangeError("开始时间晚于结束时间（since > until）");
  }

  return {
    sinceIso: new Date(sinceMs).toISOString(),
    untilIso: new Date(untilMs).toISOString(),
    nowIso: new Date(nowMs).toISOString(),
    sinceExpr,
    ...(untilRaw ? { untilExpr: untilRaw } : {}),
    tzOffsetMinutes
  };
}

function parseNodeTimestampMs(raw: string | undefined): number | undefined {
  if (!raw || raw.trim() === "") return undefined;
  const ms = Date.parse(raw.trim());
  return Number.isFinite(ms) ? ms : undefined;
}

function formatOffsetLabel(tzOffsetMinutes: number): string {
  const sign = tzOffsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(tzOffsetMinutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `${sign}${pad2(h)}:${pad2(m)}`;
}

function formatLocalDate(iso: string, tzOffsetMinutes: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const d = new Date(ms + tzOffsetMinutes * 60_000);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function formatLocalDateTime(iso: string, tzOffsetMinutes: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const d = new Date(ms + tzOffsetMinutes * 60_000);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(
    d.getUTCHours()
  )}:${pad2(d.getUTCMinutes())}`;
}

function describeWindowShortcut(window: ActivityWindow): string | null {
  if (window.untilExpr) return null;
  if (window.sinceExpr === "this-week") return "本周";
  if (window.sinceExpr === "last-week") return "上周";
  const m = RELATIVE_RE.exec(window.sinceExpr);
  if (!m) return null;
  const n = m[1]!;
  const unit = m[2]!.toLowerCase();
  if (unit === "h") return `近 ${n} 小时`;
  if (unit === "d") return `近 ${n} 天`;
  return `近 ${n} 周`;
}

function formatWindowLine(window: ActivityWindow): string {
  const startStr = formatLocalDateTime(window.sinceIso, window.tzOffsetMinutes);
  const endStr = formatLocalDateTime(window.untilIso, window.tzOffsetMinutes);
  const offsetStr = formatOffsetLabel(window.tzOffsetMinutes);
  const shortcut = describeWindowShortcut(window);
  return `${startStr} ~ ${endStr} (${offsetStr}${shortcut ? `，${shortcut}` : ""})`;
}

function toNodeItem(
  node: Node,
  derived: ReturnType<typeof deriveGraph>,
  opts: {
    eventAt?: string;
    daysSinceLastTouch?: number;
    tags?: string[];
  }
): ActivityNodeItem {
  const status = derived.resolvedStatus.get(node.id) ?? node.status ?? "todo";
  const effectiveStatus = derived.effectiveStatus.get(node.id) ?? status;
  const ancestors = [...(derived.ancestorsMap.get(node.id) ?? [])].reverse();
  const breadcrumb = ancestors.map((ancId) => {
    const anc = derived.nodeMap.get(ancId);
    return anc ? `${anc.id} ${anc.title}` : ancId;
  });

  return {
    id: node.id,
    type: node.type,
    title: node.title,
    breadcrumb,
    status,
    effectiveStatus,
    ...(opts.eventAt ? { eventAt: opts.eventAt } : {}),
    ...(opts.daysSinceLastTouch !== undefined
      ? { daysSinceLastTouch: opts.daysSinceLastTouch }
      : {}),
    tags: opts.tags ?? [],
    ...(node.description ? { description: node.description } : {}),
    ...(node.conclusion ? { conclusion: node.conclusion } : {}),
    ...(node.statusNote ? { statusNote: node.statusNote } : {}),
    ...(node.metrics && node.metrics.length > 0 ? { metrics: node.metrics } : {}),
    ...(node.attachments && node.attachments.length > 0
      ? { attachments: node.attachments }
      : {})
  };
}

function sortDescByEventAt(
  items: ActivityNodeItem[],
  nodeIndex: Map<string, number>
): ActivityNodeItem[] {
  return [...items].sort((a, b) => {
    const ta = a.eventAt ? Date.parse(a.eventAt) : -Infinity;
    const tb = b.eventAt ? Date.parse(b.eventAt) : -Infinity;
    if (ta !== tb) return tb - ta;
    return (nodeIndex.get(a.id) ?? 0) - (nodeIndex.get(b.id) ?? 0);
  });
}

function sortAscByEventAtUntouched(
  items: ActivityNodeItem[],
  nodeIndex: Map<string, number>
): ActivityNodeItem[] {
  return [...items].sort((a, b) => {
    const ta = a.eventAt ? Date.parse(a.eventAt) : Number.POSITIVE_INFINITY;
    const tb = b.eventAt ? Date.parse(b.eventAt) : Number.POSITIVE_INFINITY;
    if (ta !== tb) return ta - tb;
    return (nodeIndex.get(a.id) ?? 0) - (nodeIndex.get(b.id) ?? 0);
  });
}

const CHANGE_KIND_LABELS: Record<WindowDecisionEntry["changeKind"], string> = {
  new: "新立",
  revised: "修订",
  rejected: "否决"
};

function collapseSingleLine(raw: string): string {
  return raw.replace(/\s*\r?\n\s*/g, " ").replace(/\s{2,}/g, " ").trim();
}

function shortenTitle(title: string, maxLen = 24): string {
  const clean = collapseSingleLine(title);
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function describeNodeRef(nodeId: string, nodeMap: ReadonlyMap<string, Node>): string {
  const node = nodeMap.get(nodeId);
  if (!node) return nodeId;
  return `${nodeId}（${shortenTitle(node.title)}）`;
}

function formatDateTag(raw: string, tzOffsetMinutes: number): string {
  const trimmed = raw.trim();
  if (/^\d{4}(?:-\d{2}){0,2}$/.test(trimmed)) return trimmed;
  return formatLocalDate(trimmed, tzOffsetMinutes);
}

function formatVerificationText(
  verification: VerificationSummary,
  basisOnlyEstimates: boolean
): string {
  const covList = verification.coverages
    .map((c) => collapseSingleLine(c.coverage))
    .filter(Boolean)
    .slice(0, 2)
    .join("、");
  let base: string;
  switch (verification.status) {
    case "unseen":
      base = "未见证据";
      break;
    case "passed":
      base = covList ? `已通过（${covList}）` : "已通过";
      break;
    case "failed":
      base = covList ? `未通过（${covList}）` : "未通过";
      break;
    case "insufficient":
      base = covList ? `证据不足（${covList}）` : "证据不足";
      break;
    case "missing":
      base = "证据文件缺失，待核对";
      break;
    case "conflict":
      base = "验证结果冲突，待核对";
      break;
    default:
      base = covList ? `部分验证（${covList}）` : "部分验证";
      break;
  }
  return basisOnlyEstimates ? `${base}（依据为测算，未实测）` : base;
}

function summarizeAggregatedChanges(
  agg: {
    addedNodeIds: Set<string>;
    removedNodeIds: Set<string>;
    addedEdgeKeys: Set<string>;
    removedEdgeKeys: Set<string>;
    statusChangedNodeIds: Set<string>;
    wordingChangedNodeIds: Set<string>;
  },
  nodeMap: ReadonlyMap<string, Node>,
  opts: { leaderStyle: boolean; pastTense: boolean }
): string[] {
  const parts: string[] = [];
  const addedNodes = [...agg.addedNodeIds].sort();
  const removedNodes = [...agg.removedNodeIds].sort();
  const verbPrefix = opts.pastTense ? "已" : "";

  // Detect gate insertion pattern: newly added node wired as predecessor of an existing node (e.g. Q_VERIFY_100 -> Q4).
  const explainedAddedNodes = new Set<string>();
  if (addedNodes.length > 0 && addedNodes.length <= 2 && agg.addedEdgeKeys.size > 0) {
    for (const addedId of addedNodes) {
      const dependents: string[] = [];
      for (const key of agg.addedEdgeKeys) {
        const sep = key.indexOf("->");
        if (sep < 0) continue;
        const src = key.slice(0, sep);
        const dst = key.slice(sep + 2);
        if (src === addedId && !agg.addedNodeIds.has(dst)) {
          dependents.push(dst);
        }
      }
      if (dependents.length > 0 && dependents.length <= 2) {
        explainedAddedNodes.add(addedId);
        const depLabel = dependents.map((id) => describeNodeRef(id, nodeMap)).join("、");
        parts.push(
          `${verbPrefix}新增 ${describeNodeRef(addedId, nodeMap)}，${depLabel}现已前置依赖它`
        );
      }
    }
  }

  const remainingAdded = addedNodes.filter((id) => !explainedAddedNodes.has(id));
  if (remainingAdded.length > 0) {
    if (remainingAdded.length <= 2) {
      parts.push(
        `${verbPrefix}新增 ${remainingAdded.map((id) => describeNodeRef(id, nodeMap)).join("、")}`
      );
    } else {
      parts.push(`${verbPrefix}新增 ${remainingAdded.length} 个节点`);
    }
  }

  if (removedNodes.length > 0) {
    if (removedNodes.length <= 2) {
      parts.push(`${verbPrefix}删除 ${removedNodes.join("、")}`);
    } else {
      parts.push(`${verbPrefix}删除 ${removedNodes.length} 个节点`);
    }
  }

  if (
    explainedAddedNodes.size === 0 &&
    (agg.addedEdgeKeys.size > 0 || agg.removedEdgeKeys.size > 0)
  ) {
    if (opts.leaderStyle) {
      parts.push(`调整了 ${agg.addedEdgeKeys.size + agg.removedEdgeKeys.size} 处前置依赖`);
    } else if (agg.addedEdgeKeys.size > 0 && agg.removedEdgeKeys.size > 0) {
      parts.push(`调整连线（+${agg.addedEdgeKeys.size}/-${agg.removedEdgeKeys.size}）`);
    } else if (agg.addedEdgeKeys.size > 0) {
      parts.push(`新增 ${agg.addedEdgeKeys.size} 条连线`);
    } else {
      parts.push(`移除 ${agg.removedEdgeKeys.size} 条连线`);
    }
  }

  if (agg.statusChangedNodeIds.size > 0) {
    parts.push(`状态变更 ${agg.statusChangedNodeIds.size} 处`);
  }

  if (agg.wordingChangedNodeIds.size > 0) {
    // In leader mode, if we already described a clear structural gate change, skip noisy secondary wording count unless no other detail exists.
    if (!opts.leaderStyle || parts.length === 0) {
      parts.push(`口径修订 ${agg.wordingChangedNodeIds.size} 处`);
    }
  }

  return parts;
}

function aggregateEffectEntries(entries: readonly DecisionEffectEntry[]) {
  const addedNodeIds = new Set<string>();
  const removedNodeIds = new Set<string>();
  const addedEdgeKeys = new Set<string>();
  const removedEdgeKeys = new Set<string>();
  const statusChangedNodeIds = new Set<string>();
  const wordingChangedNodeIds = new Set<string>();
  const unlockedNodeIds = new Set<string>();

  for (const e of entries) {
    for (const id of e.effect.addedNodeIds) addedNodeIds.add(id);
    for (const id of e.effect.removedNodeIds) removedNodeIds.add(id);
    for (const k of e.effect.addedEdgeKeys) addedEdgeKeys.add(k);
    for (const k of e.effect.removedEdgeKeys) removedEdgeKeys.add(k);
    for (const sc of e.effect.statusChanges) statusChangedNodeIds.add(sc.nodeId);
    for (const id of e.effect.wordingChangedNodeIds) wordingChangedNodeIds.add(id);
    for (const id of e.effect.unlockedNodeIds) unlockedNodeIds.add(id);
  }

  return {
    addedNodeIds,
    removedNodeIds,
    addedEdgeKeys,
    removedEdgeKeys,
    statusChangedNodeIds,
    wordingChangedNodeIds,
    unlockedNodeIds
  };
}

function formatTradeoffEffectText(
  entry: WindowDecisionEntry,
  nodeMap: ReadonlyMap<string, Node>,
  audience: ActivityAudience
): string {
  if (entry.effects.length === 0) {
    if (entry.sync === "pending") return "执行图待同步";
    if (!entry.needsChanges) return "无需改图";
    return "暂无图变化记录";
  }

  const implGroupEffects = entry.effects.filter(
    (e) => e.countsAsImplemented && e.scope === "group"
  );
  const implUnlockEffects = entry.effects.filter(
    (e) => e.countsAsImplemented && e.scope === "unlock"
  );
  const snapshotEffects = entry.effects.filter((e) => e.scope === "snapshot");
  const unattributedUnlockEffects = entry.effects.filter(
    (e) => !e.countsAsImplemented && e.scope === "unlock"
  );
  const undeterminedEffects = entry.effects.filter((e) => e.attribution === "undetermined");

  const segments: string[] = [];

  if (implGroupEffects.length > 0) {
    const agg = aggregateEffectEntries(implGroupEffects);
    const parts = summarizeAggregatedChanges(agg, nodeMap, {
      leaderStyle: audience === "leader",
      pastTense: true
    });
    const body = parts.length > 0 ? parts.join("、") : "已落实实施组";
    if (audience === "agent") {
      const tiers = [...new Set(implGroupEffects.map((e) => ATTRIBUTION_LABELS[e.attribution]))].join("/");
      segments.push(`[${tiers}] ${body}`);
    } else {
      segments.push(body);
    }
  }

  if (implUnlockEffects.length > 0) {
    const agg = aggregateEffectEntries(implUnlockEffects);
    const count = agg.unlockedNodeIds.size;
    const isJoint = implUnlockEffects.some((e) => e.attribution === "joint");
    if (count > 0) {
      if (audience === "agent") {
        const tier = isJoint ? ATTRIBUTION_LABELS.joint : ATTRIBUTION_LABELS.direct;
        segments.push(
          `[${tier}] ${isJoint ? `本批共同解锁 ${count} 个任务` : `解锁 ${count} 个任务`}`
        );
      } else {
        segments.push(isJoint ? `本批共同解锁 ${count} 个任务` : `解锁 ${count} 个任务`);
      }
    }
  }

  if (snapshotEffects.length > 0) {
    const agg = aggregateEffectEntries(snapshotEffects);
    const parts = summarizeAggregatedChanges(agg, nodeMap, {
      leaderStyle: audience === "leader",
      pastTense: false
    });
    const body = parts.length > 0 ? parts.join("、") : "存在关联图变更";
    if (audience === "agent") {
      const revs = snapshotEffects
        .map((e) => e.snapshotRange)
        .filter((r): r is { fromRev: number; toRev: number } => Boolean(r));
      const rangeTag =
        revs.length > 0
          ? ` 快照 ${Math.min(...revs.map((r) => r.fromRev))}→${Math.max(...revs.map((r) => r.toRev))}`
          : "";
      segments.push(`[${ATTRIBUTION_LABELS.concurrent}，未计入实施效果]${rangeTag}：${body}`);
    } else {
      // Leader mode: describe current state without attribution jargon or causal phrasing (B13).
      segments.push(`图上现状：${body}`);
    }
  }

  if (unattributedUnlockEffects.length > 0) {
    const agg = aggregateEffectEntries(unattributedUnlockEffects);
    const count = agg.unlockedNodeIds.size;
    if (count > 0) {
      if (audience === "agent") {
        segments.push(`[${ATTRIBUTION_LABELS.concurrent}，含未归组修改] 解锁 ${count} 个任务`);
      } else {
        segments.push(`图上另有 ${count} 个任务已就绪`);
      }
    }
  }

  if (segments.length === 0 && undeterminedEffects.length > 0) {
    if (audience === "agent") {
      segments.push(
        `[${ATTRIBUTION_LABELS.undetermined}] ${undeterminedEffects[0]?.note ?? "未找到可核对的图变化"}`
      );
    } else {
      segments.push("暂未查到对应图变化记录");
    }
  }

  return segments.length > 0 ? segments.join("；") : "暂无图变化记录";
}

function buildKeyTradeoffs(
  graph: Graph,
  derived: ReturnType<typeof deriveGraph>,
  window: ActivityWindow,
  options: {
    audience: ActivityAudience;
    snapshots?: readonly HistorySnapshotEntry[];
    snapshotCoverage?: SnapshotCoverageInfo;
    fileExists?: (path: string) => boolean;
  }
): ActivityKeyTradeoffs | undefined {
  // B01: v1 graph or graph without decision records -> omit keyTradeoffs entirely.
  if (graph.schemaVersion === 1 || !graph.records?.some((r) => r.type === "decision")) {
    return undefined;
  }

  const history = compileDecisionHistory(graph, {
    snapshots: options.snapshots,
    snapshotCoverage: options.snapshotCoverage,
    fileExists: options.fileExists,
    window: {
      sinceIso: window.sinceIso,
      untilIso: window.untilIso,
      tzOffsetMinutes: window.tzOffsetMinutes
    }
  });

  const wb = history.windowBuckets;
  if (!history.hasDecisionHistory || !wb) return undefined;

  const total = wb.decided.length + wb.backfilled.length + wb.implemented.length;
  if (total === 0) return undefined;

  const cueByDecisionId = new Map<string, ActivityTradeoffReviewCue>();

  const toItem = (entry: WindowDecisionEntry): ActivityKeyTradeoffItem => {
    const reasonText =
      entry.reasonStatus === "present" && entry.reason?.trim()
        ? collapseSingleLine(entry.reason)
        : "原因未记录";
    if (
      (entry.reasonStatus === "missing" || entry.reasonStatus === "restatement") &&
      !cueByDecisionId.has(entry.decisionId)
    ) {
      cueByDecisionId.set(entry.decisionId, {
        kind: "missing_or_restatement_reason",
        decisionId: entry.decisionId,
        topic: entry.topic,
        reasonStatus: entry.reasonStatus,
        message:
          entry.reasonStatus === "restatement"
            ? `「${entry.topic}」理由仅复述变化，建议复盘补充真实拍板原因`
            : `「${entry.topic}」未记录拍板理由，建议复盘补充`
      });
    }

    return {
      topicKey: entry.topicKey,
      topic: entry.topic,
      scope: entry.scope,
      decisionId: entry.decisionId,
      versionNumber: entry.versionNumber,
      changeKind: entry.changeKind,
      source: entry.source,
      statement: collapseSingleLine(entry.statement),
      ...(entry.previousStatement
        ? { previousStatement: collapseSingleLine(entry.previousStatement) }
        : {}),
      choice: entry.choice,
      needsChanges: entry.needsChanges,
      sync: entry.sync,
      hasConflict: entry.hasConflict,
      ...(entry.occurredAt ? { occurredAt: entry.occurredAt } : {}),
      recordedAt: entry.recordedAt,
      ...(entry.implementedAt ? { implementedAt: entry.implementedAt } : {}),
      ...(entry.reason ? { reason: entry.reason } : {}),
      reasonStatus: entry.reasonStatus,
      reasonText,
      basisOnlyEstimates: entry.basisOnlyEstimates,
      effectText: formatTradeoffEffectText(entry, derived.nodeMap, options.audience),
      verificationText: formatVerificationText(entry.verification, entry.basisOnlyEstimates),
      effects: entry.effects,
      verification: entry.verification
    };
  };

  const decided = wb.decided.map(toItem);
  const backfilled = wb.backfilled.map(toItem);
  const implemented = wb.implemented.map(toItem);

  const conflictOrPendingIds = new Set<string>();
  for (const item of [...decided, ...backfilled, ...implemented]) {
    if (item.hasConflict || item.sync === "pending") {
      conflictOrPendingIds.add(item.decisionId);
    }
  }

  return {
    audience: options.audience,
    counts: {
      decided: decided.length,
      backfilled: backfilled.length,
      implemented: implemented.length,
      total,
      conflictOrPending: conflictOrPendingIds.size
    },
    buckets: {
      decided,
      backfilled,
      implemented
    },
    truncatedCounts: {
      decided: 0,
      backfilled: 0,
      implemented: 0
    },
    deduplicatedEffects: wb.deduplicatedEffects,
    reviewCues: [...cueByDecisionId.values()]
  };
}

function buildActivityData(
  graph: Graph,
  window: ActivityWindow,
  includeNext: boolean,
  tradeoffOpts: {
    audience: ActivityAudience;
    snapshots?: readonly HistorySnapshotEntry[];
    snapshotCoverage?: SnapshotCoverageInfo;
    fileExists?: (path: string) => boolean;
  }
): CompiledActivityData {
  const derived = deriveGraph(graph);
  const focus = computeFocus(graph);

  const sinceMs = Date.parse(window.sinceIso);
  const untilMs = Date.parse(window.untilIso);
  const nowMs = Date.parse(window.nowIso);

  const inWindow = (ms: number | undefined): ms is number =>
    ms !== undefined && ms >= sinceMs && ms <= untilMs;

  let timestampedNodes = 0;
  const doneItems: ActivityNodeItem[] = [];
  const progressedItems: ActivityNodeItem[] = [];
  const negativeItems: ActivityNodeItem[] = [];
  const createdItems: ActivityNodeItem[] = [];
  const partAIds = new Set<string>();

  for (const node of graph.nodes) {
    const createdMs = parseNodeTimestampMs(node.createdAt);
    const updatedMs = parseNodeTimestampMs(node.updatedAt);
    const statusChangedMs = parseNodeTimestampMs(node.statusChangedAt);

    if (
      createdMs !== undefined ||
      updatedMs !== undefined ||
      statusChangedMs !== undefined
    ) {
      timestampedNodes += 1;
    }

    const eff = derived.effectiveStatus.get(node.id) ?? "todo";
    const inheritedFrom = derived.inheritedStatusFrom.get(node.id);

    // Priority 1: Done in window
    const doneEventMs = statusChangedMs ?? updatedMs;
    if (eff === "done" && inWindow(doneEventMs)) {
      partAIds.add(node.id);
      doneItems.push(
        toNodeItem(node, derived, {
          eventAt: new Date(doneEventMs).toISOString(),
          tags: inWindow(createdMs) ? ["本周新建"] : []
        })
      );
      continue;
    }

    // Priority 2: Explicit blocked / parked / discarded in window (or effective negative updated in window without inheritance-only spam)
    const explicitNegativeChanged =
      node.status !== undefined &&
      NEGATIVE_STATUSES.has(node.status) &&
      inWindow(statusChangedMs ?? updatedMs);
    const effectiveNegativeUpdated =
      !inheritedFrom &&
      NEGATIVE_STATUSES.has(eff) &&
      inWindow(updatedMs) &&
      !(inWindow(createdMs) && updatedMs <= createdMs && node.status === undefined);

    if (explicitNegativeChanged || effectiveNegativeUpdated) {
      const eventMs = inWindow(statusChangedMs)
        ? statusChangedMs
        : inWindow(updatedMs)
          ? updatedMs
          : (statusChangedMs ?? updatedMs)!;
      partAIds.add(node.id);
      negativeItems.push(
        toNodeItem(node, derived, {
          eventAt: new Date(eventMs).toISOString(),
          tags: []
        })
      );
      continue;
    }

    // Priority 3: Progressed (excluding newly created unprogressed todo)
    const isUnprogressedNewTodo =
      eff === "todo" &&
      inWindow(createdMs) &&
      (updatedMs === undefined || updatedMs <= createdMs) &&
      (statusChangedMs === undefined || statusChangedMs <= createdMs);

    if (
      !isUnprogressedNewTodo &&
      (inWindow(updatedMs) || (eff === "active" && inWindow(statusChangedMs)))
    ) {
      const eventMs = (inWindow(updatedMs) ? updatedMs : statusChangedMs)!;
      const tags: string[] = [];
      if (eff === "done") tags.push("补充更新");
      if (inWindow(createdMs)) tags.push("本周新建");
      partAIds.add(node.id);
      progressedItems.push(
        toNodeItem(node, derived, {
          eventAt: new Date(eventMs).toISOString(),
          tags
        })
      );
      continue;
    }

    // Priority 4: Newly created in window
    if (inWindow(createdMs)) {
      partAIds.add(node.id);
      createdItems.push(
        toNodeItem(node, derived, {
          eventAt: new Date(createdMs).toISOString(),
          tags: []
        })
      );
    }
  }

  // Part B: Ongoing blocked & active (untouched in window)
  const ongoingBlockedItems: ActivityNodeItem[] = [];
  const ongoingActiveItems: ActivityNodeItem[] = [];

  for (const node of graph.nodes) {
    if (partAIds.has(node.id)) continue;
    const eff = derived.effectiveStatus.get(node.id) ?? "todo";
    const isContainer = derived.isContainer.has(node.id);

    const createdMs = parseNodeTimestampMs(node.createdAt);
    const updatedMs = parseNodeTimestampMs(node.updatedAt);
    const statusChangedMs = parseNodeTimestampMs(node.statusChangedAt);
    const touchTimes = [updatedMs, statusChangedMs, createdMs].filter(
      (v): v is number => v !== undefined
    );
    const lastTouchMs = touchTimes.length > 0 ? Math.max(...touchTimes) : undefined;
    const eventAt = lastTouchMs !== undefined ? new Date(lastTouchMs).toISOString() : undefined;
    const daysSinceLastTouch =
      lastTouchMs !== undefined
        ? Math.max(0, Math.floor((nowMs - lastTouchMs) / DAY_MS))
        : undefined;

    if (eff === "blocked" && (!isContainer || node.status === "blocked")) {
      ongoingBlockedItems.push(
        toNodeItem(node, derived, {
          eventAt,
          daysSinceLastTouch,
          tags: []
        })
      );
      continue;
    }

    if (eff === "active" && !isContainer) {
      ongoingActiveItems.push(
        toNodeItem(node, derived, {
          eventAt,
          daysSinceLastTouch,
          tags: []
        })
      );
    }
  }

  const nextReadyItems: ActivityNodeItem[] = includeNext
    ? focus.nextIds
        .map((id) => derived.nodeMap.get(id))
        .filter((n): n is Node => Boolean(n))
        .map((n) => toNodeItem(n, derived, { tags: [] }))
    : [];

  const sortedDone = sortDescByEventAt(doneItems, derived.nodeIndex);
  const sortedProgressed = sortDescByEventAt(progressedItems, derived.nodeIndex);
  const sortedNegative = sortDescByEventAt(negativeItems, derived.nodeIndex);
  const sortedCreated = sortDescByEventAt(createdItems, derived.nodeIndex);
  const sortedOngoingBlocked = sortAscByEventAtUntouched(
    ongoingBlockedItems,
    derived.nodeIndex
  );
  const sortedOngoingActive = sortAscByEventAtUntouched(
    ongoingActiveItems,
    derived.nodeIndex
  );

  const discardedCount = sortedNegative.filter(
    (item) => item.effectiveStatus === "discarded" || item.status === "discarded"
  ).length;

  const keyTradeoffs = buildKeyTradeoffs(graph, derived, window, tradeoffOpts);

  return {
    graphId: graph.id,
    graphTitle: graph.title,
    window,
    coverage: {
      totalNodes: graph.nodes.length,
      timestampedNodes,
      untrackedNodes: graph.nodes.length - timestampedNodes
    },
    counts: {
      done: sortedDone.length,
      progressed: sortedProgressed.length,
      blockedOrParkedOrDiscarded: sortedNegative.length,
      discarded: discardedCount,
      created: sortedCreated.length,
      ongoingBlocked: sortedOngoingBlocked.length,
      ongoingActiveUntouched: sortedOngoingActive.length,
      nextReady: nextReadyItems.length
    },
    sections: {
      done: sortedDone,
      progressed: sortedProgressed,
      blockedOrParkedOrDiscarded: sortedNegative,
      created: sortedCreated,
      ongoingBlocked: sortedOngoingBlocked,
      ongoingActiveUntouched: sortedOngoingActive,
      nextReady: nextReadyItems
    },
    ...(keyTradeoffs ? { keyTradeoffs } : {}),
    truncatedSections: []
  };
}

function formatMetricsInline(metrics?: Metric[]): string {
  if (!metrics || metrics.length === 0) return "";
  return ` \`[${metrics.map((m) => `${m.label}: ${m.value}`).join(" | ")}]\``;
}

function formatAttachmentsLine(attachments?: Attachment[], indent = "  "): string | null {
  if (!attachments || attachments.length === 0) return null;
  const parts = attachments
    .map((att) => {
      const target = att.path ?? att.url ?? "";
      if (!target) return "";
      return att.title ? `${att.title} (\`${target}\`)` : `\`${target}\``;
    })
    .filter((s) => s.length > 0);
  if (parts.length === 0) return null;
  return `${indent}- 证据：${parts.join("、")}`;
}

function formatCompactPath(breadcrumb: string[]): string {
  if (breadcrumb.length === 0) return "";
  const ids = breadcrumb.map((seg) => seg.split(" ")[0] ?? seg);
  return `（路径：${ids.join(" > ")}）`;
}

function formatTagsInline(tags: string[]): string {
  if (tags.length === 0) return "";
  return ` ${tags.map((t) => `\`[${t}]\``).join(" ")}`;
}

function formatSectionCount(visible: number, total: number): string {
  return visible < total ? `${visible}/${total}` : `${total}`;
}

function appendNodeDetails(
  lines: string[],
  item: ActivityNodeItem,
  kind: "done" | "progressed" | "negative" | "created" | "ongoingBlocked" | "ongoingActive" | "next",
  indent = "  "
): void {
  if (kind === "done") {
    if (item.conclusion) lines.push(`${indent}- 结论：${item.conclusion}`);
    else if (item.description) lines.push(`${indent}- 说明：${item.description}`);
    const ev = formatAttachmentsLine(item.attachments, indent);
    if (ev) lines.push(ev);
    return;
  }

  if (kind === "progressed") {
    const isSupplement = item.tags.includes("补充更新");
    if (item.conclusion) {
      lines.push(`${indent}- ${isSupplement ? "补充结论" : "进展/结论"}：${item.conclusion}`);
    } else if (item.description) {
      lines.push(`${indent}- 说明：${item.description}`);
    }
    if (item.statusNote) lines.push(`${indent}- 状态备注：${item.statusNote}`);
    const ev = formatAttachmentsLine(item.attachments, indent);
    if (ev) lines.push(ev);
    return;
  }

  if (kind === "negative") {
    const eff = item.effectiveStatus;
    if (eff === "discarded") {
      const reason = item.statusNote ?? item.conclusion ?? item.description;
      if (reason) lines.push(`${indent}- 否决原因（避坑）：${reason}`);
    } else if (eff === "parked") {
      const reason = item.statusNote ?? item.conclusion ?? item.description;
      if (reason) lines.push(`${indent}- 搁置原因/恢复条件：${reason}`);
    } else {
      const reason = item.statusNote ?? item.conclusion ?? item.description;
      if (reason) lines.push(`${indent}- 阻塞原因：${reason}`);
    }
    const ev = formatAttachmentsLine(item.attachments, indent);
    if (ev) lines.push(ev);
    return;
  }

  if (kind === "ongoingBlocked") {
    if (item.statusNote) lines.push(`${indent}- 阻塞原因：${item.statusNote}`);
    else if (item.conclusion) lines.push(`${indent}- 已有结论：${item.conclusion}`);
    else if (item.description) lines.push(`${indent}- 说明：${item.description}`);
    return;
  }

  if (kind === "ongoingActive") {
    if (item.conclusion) lines.push(`${indent}- 当前进展：${item.conclusion}`);
    else if (item.description) lines.push(`${indent}- 说明：${item.description}`);
    return;
  }

  if (item.description) lines.push(`${indent}- 说明：${item.description}`);
  else if (item.conclusion) lines.push(`${indent}- 结论：${item.conclusion}`);
}

function formatDeduplicatedTotalsSummary(summary: DeduplicatedImplementedSummary): string | null {
  if (summary.entries.length === 0) return null;
  const t = summary.totals;
  const parts: string[] = [];
  if (t.addedNodeIds.length > 0) parts.push(`新增 ${t.addedNodeIds.length} 个节点`);
  if (t.removedNodeIds.length > 0) parts.push(`删除 ${t.removedNodeIds.length} 个节点`);
  if (t.addedEdgeKeys.length > 0 || t.removedEdgeKeys.length > 0) {
    parts.push(`连线变更 +${t.addedEdgeKeys.length}/-${t.removedEdgeKeys.length}`);
  }
  if (t.statusChangedNodeIds.length > 0) parts.push(`状态变更 ${t.statusChangedNodeIds.length} 处`);
  if (t.wordingChangedNodeIds.length > 0) parts.push(`口径修订 ${t.wordingChangedNodeIds.length} 处`);
  if (t.unlockedNodeIds.length > 0) parts.push(`解锁 ${t.unlockedNodeIds.length} 个任务`);
  return parts.length > 0 ? parts.join("、") : null;
}

function renderTradeoffBucket(
  lines: string[],
  subHeadingPrefix: "###" | "####",
  label: string,
  bucketKind: "decided" | "backfilled" | "implemented",
  items: readonly ActivityKeyTradeoffItem[],
  totalCount: number,
  truncatedCount: number,
  tz: number,
  audience: ActivityAudience
): void {
  lines.push(`${subHeadingPrefix} ${label}（${formatSectionCount(items.length, totalCount)}）`);
  if (items.length === 0 && truncatedCount === 0) {
    lines.push("- （无）");
    lines.push("");
    return;
  }
  const effectLabel = audience === "agent" ? "后果" : "影响";
  for (const item of items) {
    const changeLabel = CHANGE_KIND_LABELS[item.changeKind];
    const sourceLabel = decisionSources[item.source];
    let datePart: string;
    if (bucketKind === "decided") {
      datePart = item.occurredAt ? `${formatDateTag(item.occurredAt, tz)} 拍板` : `${formatLocalDate(item.recordedAt, tz)} 拍板`;
    } else if (bucketKind === "backfilled") {
      const occurredPart = item.occurredAt
        ? `${formatDateTag(item.occurredAt, tz)} 拍板，`
        : "拍板日期待补，";
      datePart = `${occurredPart}${formatLocalDate(item.recordedAt, tz)} 补录`;
    } else {
      const occurredPart = item.occurredAt ? `${formatDateTag(item.occurredAt, tz)} 拍板，` : "";
      const implDate = item.implementedAt ? formatLocalDate(item.implementedAt, tz) : formatLocalDate(item.recordedAt, tz);
      datePart = `${occurredPart}${implDate} 落实`;
    }

    const tags: string[] = [];
    if (item.hasConflict) tags.push("⚠ 冲突");
    else if (item.sync === "pending") tags.push("待同步");
    if (item.basisOnlyEstimates) tags.push("依据为测算，未实测");
    const tagStr = tags.length > 0 ? ` ${tags.map((t) => `\`[${t}]\``).join(" ")}` : "";

    const scopeStr = item.scope ? `（${collapseSingleLine(item.scope)}）` : "";
    // Strictly max 2 lines per topic (B06): Line 1 = header + statement; Line 2 = reason | effect | verification.
    lines.push(
      `- **[${changeLabel}] ${collapseSingleLine(item.topic)}**${scopeStr} \`[${sourceLabel} · ${datePart}]\`${tagStr}：${item.statement}`
    );
    lines.push(
      `  - 理由：${item.reasonText} ｜ ${effectLabel}：${item.effectText} ｜ 验证：${item.verificationText}`
    );
  }
  if (truncatedCount > 0) {
    lines.push(`- …其余 ${truncatedCount} 条已按预算折叠`);
  }
  lines.push("");
}

function renderKeyTradeoffsSection(
  lines: string[],
  kt: ActivityKeyTradeoffs,
  headingPrefix: "##" | "###",
  tz: number
): void {
  const subPrefix: "###" | "####" = headingPrefix === "##" ? "###" : "####";
  lines.push(
    `${headingPrefix} 关键取舍（拍板 ${kt.counts.decided} / 补录 ${kt.counts.backfilled} / 落实 ${kt.counts.implemented}）`
  );
  lines.push("");

  renderTradeoffBucket(
    lines,
    subPrefix,
    "本周拍板",
    "decided",
    kt.buckets.decided,
    kt.counts.decided,
    kt.truncatedCounts.decided,
    tz,
    kt.audience
  );
  renderTradeoffBucket(
    lines,
    subPrefix,
    "本周补录",
    "backfilled",
    kt.buckets.backfilled,
    kt.counts.backfilled,
    kt.truncatedCounts.backfilled,
    tz,
    kt.audience
  );
  renderTradeoffBucket(
    lines,
    subPrefix,
    "本周落实",
    "implemented",
    kt.buckets.implemented,
    kt.counts.implemented,
    kt.truncatedCounts.implemented,
    tz,
    kt.audience
  );

  const dedupSummary = formatDeduplicatedTotalsSummary(kt.deduplicatedEffects);
  if (dedupSummary) {
    lines.push(`- **本区间落实合计（去重）**：${dedupSummary}`);
    lines.push("");
  }

  if (kt.reviewCues.length > 0) {
    const cueLabels = kt.reviewCues.map((c) => `「${collapseSingleLine(c.topic)}」原因未记录`).join("、");
    lines.push(`- **待补复盘线索（${kt.reviewCues.length}）**：${cueLabels}`);
    lines.push("");
  }
}

function renderGraphSections(
  lines: string[],
  data: CompiledActivityData,
  headingPrefix: "##" | "###",
  includeNext: boolean
): void {
  const tz = data.window.tzOffsetMinutes;
  const s = data.sections;
  const c = data.counts;

  if (data.keyTradeoffs) {
    renderKeyTradeoffsSection(lines, data.keyTradeoffs, headingPrefix, tz);
  }

  // ① Done
  lines.push(`${headingPrefix} ① 本周完成（${formatSectionCount(s.done.length, c.done)}）`);
  if (s.done.length === 0) {
    lines.push("- （无）");
  } else {
    for (const item of s.done) {
      const dateStr = item.eventAt ? formatLocalDate(item.eventAt, tz) : "";
      const datePart = dateStr ? ` \`完成于 ${dateStr}\`` : "";
      lines.push(
        `- **[${item.type}] ${item.id} ${item.title}**${formatCompactPath(item.breadcrumb)}${datePart}${formatTagsInline(
          item.tags
        )}${formatMetricsInline(item.metrics)}`
      );
      appendNodeDetails(lines, item, "done");
    }
  }
  lines.push("");

  // ② Progressed
  lines.push(
    `${headingPrefix} ② 本周推进（${formatSectionCount(s.progressed.length, c.progressed)}）`
  );
  if (s.progressed.length === 0) {
    lines.push("- （无）");
  } else {
    for (const item of s.progressed) {
      const dateStr = item.eventAt ? formatLocalDate(item.eventAt, tz) : "";
      const datePart = dateStr ? ` \`更新于 ${dateStr}\`` : "";
      lines.push(
        `- **[${item.type}] ${item.id} ${item.title}**${formatCompactPath(
          item.breadcrumb
        )} \`[${item.effectiveStatus}]\`${formatTagsInline(item.tags)}${datePart}${formatMetricsInline(
          item.metrics
        )}`
      );
      appendNodeDetails(lines, item, "progressed");
    }
  }
  lines.push("");

  // ③ Blocked / Parked / Discarded
  lines.push(
    `${headingPrefix} ③ 本周新阻塞、搁置与否决（${formatSectionCount(
      s.blockedOrParkedOrDiscarded.length,
      c.blockedOrParkedOrDiscarded
    )}）`
  );
  if (s.blockedOrParkedOrDiscarded.length === 0) {
    lines.push("- （无）");
  } else {
    for (const item of s.blockedOrParkedOrDiscarded) {
      const dateStr = item.eventAt ? formatLocalDate(item.eventAt, tz) : "";
      const datePart = dateStr ? ` \`变更于 ${dateStr}\`` : "";
      lines.push(
        `- **[${item.type}] ${item.id} ${item.title}**${formatCompactPath(
          item.breadcrumb
        )} \`[${item.effectiveStatus}]\`${datePart}${formatMetricsInline(item.metrics)}`
      );
      appendNodeDetails(lines, item, "negative");
    }
  }
  lines.push("");

  // ④ Created
  lines.push(`${headingPrefix} ④ 本周新增（${formatSectionCount(s.created.length, c.created)}）`);
  if (s.created.length === 0) {
    lines.push("- （无）");
  } else {
    for (const item of s.created) {
      const dateStr = item.eventAt ? formatLocalDate(item.eventAt, tz) : "";
      const datePart = dateStr ? ` \`创建于 ${dateStr}\`` : "";
      lines.push(
        `- **[${item.type}] ${item.id} ${item.title}**${formatCompactPath(
          item.breadcrumb
        )} \`[${item.effectiveStatus}]\`${datePart}${formatMetricsInline(item.metrics)}`
      );
      appendNodeDetails(lines, item, "created");
    }
  }
  lines.push("");

  // ⑤ Ongoing Blocked & Active (untouched)
  lines.push(`${headingPrefix} ⑤ 持续阻塞与进行中（本周无更新）`);
  lines.push(
    `- **持续阻塞中（${formatSectionCount(s.ongoingBlocked.length, c.ongoingBlocked)}）**`
  );
  if (s.ongoingBlocked.length === 0) {
    lines.push("  - （无）");
  } else {
    for (const item of s.ongoingBlocked) {
      const timeTag = item.eventAt
        ? `\`上次更新于 ${formatLocalDate(item.eventAt, tz)}（${item.daysSinceLastTouch ?? 0} 天前）\``
        : "`无时间记录`";
      lines.push(
        `  - **[${item.type}] ${item.id} ${item.title}**${formatCompactPath(
          item.breadcrumb
        )} ${timeTag}${formatMetricsInline(item.metrics)}`
      );
      appendNodeDetails(lines, item, "ongoingBlocked", "    ");
    }
  }
  lines.push(
    `- **当前进行中（本周无更新，${formatSectionCount(
      s.ongoingActiveUntouched.length,
      c.ongoingActiveUntouched
    )}）**`
  );
  if (s.ongoingActiveUntouched.length === 0) {
    lines.push("  - （无）");
  } else {
    for (const item of s.ongoingActiveUntouched) {
      const timeTag = item.eventAt
        ? `\`上次更新于 ${formatLocalDate(item.eventAt, tz)}（${item.daysSinceLastTouch ?? 0} 天前）\``
        : "`无时间记录`";
      lines.push(
        `  - **[${item.type}] ${item.id} ${item.title}**${formatCompactPath(
          item.breadcrumb
        )} ${timeTag}${formatMetricsInline(item.metrics)}`
      );
      appendNodeDetails(lines, item, "ongoingActive", "    ");
    }
  }
  lines.push("");

  // ⑥ Next ready frontier
  if (includeNext) {
    lines.push(`${headingPrefix} ⑥ 下一步就绪前沿（供下周计划参考）`);
    if (s.nextReady.length === 0) {
      lines.push("- （无）");
    } else {
      for (const item of s.nextReady) {
        lines.push(
          `- **[${item.type}] ${item.id} ${item.title}**${formatCompactPath(
            item.breadcrumb
          )} \`[${item.effectiveStatus}]\`${formatMetricsInline(item.metrics)}`
        );
        appendNodeDetails(lines, item, "next");
      }
    }
    lines.push("");
  }
}

function renderSingleMarkdown(data: CompiledActivityData, includeNext: boolean): string {
  const lines: string[] = [];
  const c = data.counts;
  const cov = data.coverage;

  lines.push(`# 活动简报：${data.graphTitle}（${data.graphId}）`);
  lines.push("");
  lines.push(`- 统计区间：${formatWindowLine(data.window)}`);
  lines.push(
    `- 概览：完成 ${c.done} | 推进 ${c.progressed} | 阻塞/搁置/否决 ${c.blockedOrParkedOrDiscarded} | 新增 ${c.created} | 持续阻塞 ${c.ongoingBlocked} | 进行中(无更新) ${c.ongoingActiveUntouched}`
  );
  if (data.keyTradeoffs) {
    const kc = data.keyTradeoffs.counts;
    const conflictNote = kc.conflictOrPending > 0 ? ` | 冲突/待同步 ${kc.conflictOrPending}` : "";
    lines.push(
      `- 关键取舍：拍板 ${kc.decided} | 补录 ${kc.backfilled} | 落实 ${kc.implemented}${conflictNote}`
    );
  }
  if (cov.untrackedNodes > 0) {
    lines.push(
      `- 时间覆盖：${cov.timestampedNodes}/${cov.totalNodes} 个节点含时间记录（${cov.untrackedNodes} 个历史节点无时间戳，未参与时间筛选）`
    );
  } else {
    lines.push(`- 时间覆盖：${cov.timestampedNodes}/${cov.totalNodes} 个节点含时间记录`);
  }
  lines.push("");

  renderGraphSections(lines, data, "##", includeNext);

  if (data.truncatedSections.length > 0) {
    lines.push(
      `> 注：已按 maxTokens 限制裁剪部分低优先级内容（涉及分段：${data.truncatedSections.join("、")}）。`
    );
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

function hasSubstantiveActivity(g: CompiledActivityData): boolean {
  const c = g.counts;
  return (
    c.done +
      c.progressed +
      c.blockedOrParkedOrDiscarded +
      c.created +
      c.ongoingBlocked +
      c.ongoingActiveUntouched +
      (g.keyTradeoffs?.counts.total ?? 0) >
    0
  );
}

function hasWindowChange(g: CompiledActivityData): boolean {
  const c = g.counts;
  return (
    c.done +
      c.progressed +
      c.blockedOrParkedOrDiscarded +
      c.created +
      (g.keyTradeoffs?.counts.total ?? 0) >
    0
  );
}

function renderWorkspaceMarkdown(
  data: CompiledWorkspaceActivityData,
  includeNext: boolean
): string {
  const lines: string[] = [];
  lines.push(`# 工作区活动简报汇总（${data.graphCount} 张图谱）`);
  lines.push("");
  lines.push(`- 统计区间：${formatWindowLine(data.window)}`);
  if (data.skippedGraphs && data.skippedGraphs.length > 0) {
    const skippedSummary = data.skippedGraphs
      .map((s) => `${s.id}（${s.file}：${s.reason}）`)
      .join("；");
    lines.push(`- 已跳过校验失败图谱：${skippedSummary}`);
  }
  lines.push("");

  if (data.graphs.length === 0) {
    lines.push("- 当前工作区暂无有效图谱。");
    return `${lines.join("\n")}\n`;
  }

  lines.push(
    "| 图谱 | 完成 | 推进 | 阻塞/搁置/否决 | 新增 | 持续阻塞 | 进行中(无更新) | 时间覆盖 | 状态 |"
  );
  lines.push("| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |");

  const activeGraphs: CompiledActivityData[] = [];
  for (const g of data.graphs) {
    const c = g.counts;
    const cov = g.coverage;
    let statusLabel = "本区间无变化";
    if (hasWindowChange(g)) {
      statusLabel = "有更新";
      activeGraphs.push(g);
    } else if (c.ongoingBlocked > 0 || c.ongoingActiveUntouched > 0) {
      statusLabel = "有持续项";
      activeGraphs.push(g);
    }

    lines.push(
      `| ${g.graphTitle} (\`${g.graphId}\`) | ${c.done} | ${c.progressed} | ${c.blockedOrParkedOrDiscarded} | ${c.created} | ${c.ongoingBlocked} | ${c.ongoingActiveUntouched} | ${cov.timestampedNodes}/${cov.totalNodes} | ${statusLabel} |`
    );
  }
  lines.push("");

  if (activeGraphs.length === 0) {
    lines.push("> 本统计区间内工作区所有图谱均无新增变化或待跟进持续项。");
  } else {
    for (const g of activeGraphs) {
      lines.push(`## ${g.graphTitle}（${g.graphId}）`);
      lines.push("");
      renderGraphSections(lines, g, "###", includeNext);
    }
  }

  if (data.truncatedSections.length > 0) {
    lines.push(
      `> 注：已按 maxTokens 限制裁剪部分低优先级内容（涉及分段：${data.truncatedSections.join("、")}）。`
    );
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

const TRUNCATION_STAGES: Array<{
  key: keyof CompiledActivityData["sections"];
  label: string;
}> = [
  { key: "nextReady", label: "⑥ 下一步就绪前沿" },
  { key: "created", label: "④ 本周新增" },
  { key: "ongoingActiveUntouched", label: "⑤ 当前进行中（本周无更新）" },
  { key: "progressed", label: "② 本周推进" }
];

function addUniqueLabel(list: string[], label: string): void {
  if (!list.includes(label)) {
    list.push(label);
  }
}

function tradeoffTailPriority(item: ActivityKeyTradeoffItem): number {
  if (item.hasConflict) return 0;
  if (item.sync === "pending") return 1;
  if (item.verification.status === "failed" || item.verification.status === "missing") return 2;
  if (item.verification.status === "unseen" || item.verification.status === "insufficient") return 3;
  return 4;
}

/**
 * Removes one lowest-priority tail entry from `keyTradeoffs` while preserving conflicts & pending sync items
 * at the front and tracking remaining folded counts per bucket (B06).
 */
function trimOneKeyTradeoff(kt: ActivityKeyTradeoffs): boolean {
  const bucketOrder: Array<keyof ActivityKeyTradeoffs["buckets"]> = [
    "backfilled",
    "implemented",
    "decided"
  ];
  let bestBucket: keyof ActivityKeyTradeoffs["buckets"] | null = null;
  let bestPriority = -1;
  for (const key of bucketOrder) {
    const arr = kt.buckets[key];
    if (arr.length === 0) continue;
    const p = tradeoffTailPriority(arr[arr.length - 1]!);
    if (p > bestPriority) {
      bestPriority = p;
      bestBucket = key;
    }
  }
  if (!bestBucket) return false;
  kt.buckets[bestBucket].pop();
  kt.truncatedCounts[bestBucket] += 1;
  return true;
}

export function compileActivity(
  graph: Graph,
  options?: CompileActivityOptions
): CompiledActivityResult {
  const window = parseActivityWindow({
    since: options?.since,
    until: options?.until,
    now: options?.now,
    tzOffsetMinutes: options?.tzOffsetMinutes
  });
  const includeNext = options?.includeNext ?? true;
  const format = options?.format ?? "md";
  const audience: ActivityAudience = options?.audience ?? "leader";
  const data = buildActivityData(graph, window, includeNext, {
    audience,
    snapshots: options?.snapshots,
    snapshotCoverage: options?.snapshotCoverage,
    fileExists: options?.fileExists
  });

  const render = (): string =>
    format === "json"
      ? `${JSON.stringify(data, null, 2)}\n`
      : renderSingleMarkdown(data, includeNext);

  const maxTokens = options?.maxTokens;
  if (maxTokens !== undefined && maxTokens > 0) {
    for (const stage of TRUNCATION_STAGES) {
      while (estimateTokens(render()) > maxTokens && data.sections[stage.key].length > 0) {
        data.sections[stage.key].pop();
        addUniqueLabel(data.truncatedSections, stage.label);
      }
    }
    if (data.keyTradeoffs) {
      while (estimateTokens(render()) > maxTokens && trimOneKeyTradeoff(data.keyTradeoffs)) {
        addUniqueLabel(data.truncatedSections, "关键取舍");
      }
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

export function compileWorkspaceActivity(
  graphs: Graph[],
  options?: CompileWorkspaceActivityOptions
): CompiledWorkspaceActivityResult {
  const window = parseActivityWindow({
    since: options?.since,
    until: options?.until,
    now: options?.now,
    tzOffsetMinutes: options?.tzOffsetMinutes
  });
  const includeNext = options?.includeNext ?? true;
  const format = options?.format ?? "md";
  const audience: ActivityAudience = options?.audience ?? "leader";
  const skippedGraphs = options?.skippedGraphs;

  const compiledGraphs = graphs.map((g) => {
    const snapEntry = options?.snapshotsByGraph?.[g.id];
    return buildActivityData(g, window, includeNext, {
      audience,
      snapshots: snapEntry?.snapshots,
      snapshotCoverage: snapEntry?.snapshotCoverage,
      fileExists: options?.fileExists
    });
  });
  const data: CompiledWorkspaceActivityData = {
    window,
    graphCount: compiledGraphs.length,
    graphs: compiledGraphs,
    ...(skippedGraphs && skippedGraphs.length > 0 ? { skippedGraphs } : {}),
    truncatedSections: []
  };

  const render = (): string =>
    format === "json"
      ? `${JSON.stringify(data, null, 2)}\n`
      : renderWorkspaceMarkdown(data, includeNext);

  const maxTokens = options?.maxTokens;
  if (maxTokens !== undefined && maxTokens > 0) {
    for (const stage of TRUNCATION_STAGES) {
      while (estimateTokens(render()) > maxTokens) {
        let removedAny = false;
        for (const g of compiledGraphs) {
          if (!hasSubstantiveActivity(g)) continue;
          if (g.sections[stage.key].length > 0) {
            g.sections[stage.key].pop();
            addUniqueLabel(g.truncatedSections, stage.label);
            addUniqueLabel(data.truncatedSections, stage.label);
            removedAny = true;
            if (estimateTokens(render()) <= maxTokens) break;
          }
        }
        if (!removedAny) break;
      }
    }
    while (estimateTokens(render()) > maxTokens) {
      let removedAny = false;
      for (const g of compiledGraphs) {
        if (!g.keyTradeoffs) continue;
        if (trimOneKeyTradeoff(g.keyTradeoffs)) {
          addUniqueLabel(g.truncatedSections, "关键取舍");
          addUniqueLabel(data.truncatedSections, "关键取舍");
          removedAny = true;
          if (estimateTokens(render()) <= maxTokens) break;
        }
      }
      if (!removedAny) break;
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
