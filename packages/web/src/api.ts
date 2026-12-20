import type {
  CompiledActivityData,
  CompiledContextResult,
  CompiledDecouplingBriefData,
  CompiledPlanningBriefData,
  CompiledWorkspaceActivityData,
  CompiledWorkspaceDecouplingBriefData,
  Diagnostic,
  Graph,
  HistoryEntry,
  HistorySource,
  NewlyUnlockedNode,
  Op,
  RestoreSnapshot,
  OpSummaryCounts,
  PatchEvaluation,
  PatchFile,
  PatchTouchedTargets,
  PeerPatchOverlap,
  PatchOp
} from "@tchain/core";

export interface WorkspaceSummaryItem {
  id: string;
  name: string;
  root: string;
  exists: boolean;
  graphCount: number;
  errorGraphCount?: number;
  pendingPatchCount: number;
  hasExternalChange: boolean;
  watched: boolean;
  pinned: boolean;
  addedAt: string;
  lastOpenedAt?: string;
}

export interface WorkspaceListResponse {
  ok: true;
  mode: "hub" | "isolated";
  defaultWorkspaceId: string | null;
  workspaces: WorkspaceSummaryItem[];
}

export interface PlanDocStatus {
  exists: boolean;
  path: string;
  updatedAt?: string;
  attachedNodeIds: string[];
}

export interface GraphStatusCounts {
  active: number;
  todo: number;
  blocked: number;
  done: number;
  parked: number;
  discarded: number;
  total: number;
  leafTotal: number;
  containerTotal: number;
}

export interface GraphErrorRecord {
  message: string;
  errors: Diagnostic[];
  at: string;
}

export interface PendingExternalChange {
  id: string;
  graphId: string;
  file: string;
  baseHash: string;
  nextHash: string;
  nextGraph: Graph;
  ops: PatchOp[];
  summary: OpSummaryCounts;
  metadataChanged: boolean;
  warnings: Diagnostic[];
  detectedAt: string;
}

export interface PendingPatchItem {
  patch: PatchFile;
  file: string;
  evaluation: PatchEvaluation | null;
  touched: PatchTouchedTargets;
  overlap: PeerPatchOverlap;
}

export function isFullyConflictedPatch(item: PendingPatchItem): boolean {
  return item.evaluation?.hasConflicts === true && item.evaluation.defaultSelectedIndices.length === 0;
}

export interface GraphSummaryItem {
  id: string;
  file: string;
  title: string;
  valid: boolean;
  hash?: string;
  counts?: GraphStatusCounts;
  derivedStatus?: import("@tchain/core").Status;
  lastUpdatedAt?: string;
  focusActiveIds?: string[];
  focusNextIds?: string[];
  errorCount: number;
  warningCount: number;
  pendingPatchCount?: number;
  hasExternalChange?: boolean;
  lastError?: GraphErrorRecord | null;
}

export interface GraphListResponse {
  ok: boolean;
  workspaceId?: string;
  workspaceRoot: string;
  graphs: GraphSummaryItem[];
}

export interface GraphDetailResponse {
  ok: boolean;
  workspaceId?: string;
  graphId: string;
  file: string;
  workspaceRoot: string;
  graph: Graph | null;
  hash: string | null;
  warnings: Diagnostic[];
  lastError: GraphErrorRecord | null;
  pendingExternalChange: PendingExternalChange | null;
  planDoc?: PlanDocStatus;
}

export interface PostOpsResponse {
  ok: true;
  graphId: string;
  graph: Graph;
  hash: string;
  inverse: (Op | RestoreSnapshot)[];
  warnings: Diagnostic[];
  savedRev: HistoryEntry | null;
}

export interface ApplyPatchResponse {
  ok: true;
  graph: Graph;
  hash: string;
  inverse: (Op | RestoreSnapshot)[];
  warnings: Diagnostic[];
  patch: PatchFile;
  appliedIndices: number[];
  skippedIndices: number[];
  savedRev: HistoryEntry;
  newlyUnlockedNodes?: NewlyUnlockedNode[];
}

export interface HistoryListResponse {
  ok: true;
  graphId: string;
  count: number;
  entries: HistoryEntry[];
}

export interface HistoryDiffResponse {
  ok: true;
  graphId: string;
  rev: number;
  rollbackOps: Op[];
  forwardOps: Op[];
  rollbackSummary: OpSummaryCounts;
  forwardSummary: OpSummaryCounts;
  snapshotNodeCount: number;
  currentNodeCount: number;
}

export interface RollbackResponse {
  ok: true;
  graphId: string;
  graph: Graph;
  hash: string;
  rolledBackToRev: number;
  savedRev: HistoryEntry;
  restoredPatchIds: string[];
  warnings: Diagnostic[];
}

export interface ActivityApiResponse {
  ok: true;
  format: "md" | "json";
  text: string;
  estimatedTokens: number;
  data: CompiledActivityData;
}

export interface WorkspaceActivityApiResponse {
  ok: true;
  format: "md" | "json";
  text: string;
  estimatedTokens: number;
  data: CompiledWorkspaceActivityData;
}

export interface PlanningBriefApiResponse {
  ok: true;
  format: "md" | "json";
  text: string;
  estimatedTokens: number;
  data: CompiledPlanningBriefData;
  planDoc: PlanDocStatus;
}

export interface DecouplingBriefApiResponse {
  ok: true;
  format: "md" | "json";
  text: string;
  estimatedTokens: number;
  data: CompiledDecouplingBriefData;
}

export interface WorkspaceDecouplingBriefApiResponse {
  ok: true;
  format: "md" | "json";
  text: string;
  estimatedTokens: number;
  data: CompiledWorkspaceDecouplingBriefData;
}

export type AgentKind = "codex" | "agy" | "claude";
export type SessionStatus = "working" | "waiting_user" | "idle" | "ended";
export type BindingSource = "dispatch_prompt" | "dispatch_env" | "manual" | "mcp_sniff";
export type BindingRole = "primary" | "referenced" | "patched";
export type BindingState = "active" | "completed" | "unbound";

export interface NodeSessionBinding {
  workspaceId: string;
  graphId: string;
  nodeId: string;
  role: BindingRole;
  state: BindingState;
  source: BindingSource;
  boundAt: string;
  lastTouchedAt: string;
}

export interface SubagentSummary {
  id: string;
  status: "working" | "done";
  lastActivity?: string;
  updatedAt: string;
}

export interface AgentSessionRecord {
  version: 1;
  sessionId: string;
  agent: AgentKind;
  status: SessionStatus;
  cwd: string;
  workspaceId: string | null;
  title: string;
  activity: string;
  waitingReason?: string;
  resumeCommand: string;
  pid?: number;
  worktreePath?: string;
  startedAt: string;
  lastSeenAt: string;
  endedAt?: string;
  bindings: NodeSessionBinding[];
  subagents: SubagentSummary[];
}

export interface RuntimeSessionSummaryCounts {
  total: number;
  working: number;
  waitingUser: number;
  idle: number;
}

export interface GraphSessionsApiResponse {
  ok: true;
  workspaceId: string;
  graphId: string;
  sessions: AgentSessionRecord[];
  byNodeId: Record<string, AgentSessionRecord[]>;
  summary: RuntimeSessionSummaryCounts;
}

export interface GlobalRuntimeSessionsApiResponse {
  ok: true;
  activeSessions: AgentSessionRecord[];
  counts: RuntimeSessionSummaryCounts;
  byWorkspace: Record<string, RuntimeSessionSummaryCounts>;
}

export type DispatchMode = "terminal" | "copy_only";

export interface DispatchNodeResponse {
  ok: true;
  mode: DispatchMode;
  launched: boolean;
  agent: AgentKind;
  workspaceId: string;
  graphId: string;
  nodeId: string;
  targetCwd: string;
  worktreePath?: string;
  worktreeBranch?: string;
  worktreeReused?: boolean;
  prompt: string;
  estimatedTokens: number;
  fallbackCommand: string;
}

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;
  readonly diagnostics?: Diagnostic[];
  readonly currentHash?: string;
  readonly hint?: string;
  readonly fallbackPrompt?: string;
  readonly fallbackCommand?: string;

  constructor(
    status: number,
    code: string,
    message: string,
    extra?: {
      diagnostics?: Diagnostic[];
      currentHash?: string;
      hint?: string;
      fallbackPrompt?: string;
      fallbackCommand?: string;
    }
  ) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
    this.diagnostics = extra?.diagnostics;
    this.currentHash = extra?.currentHash;
    this.hint = extra?.hint;
    this.fallbackPrompt = extra?.fallbackPrompt;
    this.fallbackCommand = extra?.fallbackCommand;
  }
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) {
    throw new ApiRequestError(
      res.status,
      typeof data?.code === "string" ? data.code : `HTTP_${res.status}`,
      typeof data?.message === "string" ? data.message : `HTTP ${res.status}`,
      {
        diagnostics: Array.isArray(data?.diagnostics)
          ? (data.diagnostics as Diagnostic[])
          : undefined,
        currentHash: typeof data?.currentHash === "string" ? data.currentHash : undefined,
        hint: typeof data?.hint === "string" ? data.hint : undefined,
        fallbackPrompt:
          typeof data?.fallbackPrompt === "string" ? data.fallbackPrompt : undefined,
        fallbackCommand:
          typeof data?.fallbackCommand === "string" ? data.fallbackCommand : undefined
      }
    );
  }
  return data as T;
}

function workspaceApiPrefix(workspaceId?: string | null): string {
  return workspaceId ? `/api/workspaces/${encodeURIComponent(workspaceId)}` : "/api";
}

// ── Hub & Workspace Management API ────────────────────────────────────────────

export async function fetchWorkspaces(): Promise<WorkspaceListResponse> {
  const res = await fetch("/api/workspaces", { credentials: "same-origin" });
  return await parseJsonOrThrow<WorkspaceListResponse>(res);
}

export async function registerWorkspaceApi(body: {
  path: string;
  name?: string;
  pinned?: boolean;
  setDefault?: boolean;
  initIfMissing?: boolean;
}): Promise<{
  ok: true;
  created: boolean;
  workspace: WorkspaceSummaryItem;
  defaultWorkspaceId: string | null;
  workspaces: WorkspaceSummaryItem[];
}> {
  const res = await fetch("/api/workspaces", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return await parseJsonOrThrow(res);
}

export async function updateWorkspaceApi(
  wsId: string,
  body: { name?: string; pinned?: boolean; setDefault?: boolean }
): Promise<{
  ok: true;
  workspace: WorkspaceSummaryItem;
  defaultWorkspaceId: string | null;
  workspaces: WorkspaceSummaryItem[];
}> {
  const res = await fetch(`/api/workspaces/${encodeURIComponent(wsId)}`, {
    method: "PATCH",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return await parseJsonOrThrow(res);
}

export async function removeWorkspaceApi(wsId: string): Promise<{
  ok: true;
  removedId: string;
  defaultWorkspaceId: string | null;
  workspaces: WorkspaceSummaryItem[];
}> {
  const res = await fetch(`/api/workspaces/${encodeURIComponent(wsId)}`, {
    method: "DELETE",
    credentials: "same-origin"
  });
  return await parseJsonOrThrow(res);
}

// ── Workspace-Scoped Graph / Patch / History / File API ───────────────────────

export async function fetchGraphs(workspaceId?: string | null): Promise<GraphListResponse> {
  const res = await fetch(`${workspaceApiPrefix(workspaceId)}/graphs`, {
    credentials: "same-origin"
  });
  return await parseJsonOrThrow<GraphListResponse>(res);
}

export async function fetchGraphDetail(
  graphId: string,
  workspaceId?: string | null
): Promise<GraphDetailResponse> {
  const res = await fetch(
    `${workspaceApiPrefix(workspaceId)}/graphs/${encodeURIComponent(graphId)}`,
    { credentials: "same-origin" }
  );
  return await parseJsonOrThrow<GraphDetailResponse>(res);
}

export async function fetchNodeContext(
  graphId: string,
  nodeId: string,
  workspaceId: string | null,
  mode: "inspector" | "full-expanded" | "full-collapsed"
): Promise<CompiledContextResult> {
  const query = new URLSearchParams({ node: nodeId });
  if (mode === "inspector") query.set("expandDecisions", "1");
  if (mode === "full-collapsed") query.set("collapseRemoteEvidence", "1");
  const res = await fetch(
    `${workspaceApiPrefix(workspaceId)}/graphs/${encodeURIComponent(graphId)}/context?${query}`,
    { credentials: "same-origin", cache: "no-store" }
  );
  return await parseJsonOrThrow<CompiledContextResult>(res);
}

export async function postGraphOps(
  graphId: string,
  body: {
    baseHash: string;
    ops: (Op | RestoreSnapshot)[];
    source?: HistorySource;
    title?: string;
    snapshotBefore?: boolean;
    preserveTimestamps?: boolean;
  },
  workspaceId?: string | null
): Promise<PostOpsResponse> {
  const res = await fetch(
    `${workspaceApiPrefix(workspaceId)}/graphs/${encodeURIComponent(graphId)}/ops`,
    {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );
  return await parseJsonOrThrow<PostOpsResponse>(res);
}

export async function fetchPendingPatches(
  graphId: string,
  workspaceId?: string | null
): Promise<{ ok: true; graphId: string; count: number; patches: PendingPatchItem[] }> {
  const res = await fetch(
    `${workspaceApiPrefix(workspaceId)}/graphs/${encodeURIComponent(graphId)}/patches`,
    { credentials: "same-origin" }
  );
  return await parseJsonOrThrow(res);
}

export async function applyPatchApi(
  graphId: string,
  patchId: string,
  only?: number[],
  workspaceId?: string | null
): Promise<ApplyPatchResponse> {
  const res = await fetch(
    `${workspaceApiPrefix(workspaceId)}/graphs/${encodeURIComponent(graphId)}/patches/${encodeURIComponent(patchId)}/apply`,
    {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(only !== undefined ? { only } : {})
    }
  );
  return await parseJsonOrThrow<ApplyPatchResponse>(res);
}

export async function rejectPatchesBatchApi(
  graphId: string,
  patchIds: string[],
  workspaceId?: string | null
): Promise<{ ok: true; graphId: string; rejectedIds: string[]; skippedIds: string[] }> {
  const res = await fetch(
    `${workspaceApiPrefix(workspaceId)}/graphs/${encodeURIComponent(graphId)}/patches/reject-batch`,
    {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ patchIds })
    }
  );
  return parseJsonOrThrow(res);
}

export async function rejectPatchApi(
  graphId: string,
  patchId: string,
  workspaceId?: string | null
): Promise<{ ok: true; patch: PatchFile }> {
  const res = await fetch(
    `${workspaceApiPrefix(workspaceId)}/graphs/${encodeURIComponent(graphId)}/patches/${encodeURIComponent(patchId)}/reject`,
    {
      method: "POST",
      credentials: "same-origin"
    }
  );
  return await parseJsonOrThrow(res);
}

export async function acceptExternalChangeApi(
  graphId: string,
  workspaceId?: string | null
): Promise<{
  ok: true;
  graphId: string;
  graph: Graph;
  hash: string;
  warnings: Diagnostic[];
  savedRev: HistoryEntry;
}> {
  const res = await fetch(
    `${workspaceApiPrefix(workspaceId)}/graphs/${encodeURIComponent(graphId)}/external/accept`,
    {
      method: "POST",
      credentials: "same-origin"
    }
  );
  return await parseJsonOrThrow(res);
}

export async function revertExternalChangeApi(
  graphId: string,
  workspaceId?: string | null
): Promise<{
  ok: true;
  graphId: string;
  graph: Graph;
  hash: string;
  warnings: Diagnostic[];
}> {
  const res = await fetch(
    `${workspaceApiPrefix(workspaceId)}/graphs/${encodeURIComponent(graphId)}/external/revert`,
    {
      method: "POST",
      credentials: "same-origin"
    }
  );
  return await parseJsonOrThrow(res);
}

export async function fetchHistory(
  graphId: string,
  workspaceId?: string | null
): Promise<HistoryListResponse> {
  const res = await fetch(
    `${workspaceApiPrefix(workspaceId)}/graphs/${encodeURIComponent(graphId)}/history`,
    { credentials: "same-origin" }
  );
  return await parseJsonOrThrow<HistoryListResponse>(res);
}

export async function fetchHistoryDiff(
  graphId: string,
  rev: number,
  workspaceId?: string | null
): Promise<HistoryDiffResponse> {
  const res = await fetch(
    `${workspaceApiPrefix(workspaceId)}/graphs/${encodeURIComponent(graphId)}/history/${rev}/diff`,
    { credentials: "same-origin" }
  );
  return await parseJsonOrThrow<HistoryDiffResponse>(res);
}

export async function createCheckpointApi(
  graphId: string,
  title?: string,
  workspaceId?: string | null
): Promise<{ ok: true; graphId: string; entry: HistoryEntry }> {
  const res = await fetch(
    `${workspaceApiPrefix(workspaceId)}/graphs/${encodeURIComponent(graphId)}/history/checkpoint`,
    {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(title ? { title } : {})
    }
  );
  return await parseJsonOrThrow(res);
}

export async function rollbackGraphApi(
  graphId: string,
  rev: number,
  workspaceId?: string | null
): Promise<RollbackResponse> {
  const res = await fetch(
    `${workspaceApiPrefix(workspaceId)}/graphs/${encodeURIComponent(graphId)}/rollback`,
    {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rev })
    }
  );
  return await parseJsonOrThrow<RollbackResponse>(res);
}

export async function fetchWorkspaceTextFile(
  posixPath: string,
  workspaceId?: string | null
): Promise<string> {
  const res = await fetch(buildWorkspaceFileUrl(posixPath, workspaceId), {
    credentials: "same-origin"
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const errJson = (await res.json()) as { message?: string };
      if (errJson.message) msg = errJson.message;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return await res.text();
}

export function buildWorkspaceFileUrl(
  posixPath: string,
  workspaceId?: string | null
): string {
  return `${workspaceApiPrefix(workspaceId)}/files?path=${encodeURIComponent(posixPath)}`;
}

export interface RevealWorkspaceFileResponse {
  ok: true;
  path: string;
  absPath: string;
  isDirectory: boolean;
}

export async function revealWorkspaceFile(
  posixPath: string,
  workspaceId?: string | null
): Promise<RevealWorkspaceFileResponse> {
  const res = await fetch(`${workspaceApiPrefix(workspaceId)}/files/reveal`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: posixPath })
  });
  return await parseJsonOrThrow<RevealWorkspaceFileResponse>(res);
}

export function isWorkspaceHtmlFile(posixPath: string): boolean {
  return /\.html?$/i.test(posixPath);
}

export interface ActivityQueryParams {
  since?: string;
  until?: string;
  format?: "md" | "json";
  maxTokens?: number;
  includeNext?: boolean;
  audience?: "leader" | "agent";
}

function buildActivityQueryString(params?: ActivityQueryParams): string {
  if (!params) return "";
  const sp = new URLSearchParams();
  if (params.since) sp.set("since", params.since);
  if (params.until) sp.set("until", params.until);
  if (params.format) sp.set("format", params.format);
  if (params.maxTokens !== undefined) sp.set("maxTokens", String(params.maxTokens));
  if (params.includeNext !== undefined) sp.set("includeNext", String(params.includeNext));
  if (params.audience) sp.set("audience", params.audience);
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
}

export async function fetchGraphActivity(
  graphId: string,
  params?: ActivityQueryParams,
  workspaceId?: string | null
): Promise<ActivityApiResponse> {
  const res = await fetch(
    `${workspaceApiPrefix(workspaceId)}/graphs/${encodeURIComponent(graphId)}/activity${buildActivityQueryString(params)}`,
    { credentials: "same-origin" }
  );
  return await parseJsonOrThrow<ActivityApiResponse>(res);
}

export async function fetchWorkspaceActivity(
  params?: ActivityQueryParams,
  workspaceId?: string | null
): Promise<WorkspaceActivityApiResponse> {
  const res = await fetch(
    `${workspaceApiPrefix(workspaceId)}/activity${buildActivityQueryString(params)}`,
    { credentials: "same-origin" }
  );
  return await parseJsonOrThrow<WorkspaceActivityApiResponse>(res);
}

export interface PlanBriefQueryParams {
  nodeId?: string;
  format?: "md" | "json";
  maxTokens?: number;
  includeGuide?: boolean;
}

export async function fetchGraphPlanBrief(
  graphId: string,
  params?: PlanBriefQueryParams,
  workspaceId?: string | null
): Promise<PlanningBriefApiResponse> {
  const sp = new URLSearchParams();
  if (params?.nodeId) sp.set("nodeId", params.nodeId);
  if (params?.format) sp.set("format", params.format);
  if (params?.maxTokens !== undefined) sp.set("maxTokens", String(params.maxTokens));
  if (params?.includeGuide !== undefined) sp.set("includeGuide", String(params.includeGuide));
  const qs = sp.toString();
  const res = await fetch(
    `${workspaceApiPrefix(workspaceId)}/graphs/${encodeURIComponent(graphId)}/plan-brief${qs ? `?${qs}` : ""}`,
    { credentials: "same-origin" }
  );
  return await parseJsonOrThrow<PlanningBriefApiResponse>(res);
}

export interface DecouplingBriefQueryParams {
  nodeId?: string;
  format?: "md" | "json";
  maxTokens?: number;
  topEdges?: number;
  includeGuide?: boolean;
}

export async function fetchGraphDecouplingBrief(
  graphId: string,
  params?: DecouplingBriefQueryParams,
  workspaceId?: string | null
): Promise<DecouplingBriefApiResponse> {
  const sp = new URLSearchParams();
  if (params?.nodeId) sp.set("nodeId", params.nodeId);
  if (params?.format) sp.set("format", params.format);
  if (params?.maxTokens !== undefined) sp.set("maxTokens", String(params.maxTokens));
  if (params?.topEdges !== undefined) sp.set("topEdges", String(params.topEdges));
  if (params?.includeGuide !== undefined) sp.set("includeGuide", String(params.includeGuide));
  const qs = sp.toString();
  const res = await fetch(
    `${workspaceApiPrefix(workspaceId)}/graphs/${encodeURIComponent(graphId)}/decoupling-brief${qs ? `?${qs}` : ""}`,
    { credentials: "same-origin" }
  );
  return await parseJsonOrThrow<DecouplingBriefApiResponse>(res);
}

export async function fetchWorkspaceDecouplingBrief(
  params?: Omit<DecouplingBriefQueryParams, "nodeId" | "topEdges">,
  workspaceId?: string | null
): Promise<WorkspaceDecouplingBriefApiResponse> {
  const sp = new URLSearchParams();
  if (params?.format) sp.set("format", params.format);
  if (params?.maxTokens !== undefined) sp.set("maxTokens", String(params.maxTokens));
  if (params?.includeGuide !== undefined) sp.set("includeGuide", String(params.includeGuide));
  const qs = sp.toString();
  const res = await fetch(
    `${workspaceApiPrefix(workspaceId)}/decoupling-brief${qs ? `?${qs}` : ""}`,
    { credentials: "same-origin" }
  );
  return await parseJsonOrThrow<WorkspaceDecouplingBriefApiResponse>(res);
}

// ── Agent Session Runtime API (P1) ────────────────────────────────────────────

export async function fetchGraphSessions(
  graphId: string,
  workspaceId?: string | null,
  options?: { includeEnded?: boolean; nodeId?: string }
): Promise<GraphSessionsApiResponse> {
  const sp = new URLSearchParams();
  if (options?.includeEnded !== undefined) {
    sp.set("includeEnded", String(options.includeEnded));
  }
  if (options?.nodeId) {
    sp.set("nodeId", options.nodeId);
  }
  const qs = sp.toString();
  const res = await fetch(
    `${workspaceApiPrefix(workspaceId)}/graphs/${encodeURIComponent(graphId)}/sessions${qs ? `?${qs}` : ""}`,
    { credentials: "same-origin" }
  );
  return await parseJsonOrThrow<GraphSessionsApiResponse>(res);
}

export async function fetchGlobalRuntimeSessions(
  workspaceId?: string | null
): Promise<GlobalRuntimeSessionsApiResponse> {
  const qs = workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : "";
  const res = await fetch(`/api/runtime/sessions${qs}`, { credentials: "same-origin" });
  return await parseJsonOrThrow<GlobalRuntimeSessionsApiResponse>(res);
}

export async function bindSessionToNodeApi(
  sessionId: string,
  body: {
    action: "set_primary" | "unbind" | "remove";
    workspaceId: string;
    graphId: string;
    nodeId: string;
  }
): Promise<{ ok: true; session: AgentSessionRecord }> {
  const res = await fetch(`/api/runtime/sessions/${encodeURIComponent(sessionId)}/bind`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return await parseJsonOrThrow(res);
}

// ── Node One-Click Dispatch API (P2) ──────────────────────────────────────────

export async function dispatchNodeApi(
  graphId: string,
  nodeId: string,
  body: {
    agent: AgentKind;
    mode?: DispatchMode;
    useWorktree?: boolean;
    customNote?: string;
  },
  workspaceId?: string | null
): Promise<DispatchNodeResponse> {
  const res = await fetch(
    `${workspaceApiPrefix(workspaceId)}/graphs/${encodeURIComponent(graphId)}/nodes/${encodeURIComponent(nodeId)}/dispatch`,
    {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );
  return await parseJsonOrThrow<DispatchNodeResponse>(res);
}
