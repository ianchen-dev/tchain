import fs from "node:fs";
import path from "node:path";
import lockfile from "proper-lockfile";
import writeFileAtomic from "write-file-atomic";
import {
  findThoughtchainWorkspaceRoot,
  findWorkspaceInRegistry,
  getTchainHome,
  readRegistry,
  sameWorkspacePath
} from "../registry.js";
import { resolveGraphFiles } from "../workspace.js";
import {
  ACTIVE_STATUSES,
  buildResumeCommand,
  RuntimeSessionsFileSchema,
  type AgentSessionRecord,
  type BindingSource,
  type GlobalSessionsProjection,
  type GraphSessionsProjection,
  type HookBindingHint,
  type ManualBindBody,
  type NodeSessionBinding,
  type NormalizedHookEvent,
  type RuntimeSessionSummaryCounts,
  type RuntimeSessionsFile
} from "./types.js";

export const STALE_ACTIVE_MS = 15 * 60 * 1000; // 15 minutes
export const STALE_IDLE_MS = 2 * 60 * 60 * 1000; // 2 hours
export const ARCHIVE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const MAX_HOT_SESSIONS = 500;
export const MAX_REFERENCED_BINDINGS = 10;
export const MAX_PATCHED_BINDINGS = 20;
export const MAX_SUBAGENTS_PER_SESSION = 20;
export const DEFAULT_HISTORY_LIMIT_PER_NODE = 10;

const STRONG_SOURCES: ReadonlySet<BindingSource> = new Set([
  "manual",
  "dispatch_prompt",
  "dispatch_env"
]);

export function getRuntimeDir(tchainHome?: string): string {
  return path.join(getTchainHome(tchainHome), "runtime");
}

export function getSessionsFilePath(tchainHome?: string): string {
  return path.join(getRuntimeDir(tchainHome), "sessions.json");
}

export function getSessionsLockPath(tchainHome?: string): string {
  return path.join(getRuntimeDir(tchainHome), ".sessions.lock");
}

export function getArchiveDir(tchainHome?: string): string {
  return path.join(getRuntimeDir(tchainHome), "archive");
}

export function defaultIsPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function emptySessionsFile(nowIso: string): RuntimeSessionsFile {
  return {
    version: 1,
    updatedAt: nowIso,
    sessions: [],
    subagentParents: {}
  };
}

function emptyCounts(): RuntimeSessionSummaryCounts {
  return { total: 0, working: 0, waitingUser: 0, idle: 0 };
}

function truncateText(value: string, maxLen: number): string {
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function sameBindingTarget(
  a: Pick<NodeSessionBinding, "workspaceId" | "graphId" | "nodeId">,
  b: Pick<NodeSessionBinding, "workspaceId" | "graphId" | "nodeId">
): boolean {
  return a.workspaceId === b.workspaceId && a.graphId === b.graphId && a.nodeId === b.nodeId;
}

function collectGraphIds(record: AgentSessionRecord): string[] {
  const set = new Set<string>();
  for (const b of record.bindings) {
    set.add(b.graphId);
  }
  return [...set];
}

function trimWeakBindings(bindings: NodeSessionBinding[]): NodeSessionBinding[] {
  const primaries = bindings.filter((b) => b.role === "primary");
  const patched = bindings
    .filter((b) => b.role === "patched")
    .sort((a, b) => Date.parse(b.lastTouchedAt) - Date.parse(a.lastTouchedAt))
    .slice(0, MAX_PATCHED_BINDINGS);
  const refs = bindings
    .filter((b) => b.role === "referenced")
    .sort((a, b) => Date.parse(b.lastTouchedAt) - Date.parse(a.lastTouchedAt))
    .slice(0, MAX_REFERENCED_BINDINGS);
  return [...primaries, ...patched, ...refs];
}

function defaultWorkspaceResolver(tchainHome: string): (hintOrPath: string) => string | null {
  return (hintOrPath: string) => {
    const trimmed = hintOrPath.trim();
    if (!trimmed) return null;
    try {
      const registry = readRegistry(tchainHome);
      const found = findWorkspaceInRegistry(registry, trimmed);
      return found?.id ?? null;
    } catch {
      return null;
    }
  };
}

function defaultGraphExistsChecker(
  tchainHome: string
): (workspaceId: string, graphId: string) => boolean {
  return (workspaceId: string, graphId: string) => {
    try {
      const registry = readRegistry(tchainHome);
      const entry = registry.workspaces.find((w) => w.id === workspaceId);
      if (!entry) return false;
      return resolveGraphFiles(entry.root, graphId).length > 0;
    } catch {
      return false;
    }
  };
}

export interface RuntimeStoreOptions {
  tchainHome?: string;
  now?: () => Date;
  isPidAlive?: (pid: number) => boolean;
  resolveWorkspaceId?: (hintOrPath: string) => string | null;
  hasGraphInWorkspace?: (workspaceId: string, graphId: string) => boolean;
  retentionMs?: number;
  maxHotSessions?: number;
}

export interface IngestHookResult {
  record: AgentSessionRecord | null;
  foldedIntoParent: boolean;
  changed: boolean;
  affectedGraphIds: string[];
}

export interface ManualBindResult {
  record: AgentSessionRecord;
  affectedGraphIds: string[];
}

export interface CompleteNodesResult {
  updatedSessions: AgentSessionRecord[];
}

export interface SweepResult {
  reapedSessionIds: string[];
  archivedCount: number;
  affectedWorkspaces: Set<string | null>;
  affectedGraphIds: string[];
}

export class RuntimeStore {
  readonly tchainHome: string;
  private readonly now: () => Date;
  private readonly isPidAlive: (pid: number) => boolean;
  private readonly resolveWorkspaceIdFn: (hintOrPath: string) => string | null;
  private readonly hasGraphInWorkspaceFn: (workspaceId: string, graphId: string) => boolean;
  private readonly retentionMs: number;
  private readonly maxHotSessions: number;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: RuntimeStoreOptions = {}) {
    this.tchainHome = getTchainHome(options.tchainHome);
    this.now = options.now ?? (() => new Date());
    this.isPidAlive = options.isPidAlive ?? defaultIsPidAlive;
    this.resolveWorkspaceIdFn =
      options.resolveWorkspaceId ?? defaultWorkspaceResolver(this.tchainHome);
    this.hasGraphInWorkspaceFn =
      options.hasGraphInWorkspace ?? defaultGraphExistsChecker(this.tchainHome);
    this.retentionMs = options.retentionMs ?? ARCHIVE_RETENTION_MS;
    this.maxHotSessions = options.maxHotSessions ?? MAX_HOT_SESSIONS;
  }

  /** Start periodic 60s stale session reaper & archive rotator. */
  startSweeper(
    onSwept?: (result: SweepResult) => void,
    intervalMs = 60_000
  ): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => {
      void this.sweepStaleAndArchive()
        .then((res) => {
          if (res.reapedSessionIds.length > 0 && onSwept) {
            onSwept(res);
          }
        })
        .catch(() => {
          // Best-effort background cleanup
        });
    }, intervalMs);
    this.sweepTimer.unref?.();
  }

  stopSweeper(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  readFileSync(): RuntimeSessionsFile {
    const filePath = getSessionsFilePath(this.tchainHome);
    const nowIso = this.now().toISOString();
    if (!fs.existsSync(filePath)) {
      return emptySessionsFile(nowIso);
    }
    try {
      const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
      const parsedJson = JSON.parse(raw);
      const validated = RuntimeSessionsFileSchema.safeParse(parsedJson);
      if (validated.success) {
        return {
          ...validated.data,
          subagentParents: validated.data.subagentParents ?? {}
        };
      }
    } catch {
      // Corrupt or mid-write fallback
    }
    return emptySessionsFile(nowIso);
  }

  private async withLock<T>(fn: () => Promise<T> | T): Promise<T> {
    const runtimeDir = getRuntimeDir(this.tchainHome);
    fs.mkdirSync(runtimeDir, { recursive: true });
    const filePath = getSessionsFilePath(this.tchainHome);
    try {
      fs.writeFileSync(
        filePath,
        `${JSON.stringify(emptySessionsFile(this.now().toISOString()), null, 2)}\n`,
        { flag: "wx", mode: 0o600 }
      );
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
    }
    const release = await lockfile.lock(filePath, {
      lockfilePath: getSessionsLockPath(this.tchainHome),
      realpath: false,
      stale: 10_000,
      retries: { retries: 25, minTimeout: 30, maxTimeout: 150 }
    });
    try {
      return await fn();
    } finally {
      await release();
    }
  }

  private async writeUnlocked(data: RuntimeSessionsFile): Promise<void> {
    const filePath = getSessionsFilePath(this.tchainHome);
    await writeFileAtomic(filePath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  }

  private appendArchiveRecords(records: AgentSessionRecord[]): void {
    if (records.length === 0) return;
    const archiveDir = getArchiveDir(this.tchainHome);
    fs.mkdirSync(archiveDir, { recursive: true });
    const byMonth = new Map<string, string[]>();
    for (const rec of records) {
      const stamp = rec.endedAt ?? rec.lastSeenAt;
      const month = /^\d{4}-\d{2}/.test(stamp) ? stamp.slice(0, 7) : "unknown";
      const list = byMonth.get(month) ?? [];
      list.push(JSON.stringify(rec));
      byMonth.set(month, list);
    }
    for (const [month, lines] of byMonth.entries()) {
      const target = path.join(archiveDir, `${month}.jsonl`);
      fs.appendFileSync(target, `${lines.join("\n")}\n`, { encoding: "utf8", mode: 0o600 });
    }
  }

  private reapInMemory(
    data: RuntimeSessionsFile,
    nowMs: number,
    nowIso: string
  ): { reapedIds: string[]; affectedWorkspaces: Set<string | null>; affectedGraphIds: Set<string> } {
    const reapedIds: string[] = [];
    const affectedWorkspaces = new Set<string | null>();
    const affectedGraphIds = new Set<string>();

    for (const rec of data.sessions) {
      if (rec.status === "ended") continue;
      const lastMs = Date.parse(rec.lastSeenAt);
      const ageMs = Number.isFinite(lastMs) ? Math.max(0, nowMs - lastMs) : 0;

      let shouldEnd = false;
      if (rec.status === "working" || rec.status === "waiting_user") {
        if (ageMs >= STALE_ACTIVE_MS) {
          if (rec.pid !== undefined) {
            if (!this.isPidAlive(rec.pid)) {
              shouldEnd = true;
            }
          } else if (rec.status === "working" || ageMs >= STALE_IDLE_MS) {
            shouldEnd = true;
          }
        }
      } else if (rec.status === "idle") {
        if (ageMs >= STALE_IDLE_MS) {
          shouldEnd = true;
        }
      }

      if (shouldEnd) {
        rec.status = "ended";
        rec.endedAt = nowIso;
        delete rec.waitingReason;
        reapedIds.push(rec.sessionId);
        affectedWorkspaces.add(rec.workspaceId);
        for (const gid of collectGraphIds(rec)) {
          affectedGraphIds.add(gid);
        }
      }
    }

    return { reapedIds, affectedWorkspaces, affectedGraphIds };
  }

  private rotateArchiveInMemory(
    data: RuntimeSessionsFile,
    nowMs: number
  ): AgentSessionRecord[] {
    const toArchive: AgentSessionRecord[] = [];
    const kept: AgentSessionRecord[] = [];

    for (const rec of data.sessions) {
      if (rec.status === "ended") {
        const refMs = Date.parse(rec.endedAt ?? rec.lastSeenAt);
        if (Number.isFinite(refMs) && nowMs - refMs > this.retentionMs) {
          toArchive.push(rec);
          continue;
        }
      }
      kept.push(rec);
    }

    if (kept.length > this.maxHotSessions) {
      const active = kept.filter((s) => s.status !== "ended");
      const ended = kept
        .filter((s) => s.status === "ended")
        .sort(
          (a, b) =>
            Date.parse(b.endedAt ?? b.lastSeenAt) - Date.parse(a.endedAt ?? a.lastSeenAt)
        );
      const allowedEnded = Math.max(0, this.maxHotSessions - active.length);
      const overflow = ended.slice(allowedEnded);
      toArchive.push(...overflow);
      data.sessions = [...active, ...ended.slice(0, allowedEnded)];
    } else {
      data.sessions = kept;
    }

    if (data.subagentParents) {
      const validIds = new Set(data.sessions.map((s) => s.sessionId));
      for (const [subId, parentId] of Object.entries(data.subagentParents)) {
        if (!validIds.has(parentId)) {
          delete data.subagentParents[subId];
        }
      }
    }

    return toArchive;
  }

  private resolveHintWorkspaceId(
    record: AgentSessionRecord,
    hint: HookBindingHint
  ): string | null {
    // 1. Explicit workspace hint from dispatch anchor / dispatch env / MCP args
    if (hint.workspaceHint) {
      return this.resolveWorkspaceIdFn(hint.workspaceHint);
    }

    // 2. Workspace omitted in MCP call: resolve strictly from cwd's workspace root
    //    (or session workspaceId) AND verify the target graphId actually exists there!
    let candidateWsId: string | null = null;
    if (record.cwd) {
      const root = findThoughtchainWorkspaceRoot(record.cwd);
      candidateWsId = this.resolveWorkspaceIdFn(root ?? record.cwd);
    }
    if (!candidateWsId) {
      candidateWsId = record.workspaceId;
    }
    if (!candidateWsId) return null;

    // Refuse blind cross-workspace guesses when workspace arg was omitted
    if (!this.hasGraphInWorkspaceFn(candidateWsId, hint.graphId)) {
      return null;
    }
    return candidateWsId;
  }

  private applyBindingHint(
    record: AgentSessionRecord,
    hint: HookBindingHint,
    nowIso: string
  ): void {
    const resolvedWsId = this.resolveHintWorkspaceId(record, hint);
    if (!resolvedWsId) return;

    if (!record.workspaceId) {
      record.workspaceId = resolvedWsId;
    }

    const uniqueNodeIds = [...new Set(hint.nodeIds.map((id) => id.trim()).filter(Boolean))];
    if (uniqueNodeIds.length === 0) return;

    // Defense-in-depth: only explicit strong sources can establish primary + active bindings.
    const effectiveRole =
      hint.role === "primary" && !STRONG_SOURCES.has(hint.source) ? "referenced" : hint.role;

    if (effectiveRole === "primary" && uniqueNodeIds.length === 1) {
      const targetNodeId = uniqueNodeIds[0]!;
      const targetKey = {
        workspaceId: resolvedWsId,
        graphId: hint.graphId,
        nodeId: targetNodeId
      };

      const activePrimary = record.bindings.find(
        (b) => b.role === "primary" && b.state === "active"
      );

      // dispatch_env never overrides an existing manual or dispatch_prompt primary
      if (
        hint.source === "dispatch_env" &&
        activePrimary &&
        !sameBindingTarget(activePrimary, targetKey) &&
        (activePrimary.source === "manual" || activePrimary.source === "dispatch_prompt")
      ) {
        return;
      }

      // Transition any other active primary binding to "completed" (extinguishes old node light)
      for (const b of record.bindings) {
        if (b.role === "primary" && b.state === "active" && !sameBindingTarget(b, targetKey)) {
          b.state = "completed";
          b.lastTouchedAt = nowIso;
        }
      }

      const existing = record.bindings.find((b) => sameBindingTarget(b, targetKey));
      if (existing) {
        existing.role = "primary";
        existing.state = "active";
        existing.source = hint.source;
        existing.lastTouchedAt = nowIso;
      } else {
        record.bindings.unshift({
          workspaceId: resolvedWsId,
          graphId: hint.graphId,
          nodeId: targetNodeId,
          role: "primary",
          state: "active",
          source: hint.source,
          boundAt: nowIso,
          lastTouchedAt: nowIso
        });
      }
    } else {
      // Weak trace ("referenced" or "patched"): NEVER creates/steals primary light.
      const weakRole = effectiveRole === "patched" ? "patched" : "referenced";
      for (const nodeId of uniqueNodeIds) {
        const targetKey = {
          workspaceId: resolvedWsId,
          graphId: hint.graphId,
          nodeId
        };
        const existing = record.bindings.find((b) => sameBindingTarget(b, targetKey));
        if (existing) {
          if (existing.role === "referenced" && weakRole === "patched") {
            existing.role = "patched";
          }
          existing.lastTouchedAt = nowIso;
        } else {
          record.bindings.push({
            workspaceId: resolvedWsId,
            graphId: hint.graphId,
            nodeId,
            role: weakRole,
            state: "active",
            source: hint.source,
            boundAt: nowIso,
            lastTouchedAt: nowIso
          });
        }
      }
    }

    // Auto-extinguish: if a successful propose_graph_patch marked nodes as "done",
    // mark matching primary+active bindings as "completed".
    if (hint.completedNodeIds && hint.completedNodeIds.length > 0) {
      const doneSet = new Set(hint.completedNodeIds);
      for (const b of record.bindings) {
        if (
          b.workspaceId === resolvedWsId &&
          b.graphId === hint.graphId &&
          doneSet.has(b.nodeId) &&
          b.role === "primary" &&
          b.state === "active"
        ) {
          b.state = "completed";
          b.lastTouchedAt = nowIso;
        }
      }
    }

    record.bindings = trimWeakBindings(record.bindings);
  }

  private findParentSessionForSubagent(
    data: RuntimeSessionsFile,
    event: NormalizedHookEvent,
    nowMs: number
  ): AgentSessionRecord | undefined {
    const mappedParentId = data.subagentParents?.[event.sessionId];
    if (mappedParentId) {
      const mapped = data.sessions.find((s) => s.sessionId === mappedParentId);
      if (mapped) return mapped;
    }

    if (event.parentSessionId) {
      const explicit = data.sessions.find((s) => s.sessionId === event.parentSessionId);
      if (explicit) return explicit;
    }

    const candidates = data.sessions
      .filter((s) => s.agent === event.agent && s.sessionId !== event.sessionId)
      .filter((s) => {
        if (ACTIVE_STATUSES.has(s.status)) return true;
        const age = nowMs - Date.parse(s.lastSeenAt);
        return Number.isFinite(age) && age <= STALE_ACTIVE_MS;
      })
      .sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt));

    if (candidates.length === 0) return undefined;

    if (event.cwd) {
      const sameCwd = candidates.find(
        (s) => s.cwd && sameWorkspacePath(s.cwd, event.cwd!)
      );
      if (sameCwd) return sameCwd;
    }

    const resolvedWs =
      event.workspaceId ?? (event.cwd ? this.resolveWorkspaceIdFn(event.cwd) : null);
    if (resolvedWs) {
      const sameWs = candidates.find((s) => s.workspaceId === resolvedWs);
      if (sameWs) return sameWs;
    }

    return candidates[0];
  }

  async ingestEvent(event: NormalizedHookEvent): Promise<IngestHookResult> {
    return await this.withLock(async () => {
      const nowDate = event.timestamp ? new Date(event.timestamp) : this.now();
      const nowMs = nowDate.getTime();
      const nowIso = nowDate.toISOString();
      const data = this.readFileSync();
      data.subagentParents = data.subagentParents ?? {};

      this.reapInMemory(data, nowMs, nowIso);

      // 1. Subagent folding check (explicit or previously mapped)
      const knownParentId = data.subagentParents[event.sessionId];
      if (event.isSubagent || knownParentId) {
        const parent = this.findParentSessionForSubagent(data, event, nowMs);
        if (!parent) {
          return { record: null, foldedIntoParent: true, changed: false, affectedGraphIds: [] };
        }

        data.subagentParents[event.sessionId] = parent.sessionId;
        const subStatus: "working" | "done" =
          event.subagentStatus ??
          (event.status === "ended" || event.status === "idle" ? "done" : "working");
        const existingSub = parent.subagents.find((s) => s.id === event.sessionId);
        const activityText = event.activity ? truncateText(event.activity, 120) : undefined;
        if (existingSub) {
          existingSub.status = subStatus;
          if (activityText) existingSub.lastActivity = activityText;
          existingSub.updatedAt = nowIso;
        } else {
          parent.subagents.unshift({
            id: event.sessionId,
            status: subStatus,
            ...(activityText ? { lastActivity: activityText } : {}),
            updatedAt: nowIso
          });
        }
        parent.subagents = parent.subagents
          .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
          .slice(0, MAX_SUBAGENTS_PER_SESSION);

        if (Date.parse(nowIso) > Date.parse(parent.lastSeenAt)) {
          parent.lastSeenAt = nowIso;
        }

        data.updatedAt = nowIso;
        const archived = this.rotateArchiveInMemory(data, nowMs);
        await this.writeUnlocked(data);
        this.appendArchiveRecords(archived);

        return {
          record: { ...parent },
          foldedIntoParent: true,
          changed: true,
          affectedGraphIds: collectGraphIds(parent)
        };
      }

      // 2. Main session upsert
      let record = data.sessions.find((s) => s.sessionId === event.sessionId);
      const cwd = event.cwd?.trim() || record?.cwd || "";
      const resolvedWorkspaceId =
        event.workspaceId !== undefined && event.workspaceId !== null
          ? event.workspaceId
          : (cwd ? this.resolveWorkspaceIdFn(cwd) : null) ?? record?.workspaceId ?? null;

      if (!record) {
        record = {
          version: 1,
          sessionId: event.sessionId,
          agent: event.agent,
          status: event.status ?? "idle",
          cwd,
          workspaceId: resolvedWorkspaceId,
          title: event.title ? truncateText(event.title, 120) : "",
          activity: event.activity ? truncateText(event.activity, 160) : "",
          ...(event.waitingReason ? { waitingReason: truncateText(event.waitingReason, 160) } : {}),
          resumeCommand: buildResumeCommand(event.agent, event.sessionId),
          ...(event.pid ? { pid: event.pid } : {}),
          ...(event.worktreePath ? { worktreePath: event.worktreePath } : {}),
          startedAt: nowIso,
          lastSeenAt: nowIso,
          ...(event.status === "ended" ? { endedAt: nowIso } : {}),
          bindings: [],
          subagents: []
        };
        data.sessions.unshift(record);
      } else {
        if (cwd) record.cwd = cwd;
        if (resolvedWorkspaceId) record.workspaceId = resolvedWorkspaceId;
        if (event.pid) record.pid = event.pid;
        if (event.worktreePath) record.worktreePath = event.worktreePath;
        if (event.title && !record.title) {
          record.title = truncateText(event.title, 120);
        }
        if (event.activity) {
          record.activity = truncateText(event.activity, 160);
        }
        if (event.status) {
          record.status = event.status;
          if (event.status === "ended") {
            record.endedAt = nowIso;
            delete record.waitingReason;
          } else {
            delete record.endedAt;
            if (event.status !== "waiting_user") {
              delete record.waitingReason;
            }
          }
        }
        if (event.waitingReason === null) {
          delete record.waitingReason;
        } else if (typeof event.waitingReason === "string" && event.waitingReason.trim()) {
          record.waitingReason = truncateText(event.waitingReason, 160);
        }
        record.lastSeenAt = nowIso;
      }

      const prevGraphs = new Set(collectGraphIds(record));
      if (event.bindingHint) {
        this.applyBindingHint(record, event.bindingHint, nowIso);
      }
      for (const g of collectGraphIds(record)) {
        prevGraphs.add(g);
      }

      data.updatedAt = nowIso;
      const archived = this.rotateArchiveInMemory(data, nowMs);
      await this.writeUnlocked(data);
      this.appendArchiveRecords(archived);

      return {
        record: { ...record },
        foldedIntoParent: false,
        changed: true,
        affectedGraphIds: [...prevGraphs]
      };
    });
  }

  /**
   * Auto-extinguish: when nodes are approved / transitioned to status="done"
   * in the workbench, flip any matching primary+active bindings to "completed".
   */
  async completePrimaryBindingsForNodes(
    workspaceId: string,
    graphId: string,
    doneNodeIds: string[]
  ): Promise<CompleteNodesResult> {
    if (doneNodeIds.length === 0) return { updatedSessions: [] };
    return await this.withLock(async () => {
      const nowIso = this.now().toISOString();
      const data = this.readFileSync();
      const doneSet = new Set(doneNodeIds);
      const updated: AgentSessionRecord[] = [];

      for (const rec of data.sessions) {
        let changed = false;
        for (const b of rec.bindings) {
          if (
            b.workspaceId === workspaceId &&
            b.graphId === graphId &&
            doneSet.has(b.nodeId) &&
            b.role === "primary" &&
            b.state === "active"
          ) {
            b.state = "completed";
            b.lastTouchedAt = nowIso;
            changed = true;
          }
        }
        if (changed) {
          updated.push({ ...rec });
        }
      }

      if (updated.length > 0) {
        data.updatedAt = nowIso;
        await this.writeUnlocked(data);
      }
      return { updatedSessions: updated };
    });
  }

  async manualBind(sessionId: string, body: ManualBindBody): Promise<ManualBindResult | null> {
    return await this.withLock(async () => {
      const nowIso = this.now().toISOString();
      const data = this.readFileSync();
      const record = data.sessions.find((s) => s.sessionId === sessionId);
      if (!record) return null;

      const affectedGraphs = new Set(collectGraphIds(record));
      affectedGraphs.add(body.graphId);

      const targetKey = {
        workspaceId: body.workspaceId,
        graphId: body.graphId,
        nodeId: body.nodeId
      };

      if (body.action === "set_primary") {
        for (const b of record.bindings) {
          if (b.role === "primary" && b.state === "active" && !sameBindingTarget(b, targetKey)) {
            b.state = "completed";
            b.lastTouchedAt = nowIso;
          }
        }
        const existing = record.bindings.find((b) => sameBindingTarget(b, targetKey));
        if (existing) {
          existing.role = "primary";
          existing.state = "active";
          existing.source = "manual";
          existing.lastTouchedAt = nowIso;
        } else {
          record.bindings.unshift({
            workspaceId: body.workspaceId,
            graphId: body.graphId,
            nodeId: body.nodeId,
            role: "primary",
            state: "active",
            source: "manual",
            boundAt: nowIso,
            lastTouchedAt: nowIso
          });
        }
        if (!record.workspaceId) {
          record.workspaceId = body.workspaceId;
        }
        record.bindings = trimWeakBindings(record.bindings);
      } else if (body.action === "unbind") {
        const existing = record.bindings.find((b) => sameBindingTarget(b, targetKey));
        if (existing) {
          existing.state = "unbound";
          existing.lastTouchedAt = nowIso;
        }
      } else {
        // remove
        record.bindings = record.bindings.filter((b) => !sameBindingTarget(b, targetKey));
      }

      data.updatedAt = nowIso;
      await this.writeUnlocked(data);
      return {
        record: { ...record },
        affectedGraphIds: [...affectedGraphs]
      };
    });
  }

  async sweepStaleAndArchive(): Promise<SweepResult> {
    return await this.withLock(async () => {
      const nowDate = this.now();
      const nowMs = nowDate.getTime();
      const nowIso = nowDate.toISOString();
      const data = this.readFileSync();

      const { reapedIds, affectedWorkspaces, affectedGraphIds } = this.reapInMemory(
        data,
        nowMs,
        nowIso
      );
      const archived = this.rotateArchiveInMemory(data, nowMs);

      if (reapedIds.length > 0 || archived.length > 0) {
        data.updatedAt = nowIso;
        await this.writeUnlocked(data);
        this.appendArchiveRecords(archived);
      }

      return {
        reapedSessionIds: reapedIds,
        archivedCount: archived.length,
        affectedWorkspaces,
        affectedGraphIds: [...affectedGraphIds]
      };
    });
  }

  /** Lazy-reaped snapshot for fast read endpoints without mutating disk unnecessarily. */
  private readReapedSessions(): AgentSessionRecord[] {
    const nowDate = this.now();
    const data = this.readFileSync();
    this.reapInMemory(data, nowDate.getTime(), nowDate.toISOString());
    return data.sessions;
  }

  getGraphSessions(
    workspaceId: string,
    graphId: string,
    options?: {
      includeEnded?: boolean;
      nodeId?: string;
      limitPerNode?: number;
    }
  ): GraphSessionsProjection {
    const includeEnded = options?.includeEnded !== false;
    const limitPerNode = options?.limitPerNode ?? DEFAULT_HISTORY_LIMIT_PER_NODE;
    const all = this.readReapedSessions();

    const matching = all.filter((rec) =>
      rec.bindings.some(
        (b) =>
          b.workspaceId === workspaceId &&
          b.graphId === graphId &&
          (!options?.nodeId || b.nodeId === options.nodeId)
      )
    );

    const statusOrder: Record<AgentSessionRecord["status"], number> = {
      waiting_user: 0,
      working: 1,
      idle: 2,
      ended: 3
    };

    const sortSessions = (list: AgentSessionRecord[], nodeId?: string): AgentSessionRecord[] =>
      [...list].sort((a, b) => {
        const sDiff = statusOrder[a.status] - statusOrder[b.status];
        if (sDiff !== 0) return sDiff;
        if (nodeId) {
          const rankFor = (rec: AgentSessionRecord) => {
            const bind = rec.bindings.find(
              (x) => x.workspaceId === workspaceId && x.graphId === graphId && x.nodeId === nodeId
            );
            if (!bind) return 4;
            if (bind.role === "primary" && bind.state === "active") return 0;
            if (bind.role === "primary") return 1;
            if (bind.role === "patched") return 2;
            return 3;
          };
          const rDiff = rankFor(a) - rankFor(b);
          if (rDiff !== 0) return rDiff;
        }
        return Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt);
      });

    const summary = emptyCounts();
    for (const rec of matching) {
      if (!ACTIVE_STATUSES.has(rec.status)) continue;
      const hasPrimaryActive = rec.bindings.some(
        (b) =>
          b.workspaceId === workspaceId &&
          b.graphId === graphId &&
          b.role === "primary" &&
          b.state === "active"
      );
      if (!hasPrimaryActive) continue;
      summary.total += 1;
      if (rec.status === "working") summary.working += 1;
      else if (rec.status === "waiting_user") summary.waitingUser += 1;
      else if (rec.status === "idle") summary.idle += 1;
    }

    const byNodeId: Record<string, AgentSessionRecord[]> = {};
    const keptSessionIds = new Set<string>();

    const nodeIds = new Set<string>();
    for (const rec of matching) {
      for (const b of rec.bindings) {
        if (
          b.workspaceId === workspaceId &&
          b.graphId === graphId &&
          (!options?.nodeId || b.nodeId === options.nodeId)
        ) {
          nodeIds.add(b.nodeId);
        }
      }
    }

    for (const nid of nodeIds) {
      const boundToNode = matching.filter((rec) =>
        rec.bindings.some(
          (b) => b.workspaceId === workspaceId && b.graphId === graphId && b.nodeId === nid
        )
      );
      const sorted = sortSessions(boundToNode, nid);
      const active = sorted.filter((s) => ACTIVE_STATUSES.has(s.status));
      const ended = includeEnded
        ? sorted.filter((s) => s.status === "ended").slice(0, limitPerNode)
        : [];
      const combined = [...active, ...ended];
      if (combined.length > 0) {
        byNodeId[nid] = combined;
        for (const s of combined) keptSessionIds.add(s.sessionId);
      }
    }

    const flat = sortSessions(
      matching.filter((s) => (includeEnded ? keptSessionIds.has(s.sessionId) : ACTIVE_STATUSES.has(s.status)))
    );

    return {
      workspaceId,
      graphId,
      sessions: flat,
      byNodeId,
      summary
    };
  }

  getGlobalSessions(options?: { workspaceId?: string }): GlobalSessionsProjection {
    const all = this.readReapedSessions();
    const active = all
      .filter((rec) => ACTIVE_STATUSES.has(rec.status))
      .filter((rec) => !options?.workspaceId || rec.workspaceId === options.workspaceId)
      .sort((a, b) => {
        const order = { waiting_user: 0, working: 1, idle: 2, ended: 3 };
        const diff = order[a.status] - order[b.status];
        if (diff !== 0) return diff;
        return Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt);
      });

    const counts = emptyCounts();
    const byWorkspace: Record<string, RuntimeSessionSummaryCounts> = {};

    for (const rec of active) {
      counts.total += 1;
      if (rec.status === "working") counts.working += 1;
      else if (rec.status === "waiting_user") counts.waitingUser += 1;
      else if (rec.status === "idle") counts.idle += 1;

      if (rec.workspaceId) {
        const wsCounts = byWorkspace[rec.workspaceId] ?? emptyCounts();
        wsCounts.total += 1;
        if (rec.status === "working") wsCounts.working += 1;
        else if (rec.status === "waiting_user") wsCounts.waitingUser += 1;
        else if (rec.status === "idle") wsCounts.idle += 1;
        byWorkspace[rec.workspaceId] = wsCounts;
      }
    }

    return {
      activeSessions: active,
      counts,
      byWorkspace
    };
  }

  getLastSeenByAgent(): Record<string, string | null> {
    const all = this.readFileSync().sessions;
    const latest: Record<string, string | null> = {
      codex: null,
      agy: null,
      claude: null
    };
    for (const rec of all) {
      const prev = latest[rec.agent];
      if (!prev || Date.parse(rec.lastSeenAt) > Date.parse(prev)) {
        latest[rec.agent] = rec.lastSeenAt;
      }
    }
    return latest;
  }
}
