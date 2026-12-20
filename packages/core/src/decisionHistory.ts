import { canonicalizeGraph } from "./canonicalize.js";
import { deriveGraph } from "./derive.js";
import { computeGraphEffect } from "./recordPlan.js";
import type { Application, ChangeEffect, DecisionRecord, GraphRecord } from "./recordSchema.js";
import { readDecisions, type DecisionView } from "./records.js";
import type { Graph, Node, Status } from "./schema.js";

export type AttributionLevel = "direct" | "joint" | "concurrent" | "undetermined";

export const ATTRIBUTION_LABELS: Record<AttributionLevel, string> = {
  direct: "直接关联",
  joint: "共同影响",
  concurrent: "同期变化",
  undetermined: "无法判断"
};

export const BASIS_KIND_LABELS: Record<Extract<GraphRecord, { type: "basis" }>["kind"], string> = {
  estimate: "估算",
  reported: "转述",
  measured: "实测",
  document: "材料"
};

export type ReasonStatus = "present" | "missing" | "restatement";

export interface HistorySnapshotEntry {
  rev: number;
  at?: string;
  title?: string;
  graph: Graph;
}

export interface SnapshotCoverageInfo {
  totalHistoryRevs?: number;
  earliestRetainedRev?: number;
  latestRetainedRev?: number;
  truncated?: boolean;
}

export interface CompileDecisionHistoryOptions {
  /**
   * Optional retained history snapshots from `.thoughtchain/history/<graphId>/`.
   * Kept pure & zero-IO inside `@tchain/core`.
   */
  snapshots?: readonly HistorySnapshotEntry[];
  snapshotCoverage?: SnapshotCoverageInfo;
  fileExists?: (path: string) => boolean;
  /** Filter topics/versions relevant to a specific node (including subtree inheritance & addedTargets). */
  nodeId?: string;
  /** Optional time window for bucketing decided / backfilled / implemented activity (B06 / B12). */
  window?: {
    sinceIso: string;
    untilIso: string;
    tzOffsetMinutes?: number;
  };
}

export interface EffectCounts {
  addedNodes: number;
  removedNodes: number;
  addedEdges: number;
  removedEdges: number;
  statusChanges: number;
  wordingChanges: number;
  unlockedNodes: number;
}

export interface FullChangeEffect extends ChangeEffect {
  unlockedNodeIds: string[];
}

export interface DecisionEffectEntry {
  /** Stable deduplication key for weekly/summary totals (B11). */
  dedupKey: string;
  attribution: AttributionLevel;
  /** Only `direct` and `joint` count toward implemented-effect statistics (P0-1 / B03 / B11). */
  countsAsImplemented: boolean;
  scope: "group" | "unlock" | "snapshot" | "none";
  applicationId?: string;
  patchId?: string;
  groupId?: string;
  groupKind?: "required" | "optional";
  groupGoal?: string;
  /** Co-implementing decision IDs when attribution is `joint` (or multi-decision batch). */
  sharedDecisionIds?: string[];
  /** True when the same application also applied graph ops outside any decision group. */
  includesUngroupedChanges?: boolean;
  snapshotRange?: { fromRev: number; toRev: number };
  snapshotTitle?: string;
  appliedAt?: string;
  effect: FullChangeEffect;
  counts: EffectCounts;
  note?: string;
}

export interface DerivedAlternative {
  kind: "replaced_version" | "rejected_same_topic" | "shelved_sibling_option";
  id: string;
  label: string;
  status?: Status;
  note?: string;
}

export interface RelatedBackgroundItem {
  decisionId: string;
  topic: string;
  scope: string;
  statement: string;
  choice: "accept" | "reject";
  sharedTargetNodeIds: string[];
  /** Explicitly separates shared-target context from direct `basedOn` (B02). */
  note: string;
}

export interface DecisionTimestamps {
  occurredAt?: string;
  learnedAt?: string;
  recordedAt: string;
  implementedAt: string[];
  latestImplementedAt?: string;
  isBackfill: boolean;
}

export interface VerificationSummary {
  status: "unseen" | "passed" | "failed" | "insufficient" | "missing" | "conflict" | "partial";
  coverages: {
    coverage: string;
    result: DecisionView["evidence"][number]["result"];
    missing: boolean;
    paths: string[];
  }[];
}

export interface DecisionVersionHistory {
  decision: DecisionRecord;
  versionNumber: number;
  chainRootId: string;
  isCurrent: boolean;
  replacedBy?: string;
  changeKind: "new" | "revised" | "rejected";
  isRevision: boolean;
  timestamps: DecisionTimestamps;
  /** Strictly `decision.basedOn` (never cross-topic). */
  directBasis: Extract<GraphRecord, { type: "basis" }>[];
  /** Strictly `basis` records with `explains` pointing to this decision. */
  lateExplanations: Extract<GraphRecord, { type: "basis" }>[];
  /** Active decisions on other topics sharing at least one target node (collapsed by default, B02). */
  relatedBackground: RelatedBackgroundItem[];
  alternatives: DerivedAlternative[];
  sync: DecisionView["sync"];
  pendingGroups: DecisionRecord["requiredGroups"];
  effects: DecisionEffectEntry[];
  verification: VerificationSummary;
  reasonStatus: ReasonStatus;
  /** True when all direct basis entries are estimates and no passed observation exists (B13). */
  basisOnlyEstimates: boolean;
  hasEstimateBasis: boolean;
  recordingApplication?: {
    applicationId: string;
    patchId: string;
    beforeRev: number;
    appliedAt: string;
  };
}

export interface DecisionTopicHistory {
  topicKey: string;
  topic: string;
  scope: string;
  versions: DecisionVersionHistory[];
  currentVersion?: DecisionVersionHistory;
  revisionCount: number;
  hasConflict: boolean;
  hasPendingSync: boolean;
  alternatives: DerivedAlternative[];
}

export interface InferredTradeoff {
  nodeId: string;
  nodeTitle: string;
  nodeType: Node["type"];
  fromStatus?: Status;
  toStatus: "parked" | "discarded";
  statusNote?: string;
  fromRev: number;
  toRev: number;
  at?: string;
  /** Never written into `graph.records` (B07). */
  origin: "graph_history_inferred";
  mayExpire: true;
  hasFormalDecision: boolean;
}

export interface DeduplicatedImplementedSummary {
  entries: DecisionEffectEntry[];
  totals: {
    addedNodeIds: string[];
    removedNodeIds: string[];
    addedEdgeKeys: string[];
    removedEdgeKeys: string[];
    statusChangedNodeIds: string[];
    wordingChangedNodeIds: string[];
    unlockedNodeIds: string[];
  };
  excludedNonAttributedCount: number;
}

export interface WindowDecisionEntry {
  topicKey: string;
  topic: string;
  scope: string;
  decisionId: string;
  versionNumber: number;
  changeKind: "new" | "revised" | "rejected";
  isRevision: boolean;
  source: GraphRecord["source"];
  statement: string;
  previousStatement?: string;
  choice: "accept" | "reject";
  needsChanges: boolean;
  sync: DecisionView["sync"];
  hasConflict: boolean;
  reason?: string;
  reasonStatus: ReasonStatus;
  basisOnlyEstimates: boolean;
  occurredAt?: string;
  recordedAt: string;
  implementedAt?: string;
  effects: DecisionEffectEntry[];
  verification: VerificationSummary;
}

export interface WindowDecisionBuckets {
  window: { sinceIso: string; untilIso: string };
  decided: WindowDecisionEntry[];
  backfilled: WindowDecisionEntry[];
  implemented: WindowDecisionEntry[];
  deduplicatedEffects: DeduplicatedImplementedSummary;
}

export interface DecisionHistoryData {
  graphId: string;
  graphTitle: string;
  schemaVersion: 1 | 2;
  /** False for v1 graphs or graphs with zero decision records (B01). */
  hasDecisionHistory: boolean;
  nodeId?: string;
  topics: DecisionTopicHistory[];
  /** Deduplicated direct + joint implemented effects across all included decisions (B11). */
  deduplicatedEffects: DeduplicatedImplementedSummary;
  /** Read-only graph-history inferred parked/discarded transitions (never mutates records, B07). */
  inferredTradeoffs: InferredTradeoff[];
  snapshotStatus: {
    providedCount: number;
    earliestRev?: number;
    latestRev?: number;
    hasGaps: boolean;
    truncated: boolean;
  };
  windowBuckets?: WindowDecisionBuckets;
}

interface SnapshotTransition {
  fromRev: number;
  toRev: number;
  at?: string;
  title?: string;
  fromGraph: Graph;
  toGraph: Graph;
  effect: ChangeEffect;
}

interface DateInterval {
  startMs: number;
  endMs: number;
  precision: "year" | "month" | "day" | "instant";
}

const YEAR_RE = /^(\d{4})$/;
const MONTH_RE = /^(\d{4})-(\d{2})$/;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const REPLACEMENT_PHRASE_RE = /取代|替代|改为|提前到|延后到|变更|调整|收紧|放宽|替换/;
const RATIONALE_MARKER_RE =
  /因为|由于|基于|为了|便于|避免|确保|保证|保持|满足|支撑|降低|减少|核对|成本|风险|测算|实测|需求|体验|安全|合规|隔离|预算|吞吐|效率|复用|试用|兼容|稳定|可维护|可读|清晰/;

function emptyEffect(): FullChangeEffect {
  return {
    addedNodeIds: [],
    removedNodeIds: [],
    addedEdgeKeys: [],
    removedEdgeKeys: [],
    statusChanges: [],
    wordingChangedNodeIds: [],
    unlockedNodeIds: []
  };
}

function toCounts(effect: FullChangeEffect): EffectCounts {
  return {
    addedNodes: effect.addedNodeIds.length,
    removedNodes: effect.removedNodeIds.length,
    addedEdges: effect.addedEdgeKeys.length,
    removedEdges: effect.removedEdgeKeys.length,
    statusChanges: effect.statusChanges.length,
    wordingChanges: effect.wordingChangedNodeIds.length,
    unlockedNodes: effect.unlockedNodeIds.length
  };
}

function isEmptyChangeEffect(e: ChangeEffect): boolean {
  return (
    e.addedNodeIds.length === 0 &&
    e.removedNodeIds.length === 0 &&
    e.addedEdgeKeys.length === 0 &&
    e.removedEdgeKeys.length === 0 &&
    e.statusChanges.length === 0 &&
    e.wordingChangedNodeIds.length === 0
  );
}

function edgeTouchesAny(key: string, nodeIds: ReadonlySet<string>): boolean {
  const sep = key.indexOf("->");
  if (sep < 0) return false;
  return nodeIds.has(key.slice(0, sep)) || nodeIds.has(key.slice(sep + 2));
}

function scopeEffectToTargets(effect: ChangeEffect, targetIds: ReadonlySet<string>): ChangeEffect {
  return {
    addedNodeIds: effect.addedNodeIds.filter(id => targetIds.has(id)),
    removedNodeIds: effect.removedNodeIds.filter(id => targetIds.has(id)),
    addedEdgeKeys: effect.addedEdgeKeys.filter(k => edgeTouchesAny(k, targetIds)),
    removedEdgeKeys: effect.removedEdgeKeys.filter(k => edgeTouchesAny(k, targetIds)),
    statusChanges: effect.statusChanges.filter(sc => targetIds.has(sc.nodeId)),
    wordingChangedNodeIds: effect.wordingChangedNodeIds.filter(id => targetIds.has(id))
  };
}

function parseDateInterval(raw: string | undefined, tzOffsetMinutes = 0): DateInterval | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const offsetMs = tzOffsetMinutes * 60_000;

  let m = DAY_RE.exec(trimmed);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]) - 1;
    const d = Number(m[3]);
    const startMs = Date.UTC(y, mo, d, 0, 0, 0, 0) - offsetMs;
    const endMs = Date.UTC(y, mo, d, 23, 59, 59, 999) - offsetMs;
    return { startMs, endMs, precision: "day" };
  }

  m = MONTH_RE.exec(trimmed);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]) - 1;
    const startMs = Date.UTC(y, mo, 1, 0, 0, 0, 0) - offsetMs;
    const endMs = Date.UTC(y, mo + 1, 0, 23, 59, 59, 999) - offsetMs;
    return { startMs, endMs, precision: "month" };
  }

  m = YEAR_RE.exec(trimmed);
  if (m) {
    const y = Number(m[1]);
    const startMs = Date.UTC(y, 0, 1, 0, 0, 0, 0) - offsetMs;
    const endMs = Date.UTC(y, 11, 31, 23, 59, 59, 999) - offsetMs;
    return { startMs, endMs, precision: "year" };
  }

  const ms = Date.parse(trimmed);
  if (Number.isFinite(ms)) {
    return { startMs: ms, endMs: ms, precision: "instant" };
  }
  return undefined;
}

function intervalsOverlap(a: DateInterval, b: DateInterval): boolean {
  return a.startMs <= b.endMs && b.startMs <= a.endMs;
}

function calendarDayStartMs(isoTimestamp: string, tzOffsetMinutes = 0): number | undefined {
  const ms = Date.parse(isoTimestamp);
  if (!Number.isFinite(ms)) return undefined;
  const shifted = new Date(ms + tzOffsetMinutes * 60_000);
  const startUtc = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate(), 0, 0, 0, 0);
  return startUtc - tzOffsetMinutes * 60_000;
}

function normalizeForComparison(s: string): string {
  return s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

function bigramContainment(needle: string, haystack: string): number {
  const a = normalizeForComparison(needle);
  const b = normalizeForComparison(haystack);
  if (!a.length || !b.length) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return b.includes(a) ? 1 : 0;
  const bGrams = new Set<string>();
  for (let i = 0; i < b.length - 1; i++) bGrams.add(b.slice(i, i + 2));
  let hits = 0;
  const total = a.length - 1;
  for (let i = 0; i < total; i++) {
    if (bGrams.has(a.slice(i, i + 2))) hits++;
  }
  return hits / total;
}

export function classifyReasonStatus(decision: Pick<DecisionRecord, "statement" | "reason" | "replaces">): ReasonStatus {
  const reason = decision.reason?.trim();
  if (!reason) return "missing";
  const normReason = normalizeForComparison(reason);
  const normStmt = normalizeForComparison(decision.statement);
  if (!normReason) return "missing";
  if (normReason === normStmt || bigramContainment(reason, decision.statement) >= 0.7) {
    return "restatement";
  }
  if (decision.replaces && REPLACEMENT_PHRASE_RE.test(reason) && !RATIONALE_MARKER_RE.test(reason)) {
    return "restatement";
  }
  return "present";
}

function summarizeVerification(view: DecisionView): VerificationSummary {
  const coverages = view.evidence.map(({ coverage, result, missing, items }) => ({
    coverage,
    result,
    missing,
    paths: items.map(o => `${o.evidence.path} @ ${o.evidence.revision}`)
  }));
  if (!coverages.length) return { status: "unseen", coverages };
  const results = new Set(coverages.map(c => c.result));
  if (results.has("conflict")) return { status: "conflict", coverages };
  if (results.has("failed")) return { status: "failed", coverages };
  if (results.has("missing")) return { status: "missing", coverages };
  if (results.has("insufficient")) return { status: "insufficient", coverages };
  if (results.size === 1 && results.has("passed")) return { status: "passed", coverages };
  return { status: "partial", coverages };
}

function deduplicateEffects(entries: readonly DecisionEffectEntry[]): DeduplicatedImplementedSummary {
  const byKey = new Map<string, DecisionEffectEntry>();
  let excludedNonAttributedCount = 0;
  for (const entry of entries) {
    if (!entry.countsAsImplemented) {
      excludedNonAttributedCount++;
      continue;
    }
    if (!byKey.has(entry.dedupKey)) {
      byKey.set(entry.dedupKey, entry);
    }
  }
  const uniqueEntries = [...byKey.values()];
  const addedNodes = new Set<string>();
  const removedNodes = new Set<string>();
  const addedEdges = new Set<string>();
  const removedEdges = new Set<string>();
  const statusChanged = new Set<string>();
  const wordingChanged = new Set<string>();
  const unlocked = new Set<string>();

  for (const e of uniqueEntries) {
    for (const id of e.effect.addedNodeIds) addedNodes.add(id);
    for (const id of e.effect.removedNodeIds) removedNodes.add(id);
    for (const k of e.effect.addedEdgeKeys) addedEdges.add(k);
    for (const k of e.effect.removedEdgeKeys) removedEdges.add(k);
    for (const sc of e.effect.statusChanges) statusChanged.add(sc.nodeId);
    for (const id of e.effect.wordingChangedNodeIds) wordingChanged.add(id);
    for (const id of e.effect.unlockedNodeIds) unlocked.add(id);
  }

  return {
    entries: uniqueEntries,
    totals: {
      addedNodeIds: [...addedNodes].sort(),
      removedNodeIds: [...removedNodes].sort(),
      addedEdgeKeys: [...addedEdges].sort(),
      removedEdgeKeys: [...removedEdges].sort(),
      statusChangedNodeIds: [...statusChanged].sort(),
      wordingChangedNodeIds: [...wordingChanged].sort(),
      unlockedNodeIds: [...unlocked].sort()
    },
    excludedNonAttributedCount
  };
}

function buildSnapshotTransitions(
  currentGraph: Graph,
  rawSnapshots: readonly HistorySnapshotEntry[] | undefined,
  coverage?: SnapshotCoverageInfo
): {
  sorted: HistorySnapshotEntry[];
  byRev: Map<number, HistorySnapshotEntry>;
  transitions: SnapshotTransition[];
  transitionFromRev: Map<number, SnapshotTransition>;
  hasGaps: boolean;
  truncated: boolean;
} {
  if (!rawSnapshots?.length) {
    return {
      sorted: [],
      byRev: new Map(),
      transitions: [],
      transitionFromRev: new Map(),
      hasGaps: false,
      truncated: Boolean(coverage?.truncated)
    };
  }
  const byRev = new Map<number, HistorySnapshotEntry>();
  for (const snap of rawSnapshots) byRev.set(snap.rev, snap);
  const sorted = [...byRev.values()].sort((a, b) => a.rev - b.rev);
  let hasGaps = false;
  const transitions: SnapshotTransition[] = [];
  const transitionFromRev = new Map<number, SnapshotTransition>();

  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    if (b.rev !== a.rev + 1) {
      hasGaps = true;
      continue;
    }
    const effect = computeGraphEffect(a.graph, b.graph);
    const tr: SnapshotTransition = {
      fromRev: a.rev,
      toRev: b.rev,
      at: a.at,
      title: a.title,
      fromGraph: a.graph,
      toGraph: b.graph,
      effect
    };
    transitions.push(tr);
    transitionFromRev.set(a.rev, tr);
  }

  // Last retained snapshot transitions to currentGraph if it is indeed the latest rev.
  const last = sorted[sorted.length - 1]!;
  const latestKnownRev = coverage?.latestRetainedRev ?? last.rev;
  if (last.rev >= latestKnownRev) {
    const effect = computeGraphEffect(last.graph, currentGraph);
    if (!isEmptyChangeEffect(effect)) {
      const tr: SnapshotTransition = {
        fromRev: last.rev,
        toRev: last.rev + 1,
        at: last.at,
        title: last.title,
        fromGraph: last.graph,
        toGraph: currentGraph,
        effect
      };
      transitions.push(tr);
      transitionFromRev.set(last.rev, tr);
    }
  } else {
    hasGaps = true;
  }

  const earliest = sorted[0]!.rev;
  const truncated = Boolean(coverage?.truncated) || earliest > 1;
  return { sorted, byRev, transitions, transitionFromRev, hasGaps, truncated };
}

function extractInferredTradeoffs(
  transitions: readonly SnapshotTransition[],
  formalDecisionNodeIds: ReadonlySet<string>,
  filterNodeIds?: ReadonlySet<string>
): InferredTradeoff[] {
  const out: InferredTradeoff[] = [];
  for (const tr of transitions) {
    const beforeDerived = deriveGraph(tr.fromGraph);
    const afterDerived = deriveGraph(tr.toGraph);
    for (const node of tr.toGraph.nodes) {
      if (filterNodeIds && !filterNodeIds.has(node.id)) continue;
      const afterStatus = afterDerived.effectiveStatus.get(node.id) ?? node.status;
      if (afterStatus !== "parked" && afterStatus !== "discarded") continue;
      const beforeNode = beforeDerived.nodeMap.get(node.id);
      const beforeStatus = beforeNode
        ? (beforeDerived.effectiveStatus.get(node.id) ?? beforeNode.status)
        : undefined;
      if (beforeStatus === afterStatus) continue;
      // Only record explicit status transitions (avoid spamming every descendant when a parent container is shelved).
      if (afterDerived.inheritedStatusFrom.has(node.id) && node.status !== afterStatus) continue;
      out.push({
        nodeId: node.id,
        nodeTitle: node.title,
        nodeType: node.type,
        ...(beforeStatus ? { fromStatus: beforeStatus } : {}),
        toStatus: afterStatus,
        ...(node.statusNote ? { statusNote: node.statusNote } : {}),
        fromRev: tr.fromRev,
        toRev: tr.toRev,
        ...(tr.at ? { at: tr.at } : {}),
        origin: "graph_history_inferred",
        mayExpire: true,
        hasFormalDecision: formalDecisionNodeIds.has(node.id)
      });
    }
  }
  return out;
}

function windowPriority(entry: WindowDecisionEntry): number {
  if (entry.hasConflict) return 0;
  if (entry.sync === "pending") return 1;
  if (entry.verification.status === "failed" || entry.verification.status === "missing") return 2;
  if (entry.verification.status === "unseen" || entry.verification.status === "insufficient") return 3;
  return 4;
}

function sortWindowEntries(entries: WindowDecisionEntry[]): WindowDecisionEntry[] {
  return [...entries].sort((a, b) => {
    const pa = windowPriority(a);
    const pb = windowPriority(b);
    if (pa !== pb) return pa - pb;
    const ta = a.implementedAt ?? a.occurredAt ?? a.recordedAt;
    const tb = b.implementedAt ?? b.occurredAt ?? b.recordedAt;
    if (ta !== tb) return tb.localeCompare(ta);
    return a.decisionId.localeCompare(b.decisionId);
  });
}

/**
 * Pure, deterministic projection of decision evolution history (`N14_HISTORY`).
 *
 * Enforces:
 * - Four-tier attribution (`direct` / `joint` / `concurrent` / `undetermined`)
 * - Four separate timestamps (`occurredAt` / `learnedAt` / `recordedAt` / `implementedAt`)
 * - Strict basis isolation (`basedOn` + `explains`) separated from shared-target `relatedBackground`
 * - Derived alternatives without schema bloat
 * - Deduplicated implemented-effect aggregation across shared batches/groups
 * - Read-only graph-history inferred tradeoffs (never written into `graph.records`)
 */
export function compileDecisionHistory(
  rawGraph: Graph,
  options: CompileDecisionHistoryOptions = {}
): DecisionHistoryData {
  const graph = canonicalizeGraph(rawGraph);
  const tzOffsetMinutes = options.window?.tzOffsetMinutes ?? 0;
  const snapInfo = buildSnapshotTransitions(graph, options.snapshots, options.snapshotCoverage);
  const derived = deriveGraph(graph);

  const allRecords = graph.records ?? [];
  const allDecisions = allRecords.filter((r): r is DecisionRecord => r.type === "decision");
  const decisionById = new Map(allDecisions.map(d => [d.id, d]));
  const formalDecisionNodeIds = new Set(
    allDecisions.flatMap(d => d.targets.filter(t => !t.deleted).map(t => t.nodeId))
  );

  // Filter scope for inferred tradeoffs when nodeId is supplied.
  const filterNodeIds = options.nodeId
    ? new Set<string>([options.nodeId, ...(derived.ancestorsMap.get(options.nodeId) ?? [])])
    : undefined;
  const inferredTradeoffs = extractInferredTradeoffs(
    snapInfo.transitions,
    formalDecisionNodeIds,
    filterNodeIds
  );

  const snapshotStatus = {
    providedCount: snapInfo.sorted.length,
    ...(snapInfo.sorted.length ? { earliestRev: snapInfo.sorted[0]!.rev, latestRev: snapInfo.sorted[snapInfo.sorted.length - 1]!.rev } : {}),
    hasGaps: snapInfo.hasGaps,
    truncated: snapInfo.truncated
  };

  // B01: v1 graph or zero decision records -> empty history.
  if (graph.schemaVersion === 1 || allDecisions.length === 0) {
    return {
      graphId: graph.id,
      graphTitle: graph.title,
      schemaVersion: graph.schemaVersion,
      hasDecisionHistory: false,
      ...(options.nodeId ? { nodeId: options.nodeId } : {}),
      topics: [],
      deduplicatedEffects: deduplicateEffects([]),
      inferredTradeoffs,
      snapshotStatus
    };
  }

  const allViews = readDecisions(graph, undefined, options.fileExists);
  const viewById = new Map(allViews.map(v => [v.decision.id, v]));
  const filteredViews = options.nodeId
    ? readDecisions(graph, options.nodeId, options.fileExists)
    : allViews;
  const includedTopicKeys = new Set(
    filteredViews.map(v => JSON.stringify([v.decision.topic, v.decision.scope]))
  );

  const applications = graph.applications ?? [];
  const appById = new Map<string, Application>(applications.map(a => [a.id, a]));
  const recordingAppByRecordId = new Map<string, Application>();
  for (const app of applications) {
    for (const rid of app.recordIds) recordingAppByRecordId.set(rid, app);
  }

  // Group all decisions by (topic, scope), keeping whole version chains intact whenever a topic matches.
  const topicOrder: string[] = [];
  const topicDecisions = new Map<string, DecisionRecord[]>();
  for (const d of allDecisions) {
    const tKey = JSON.stringify([d.topic, d.scope]);
    if (!includedTopicKeys.has(tKey)) continue;
    if (!topicDecisions.has(tKey)) {
      topicOrder.push(tKey);
      topicDecisions.set(tKey, []);
    }
    topicDecisions.get(tKey)!.push(d);
  }

  // Precompute active decisions by non-deleted target node for `relatedBackground`.
  const activeDecisionsByTarget = new Map<string, DecisionRecord[]>();
  for (const v of allViews) {
    if (!v.active) continue;
    for (const t of v.decision.targets) {
      if (t.deleted) continue;
      const list = activeDecisionsByTarget.get(t.nodeId);
      if (list) list.push(v.decision);
      else activeDecisionsByTarget.set(t.nodeId, [v.decision]);
    }
  }

  // Helper to derive shelved sibling/child option nodes for a decision's targets.
  function deriveShelvedOptions(targets: DecisionRecord["targets"]): DerivedAlternative[] {
    const found = new Map<string, DerivedAlternative>();
    for (const t of targets) {
      if (t.deleted) continue;
      const targetNode = derived.nodeMap.get(t.nodeId);
      if (!targetNode) continue;
      const candidateIds: string[] = [];
      // Direct children of target container (e.g. Q_PDF_HYBRID_DECISION -> Q_PDF_OPT_MULTI_ACCT).
      for (const childId of derived.childrenMap.get(t.nodeId) ?? []) candidateIds.push(childId);
      // Direct siblings sharing the same parent container (when parent exists).
      if (targetNode.parentId) {
        for (const sibId of derived.childrenMap.get(targetNode.parentId) ?? []) {
          if (sibId !== t.nodeId) candidateIds.push(sibId);
        }
      }
      for (const cid of candidateIds) {
        if (found.has(cid)) continue;
        const cNode = derived.nodeMap.get(cid);
        if (!cNode || cNode.type !== "option") continue;
        const eff = derived.effectiveStatus.get(cid) ?? cNode.status;
        if (eff !== "parked" && eff !== "discarded") continue;
        found.set(cid, {
          kind: "shelved_sibling_option",
          id: cid,
          label: cNode.title,
          status: eff,
          ...(cNode.statusNote ? { note: cNode.statusNote } : {})
        });
      }
    }
    return [...found.values()];
  }

  // Compute effects for a single decision version under four-tier attribution.
  function computeVersionEffects(
    decision: DecisionRecord,
    view: DecisionView,
    recordingApp: Application | undefined,
    isBackfill: boolean
  ): DecisionEffectEntry[] {
    const entries: DecisionEffectEntry[] = [];

    if (view.implemented.length > 0) {
      const appsWithGroups = new Map<string, Application>();
      for (const implGroup of view.implemented) {
        const app = appById.get(implGroup.applicationId);
        if (!app) continue;
        appsWithGroups.set(app.id, app);

        const groupDecisionIds = implGroup.recordIds.filter(id => decisionById.has(id));
        if (implGroup.effect) {
          const isSingleDecision = groupDecisionIds.length <= 1;
          const fullEffect: FullChangeEffect = { ...implGroup.effect, unlockedNodeIds: [] };
          entries.push({
            dedupKey: `group:${app.id}:${implGroup.id}`,
            attribution: isSingleDecision ? "direct" : "joint",
            countsAsImplemented: true,
            scope: "group",
            applicationId: app.id,
            patchId: app.patchId,
            groupId: implGroup.id,
            groupKind: implGroup.kind,
            groupGoal: implGroup.goal,
            ...(isSingleDecision ? {} : { sharedDecisionIds: groupDecisionIds }),
            appliedAt: app.appliedAt,
            effect: fullEffect,
            counts: toCounts(fullEffect)
          });
        } else {
          // Pre-N14 legacy v2 application lacking group.effect -> fall back to snapshot if retained.
          const tr = snapInfo.transitionFromRev.get(app.beforeRev);
          if (tr) {
            const scopedNodes = new Set(app.nodeIds);
            const scoped = scopedNodes.size ? scopeEffectToTargets(tr.effect, scopedNodes) : tr.effect;
            const fullEffect: FullChangeEffect = { ...scoped, unlockedNodeIds: [] };
            entries.push({
              dedupKey: `legacy-snapshot:${app.id}:${implGroup.id}`,
              attribution: "concurrent",
              countsAsImplemented: false,
              scope: "snapshot",
              applicationId: app.id,
              patchId: app.patchId,
              groupId: implGroup.id,
              groupKind: implGroup.kind,
              groupGoal: implGroup.goal,
              snapshotRange: { fromRev: tr.fromRev, toRev: tr.toRev },
              ...(tr.title ? { snapshotTitle: tr.title } : {}),
              appliedAt: app.appliedAt,
              effect: fullEffect,
              counts: toCounts(fullEffect),
              note: "旧版应用凭据缺少实施组摘要，按同期快照展示（未计入实施效果）"
            });
          } else {
            const empty = emptyEffect();
            entries.push({
              dedupKey: `legacy-missing:${app.id}:${implGroup.id}`,
              attribution: "undetermined",
              countsAsImplemented: false,
              scope: "none",
              applicationId: app.id,
              patchId: app.patchId,
              groupId: implGroup.id,
              groupKind: implGroup.kind,
              groupGoal: implGroup.goal,
              appliedAt: app.appliedAt,
              effect: empty,
              counts: toCounts(empty),
              note: "旧版应用凭据缺少实施组摘要且对应快照已缺失，无法核对图变化"
            });
          }
        }
      }

      // Application-level unlocks: direct ONLY when 1 group + 1 decision + no ungrouped graph changes (P0-1 / B11).
      for (const app of appsWithGroups.values()) {
        const unlocked = app.effect?.unlockedNodeIds ?? app.unlockedNodeIds;
        if (!unlocked.length) continue;
        const appDecisionIds = [
          ...new Set(app.groups.flatMap(g => g.recordIds).filter(id => decisionById.has(id)))
        ].sort();
        const unlockEffect: FullChangeEffect = { ...emptyEffect(), unlockedNodeIds: [...unlocked].sort() };

        if (app.effect) {
          const singleGroupOnly = app.groups.length === 1 && !app.effect.hasUngroupedChanges;
          const singleDecisionOnly = appDecisionIds.length === 1;
          if (singleGroupOnly && singleDecisionOnly) {
            entries.push({
              dedupKey: `unlock:${app.id}`,
              attribution: "direct",
              countsAsImplemented: true,
              scope: "unlock",
              applicationId: app.id,
              patchId: app.patchId,
              appliedAt: app.appliedAt,
              effect: unlockEffect,
              counts: toCounts(unlockEffect)
            });
          } else if (!app.effect.hasUngroupedChanges) {
            entries.push({
              dedupKey: `unlock:${app.id}`,
              attribution: "joint",
              countsAsImplemented: true,
              scope: "unlock",
              applicationId: app.id,
              patchId: app.patchId,
              sharedDecisionIds: appDecisionIds,
              appliedAt: app.appliedAt,
              effect: unlockEffect,
              counts: toCounts(unlockEffect),
              note: "本批决定共同解锁"
            });
          } else {
            entries.push({
              dedupKey: `unlock:${app.id}`,
              attribution: "concurrent",
              countsAsImplemented: false,
              scope: "unlock",
              applicationId: app.id,
              patchId: app.patchId,
              sharedDecisionIds: appDecisionIds,
              includesUngroupedChanges: true,
              appliedAt: app.appliedAt,
              effect: unlockEffect,
              counts: toCounts(unlockEffect),
              note: "同批含未归组图修改，解锁无法单独归因"
            });
          }
        } else {
          entries.push({
            dedupKey: `unlock:${app.id}`,
            attribution: "concurrent",
            countsAsImplemented: false,
            scope: "unlock",
            applicationId: app.id,
            patchId: app.patchId,
            sharedDecisionIds: appDecisionIds,
            appliedAt: app.appliedAt,
            effect: unlockEffect,
            counts: toCounts(unlockEffect),
            note: "旧版应用凭据缺少未归组标记，解锁按同期变化展示"
          });
        }
      }

      return entries;
    }

    // No implemented groups: pending sync needs no effect entry yet.
    if (decision.needsChanges) return entries;

    // Pure-record / backfill decision (`needsChanges: false`, no implemented groups):
    // Check retained snapshots for target-scoped concurrent changes (B02 / B03 / B04).
    const isPureRecordApp =
      !!recordingApp && recordingApp.groups.length === 0 && recordingApp.nodeIds.length === 0;
    if (!isPureRecordApp) return entries;
    // A predecessor version that was already superseded in the exact same backfill batch
    // never stood alone on the graph; do not attach the successor's concurrent diff to it.
    if (view.replacedBy && recordingApp.recordIds.includes(view.replacedBy)) return entries;

    const targetIds = new Set(decision.targets.map(t => t.nodeId));
    const occurredInterval = parseDateInterval(decision.occurredAt, tzOffsetMinutes);

    const matchedTransitions: { tr: SnapshotTransition; scoped: ChangeEffect }[] = [];
    for (const tr of snapInfo.transitions) {
      // Only consider transitions before the backfill application.
      if (tr.fromRev >= recordingApp.beforeRev) continue;
      const timeMatch = occurredInterval
        ? (() => {
            const trInt = parseDateInterval(tr.at, tzOffsetMinutes);
            return trInt ? intervalsOverlap(trInt, occurredInterval) : false;
          })()
        : tr.toRev === recordingApp.beforeRev;
      if (!timeMatch) continue;
      const scoped = scopeEffectToTargets(tr.effect, targetIds);
      if (!isEmptyChangeEffect(scoped)) {
        matchedTransitions.push({ tr, scoped });
      }
    }

    if (matchedTransitions.length > 0) {
      for (const { tr, scoped } of matchedTransitions) {
        const fullEffect: FullChangeEffect = { ...scoped, unlockedNodeIds: [] };
        entries.push({
          dedupKey: `concurrent:${decision.id}:${tr.fromRev}->${tr.toRev}`,
          attribution: "concurrent",
          countsAsImplemented: false,
          scope: "snapshot",
          snapshotRange: { fromRev: tr.fromRev, toRev: tr.toRev },
          ...(tr.title ? { snapshotTitle: tr.title } : {}),
          ...(tr.at ? { appliedAt: tr.at } : {}),
          effect: fullEffect,
          counts: toCounts(fullEffect),
          note: "同期变化（未绑定实施组，不计入实施效果）"
        });
      }
      return entries;
    }

    // Check whether missing snapshots prevent checking concurrent changes (B04).
    const earliestSnapInterval = snapInfo.sorted.length
      ? parseDateInterval(snapInfo.sorted[0]!.at, tzOffsetMinutes)
      : undefined;
    const occurredBeforeRetained =
      !!occurredInterval && !!earliestSnapInterval && occurredInterval.endMs < earliestSnapInterval.startMs;
    const missingPrecedingSnapshot =
      recordingApp.beforeRev > 1 &&
      (!snapInfo.byRev.has(recordingApp.beforeRev - 1) || !snapInfo.byRev.has(recordingApp.beforeRev));
    const shouldReportUndetermined =
      (options.snapshots !== undefined && (occurredBeforeRetained || missingPrecedingSnapshot || snapInfo.hasGaps)) ||
      (options.snapshots === undefined && (isBackfill || Boolean(decision.replaces)));

    if (shouldReportUndetermined) {
      const empty = emptyEffect();
      entries.push({
        dedupKey: `undetermined:${decision.id}`,
        attribution: "undetermined",
        countsAsImplemented: false,
        scope: "none",
        effect: empty,
        counts: toCounts(empty),
        note:
          options.snapshots === undefined
            ? "未提供历史快照，无法核对补录前的同期图变化"
            : "部分历史快照已缺失或超出保留上限，无法核对同期图变化"
      });
    }

    return entries;
  }

  const topics: DecisionTopicHistory[] = [];
  const allEffectEntries: DecisionEffectEntry[] = [];

  for (const tKey of topicOrder) {
    const members = topicDecisions.get(tKey)!;
    const memberById = new Map(members.map(d => [d.id, d]));
    const nextInChain = new Map<string, DecisionRecord>();
    for (const d of members) {
      if (d.replaces && memberById.has(d.replaces)) nextInChain.set(d.replaces, d);
    }

    // Order chains root -> tip in append order of roots.
    const roots = members.filter(d => !d.replaces || !memberById.has(d.replaces));
    const orderedChains: DecisionRecord[][] = [];
    for (const root of roots) {
      const chain: DecisionRecord[] = [root];
      let cur: DecisionRecord | undefined = nextInChain.get(root.id);
      while (cur && chain.length <= members.length) {
        chain.push(cur);
        cur = nextInChain.get(cur.id);
      }
      orderedChains.push(chain);
    }

    const versions: DecisionVersionHistory[] = [];
    const topicAlts = new Map<string, DerivedAlternative>();

    for (const chain of orderedChains) {
      const chainRootId = chain[0]!.id;
      for (let idx = 0; idx < chain.length; idx++) {
        const decision = chain[idx]!;
        const view = viewById.get(decision.id)!;
        const recordingApp = recordingAppByRecordId.get(decision.id);

        // Four timestamps (B12)
        const recordedDayStart = calendarDayStartMs(decision.recordedAt, tzOffsetMinutes);
        const occurredInterval = parseDateInterval(decision.occurredAt, tzOffsetMinutes);
        const isBackfill =
          !!occurredInterval &&
          recordedDayStart !== undefined &&
          occurredInterval.endMs < recordedDayStart;

        const implementedAt = [
          ...new Set(
            view.implemented
              .map(g => appById.get(g.applicationId)?.appliedAt)
              .filter((t): t is string => Boolean(t))
          )
        ].sort();

        const timestamps: DecisionTimestamps = {
          ...(decision.occurredAt ? { occurredAt: decision.occurredAt } : {}),
          ...(decision.learnedAt ? { learnedAt: decision.learnedAt } : {}),
          recordedAt: decision.recordedAt,
          implementedAt,
          ...(implementedAt.length ? { latestImplementedAt: implementedAt[implementedAt.length - 1] } : {}),
          isBackfill
        };

        // Direct basis vs late explanations vs related background (B02)
        const directBasis = view.basedOn.filter(
          (b): b is Extract<GraphRecord, { type: "basis" }> => b.type === "basis"
        );
        const lateExplanations = view.explains.filter(
          (b): b is Extract<GraphRecord, { type: "basis" }> => b.type === "basis"
        );

        const relatedMap = new Map<string, { decision: DecisionRecord; targets: Set<string> }>();
        for (const t of decision.targets) {
          if (t.deleted) continue;
          for (const other of activeDecisionsByTarget.get(t.nodeId) ?? []) {
            const otherKey = JSON.stringify([other.topic, other.scope]);
            if (otherKey === tKey) continue;
            const existing = relatedMap.get(other.id);
            if (existing) existing.targets.add(t.nodeId);
            else relatedMap.set(other.id, { decision: other, targets: new Set([t.nodeId]) });
          }
        }
        const relatedBackground: RelatedBackgroundItem[] = [...relatedMap.values()].map(
          ({ decision: other, targets }) => ({
            decisionId: other.id,
            topic: other.topic,
            scope: other.scope,
            statement: other.statement,
            choice: other.choice,
            sharedTargetNodeIds: [...targets].sort(),
            note: "共享目标节点，并非本决定的直接依据"
          })
        );

        // Derived alternatives (no schema fields)
        const versionAlts: DerivedAlternative[] = [];
        for (const prior of view.previous) {
          versionAlts.push({
            kind: "replaced_version",
            id: prior.id,
            label: prior.statement,
            note: prior.occurredAt ? `前版（${prior.occurredAt}）` : "已替代前版"
          });
        }
        for (const other of members) {
          if (other.id !== decision.id && other.choice === "reject") {
            versionAlts.push({
              kind: "rejected_same_topic",
              id: other.id,
              label: other.statement,
              ...(other.reason ? { note: other.reason } : {})
            });
          }
        }
        for (const shelved of deriveShelvedOptions(decision.targets)) {
          versionAlts.push(shelved);
        }
        for (const alt of versionAlts) {
          topicAlts.set(`${alt.kind}:${alt.id}`, alt);
        }

        const effects = computeVersionEffects(decision, view, recordingApp, isBackfill);
        for (const e of effects) allEffectEntries.push(e);

        const verification = summarizeVerification(view);
        const reasonStatus = classifyReasonStatus(decision);
        const hasEstimateBasis = directBasis.some(b => b.kind === "estimate");
        const basisOnlyEstimates =
          directBasis.length > 0 &&
          directBasis.every(b => b.kind === "estimate") &&
          verification.status !== "passed";

        const changeKind: DecisionVersionHistory["changeKind"] =
          decision.choice === "reject" ? "rejected" : decision.replaces ? "revised" : "new";

        const versionEntry: DecisionVersionHistory = {
          decision,
          versionNumber: idx + 1,
          chainRootId,
          isCurrent: view.active,
          ...(view.replacedBy ? { replacedBy: view.replacedBy } : {}),
          changeKind,
          isRevision: Boolean(decision.replaces),
          timestamps,
          directBasis,
          lateExplanations,
          relatedBackground,
          alternatives: versionAlts,
          sync: view.sync,
          pendingGroups: view.pending,
          effects,
          verification,
          reasonStatus,
          basisOnlyEstimates,
          hasEstimateBasis,
          ...(recordingApp
            ? {
                recordingApplication: {
                  applicationId: recordingApp.id,
                  patchId: recordingApp.patchId,
                  beforeRev: recordingApp.beforeRev,
                  appliedAt: recordingApp.appliedAt
                }
              }
            : {})
        };
        versions.push(versionEntry);
      }
    }

    const activeVersions = versions.filter(v => v.isCurrent);
    const currentVersion = activeVersions[activeVersions.length - 1] ?? versions[versions.length - 1];
    const hasConflict = versions.some(
      v => v.isCurrent && (v.sync === "conflict" || v.verification.status === "conflict")
    );
    const hasPendingSync = versions.some(v => v.isCurrent && v.sync === "pending");

    const topicEntry: DecisionTopicHistory = {
      topicKey: tKey,
      topic: members[0]!.topic,
      scope: members[0]!.scope,
      versions,
      currentVersion,
      revisionCount: versions.filter(v => v.isRevision).length,
      hasConflict,
      hasPendingSync,
      alternatives: [...topicAlts.values()]
    };
    topics.push(topicEntry);
  }

  // Optional time-window bucketing (B06 / B12)
  let windowBuckets: WindowDecisionBuckets | undefined;
  if (options.window) {
    const winStart = Date.parse(options.window.sinceIso);
    const winEnd = Date.parse(options.window.untilIso);
    const winInterval: DateInterval = { startMs: winStart, endMs: winEnd, precision: "instant" };

    const decided: WindowDecisionEntry[] = [];
    const backfilled: WindowDecisionEntry[] = [];
    const implemented: WindowDecisionEntry[] = [];
    const windowEffects: DecisionEffectEntry[] = [];

    const makeWindowItem = (
      topic: DecisionTopicHistory,
      v: DecisionVersionHistory,
      itemEffects: DecisionEffectEntry[],
      implAt?: string
    ): WindowDecisionEntry => ({
      topicKey: topic.topicKey,
      topic: topic.topic,
      scope: topic.scope,
      decisionId: v.decision.id,
      versionNumber: v.versionNumber,
      changeKind: v.changeKind,
      isRevision: v.isRevision,
      source: v.decision.source,
      statement: v.decision.statement,
      ...(v.decision.replaces && decisionById.has(v.decision.replaces)
        ? { previousStatement: decisionById.get(v.decision.replaces)!.statement }
        : {}),
      choice: v.decision.choice,
      needsChanges: v.decision.needsChanges,
      sync: v.sync,
      hasConflict: v.sync === "conflict" || v.verification.status === "conflict",
      ...(v.decision.reason ? { reason: v.decision.reason } : {}),
      reasonStatus: v.reasonStatus,
      basisOnlyEstimates: v.basisOnlyEstimates,
      ...(v.timestamps.occurredAt ? { occurredAt: v.timestamps.occurredAt } : {}),
      recordedAt: v.timestamps.recordedAt,
      ...(implAt ? { implementedAt: implAt } : {}),
      effects: itemEffects,
      verification: v.verification
    });

    // Group per topic so a same-window v1 -> v2 revision appears once (latest version) instead of duplicating the topic (B06).
    for (const topic of topics) {
      let latestDecided: DecisionVersionHistory | undefined;
      let latestBackfilled: DecisionVersionHistory | undefined;
      let latestImplVersion: DecisionVersionHistory | undefined;
      const topicImplEffects: DecisionEffectEntry[] = [];

      for (const v of topic.versions) {
        const occurredInt = parseDateInterval(v.timestamps.occurredAt, tzOffsetMinutes);
        const recordedInt = parseDateInterval(v.timestamps.recordedAt, tzOffsetMinutes);
        const occurredInWin = !!occurredInt && intervalsOverlap(occurredInt, winInterval);
        const recordedInWin = !!recordedInt && intervalsOverlap(recordedInt, winInterval);

        const implInWinEffects = v.effects.filter(e => {
          if (!e.applicationId || (!e.groupId && e.scope !== "unlock")) return false;
          const t = parseDateInterval(e.appliedAt, tzOffsetMinutes);
          return !!t && intervalsOverlap(t, winInterval);
        });

        if (recordedInWin && (v.timestamps.isBackfill || !occurredInt)) {
          latestBackfilled = v;
        } else if (occurredInWin) {
          latestDecided = v;
        }

        if (implInWinEffects.length > 0) {
          latestImplVersion = v;
          for (const e of implInWinEffects) topicImplEffects.push(e);
        }
      }

      // If a newer version in the same topic was decided in-window, supersede an earlier backfilled version in the same topic.
      if (latestDecided && (!latestBackfilled || latestDecided.versionNumber >= latestBackfilled.versionNumber)) {
        decided.push(makeWindowItem(topic, latestDecided, latestDecided.effects));
      } else if (latestBackfilled) {
        backfilled.push(makeWindowItem(topic, latestBackfilled, latestBackfilled.effects));
      }

      if (latestImplVersion && topicImplEffects.length > 0) {
        const latestImpl = topicImplEffects
          .map(e => e.appliedAt)
          .filter((t): t is string => Boolean(t))
          .sort()
          .at(-1);
        implemented.push(makeWindowItem(topic, latestImplVersion, topicImplEffects, latestImpl));
        for (const e of topicImplEffects) windowEffects.push(e);
      }
    }

    windowBuckets = {
      window: { sinceIso: options.window.sinceIso, untilIso: options.window.untilIso },
      decided: sortWindowEntries(decided),
      backfilled: sortWindowEntries(backfilled),
      implemented: sortWindowEntries(implemented),
      deduplicatedEffects: deduplicateEffects(windowEffects)
    };
  }

  return {
    graphId: graph.id,
    graphTitle: graph.title,
    schemaVersion: graph.schemaVersion,
    hasDecisionHistory: true,
    ...(options.nodeId ? { nodeId: options.nodeId } : {}),
    topics,
    deduplicatedEffects: deduplicateEffects(allEffectEntries),
    inferredTradeoffs,
    snapshotStatus,
    ...(windowBuckets ? { windowBuckets } : {})
  };
}
