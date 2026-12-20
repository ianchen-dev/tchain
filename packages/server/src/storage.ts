import crypto from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import fs from "node:fs";
import path from "node:path";
import lockfile from "proper-lockfile";
import writeFileAtomic from "write-file-atomic";
import {
  applyOps,
  applySelectedPatchOps,
  parseRecordPlan,
  hasPrivateLocator,
  patchItemCount,
  recordError,
  stripPatchOpMeta,
  type RecordPlan,
  type RestoreSnapshot,
  ApplyError,
  computeNewlyUnlockedNodes,
  computePendingPatchOverlaps,
  diffGraphs,
  evaluatePatchAgainstGraph,
  extractPatchTouchedTargets,
  findPendingPatchOverlaps,
  hashGraph,
  normalizeMultilineText,
  normalizeOpsMultilineText,
  PatchFileSchema,
  preparePatchOps,
  serializeGraph,
  summarizeOps,
  validateGraph,
  type Diagnostic,
  type Graph,
  type HistoryEntry,
  type HistorySnapshotEntry,
  type HistorySource,
  type NewlyUnlockedNode,
  type Op,
  type OpSummaryCounts,
  type PatchEvaluation,
  type PatchFile,
  type PatchTouchedTargets,
  type PeerPatchOverlap,
  type PendingOverlapDetail,
  type SkippedGraphNotice,
  type SnapshotCoverageInfo
} from "@tchain/core";
import {
  HISTORY_SUBDIR,
  makeFileExistsChecker,
  makeLinkedGraphResolver,
  PATCHES_ARCHIVE_SUBDIR,
  PATCHES_SUBDIR,
  resolveGraphFiles,
  THOUGHTCHAIN_DIR
} from "./workspace.js";

export const MAX_HISTORY_REVS = 50;
export const MAX_ARCHIVED_PATCHES = 100;

export class PendingPatchOverlapError extends Error {
  readonly code = "PENDING_PATCH_OVERLAP";
  readonly hint = "请调用 list_pending_patches 融合旧提案后带 supersedes 重提；或先提醒用户审阅旧提案；确需分别审查时显式传 allowOverlap: true。";
  constructor(readonly overlaps: PendingOverlapDetail[]) {
    super(`新提案与 ${overlaps.length} 份待审提案重叠`);
    this.name = "PendingPatchOverlapError";
  }
}

export class StaleBaseError extends Error {
  readonly code = "STALE_BASE";
  readonly expectedBaseHash: string;
  readonly currentHash: string;

  constructor(expectedBaseHash: string, currentHash: string) {
    super(`图谱版本已变更（期望 ${expectedBaseHash}，当前 ${currentHash}）`);
    this.name = "StaleBaseError";
    this.expectedBaseHash = expectedBaseHash;
    this.currentHash = currentHash;
  }
}

export class NotFoundError extends Error {
  readonly code = "NOT_FOUND";

  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function atomicWriteText(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  let lastErr: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await writeFileAtomic(filePath, content, { encoding: "utf8" });
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "EPERM" || code === "EBUSY" || code === "EACCES") {
        await sleep(35 * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

export async function withWorkspaceLock<T>(
  workspaceRoot: string,
  fn: () => Promise<T>
): Promise<T> {
  const tcDir = path.join(path.resolve(workspaceRoot), THOUGHTCHAIN_DIR);
  if (!fs.existsSync(tcDir)) {
    fs.mkdirSync(tcDir, { recursive: true });
  }
  const lockPath = path.join(tcDir, ".lock");

  // Guard against a leftover regular file at .thoughtchain/.lock (proper-lockfile uses mkdir)
  try {
    if (fs.existsSync(lockPath) && fs.lstatSync(lockPath).isFile()) {
      fs.rmSync(lockPath, { force: true });
    }
  } catch {
    // ignore race
  }

  const release = await lockfile.lock(tcDir, {
    lockfilePath: lockPath,
    realpath: false,
    stale: 15_000,
    retries: {
      retries: 15,
      minTimeout: 30,
      maxTimeout: 200
    }
  });

  try {
    return await fn();
  } finally {
    await release().catch(() => {
      // ignore unlock errors if directory was cleaned up in tests
    });
  }
}

export function findGraphFilePath(workspaceRoot: string, graphId: string): string {
  const files = resolveGraphFiles(workspaceRoot, graphId);
  if (files.length === 0) {
    throw new NotFoundError(`Graph not found: ${graphId}`);
  }
  return files[0]!;
}

export interface LoadedValidatedGraph {
  filePath: string;
  relFile: string;
  graph: Graph;
  hash: string;
  warnings: Diagnostic[];
}

export function readValidatedGraph(
  workspaceRoot: string,
  graphId: string
): LoadedValidatedGraph {
  const filePath = findGraphFilePath(workspaceRoot, graphId);
  const relFile = path.relative(workspaceRoot, filePath).replace(/\\/g, "/");
  const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new ApplyError("Invalid JSON in graph file", [
      {
        level: "error",
        path: "$",
        code: "JSON_PARSE_ERROR",
        message: err instanceof Error ? err.message : String(err)
      }
    ]);
  }

  const fileExists = makeFileExistsChecker(workspaceRoot);
  const validation = validateGraph(parsed, { fileExists, resolveLinkedGraph: makeLinkedGraphResolver(workspaceRoot) });
  if (!validation.ok) {
    throw new ApplyError("Graph file failed validation", validation.errors);
  }

  const graph = parsed as Graph;
  return {
    filePath,
    relFile,
    graph,
    hash: hashGraph(graph),
    warnings: validation.warnings
  };
}

export function loadWorkspaceValidGraphs(workspaceRoot: string): {
  graphs: Graph[];
  skipped: SkippedGraphNotice[];
} {
  const files = resolveGraphFiles(workspaceRoot);
  const fileExists = makeFileExistsChecker(workspaceRoot);
  const graphs: Graph[] = [];
  const skipped: SkippedGraphNotice[] = [];

  for (const filePath of files) {
    const relFile = path.relative(workspaceRoot, filePath).replace(/\\/g, "/");
    const base = path.basename(filePath);
    const fallbackId = base.endsWith(".tgraph.json")
      ? base.slice(0, -".tgraph.json".length)
      : base;

    let parsed: unknown;
    try {
      const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
      parsed = JSON.parse(raw);
    } catch (err) {
      skipped.push({
        id: fallbackId,
        file: relFile,
        reason: err instanceof Error ? err.message : String(err)
      });
      continue;
    }

    const validation = validateGraph(parsed, { fileExists, resolveLinkedGraph: makeLinkedGraphResolver(workspaceRoot) });
    if (!validation.ok) {
      const partial = parsed as Partial<Graph>;
      skipped.push({
        id: typeof partial.id === "string" ? partial.id : fallbackId,
        file: relFile,
        reason: validation.errors[0]?.message ?? "图谱校验失败"
      });
      continue;
    }

    graphs.push(parsed as Graph);
  }

  return { graphs, skipped };
}

// ── History Snapshots (PRD §5.1 / §7.6) ─────────────────────────────────────

function getHistoryDir(workspaceRoot: string, graphId: string): string {
  return path.join(path.resolve(workspaceRoot), THOUGHTCHAIN_DIR, HISTORY_SUBDIR, graphId);
}

export function formatRevFilename(rev: number): string {
  return `rev-${String(rev).padStart(4, "0")}.json`;
}

export function readHistoryIndex(workspaceRoot: string, graphId: string): HistoryEntry[] {
  const indexPath = path.join(getHistoryDir(workspaceRoot, graphId), "index.json");
  if (!fs.existsSync(indexPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(indexPath, "utf8"));
    if (!Array.isArray(parsed)) return [];
    return (parsed as HistoryEntry[]).sort((a, b) => b.rev - a.rev);
  } catch {
    return [];
  }
}

export function readHistorySnapshot(
  workspaceRoot: string,
  graphId: string,
  rev: number
): Graph | null {
  const snapPath = path.join(getHistoryDir(workspaceRoot, graphId), formatRevFilename(rev));
  if (!fs.existsSync(snapPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(snapPath, "utf8"));
    const validation = validateGraph(parsed);
    if (!validation.ok) return null;
    return parsed as Graph;
  } catch {
    return null;
  }
}

export function loadDecisionHistorySnapshots(
  workspaceRoot: string,
  graphId: string
): {
  snapshots: HistorySnapshotEntry[];
  snapshotCoverage: SnapshotCoverageInfo;
} {
  const entries = readHistoryIndex(workspaceRoot, graphId).sort((a, b) => a.rev - b.rev);
  if (entries.length === 0) {
    return {
      snapshots: [],
      snapshotCoverage: { totalHistoryRevs: 0, truncated: false }
    };
  }
  const snapshots: HistorySnapshotEntry[] = [];
  for (const entry of entries) {
    const graph = readHistorySnapshot(workspaceRoot, graphId, entry.rev);
    if (!graph) continue;
    snapshots.push({
      rev: entry.rev,
      at: entry.at,
      title: entry.title,
      graph
    });
  }
  const earliestRetainedRev = entries[0]!.rev;
  const latestRetainedRev = entries[entries.length - 1]!.rev;
  return {
    snapshots,
    snapshotCoverage: {
      totalHistoryRevs: entries.length,
      earliestRetainedRev,
      latestRetainedRev,
      truncated: earliestRetainedRev > 1
    }
  };
}

export async function saveHistorySnapshotUnlocked(
  workspaceRoot: string,
  graphId: string,
  graph: Graph,
  meta: {
    source: HistorySource;
    title: string;
    counts?: OpSummaryCounts;
  }
): Promise<HistoryEntry> {
  const histDir = getHistoryDir(workspaceRoot, graphId);
  if (!fs.existsSync(histDir)) {
    fs.mkdirSync(histDir, { recursive: true });
  }

  const existing = readHistoryIndex(workspaceRoot, graphId).sort((a, b) => a.rev - b.rev);
  const nextRev = existing.length > 0 ? existing[existing.length - 1]!.rev + 1 : 1;

  const canonicalText = serializeGraph(graph);
  const hash = hashGraph(graph);
  const snapPath = path.join(histDir, formatRevFilename(nextRev));
  await atomicWriteText(snapPath, canonicalText);

  const entry: HistoryEntry = {
    rev: nextRev,
    at: new Date().toISOString(),
    source: meta.source,
    title: meta.title,
    counts: meta.counts ?? summarizeOps([]),
    hash,
    appliedPatches: listStoredPatches(workspaceRoot, graphId).flatMap(({ patch }) =>
      patch.state === "applied" || patch.state === "partially_applied"
        ? [{ id: patch.id, state: patch.state }] : [])
  };

  const nextIndex = [...existing, entry];
  while (nextIndex.length > MAX_HISTORY_REVS) {
    const evicted = nextIndex.shift()!;
    const evictedPath = path.join(histDir, formatRevFilename(evicted.rev));
    try {
      fs.rmSync(evictedPath, { force: true });
    } catch {
      // ignore cleanup error
    }
  }

  const indexPath = path.join(histDir, "index.json");
  await atomicWriteText(indexPath, `${JSON.stringify(nextIndex, null, 2)}\n`);
  return entry;
}

export async function createManualCheckpoint(
  workspaceRoot: string,
  graphId: string,
  title?: string
): Promise<HistoryEntry> {
  return await withWorkspaceLock(workspaceRoot, async () => {
    const loaded = readValidatedGraph(workspaceRoot, graphId);
    return await saveHistorySnapshotUnlocked(workspaceRoot, graphId, loaded.graph, {
      source: "manual_checkpoint",
      title: title?.trim() || "手动保存还原点",
      counts: summarizeOps([])
    });
  });
}

// ── Unified Mutation Pipeline (PRD §7.1 / §8.4) ─────────────────────────────

export interface MutateGraphParams {
  workspaceRoot: string;
  graphId: string;
  baseHash: string;
  ops: (Op | RestoreSnapshot)[];
  source?: HistorySource;
  title?: string;
  snapshotBefore?: boolean;
  preserveTimestamps?: boolean;
  now?: string;
  onBeforeWriteHash?: (nextHash: string) => void;
}

export interface MutateGraphResult {
  graph: Graph;
  previousGraph: Graph;
  hash: string;
  previousHash: string;
  inverse: (Op | RestoreSnapshot)[];
  warnings: Diagnostic[];
  savedRev: HistoryEntry | null;
}

function snapshotInverse(entry: HistoryEntry, fromHash: string): RestoreSnapshot {
  return { op: "restore_snapshot", rev: entry.rev, fromHash, toHash: entry.hash };
}

export async function mutateGraph(params: MutateGraphParams): Promise<MutateGraphResult> {
  const { workspaceRoot, graphId, baseHash, ops } = params;
  const fileExists = makeFileExistsChecker(workspaceRoot);

  return await withWorkspaceLock(workspaceRoot, async () => {
    const loaded = readValidatedGraph(workspaceRoot, graphId);
    if (loaded.hash !== baseHash) {
      throw new StaleBaseError(baseHash, loaded.hash);
    }

    const restore = ops.find(op => op.op === "restore_snapshot");
    if (restore) {
      const graph = readHistorySnapshot(workspaceRoot, graphId, restore.rev);
      if (ops.length !== 1 || !graph || graph.id !== graphId ||
          restore.fromHash !== loaded.hash || hashGraph(graph) !== restore.toHash)
        recordError("STALE_UNDO", "撤销快照已过期或与当前图不匹配");
      const savedRev = await saveHistorySnapshotUnlocked(workspaceRoot, graphId, loaded.graph, {
        source: "manual", title: params.title ?? "会话撤销前快照",
        counts: summarizeOps(diffGraphs(loaded.graph, graph))
      });
      params.onBeforeWriteHash?.(restore.toHash);
      await atomicWriteText(loaded.filePath, serializeGraph(graph));
      return { graph, previousGraph: loaded.graph, previousHash: loaded.hash, hash: restore.toHash,
        savedRev, warnings: validateGraph(graph, { fileExists }).warnings,
        inverse: [snapshotInverse(savedRev, restore.toHash)] };
    }
    const graphOps = ops.filter(op => op.op !== "restore_snapshot");
    const applied = applyOps(loaded.graph, graphOps, {
      fileExists,
      resolveLinkedGraph: makeLinkedGraphResolver(workspaceRoot),
      ...(params.preserveTimestamps ? {} : { now: params.now ?? new Date().toISOString() })
    });
    const nextText = serializeGraph(applied.graph);
    const nextHash = hashGraph(applied.graph);

    const hasCascadeDelete = ops.some((o) => o.op === "remove_node" && o.cascade);
    const retireTargets = loaded.graph.schemaVersion === 2 && graphOps.some(op => op.op === "remove_node");
    const shouldSnapshot = Boolean(params.snapshotBefore) || hasCascadeDelete || retireTargets;

    let savedRev: HistoryEntry | null = null;
    if (shouldSnapshot) {
      const source: HistorySource =
        params.source ?? (hasCascadeDelete ? "cascade_delete" : "manual");
      const snapTitle =
        params.title ??
        (hasCascadeDelete ? "级联删除前自动快照" : "变更前自动快照");
      savedRev = await saveHistorySnapshotUnlocked(workspaceRoot, graphId, loaded.graph, {
        source,
        title: snapTitle,
        counts: summarizeOps(graphOps)
      });
    }

    params.onBeforeWriteHash?.(nextHash);
    await atomicWriteText(loaded.filePath, nextText);

    return {
      graph: applied.graph,
      previousGraph: loaded.graph,
      hash: nextHash,
      previousHash: loaded.hash,
      inverse: retireTargets ? [snapshotInverse(savedRev!, nextHash)] : applied.inverse,
      warnings: applied.warnings,
      savedRev
    };
  });
}

// ── Rollback (PRD §7.6: reversible rollback) ────────────────────────────────

export interface RollbackResult {
  graph: Graph;
  hash: string;
  rolledBackToRev: number;
  savedRev: HistoryEntry;
  diffOps: Op[];
  warnings: Diagnostic[];
  restoredPatchIds: string[];
}

export async function rollbackGraph(params: {
  workspaceRoot: string;
  graphId: string;
  rev: number;
  onBeforeWriteHash?: (nextHash: string) => void;
}): Promise<RollbackResult> {
  const { workspaceRoot, graphId, rev } = params;
  const fileExists = makeFileExistsChecker(workspaceRoot);

  return await withWorkspaceLock(workspaceRoot, async () => {
    const loaded = readValidatedGraph(workspaceRoot, graphId);
    const targetGraph = readHistorySnapshot(workspaceRoot, graphId, rev);
    if (!targetGraph || targetGraph.id !== graphId) {
      throw new NotFoundError(`History revision rev-${String(rev).padStart(4, "0")} not found`);
    }

    // Read before saving: retention may evict the selected revision.
    const history = readHistoryIndex(workspaceRoot, graphId);
    const targetEntry = history.find((entry) => entry.rev === rev);
    const targetApplied = targetEntry?.appliedPatches
      ? new Map(targetEntry.appliedPatches.map((patch) => [patch.id, patch.state]))
      : null;
    const patchChanges = listStoredPatches(workspaceRoot, graphId).flatMap((rec) => {
      if (rec.patch.state === "rejected" || rec.patch.state === "superseded") return [];
      const application = rec.patch.application ?? inferLegacyApplication(rec.patch, history);
      if (!application) return [];
      const state: PatchFile["state"] = targetApplied
        ? targetApplied.get(rec.patch.id) ?? "pending"
        : application.beforeRev < rev ? application.state : "pending";
      if (state === rec.patch.state) return [];
      return [{ rec, patch: { ...rec.patch, state, application: {
        ...application, state: state === "pending" ? application.state : state
      } } }];
    });

    const diffOps = diffGraphs(loaded.graph, targetGraph);
    const savedRev = await saveHistorySnapshotUnlocked(workspaceRoot, graphId, loaded.graph, {
      source: "rollback",
      title: `回退前快照（→ rev-${String(rev).padStart(4, "0")}）`,
      counts: summarizeOps(diffOps)
    });

    const validation = validateGraph(targetGraph, { fileExists, resolveLinkedGraph: makeLinkedGraphResolver(workspaceRoot) });
    const nextText = serializeGraph(targetGraph);
    const nextHash = hashGraph(targetGraph);

    params.onBeforeWriteHash?.(nextHash);
    await atomicWriteText(loaded.filePath, nextText);

    const restoredPatchIds: string[] = [];
    for (const { rec, patch } of patchChanges) {
      if (patch.state === "pending") {
        const pendingPath = path.join(getPatchesDir(workspaceRoot), path.basename(rec.filePath));
        await atomicWriteText(pendingPath, `${JSON.stringify(patch, null, 2)}\n`);
        // The pending copy takes precedence over the retained archive backup.
        restoredPatchIds.push(patch.id);
      } else if (path.dirname(rec.filePath) === getPatchesArchiveDir(workspaceRoot)) {
        await atomicWriteText(rec.filePath, `${JSON.stringify(patch, null, 2)}\n`);
      } else {
        await archivePatchUnlocked(workspaceRoot, rec.filePath, patch);
      }
    }

    return {
      graph: targetGraph,
      hash: nextHash,
      rolledBackToRev: rev,
      savedRev,
      diffOps,
      warnings: validation.warnings,
      restoredPatchIds
    };
  });
}

// ── Patch Store (PRD §5.1 / §7.3 / §7.5) ────────────────────────────────────

function getPatchesDir(workspaceRoot: string): string {
  return path.join(path.resolve(workspaceRoot), THOUGHTCHAIN_DIR, PATCHES_SUBDIR);
}

function getPatchesArchiveDir(workspaceRoot: string): string {
  return path.join(getPatchesDir(workspaceRoot), PATCHES_ARCHIVE_SUBDIR);
}

/** Pending copies override archive backups, including failed archive cleanups. */
function listStoredPatches(workspaceRoot: string, graphId: string): StoredPatchRecord[] {
  const records = new Map<string, StoredPatchRecord>();
  for (const dir of [getPatchesArchiveDir(workspaceRoot), getPatchesDir(workspaceRoot)]) {
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir).filter((file) => file.endsWith(".patch.json"))) {
      const filePath = path.join(dir, name);
      let patch: PatchFile;
      try {
        const parsed = PatchFileSchema.safeParse(JSON.parse(fs.readFileSync(filePath, "utf8")));
        if (!parsed.success || parsed.data.graphId !== graphId) continue;
        patch = parsed.data;
      } catch {
        // Match pending-list behavior for unrelated malformed files.
        continue;
      }
      records.set(patch.id, { patch, filePath,
        relFile: path.relative(workspaceRoot, filePath).replace(/\\/g, "/") });
    }
  }
  return [...records.values()];
}

function inferLegacyApplication(patch: PatchFile, history: HistoryEntry[]): PatchFile["application"] {
  if (patch.state !== "applied" && patch.state !== "partially_applied") return undefined;
  const candidates = history.filter((entry) => entry.source === "patch"
    && entry.title === `应用提案前：${patch.title}`
    && (!patch.createdAt || entry.at >= patch.createdAt));
  // Older files have no explicit linkage. Avoid guessing among repeated titles.
  const exactBase = candidates.filter((entry) => entry.hash === patch.baseHash);
  const matches = exactBase.length > 0 ? exactBase : candidates;
  if (matches.length !== 1) return undefined;
  return { beforeRev: matches[0]!.rev, state: patch.state };
}

function slugifyAscii(input: string, fallback: string): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  return cleaned.length > 0 ? cleaned : fallback;
}

function formatPatchTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours()
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export function generatePatchId(author: string, title: string): string {
  const ts = formatPatchTimestamp(new Date());
  const authorSlug = slugifyAscii(author, "agent");
  const titleSlug = slugifyAscii(title, "patch");
  const rand = crypto.randomBytes(2).toString("hex");
  return `${ts}-${authorSlug}-${titleSlug}-${rand}`;
}

export interface ProposePatchParams {
  workspaceRoot: string;
  graphId: string;
  title: string;
  rationale: string;
  author?: string;
  ops: Op[];
  recordPlan?: RecordPlan;
  supersedes?: string[];
  allowOverlap?: boolean;
}

export interface ProposePatchResult {
  patch: PatchFile;
  filePath: string;
  relFile: string;
  summary: OpSummaryCounts;
  supersededPatchIds: string[];
  pendingCount: number;
  deduplicated?: boolean;
}

export async function proposePatch(params: ProposePatchParams): Promise<ProposePatchResult> {
  const { workspaceRoot, graphId, title, rationale, ops } = params;
  const author = params.author?.trim() || "agent";
  const fileExists = makeFileExistsChecker(workspaceRoot);

  return await withWorkspaceLock(workspaceRoot, async () => {
    const recordPlan = params.recordPlan === undefined ? undefined : parseRecordPlan(params.recordPlan);
    if (recordPlan && hasPrivateLocator({ title, rationale, author, ops, supersedes: params.supersedes }))
      recordError("PRIVATE_LOCATOR", "提案包含不可共享的定位或凭据");
    if (!ops || (!ops.length && !recordPlan)) {
      throw new ApplyError("Patch must contain at least one op", [
        {
          level: "error",
          path: "ops",
          code: "EMPTY_OPS",
          message: "变更提案至少需要包含 1 条原子操作",
          hint: "请在 ops 数组中提供 add_node / update_node / remove_node / add_edge / remove_edge 操作"
        }
      ]);
    }

    const loaded = readValidatedGraph(workspaceRoot, graphId);
    if (recordPlan) {
      const existing = listStoredPatches(workspaceRoot, graphId)
        .find(r => r.patch.recordPlan?.requestId === recordPlan.requestId);
      if (existing) {
        const { patch, relFile, filePath } = existing;
        if (patch.title !== (title.trim() || "AI 变更提案") ||
            patch.rationale !== normalizeMultilineText(rationale).trim() ||
            !isDeepStrictEqual(patch.supersedes ?? [], [...new Set(params.supersedes ?? [])]) ||
            JSON.stringify(patch.recordPlan) !== JSON.stringify(recordPlan) ||
            !isDeepStrictEqual(patch.ops.map(stripPatchOpMeta), normalizeOpsMultilineText(ops)))
          recordError("REQUEST_CONFLICT", "请求标识已用于不同内容，请使用新的请求标识");
        return { patch, relFile, filePath, deduplicated: true, pendingCount: listPendingPatches(workspaceRoot, graphId).length,
          summary: summarizeOps(patch.ops), supersededPatchIds: patch.supersedes ?? [] };
      }
      if (loaded.graph.applications?.some(a => a.requestId === recordPlan.requestId))
        recordError("ALREADY_APPLIED", "该请求已记账");
    }
    const supersedes = [...new Set(params.supersedes ?? [])];
    const supersededRecords = supersedes.map((id) => {
      let rec: ReturnType<typeof findPatchRecord> = null;
      if (id && !id.includes("/") && !id.includes("\\") && !id.includes("..")) {
        try { rec = findPatchRecord(workspaceRoot, id); } catch { /* Invalid file is not a pending proposal. */ }
      }
      if (!rec || rec.archived || rec.patch.state !== "pending" || rec.patch.graphId !== loaded.graph.id
        || loaded.graph.applications?.some(a => a.patchId === rec.patch.id)
        || rec.patch.id !== id) {
        throw new ApplyError("Invalid supersedes", [{ level: "error", path: "supersedes",
          code: "INVALID_SUPERSEDES", message: `只能替代同图谱中未归档的待审提案：${id}` }]);
      }
      return rec;
    });
    const normalizedOps = normalizeOpsMultilineText(ops);
    const prepared = preparePatchOps(loaded.graph, normalizedOps, { fileExists, resolveLinkedGraph: makeLinkedGraphResolver(workspaceRoot) });
    const remainingPending = listPendingPatches(workspaceRoot, loaded.graph.id)
      .filter((rec) => !supersedes.includes(rec.patch.id));
    const overlaps = findPendingPatchOverlaps(prepared.ops, remainingPending.map((rec) => rec.patch), loaded.graph);
    if (overlaps.length && params.allowOverlap !== true) throw new PendingPatchOverlapError(overlaps);

    const id = generatePatchId(author, title);
    const targets = new Set(recordPlan?.records.flatMap(r => r.targets.map(t => t.nodeId)));
    const patch: PatchFile = {
      id,
      graphId: loaded.graph.id,
      baseHash: loaded.hash,
      author,
      title: title.trim() || "AI 变更提案",
      rationale: normalizeMultilineText(rationale).trim(),
      createdAt: new Date().toISOString(),
      state: "pending",
      ...(supersedes.length ? { supersedes } : {}),
      ops: prepared.ops,
      ...(recordPlan ? { recordPlan, recordTargets: loaded.graph.nodes.filter(n => targets.has(n.id))
        .map(n => ({ nodeId: n.id, createdAt: n.createdAt })) } : {}),
      diagnostics: prepared.warnings
    };
    if (recordPlan) {
      const preview = applySelectedPatchOps(loaded.graph, patch,
        Array.from({ length: patchItemCount(patch) }, (_, i) => i), { fileExists });
      patch.diagnostics = preview.warnings;
      // The persisted diff may also contain old field values from the graph.
      if (hasPrivateLocator(patch.ops) || hasPrivateLocator(patch.diagnostics))
        recordError("PRIVATE_LOCATOR", "共享差异包含不可共享的定位或凭据，请先清理相关字段");
    }

    const patchesDir = getPatchesDir(workspaceRoot);
    if (!fs.existsSync(patchesDir)) {
      fs.mkdirSync(patchesDir, { recursive: true });
    }
    const filePath = path.join(patchesDir, `${id}.patch.json`);
    await atomicWriteText(filePath, `${JSON.stringify(patch, null, 2)}\n`);
    for (const rec of supersededRecords) {
      await archivePatchUnlocked(workspaceRoot, rec.filePath, { ...rec.patch, state: "superseded",
        supersededBy: id, supersededAt: patch.createdAt });
    }

    return {
      patch,
      filePath,
      relFile: path.relative(workspaceRoot, filePath).replace(/\\/g, "/"),
      summary: prepared.summary,
      supersededPatchIds: supersedes,
      pendingCount: listPendingPatches(workspaceRoot, loaded.graph.id).length
    };
  });
}

interface StoredPatchRecord {
  patch: PatchFile;
  filePath: string;
  relFile: string;
  evaluation?: PatchEvaluation;
}

export interface PendingPatchRecord extends StoredPatchRecord {
  touched: PatchTouchedTargets;
  overlap: PeerPatchOverlap;
}

export function listPendingPatches(
  workspaceRoot: string,
  graphId?: string
): PendingPatchRecord[] {
  const patchesDir = getPatchesDir(workspaceRoot);
  if (!fs.existsSync(patchesDir)) return [];

  const fileExists = makeFileExistsChecker(workspaceRoot);
  const graphCache = new Map<string, Graph | null>();

  const loadGraphCached = (gid: string): Graph | null => {
    if (graphCache.has(gid)) return graphCache.get(gid) ?? null;
    try {
      const loaded = readValidatedGraph(workspaceRoot, gid);
      graphCache.set(gid, loaded.graph);
      return loaded.graph;
    } catch {
      graphCache.set(gid, null);
      return null;
    }
  };

  const files = fs
    .readdirSync(patchesDir)
    .filter((name) => name.endsWith(".patch.json"))
    .sort()
    .reverse();

  const records: PendingPatchRecord[] = [];
  for (const name of files) {
    const filePath = path.join(patchesDir, name);
    try {
      if (!fs.statSync(filePath).isFile()) continue;
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
      const parsed = PatchFileSchema.safeParse(raw);
      if (!parsed.success) continue;
      const patch = parsed.data;
      if (patch.state !== "pending") continue;
      if (graphId && patch.graphId !== graphId) continue;

      const curGraph = loadGraphCached(patch.graphId);
      const evaluation = curGraph
        ? evaluatePatchAgainstGraph(curGraph, patch, { fileExists, resolveLinkedGraph: makeLinkedGraphResolver(workspaceRoot) })
        : undefined;

      const touched = extractPatchTouchedTargets(patch.ops, curGraph ?? undefined);
      if (patch.recordPlan) {
        const direct = patch.recordPlan.records.flatMap(r => r.targets.map(t => t.nodeId));
        touched.nodeIds = [...new Set([...touched.nodeIds, ...direct])].sort();
      }
      records.push({
        patch,
        filePath,
        relFile: path.relative(workspaceRoot, filePath).replace(/\\/g, "/"),
        touched,
        overlap: { overlappingPatchIds: [], overlappingNodeIds: [], overlappingEdgeKeys: [] },
        ...(evaluation ? { evaluation } : {})
      });
    } catch {
      // skip malformed patch file
    }
  }

  for (const gid of new Set(records.map((rec) => rec.patch.graphId))) {
    const group = records.filter((rec) => rec.patch.graphId === gid);
    const overlaps = computePendingPatchOverlaps(group.map((rec) => rec.patch), loadGraphCached(gid) ?? undefined);
    for (const rec of group) rec.overlap = overlaps.get(rec.patch.id)!;
  }
  return records.sort((a, b) => (b.patch.createdAt ?? "").localeCompare(a.patch.createdAt ?? "")
    || b.patch.id.localeCompare(a.patch.id));
}

export async function rejectPatchesBatch(
  workspaceRoot: string, graphId: string, patchIds: string[]
): Promise<{ rejectedIds: string[]; skippedIds: string[] }> {
  return withWorkspaceLock(workspaceRoot, async () => {
    const rejectedIds: string[] = [];
    const skippedIds: string[] = [];
    for (const id of new Set(patchIds)) {
      const rec = findPatchRecord(workspaceRoot, id);
      if (!rec || rec.archived || rec.patch.state !== "pending" || rec.patch.graphId !== graphId) {
        skippedIds.push(id);
        continue;
      }
      if (rec.patch.recordPlan && readValidatedGraph(workspaceRoot, graphId).graph.applications?.some(a => a.patchId === rec.patch.id)) {
        skippedIds.push(id);
        continue;
      }
      await archivePatchUnlocked(workspaceRoot, rec.filePath, { ...rec.patch, state: "rejected" });
      rejectedIds.push(id);
    }
    return { rejectedIds, skippedIds };
  });
}

export function findPatchRecord(
  workspaceRoot: string,
  patchId: string
): { patch: PatchFile; filePath: string; archived: boolean } | null {
  const cleanId = patchId.endsWith(".patch.json")
    ? patchId.slice(0, -".patch.json".length)
    : patchId;
  if (cleanId.includes("/") || cleanId.includes("\\") || cleanId.includes("..")) {
    return null;
  }

  const pendingPath = path.join(getPatchesDir(workspaceRoot), `${cleanId}.patch.json`);
  if (fs.existsSync(pendingPath)) {
    const raw = JSON.parse(fs.readFileSync(pendingPath, "utf8"));
    const parsed = PatchFileSchema.safeParse(raw);
    if (parsed.success) {
      return { patch: parsed.data, filePath: pendingPath, archived: false };
    }
  }

  const archivedPath = path.join(getPatchesArchiveDir(workspaceRoot), `${cleanId}.patch.json`);
  if (fs.existsSync(archivedPath)) {
    const raw = JSON.parse(fs.readFileSync(archivedPath, "utf8"));
    const parsed = PatchFileSchema.safeParse(raw);
    if (parsed.success) {
      return { patch: parsed.data, filePath: archivedPath, archived: true };
    }
  }

  return null;
}

async function archivePatchUnlocked(
  workspaceRoot: string,
  pendingFilePath: string,
  updatedPatch: PatchFile
): Promise<string> {
  const archiveDir = getPatchesArchiveDir(workspaceRoot);
  if (!fs.existsSync(archiveDir)) {
    fs.mkdirSync(archiveDir, { recursive: true });
  }
  const destPath = path.join(archiveDir, path.basename(pendingFilePath));
  // Persist the terminal state before archiving: a failed removal must never
  // leave a pending proposal that can be applied a second time.
  await atomicWriteText(pendingFilePath, `${JSON.stringify(updatedPatch, null, 2)}\n`);
  await atomicWriteText(destPath, `${JSON.stringify(updatedPatch, null, 2)}\n`);
  try {
    // Node v24.13.0 on Windows can silently leave files behind when rmSync
    // receives a path containing Chinese characters. unlink deletes a file
    // directly and also reports sharing/permission errors instead of hiding them.
    for (let attempt = 0; ; attempt++) {
      try {
        fs.unlinkSync(pendingFilePath);
        if (fs.existsSync(pendingFilePath)) throw new Error("File still exists after unlink");
        break;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT") break;
        if (attempt < 4 && ["EPERM", "EBUSY", "EACCES"].includes(code ?? "")) {
          await sleep(35 * (attempt + 1));
          continue;
        }
        throw err;
      }
    }
  } catch (err) {
    const message = "提案已处理并归档，但清理待审文件失败";
    console.warn(message, err);
    updatedPatch.diagnostics.push({ level: "warning", path: path.basename(pendingFilePath),
      code: "PATCH_CLEANUP_FAILED", message });
    await atomicWriteText(destPath, `${JSON.stringify(updatedPatch, null, 2)}\n`);
  }

  // Rolling retention: keep latest MAX_ARCHIVED_PATCHES
  const archivedFiles = fs
    .readdirSync(archiveDir)
    .filter((f) => f.endsWith(".patch.json"))
    .sort();
  while (archivedFiles.length > MAX_ARCHIVED_PATCHES) {
    const oldest = archivedFiles.shift()!;
    try {
      fs.unlinkSync(path.join(archiveDir, oldest));
    } catch {
      // ignore
    }
  }
  return destPath;
}

export interface ApplyPatchResult {
  graph: Graph;
  hash: string;
  inverse: (Op | RestoreSnapshot)[];
  warnings: Diagnostic[];
  patch: PatchFile;
  appliedIndices: number[];
  skippedIndices: number[];
  savedRev: HistoryEntry;
  newlyUnlockedNodes: NewlyUnlockedNode[];
}

export async function applyPatchById(params: {
  workspaceRoot: string;
  patchId: string;
  only?: number[];
  recordsOnly?: boolean;
  graphId?: string;
  onBeforeWriteHash?: (nextHash: string) => void;
}): Promise<ApplyPatchResult> {
  const { workspaceRoot, patchId, only } = params;
  const fileExists = makeFileExistsChecker(workspaceRoot);

  return await withWorkspaceLock(workspaceRoot, async () => {
    const rec = findPatchRecord(workspaceRoot, patchId);
    if (!rec) {
      throw new NotFoundError(`Patch not found: ${patchId}`);
    }
    if (params.graphId && rec.patch.graphId !== params.graphId)
      throw new NotFoundError("Patch does not belong to this graph");
    const loaded = readValidatedGraph(workspaceRoot, rec.patch.graphId);
    const receipt = loaded.graph.applications?.find(a => a.patchId === rec.patch.id);
    if (receipt && !rec.archived) {
      const savedRev = readHistoryIndex(workspaceRoot, rec.patch.graphId).find(h => h.rev === receipt.beforeRev);
      if (!savedRev) recordError("MISSING_HISTORY", "提案已经应用，升级前快照已过期");
      const skippedIndices = Array.from({ length: patchItemCount(rec.patch) }, (_, i) => i)
        .filter(i => !receipt.selectedIndices.includes(i));
      const state = skippedIndices.length ? "partially_applied" : "applied";
      const patch: PatchFile = { ...rec.patch, state, application: { beforeRev: savedRev.rev, state } };
      await archivePatchUnlocked(workspaceRoot, rec.filePath, patch);
      return { graph: loaded.graph, hash: loaded.hash, inverse: [], warnings: loaded.warnings,
        patch, appliedIndices: receipt.selectedIndices, skippedIndices, savedRev, newlyUnlockedNodes: [] };
    }
    if (rec.archived || rec.patch.state !== "pending") {
      throw new ApplyError(`Patch "${patchId}" is already ${rec.patch.state}`, [
        {
          level: "error",
          path: "patch.state",
          code: "PATCH_NOT_PENDING",
          message: `提案 ${patchId} 已处理（状态：${rec.patch.state}），无法重复应用`
        }
      ]);
    }

    const count = patchItemCount(rec.patch);
    const evaluation = !rec.patch.recordPlan && !only
      ? evaluatePatchAgainstGraph(loaded.graph, rec.patch, { fileExists, resolveLinkedGraph: makeLinkedGraphResolver(workspaceRoot) })
      : undefined;

    let selectedIndices: number[];
    if (params.recordsOnly) {
      if (only !== undefined || !rec.patch.recordPlan?.records.length)
        recordError("INVALID_RECORD_SELECTION", "仅记录须有新记录且不能同时指定索引");
      selectedIndices = rec.patch.recordPlan.records.map((_, i) => rec.patch.ops.length + i);
    } else if (only !== undefined) {
      const invalid = only.filter(
        (idx) => !Number.isInteger(idx) || idx < 0 || idx >= count
      );
      if (invalid.length > 0) {
        throw new ApplyError(`Invalid op indices: ${invalid.join(", ")}`, [
          {
            level: "error",
            path: "only",
            code: "INVALID_OP_INDEX",
            message: `无效的操作序号：${invalid.join(", ")}`
          }
        ]);
      }
      selectedIndices = [...new Set(only)].sort((a, b) => a - b);
    } else {
      selectedIndices = evaluation?.defaultSelectedIndices ?? Array.from({ length: count }, (_, i) => i);
    }

    if (selectedIndices.length === 0) {
      throw new ApplyError("No ops selected to apply", [
        {
          level: "error",
          path: "only",
          code: "NO_OPS_SELECTED",
          message: evaluation?.hasConflicts
            ? "该提案中的所有操作均与当前图谱存在冲突，未自动选中任何操作"
            : "请至少勾选一条变更操作"
        }
      ]);
    }

    const applied = applySelectedPatchOps(loaded.graph, rec.patch, selectedIndices, {
      fileExists,
      resolveLinkedGraph: makeLinkedGraphResolver(workspaceRoot),
      now: new Date().toISOString()
    });
    const newlyUnlockedNodes = computeNewlyUnlockedNodes(loaded.graph, applied.graph);
    const selectedSet = new Set(selectedIndices);
    const skippedIndices = Array.from({ length: count }, (_, i) => i)
      .filter((i) => !selectedSet.has(i));
    const selectedOps = rec.patch.ops.filter((_, i) => selectedSet.has(i));

    const savedRev = await saveHistorySnapshotUnlocked(
      workspaceRoot,
      rec.patch.graphId,
      loaded.graph,
      {
        source: "patch",
        title: `应用提案前：${rec.patch.title}`,
        counts: summarizeOps(selectedOps)
      }
    );

    const application = applied.graph.applications?.at(-1);
    if (application?.patchId === rec.patch.id) application.beforeRev = savedRev.rev;
    const nextText = serializeGraph(applied.graph);
    const nextHash = hashGraph(applied.graph);
    params.onBeforeWriteHash?.(nextHash);
    await atomicWriteText(loaded.filePath, nextText);

    const nextState: PatchFile["state"] =
      selectedIndices.length === count ? "applied" : "partially_applied";
    const archivedPatch: PatchFile = {
      ...rec.patch,
      state: nextState,
      application: { beforeRev: savedRev.rev, state: nextState },
      diagnostics: applied.warnings
    };
    await archivePatchUnlocked(workspaceRoot, rec.filePath, archivedPatch);

    return {
      graph: applied.graph,
      hash: nextHash,
      inverse: rec.patch.recordPlan || (loaded.graph.schemaVersion === 2 && selectedOps.some(op => op.op === "remove_node"))
        ? [snapshotInverse(savedRev, nextHash)] : applied.inverse,
      warnings: applied.warnings,
      patch: archivedPatch,
      appliedIndices: selectedIndices,
      skippedIndices,
      savedRev,
      newlyUnlockedNodes
    };
  });
}

export async function rejectPatchById(
  workspaceRoot: string,
  patchId: string,
  graphId?: string
): Promise<PatchFile> {
  return await withWorkspaceLock(workspaceRoot, async () => {
    const rec = findPatchRecord(workspaceRoot, patchId);
    if (!rec || (graphId && rec.patch.graphId !== graphId)) {
      throw new NotFoundError(`Patch not found: ${patchId}`);
    }
    if (rec.archived || rec.patch.state !== "pending") {
      throw new ApplyError(`Patch "${patchId}" is already ${rec.patch.state}`, [
        {
          level: "error",
          path: "patch.state",
          code: "PATCH_NOT_PENDING",
          message: `提案 ${patchId} 已处理（状态：${rec.patch.state}）`
        }
      ]);
    }

    if (rec.patch.recordPlan && readValidatedGraph(workspaceRoot, rec.patch.graphId).graph.applications?.some(a => a.patchId === rec.patch.id))
      recordError("ALREADY_APPLIED", "图谱已提交，请重试应用以完成归档");
    const rejectedPatch: PatchFile = {
      ...rec.patch,
      state: "rejected"
    };
    await archivePatchUnlocked(workspaceRoot, rec.filePath, rejectedPatch);
    return rejectedPatch;
  });
}
