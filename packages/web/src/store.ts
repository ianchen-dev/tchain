import { create } from "zustand";
import {
  graphRouteSearch,
  parseGraphRoute,
  type GraphNavEntry,
  type GraphNavigationOptions
} from "./graphNavigation.js";
import {
  patchPreviewGraph,
  resolveReviewNodeIds,
  revealReviewNodes,
  reviewNodeIds
} from "./reviewNavigation.js";
import {
  computeTaskLanes,
  deriveGraph,
  getDefaultCollapsed,
  patchSelectionItems,
  toggleOpSelection,
  type Diagnostic,
  type EdgeKind,
  type Graph,
  type HistoryEntry,
  type NewlyUnlockedNode,
  type Op,
  type RestoreSnapshot,
  patchItemCount,
  type ViewMode
} from "@tchain/core";
import { getSwimlaneCollapsibleContainerIds } from "./layout/swimlaneLayout.js";
import {
  acceptExternalChangeApi,
  ApiRequestError,
  applyPatchApi,
  bindSessionToNodeApi,
  buildWorkspaceFileUrl,
  createCheckpointApi,
  fetchGlobalRuntimeSessions,
  fetchGraphDetail,
  fetchGraphs,
  fetchGraphSessions,
  fetchHistory,
  fetchPendingPatches,
  fetchWorkspaces,
  isFullyConflictedPatch,
  isWorkspaceHtmlFile,
  postGraphOps,
  registerWorkspaceApi,
  rejectPatchApi,
  rejectPatchesBatchApi,
  removeWorkspaceApi,
  revertExternalChangeApi,
  rollbackGraphApi,
  updateWorkspaceApi,
  type AgentSessionRecord,
  type GraphErrorRecord,
  type GraphSummaryItem,
  type PendingExternalChange,
  type PendingPatchItem,
  type PlanDocStatus,
  type RuntimeSessionSummaryCounts,
  type WorkspaceSummaryItem
} from "./api.js";

export type SseStatus = "connecting" | "connected" | "reconnecting";

export interface PreviewDocState {
  path: string;
  title?: string;
}

export interface SelectedEdgeState {
  source: string;
  target: string;
  kind: EdgeKind;
}

export interface UndoStackEntry {
  label: string;
  inverse: (Op | RestoreSnapshot)[];
  forward: (Op | RestoreSnapshot)[];
}

export type ReviewTarget =
  | { kind: "patch"; patchId: string }
  | { kind: "external" }
  | null;

/** 审阅预览的焦点模式：仅显示变更（隐匿无关）/ 降噪（无关节点淡化）/ 关闭（全图）。 */
export type ReviewFocusMode = "hide" | "dim" | "off";

export interface ToastNotice {
  id: number;
  kind: "info" | "success" | "error";
  message: string;
  hint?: string;
}

export interface PatchUnlockNotice {
  patchId: string;
  patchTitle: string;
  graphId: string;
  workspaceId: string | null;
  nodes: NewlyUnlockedNode[];
}

export interface SelectWorkspaceOptions {
  fromRoute?: boolean;
  graphId?: string | null;
  nodeId?: string | null;
  drillRoot?: string | null;
  view?: ViewMode;
  stack?: GraphNavEntry[];
  history?: "push" | "replace" | "none";
}

const LAST_WORKSPACE_STORAGE_KEY = "tchain:lastWorkspaceId";

function readLastWorkspaceId(): string | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage.getItem(LAST_WORKSPACE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function saveLastWorkspaceId(wsId: string | null): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    if (wsId) window.localStorage.setItem(LAST_WORKSPACE_STORAGE_KEY, wsId);
    else window.localStorage.removeItem(LAST_WORKSPACE_STORAGE_KEY);
  } catch {
    // ignore storage quota/privacy restrictions
  }
}

function collapseMemoryKey(workspaceId: string | null, graphId: string | null): string | null {
  if (!graphId) return null;
  return `${workspaceId ?? ""}:${graphId}`;
}

let toastSeq = 0;
let workspaceLoadSeq = 0;
let graphLoadSeq = 0;
let graphNavigationPending = false;
let graphRefreshSeq = 0;

interface WorkbenchState {
  // Multi-workspace Hub state
  hubMode: "hub" | "isolated";
  workspaces: WorkspaceSummaryItem[];
  defaultWorkspaceId: string | null;
  activeWorkspaceId: string | null;
  workspaceModalMode: "add" | "manage" | null;
  collapsedMemory: Record<string, Record<ViewMode, string[]>>;

  workspaceRoot: string;
  graphs: GraphSummaryItem[];
  activeGraphId: string | null;
  graphNavStack: GraphNavEntry[];
  graph: Graph | null;
  graphHash: string | null;
  warnings: Diagnostic[];
  lastError: GraphErrorRecord | null;
  loading: boolean;
  loadError: string | null;

  // Phase 2: Pending patches, external change review, version history, undo/redo
  pendingPatches: PendingPatchItem[];
  pendingExternalChange: PendingExternalChange | null;
  reviewTarget: ReviewTarget;
  reviewFocusMode: ReviewFocusMode;
  reviewSelectedIndices: number[];
  reviewDetailOpIndex: number | null;
  reviewDetailFullscreen: boolean;
  historyOpen: boolean;
  historyEntries: HistoryEntry[];
  historyLoading: boolean;
  undoStack: UndoStackEntry[];
  redoStack: UndoStackEntry[];
  mutating: boolean;
  toast: ToastNotice | null;
  patchUnlockNotice: PatchUnlockNotice | null;
  focusStatusNoteNonce: number;
  confirmDeleteNodeId: string | null;

  // View & projection controls
  view: ViewMode;
  drillRoot: string | null;
  collapsedByView: Record<ViewMode, string[]>;
  showDiscarded: boolean;
  showParked: boolean;
  focusHideDimmed: boolean;
  dimCrossHierarchyEdges: boolean;
  swimlaneMode: boolean;
  swimlaneCollapsed: string[];
  activeTaskLaneIndex: number | null;
  hoveredTaskLaneIndex: number | null;
  taskLaneLegendCollapsed: boolean;

  // Selection, Inspector, Markdown evidence reader
  selectedNodeId: string | null;
  selectedEdge: SelectedEdgeState | null;
  hoveredNodeId: string | null;
  previewHistory: PreviewDocState[];
  previewIndex: number;
  previewFullscreen: boolean;
  previewReloadNonce: number;
  planDoc: PlanDocStatus | null;
  commandPaletteOpen: boolean;

  // Live SSE & layout status
  sseStatus: SseStatus;
  lastLayoutMs: number | null;
  lastLayoutCacheHit: boolean;
  fitViewNonce: number;
  fitViewTarget: { nonce: number; nodeIds: string[] } | null;

  // Agent Session Runtime (P1)
  graphSessions: AgentSessionRecord[];
  sessionsByNodeId: Record<string, AgentSessionRecord[]>;
  globalActiveSessions: AgentSessionRecord[];
  runtimeCounts: RuntimeSessionSummaryCounts;

  // Actions
  bootstrap: () => Promise<void>;
  refreshWorkspaces: () => Promise<void>;
  selectWorkspace: (wsId: string, options?: SelectWorkspaceOptions) => Promise<void>;
  addWorkspace: (input: {
    path: string;
    name?: string;
    pinned?: boolean;
    initIfMissing?: boolean;
  }) => Promise<WorkspaceSummaryItem>;
  updateWorkspace: (
    wsId: string,
    patch: { name?: string; pinned?: boolean; setDefault?: boolean }
  ) => Promise<void>;
  removeWorkspace: (wsId: string) => Promise<void>;
  setWorkspaceModalMode: (mode: "add" | "manage" | null) => void;
  handleWorkspacesUpdated: (payload: {
    defaultWorkspaceId: string | null;
    workspaces: WorkspaceSummaryItem[];
  }) => void;
  handleWorkspaceSummary: (payload: {
    workspaceId: string;
    summary: WorkspaceSummaryItem;
  }) => void;

  selectGraph: (graphId: string, options?: GraphNavigationOptions) => Promise<void>;
  openLinkedGraph: (fromNodeId: string) => Promise<void>;
  returnToGraph: () => Promise<void>;
  restoreGraphRoute: (stack?: GraphNavEntry[]) => Promise<void>;
  restoreRouteFromHistory: (stack?: GraphNavEntry[]) => Promise<void>;
  refreshActiveGraph: () => Promise<void>;
  refreshPatches: () => Promise<void>;
  refreshHistory: () => Promise<void>;
  refreshGraphSessions: () => Promise<void>;
  refreshGlobalSessions: () => Promise<void>;
  handleSessionsUpdated: () => void;
  bindSessionToNode: (
    sessionId: string,
    action: "set_primary" | "unbind" | "remove",
    nodeId: string
  ) => Promise<void>;
  handlePlanUpdated: (payload: {
    workspaceId?: string;
    graphId: string;
    exists: boolean;
    path: string;
    updatedAt?: string;
  }) => void;
  setLastError: (err: GraphErrorRecord | null) => void;
  setSseStatus: (status: SseStatus) => void;

  // Phase 2 mutations & trust defenses
  submitOps: (
    ops: Op[],
    opts?: { label?: string; snapshotBefore?: boolean; recordUndo?: boolean }
  ) => Promise<boolean>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  openPatchReview: (patchId?: string) => void;
  openExternalReview: () => void;
  closeReview: () => void;
  openReviewOpDetail: (index: number) => void;
  closeReviewOpDetail: () => void;
  setReviewDetailFullscreen: (fullscreen: boolean) => void;
  toggleReviewDetailFullscreen: () => void;
  toggleReviewOp: (index: number, checked: boolean) => void;
  selectAllReviewOps: (checked: boolean) => void;
  applyActivePatch: (mode?: "recordsOnly") => Promise<void>;
  rejectActivePatch: () => Promise<void>;
  rejectInvalidPatches: () => Promise<void>;
  acceptExternalChange: () => Promise<void>;
  revertExternalChange: () => Promise<void>;
  openHistory: () => Promise<void>;
  closeHistory: () => void;
  createCheckpoint: (title?: string) => Promise<void>;
  rollbackToRev: (rev: number) => Promise<void>;

  showToast: (kind: ToastNotice["kind"], message: string, hint?: string) => void;
  clearToast: () => void;
  dismissPatchUnlockNotice: () => void;
  requestFocusStatusNote: () => void;
  setConfirmDeleteNodeId: (nodeId: string | null) => void;

  setView: (view: ViewMode) => void;
  drillInto: (nodeId: string | null) => void;
  popDrill: () => void;
  toggleCollapse: (nodeId: string) => void;
  expandAll: () => void;
  toggleExpandAll: () => void;
  setShowDiscarded: (show: boolean) => void;
  setShowParked: (show: boolean) => void;
  setFocusHideDimmed: (hide: boolean) => void;
  setReviewFocusMode: (mode: ReviewFocusMode) => void;
  setDimCrossHierarchyEdges: (dim: boolean) => void;
  setSwimlaneMode: (enabled: boolean) => void;
  toggleTaskLaneFilter: (laneIndex: number) => void;
  setHoveredTaskLane: (laneIndex: number | null) => void;
  setTaskLaneLegendCollapsed: (collapsed: boolean) => void;
  focusTaskLaneNodes: (nodeIds: string[], laneIndex?: number) => void;

  selectNode: (nodeId: string | null) => void;
  selectEdge: (edge: SelectedEdgeState | null) => void;
  setHoveredNode: (nodeId: string | null) => void;
  jumpToNode: (nodeId: string) => void;

  openPreviewDoc: (doc: PreviewDocState) => void;
  navigatePreview: (delta: -1 | 1) => void;
  setPreviewFullscreen: (fullscreen: boolean) => void;
  togglePreviewFullscreen: () => void;
  closePreviewDoc: () => void;

  setCommandPaletteOpen: (open: boolean) => void;
  setLayoutStats: (ms: number, cacheHit: boolean) => void;
  triggerFitView: () => void;
}

export function getCollapseAllContainerIds(graph: Graph): string[] {
  const derived = deriveGraph(graph);
  const allContainers = [...derived.isContainer];
  if (allContainers.length <= 1) return allContainers;

  const topLevelContainers = (derived.childrenMap.get(null) ?? []).filter((id) =>
    derived.isContainer.has(id)
  );
  if (topLevelContainers.length !== 1) return allContainers;

  const soleOuterContainer = topLevelContainers[0]!;
  const descendants = derived.descendantsMap.get(soleOuterContainer);
  const wrapsAllOtherContainers = allContainers.every(
    (id) => id === soleOuterContainer || Boolean(descendants?.has(id))
  );
  if (!wrapsAllOtherContainers) return allContainers;

  return allContainers.filter((id) => id !== soleOuterContainer);
}

export function isAllExpanded(
  state: Pick<
    WorkbenchState,
    | "graph"
    | "view"
    | "collapsedByView"
    | "swimlaneMode"
    | "swimlaneCollapsed"
    | "drillRoot"
    | "showDiscarded"
    | "showParked"
    | "focusHideDimmed"
  >
): boolean {
  if (!state.graph || state.drillRoot) {
    return false;
  }
  if (state.swimlaneMode) {
    const lanes = computeTaskLanes(state.graph, { includeDone: true });
    const collapsible = new Set(getSwimlaneCollapsibleContainerIds(lanes));
    return !state.swimlaneCollapsed.some((id) => collapsible.has(id));
  }
  if (
    !state.showDiscarded ||
    !state.showParked ||
    (state.view === "focus" && state.focusHideDimmed)
  ) {
    return false;
  }
  const containers = deriveGraph(state.graph).isContainer;
  return !state.collapsedByView[state.view].some((id) => containers.has(id));
}

function emptyWorkspaceTransientState() {
  return {
    graphs: [] as GraphSummaryItem[],
    activeGraphId: null as string | null,
    graphNavStack: [] as GraphNavEntry[],
    graph: null as Graph | null,
    graphHash: null as string | null,
    warnings: [] as Diagnostic[],
    lastError: null as GraphErrorRecord | null,
    pendingPatches: [] as PendingPatchItem[],
    pendingExternalChange: null as PendingExternalChange | null,
    reviewTarget: null as ReviewTarget,
    reviewSelectedIndices: [] as number[],
    reviewDetailOpIndex: null as number | null,
    reviewDetailFullscreen: false,
    patchUnlockNotice: null as PatchUnlockNotice | null,
    historyOpen: false,
    historyEntries: [] as HistoryEntry[],
    historyLoading: false,
    undoStack: [] as UndoStackEntry[],
    redoStack: [] as UndoStackEntry[],
    drillRoot: null as string | null,
    selectedNodeId: null as string | null,
    selectedEdge: null as SelectedEdgeState | null,
    hoveredNodeId: null as string | null,
    confirmDeleteNodeId: null as string | null,
    previewHistory: [] as PreviewDocState[],
    previewIndex: -1,
    previewFullscreen: false,
    planDoc: null as PlanDocStatus | null,
    fitViewTarget: null as { nonce: number; nodeIds: string[] } | null,
    swimlaneCollapsed: [] as string[],
    activeTaskLaneIndex: null as number | null,
    hoveredTaskLaneIndex: null as number | null,
    graphSessions: [] as AgentSessionRecord[],
    sessionsByNodeId: {} as Record<string, AgentSessionRecord[]>
  };
}

export const useWorkbenchStore = create<WorkbenchState>((set, get) => ({
  hubMode: "hub",
  workspaces: [],
  defaultWorkspaceId: null,
  activeWorkspaceId: null,
  workspaceModalMode: null,
  collapsedMemory: {},

  workspaceRoot: "",
  graphs: [],
  activeGraphId: null,
  graphNavStack: [],
  graph: null,
  graphHash: null,
  warnings: [],
  lastError: null,
  loading: true,
  loadError: null,

  pendingPatches: [],
  pendingExternalChange: null,
  reviewTarget: null,
  reviewFocusMode: "hide",
  reviewSelectedIndices: [],
  reviewDetailOpIndex: null,
  reviewDetailFullscreen: false,
  historyOpen: false,
  historyEntries: [],
  historyLoading: false,
  undoStack: [],
  redoStack: [],
  mutating: false,
  toast: null,
  patchUnlockNotice: null,
  focusStatusNoteNonce: 0,
  confirmDeleteNodeId: null,

  view: "workspace",
  drillRoot: null,
  collapsedByView: {
    workspace: [],
    focus: [],
    report: [],
    spine: []
  },
  showDiscarded: true,
  showParked: true,
  focusHideDimmed: false,
  dimCrossHierarchyEdges: false,
  swimlaneMode: false,
  swimlaneCollapsed: [],
  activeTaskLaneIndex: null,
  hoveredTaskLaneIndex: null,
  taskLaneLegendCollapsed: false,

  selectedNodeId: null,
  selectedEdge: null,
  hoveredNodeId: null,
  previewHistory: [],
  previewIndex: -1,
  previewFullscreen: false,
  previewReloadNonce: 0,
  planDoc: null,
  commandPaletteOpen: false,

  sseStatus: "connecting",
  lastLayoutMs: null,
  lastLayoutCacheHit: false,
  fitViewNonce: 0,
  fitViewTarget: null,

  graphSessions: [],
  sessionsByNodeId: {},
  globalActiveSessions: [],
  runtimeCounts: { total: 0, working: 0, waitingUser: 0, idle: 0 },

  bootstrap: async () => {
    set({ loading: true, loadError: null });
    try {
      let wsRes: Awaited<ReturnType<typeof fetchWorkspaces>> | null = null;
      try {
        wsRes = await fetchWorkspaces();
      } catch {
        wsRes = null;
      }

      if (!wsRes) {
        // Fallback for legacy single-workspace servers or unit tests mocking only fetchGraphs
        const list = await fetchGraphs();
        set({
          hubMode: "isolated",
          workspaces: [],
          defaultWorkspaceId: null,
          activeWorkspaceId: null,
          workspaceRoot: list.workspaceRoot,
          graphs: list.graphs
        });
        if (list.graphs.length) {
          await get().restoreGraphRoute(
            typeof window === "undefined" ? [] : window.history.state?.graphNavStack
          );
        } else {
          set({ loading: false });
        }
        return;
      }

      const workspaces = wsRes.workspaces;
      const defaultId = wsRes.defaultWorkspaceId;
      set({
        hubMode: wsRes.mode,
        workspaces,
        defaultWorkspaceId: defaultId
      });

      if (workspaces.length === 0) {
        set({
          ...emptyWorkspaceTransientState(),
          activeWorkspaceId: null,
          workspaceRoot: "",
          loading: false
        });
        return;
      }

      const route = parseGraphRoute(typeof window === "undefined" ? "" : window.location.search);
      const historyStack = typeof window === "undefined" ? [] : window.history.state?.graphNavStack;
      let targetWs: WorkspaceSummaryItem | undefined;
      let missingRequestedWsId: string | null = null;

      if (route.workspaceId) {
        targetWs = workspaces.find((w) => w.id === route.workspaceId);
        if (!targetWs) {
          missingRequestedWsId = route.workspaceId;
        }
      }

      // Backward-compatible legacy URL `/?graph=<id>` without `?workspace=`
      if (!targetWs && !route.workspaceId && route.graphId) {
        const defaultEntry =
          workspaces.find((w) => w.id === defaultId && w.exists) ??
          workspaces.find((w) => w.exists);
        if (defaultEntry) {
          try {
            const defGraphs = await fetchGraphs(defaultEntry.id);
            if (defGraphs.graphs.some((g) => g.id === route.graphId)) {
              targetWs = defaultEntry;
            }
          } catch {
            // continue probing other workspaces
          }
        }
        if (!targetWs) {
          const candidates = workspaces.filter((w) => w.exists && w.id !== defaultEntry?.id);
          const probed = await Promise.all(
            candidates.map(async (w) => {
              try {
                const res = await fetchGraphs(w.id);
                return res.graphs.some((g) => g.id === route.graphId) ? w : null;
              } catch {
                return null;
              }
            })
          );
          const matches = probed.filter((w): w is WorkspaceSummaryItem => w !== null);
          if (matches.length === 1) {
            targetWs = matches[0];
          }
        }
      }

      if (!targetWs) {
        const lastId = readLastWorkspaceId();
        if (lastId) {
          const lastEntry = workspaces.find((w) => w.id === lastId && w.exists);
          if (lastEntry) targetWs = lastEntry;
        }
      }

      if (!targetWs) {
        targetWs =
          workspaces.find((w) => w.id === defaultId) ??
          workspaces.find((w) => w.exists) ??
          workspaces[0];
      }

      if (!targetWs) {
        set({ loading: false });
        return;
      }

      await get().selectWorkspace(targetWs.id, {
        fromRoute: !missingRequestedWsId,
        view: route.view,
        stack: missingRequestedWsId ? [] : historyStack,
        history: "replace"
      });
      void get().refreshGlobalSessions();

      if (missingRequestedWsId) {
        get().showToast("info", `工作区 ${missingRequestedWsId} 不存在，已切换到 ${targetWs.name}`);
      }
    } catch (err) {
      set({
        loading: false,
        loadError: err instanceof Error ? err.message : String(err)
      });
    }
  },

  refreshWorkspaces: async () => {
    try {
      const res = await fetchWorkspaces();
      set({
        hubMode: res.mode,
        workspaces: res.workspaces,
        defaultWorkspaceId: res.defaultWorkspaceId
      });
    } catch {
      // ignore transient errors
    }
  },

  selectWorkspace: async (wsId: string, options = {}) => {
    if (get().mutating) {
      get().showToast("info", "正在保存修改，请稍后切换工作区");
      return;
    }

    const entry = get().workspaces.find((w) => w.id === wsId);
    if (!entry) {
      get().showToast("error", `工作区 ${wsId} 不存在`);
      return;
    }

    const wsRequest = ++workspaceLoadSeq;
    ++graphLoadSeq;
    graphNavigationPending = true;

    const nextView = options.view ?? get().view;
    set({
      ...emptyWorkspaceTransientState(),
      activeWorkspaceId: wsId,
      workspaceRoot: entry.root,
      view: nextView,
      loading: true,
      loadError: null
    });
    saveLastWorkspaceId(wsId);

    if (!entry.exists) {
      set({
        loading: false,
        loadError: `工作区目录不存在或已移动：${entry.root}`
      });
      if (options.history !== "none") syncGraphHistory(options.history ?? "push");
      graphNavigationPending = false;
      return;
    }

    try {
      const list = await fetchGraphs(wsId);
      if (wsRequest !== workspaceLoadSeq) return;

      set({
        workspaceRoot: list.workspaceRoot,
        graphs: list.graphs
      });

      if (list.graphs.length === 0) {
        set({ loading: false });
        if (options.history !== "none") syncGraphHistory(options.history ?? "push");
        graphNavigationPending = false;
        return;
      }

      if (options.fromRoute) {
        await get().restoreGraphRoute(options.stack ?? []);
        graphNavigationPending = false;
        return;
      }

      const requestedGraph = options.graphId
        ? list.graphs.find((g) => g.id === options.graphId)
        : undefined;
      const targetGraph = requestedGraph ?? list.graphs.find((g) => g.valid) ?? list.graphs[0]!;
      await get().selectGraph(targetGraph.id, {
        nodeId: options.nodeId ?? null,
        drillRoot: options.drillRoot ?? null,
        view: nextView,
        stack: options.stack ?? [],
        history: options.history ?? "push"
      });
      graphNavigationPending = false;
    } catch (err) {
      if (wsRequest !== workspaceLoadSeq) return;
      set({
        loading: false,
        loadError: err instanceof Error ? err.message : String(err)
      });
      get().showToast("error", err instanceof Error ? err.message : String(err));
      graphNavigationPending = false;
    }
  },

  addWorkspace: async (input) => {
    const res = await registerWorkspaceApi(input);
    set({
      workspaces: res.workspaces,
      defaultWorkspaceId: res.defaultWorkspaceId
    });
    get().showToast(
      "success",
      res.created ? `已添加工作区「${res.workspace.name}」` : `已定位工作区「${res.workspace.name}」`
    );
    await get().selectWorkspace(res.workspace.id, { history: "push" });
    return res.workspace;
  },

  updateWorkspace: async (wsId, patch) => {
    const res = await updateWorkspaceApi(wsId, patch);
    set({
      workspaces: res.workspaces,
      defaultWorkspaceId: res.defaultWorkspaceId
    });
    get().showToast("success", `已更新工作区「${res.workspace.name}」`);
  },

  removeWorkspace: async (wsId) => {
    const target = get().workspaces.find((w) => w.id === wsId);
    const wasActive = get().activeWorkspaceId === wsId;
    const res = await removeWorkspaceApi(wsId);
    set({
      workspaces: res.workspaces,
      defaultWorkspaceId: res.defaultWorkspaceId
    });
    get().showToast("info", `已从列表移除工作区「${target?.name ?? wsId}」（磁盘文件未受影响）`);

    if (wasActive) {
      const nextWs =
        res.workspaces.find((w) => w.id === res.defaultWorkspaceId) ??
        res.workspaces.find((w) => w.exists) ??
        res.workspaces[0];
      if (nextWs) {
        await get().selectWorkspace(nextWs.id, { history: "replace" });
      } else {
        saveLastWorkspaceId(null);
        set({
          ...emptyWorkspaceTransientState(),
          activeWorkspaceId: null,
          workspaceRoot: "",
          loading: false
        });
        syncGraphHistory("replace");
      }
    }
  },

  setWorkspaceModalMode: (mode) => set({ workspaceModalMode: mode }),

  handleWorkspacesUpdated: (payload) => {
    set({
      workspaces: payload.workspaces,
      defaultWorkspaceId: payload.defaultWorkspaceId
    });
  },

  handleWorkspaceSummary: (payload) => {
    set((state) => {
      const idx = state.workspaces.findIndex((w) => w.id === payload.workspaceId);
      if (idx === -1) return state;
      const next = [...state.workspaces];
      next[idx] = payload.summary;
      return { workspaces: next };
    });
  },

  selectGraph: async (graphId: string, options = {}) => {
    if (get().mutating) {
      get().showToast("info", "正在保存修改，请稍后切换图谱");
      return;
    }
    const wsId = get().activeWorkspaceId;
    const wsRequest = workspaceLoadSeq;
    const request = ++graphLoadSeq;
    graphNavigationPending = true;
    const previousId = get().graph?.id ?? null;
    set({ loading: true, loadError: null, activeGraphId: graphId });
    try {
      const [detail, patchesRes, sessionsRes] = await Promise.all([
        fetchGraphDetail(graphId, wsId),
        fetchPendingPatches(graphId, wsId).catch(() => ({ patches: [] as PendingPatchItem[] })),
        fetchGraphSessions(graphId, wsId).catch(() => null)
      ]);
      if (request !== graphLoadSeq || wsRequest !== workspaceLoadSeq) return;
      if (options.requireValid && (!detail.graph || detail.lastError)) {
        set({ loading: false, activeGraphId: previousId });
        graphNavigationPending = false;
        get().showToast("error", detail.lastError?.message ?? "目标图谱不可用");
        return;
      }

      const memKey = collapseMemoryKey(wsId, graphId);
      const savedCollapsed = memKey ? get().collapsedMemory[memKey] : undefined;
      const validContainers = detail.graph ? deriveGraph(detail.graph).isContainer : new Set<string>();
      const resolveViewCollapsed = (mode: ViewMode): string[] => {
        if (!detail.graph) return [];
        if (savedCollapsed?.[mode]) {
          return savedCollapsed[mode].filter((id) => validContainers.has(id));
        }
        return getDefaultCollapsed(detail.graph, mode);
      };

      const nextView = options.view ?? get().view;
      set({
        graphNavStack: (options.stack ?? []).slice(-20),
        view: nextView,
        workspaceRoot: detail.workspaceRoot,
        graph: detail.graph,
        graphHash: detail.hash,
        warnings: detail.warnings,
        lastError: detail.lastError,
        pendingExternalChange: detail.pendingExternalChange,
        pendingPatches: patchesRes.patches,
        reviewTarget: null,
        reviewSelectedIndices: [],
        reviewDetailOpIndex: null,
        reviewDetailFullscreen: false,
        patchUnlockNotice: null,
        historyOpen: false,
        historyEntries: [],
        undoStack: [],
        redoStack: [],
        drillRoot:
          detail.graph && options.drillRoot && validContainers.has(options.drillRoot)
            ? options.drillRoot
            : null,
        selectedNodeId: null,
        selectedEdge: null,
        confirmDeleteNodeId: null,
        previewHistory: [],
        previewIndex: -1,
        previewFullscreen: false,
        planDoc: detail.planDoc ?? null,
        collapsedByView: {
          workspace: resolveViewCollapsed("workspace"),
          focus: resolveViewCollapsed("focus"),
          report: resolveViewCollapsed("report"),
          spine: resolveViewCollapsed("spine")
        },
        ...(nextView === "spine" ? { showDiscarded: true, showParked: true } : {}),
        loading: false,
        fitViewNonce: get().fitViewNonce + 1,
        fitViewTarget: null,
        swimlaneCollapsed: [],
        activeTaskLaneIndex: null,
        hoveredTaskLaneIndex: null,
        graphSessions: sessionsRes?.sessions ?? [],
        sessionsByNodeId: sessionsRes?.byNodeId ?? {}
      });
      if (options.nodeId && detail.graph) {
        if (detail.graph.nodes.some((n) => n.id === options.nodeId)) {
          const state = get();
          set({
            ...revealReviewNodes(detail.graph, [options.nodeId], state, true),
            selectedNodeId: options.nodeId
          });
        } else {
          set({ drillRoot: null });
          get().showToast("info", `目标节点 ${options.nodeId} 不存在，已定位至图谱根视图`);
        }
      }
      if (options.history !== "none") syncGraphHistory(options.history ?? "push");
      graphNavigationPending = false;
    } catch (err) {
      if (request !== graphLoadSeq || wsRequest !== workspaceLoadSeq) return;
      set({
        loading: false,
        activeGraphId: previousId,
        loadError: err instanceof Error ? err.message : String(err)
      });
      get().showToast("error", err instanceof Error ? err.message : String(err));
      graphNavigationPending = false;
    }
  },

  openLinkedGraph: async (fromNodeId) => {
    const state = get();
    if (state.loading) return;
    const node = state.graph?.nodes.find((n) => n.id === fromNodeId);
    if (!node?.linkedGraph || !state.graph) return;
    const target = state.graphs.find((g) => g.id === node.linkedGraph!.graphId);
    if (!target?.valid) {
      get().showToast(
        "error",
        target ? "目标图谱存在错误" : "目标图谱缺失",
        target?.lastError?.message ?? node.linkedGraph.graphId
      );
      return;
    }
    await get().selectGraph(node.linkedGraph.graphId, {
      requireValid: true,
      nodeId: node.linkedGraph.nodeId,
      stack: [
        ...state.graphNavStack,
        {
          graphId: state.graph.id,
          graphTitle: state.graph.title,
          fromNodeId,
          fromNodeTitle: node.title,
          drillRoot: state.drillRoot
        }
      ].slice(-20)
    });
  },

  returnToGraph: async () => {
    const state = get();
    const source = state.graphNavStack.at(-1);
    if (!source || state.loading) return;
    await get().selectGraph(source.graphId, {
      requireValid: true,
      nodeId: source.fromNodeId,
      drillRoot: source.drillRoot,
      stack: state.graphNavStack.slice(0, -1)
    });
  },

  restoreGraphRoute: async (stack) => {
    const route = parseGraphRoute(typeof window === "undefined" ? "" : window.location.search);
    const graphs = get().graphs;
    const requested = graphs.find((g) => g.id === route.graphId);
    const target = requested ?? graphs.find((g) => g.valid) ?? graphs[0];
    if (!target) return;
    await get().selectGraph(target.id, {
      nodeId: requested ? route.nodeId : null,
      drillRoot: requested ? route.drillRoot : null,
      view: route.view,
      stack: stack ?? [],
      history: "replace"
    });
    if (route.graphId && !requested) {
      get().showToast("info", `图谱 ${route.graphId} 不存在，已打开 ${target.title}`);
    }
  },

  restoreRouteFromHistory: async (stack) => {
    const route = parseGraphRoute(typeof window === "undefined" ? "" : window.location.search);
    const state = get();
    if (
      route.workspaceId &&
      route.workspaceId !== state.activeWorkspaceId &&
      state.workspaces.some((w) => w.id === route.workspaceId)
    ) {
      await get().selectWorkspace(route.workspaceId, {
        fromRoute: true,
        view: route.view,
        stack: stack ?? [],
        history: "none"
      });
      return;
    }
    await get().restoreGraphRoute(stack);
  },

  refreshActiveGraph: async () => {
    const { activeGraphId, activeWorkspaceId } = get();
    const wsRequest = workspaceLoadSeq;
    const request = graphLoadSeq;
    const refresh = ++graphRefreshSeq;
    try {
      const list = await fetchGraphs(activeWorkspaceId);
      if (
        wsRequest !== workspaceLoadSeq ||
        request !== graphLoadSeq ||
        refresh !== graphRefreshSeq
      ) {
        return;
      }
      set((state) => {
        // Keep active workspace's summary counters fresh in the selector
        const nextWorkspaces = state.activeWorkspaceId
          ? state.workspaces.map((w) =>
              w.id === state.activeWorkspaceId
                ? {
                    ...w,
                    graphCount: list.graphs.length,
                    errorGraphCount: list.graphs.filter((g) => !g.valid).length,
                    pendingPatchCount: list.graphs.reduce(
                      (sum, g) => sum + (g.pendingPatchCount ?? 0),
                      0
                    ),
                    hasExternalChange: list.graphs.some((g) => Boolean(g.hasExternalChange))
                  }
                : w
            )
          : state.workspaces;
        return {
          workspaceRoot: list.workspaceRoot,
          graphs: list.graphs,
          workspaces: nextWorkspaces
        };
      });
      if (get().loading) return;

      const targetId =
        activeGraphId && list.graphs.some((g) => g.id === activeGraphId)
          ? activeGraphId
          : (list.graphs.find((g) => g.valid)?.id ?? list.graphs[0]?.id ?? null);

      if (!targetId) {
        set({
          activeGraphId: null,
          graph: null,
          graphHash: null,
          lastError: null,
          pendingExternalChange: null,
          pendingPatches: [],
          planDoc: null
        });
        return;
      }
      if (targetId !== activeGraphId) {
        await get().selectGraph(targetId, { history: "replace" });
        return;
      }

      const [detail, patchesRes] = await Promise.all([
        fetchGraphDetail(targetId, activeWorkspaceId),
        fetchPendingPatches(targetId, activeWorkspaceId).catch(() => ({
          patches: [] as PendingPatchItem[]
        }))
      ]);
      if (
        wsRequest !== workspaceLoadSeq ||
        request !== graphLoadSeq ||
        refresh !== graphRefreshSeq
      ) {
        return;
      }

      set((state) => {
        let nextDrill = state.drillRoot;
        if (nextDrill && detail.graph) {
          const derived = deriveGraph(detail.graph);
          if (!derived.isContainer.has(nextDrill)) {
            nextDrill = null;
          }
        }

        let nextReview = state.reviewTarget;
        let nextSelectedIndices = state.reviewSelectedIndices;
        let nextDetailIndex = state.reviewDetailOpIndex;
        let nextDetailFullscreen = state.reviewDetailFullscreen;
        if (nextReview?.kind === "external") {
          if (!detail.pendingExternalChange) {
            nextReview = null;
            nextSelectedIndices = [];
            nextDetailIndex = null;
            nextDetailFullscreen = false;
          } else if (
            nextDetailIndex !== null &&
            nextDetailIndex >= detail.pendingExternalChange.ops.length
          ) {
            nextDetailIndex = null;
            nextDetailFullscreen = false;
          }
        } else if (nextReview?.kind === "patch") {
          const targetPatchId = nextReview.patchId;
          const found = patchesRes.patches.find((p) => p.patch.id === targetPatchId);
          if (!found) {
            nextReview = null;
            nextSelectedIndices = [];
            nextDetailIndex = null;
            nextDetailFullscreen = false;
          } else {
            // Joint review keeps explicit deferrals across live updates. New
            // conflicts must be resolved in the preview, never silently dropped.
            if (!found.patch.recordPlan && found.evaluation && detail.hash !== state.graphHash) {
              nextSelectedIndices = found.evaluation.defaultSelectedIndices;
            }
            if (nextDetailIndex !== null && nextDetailIndex >= found.patch.ops.length) {
              nextDetailIndex = null;
              nextDetailFullscreen = false;
            }
          }
        }

        return {
          activeGraphId: targetId,
          workspaceRoot: detail.workspaceRoot,
          graph: detail.graph ?? state.graph,
          graphHash: detail.hash ?? state.graphHash,
          warnings: detail.warnings,
          lastError: detail.lastError,
          pendingExternalChange: detail.pendingExternalChange,
          pendingPatches: patchesRes.patches,
          reviewTarget: nextReview,
          reviewSelectedIndices: nextSelectedIndices,
          reviewDetailOpIndex: nextDetailIndex,
          reviewDetailFullscreen: nextDetailFullscreen,
          drillRoot: nextDrill,
          planDoc: detail.planDoc ?? state.planDoc
        };
      });

      if (get().historyOpen) {
        void get().refreshHistory();
      }
    } catch (err) {
      if (wsRequest !== workspaceLoadSeq) return;
      set({
        loadError: err instanceof Error ? err.message : String(err)
      });
    }
  },

  refreshPatches: async () => {
    const { activeGraphId, activeWorkspaceId } = get();
    if (!activeGraphId) return;
    try {
      const res = await fetchPendingPatches(activeGraphId, activeWorkspaceId);
      if (
        activeGraphId !== get().activeGraphId ||
        activeWorkspaceId !== get().activeWorkspaceId
      ) {
        return;
      }
      set((state) => {
        let nextReview = state.reviewTarget;
        let nextSelected = state.reviewSelectedIndices;
        let nextDetailIndex = state.reviewDetailOpIndex;
        let nextDetailFullscreen = state.reviewDetailFullscreen;
        if (nextReview?.kind === "patch") {
          const targetPatchId = nextReview.patchId;
          const found = res.patches.find((p) => p.patch.id === targetPatchId);
          if (!found) {
            nextReview = null;
            nextSelected = [];
            nextDetailIndex = null;
            nextDetailFullscreen = false;
          } else if (nextDetailIndex !== null && nextDetailIndex >= found.patch.ops.length) {
            nextDetailIndex = null;
            nextDetailFullscreen = false;
          }
        }
        return {
          pendingPatches: res.patches,
          reviewTarget: nextReview,
          reviewSelectedIndices: nextSelected,
          reviewDetailOpIndex: nextDetailIndex,
          reviewDetailFullscreen: nextDetailFullscreen
        };
      });
    } catch {
      // ignore transient errors
    }
  },

  refreshHistory: async () => {
    const { activeGraphId, activeWorkspaceId } = get();
    if (!activeGraphId) return;
    set({ historyLoading: true });
    try {
      const res = await fetchHistory(activeGraphId, activeWorkspaceId);
      if (
        activeGraphId !== get().activeGraphId ||
        activeWorkspaceId !== get().activeWorkspaceId
      ) {
        return;
      }
      set({ historyEntries: res.entries, historyLoading: false });
    } catch {
      set({ historyLoading: false });
    }
  },

  refreshGraphSessions: async () => {
    const { activeGraphId, activeWorkspaceId } = get();
    if (!activeGraphId) return;
    try {
      const res = await fetchGraphSessions(activeGraphId, activeWorkspaceId);
      if (
        activeGraphId !== get().activeGraphId ||
        activeWorkspaceId !== get().activeWorkspaceId
      ) {
        return;
      }
      set({
        graphSessions: res.sessions,
        sessionsByNodeId: res.byNodeId
      });
    } catch {
      // ignore transient errors
    }
  },

  refreshGlobalSessions: async () => {
    try {
      const res = await fetchGlobalRuntimeSessions();
      set({
        globalActiveSessions: res.activeSessions,
        runtimeCounts: res.counts
      });
    } catch {
      // ignore transient errors
    }
  },

  handleSessionsUpdated: () => {
    void get().refreshGlobalSessions();
    if (get().activeGraphId) {
      void get().refreshGraphSessions();
    }
  },

  bindSessionToNode: async (sessionId, action, nodeId) => {
    const { activeWorkspaceId, activeGraphId, showToast } = get();
    if (!activeWorkspaceId || !activeGraphId) return;
    try {
      await bindSessionToNodeApi(sessionId, {
        action,
        workspaceId: activeWorkspaceId,
        graphId: activeGraphId,
        nodeId
      });
      await Promise.all([get().refreshGraphSessions(), get().refreshGlobalSessions()]);
      showToast(
        "success",
        action === "set_primary"
          ? `已将会话设为 ${nodeId} 正在执行`
          : action === "unbind"
            ? `已解除会话与 ${nodeId} 的执行绑定`
            : `已移除会话与 ${nodeId} 的关联记录`
      );
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "会话绑定操作失败");
    }
  },

  handlePlanUpdated: (payload) => {
    set((state) => {
      if (payload.workspaceId && state.activeWorkspaceId && payload.workspaceId !== state.activeWorkspaceId) {
        return state;
      }
      if (state.activeGraphId !== payload.graphId) return state;
      const currentPreview =
        state.previewIndex >= 0 ? state.previewHistory[state.previewIndex] : undefined;
      const isViewingPlan = Boolean(
        currentPreview && currentPreview.path.toLowerCase() === payload.path.toLowerCase()
      );

      return {
        planDoc: {
          exists: payload.exists,
          path: payload.path,
          ...(payload.updatedAt ? { updatedAt: payload.updatedAt } : {}),
          attachedNodeIds: state.planDoc?.attachedNodeIds ?? []
        },
        ...(isViewingPlan ? { previewReloadNonce: state.previewReloadNonce + 1 } : {})
      };
    });
  },

  setLastError: (err) => set({ lastError: err }),
  setSseStatus: (status) => set({ sseStatus: status }),

  showToast: (kind, message, hint) => {
    const id = ++toastSeq;
    set({ toast: { id, kind, message, hint } });
    setTimeout(() => {
      if (get().toast?.id === id) {
        set({ toast: null });
      }
    }, kind === "error" ? 5000 : 2800);
  },

  clearToast: () => set({ toast: null }),
  dismissPatchUnlockNotice: () => set({ patchUnlockNotice: null }),
  requestFocusStatusNote: () =>
    set((state) => ({ focusStatusNoteNonce: state.focusStatusNoteNonce + 1 })),
  setConfirmDeleteNodeId: (nodeId) => set({ confirmDeleteNodeId: nodeId }),

  submitOps: async (ops, opts) => {
    const { activeWorkspaceId, activeGraphId, graphHash, mutating } = get();
    if (!activeGraphId || !graphHash || ops.length === 0 || mutating) return false;
    set({ mutating: true });
    try {
      const res = await postGraphOps(
        activeGraphId,
        {
          baseHash: graphHash,
          ops,
          source: "manual",
          title: opts?.label,
          snapshotBefore: opts?.snapshotBefore
        },
        activeWorkspaceId
      );

      set((state) => {
        const nextUndo =
          opts?.recordUndo === false
            ? state.undoStack
            : [
                ...state.undoStack.slice(-49),
                {
                  label: opts?.label ?? "编辑图谱",
                  inverse: res.inverse,
                  forward: ops
                }
              ];

        const stillHasSelected =
          state.selectedNodeId !== null &&
          res.graph.nodes.some((n) => n.id === state.selectedNodeId);

        const stillHasEdge =
          state.selectedEdge !== null &&
          res.graph.edges.some(
            (e) =>
              e.source === state.selectedEdge!.source &&
              e.target === state.selectedEdge!.target
          );

        return {
          graph: res.graph,
          graphHash: res.hash,
          warnings: res.warnings,
          lastError: null,
          undoStack: nextUndo,
          redoStack: opts?.recordUndo === false ? state.redoStack : [],
          selectedNodeId: stillHasSelected ? state.selectedNodeId : null,
          selectedEdge: stillHasEdge ? state.selectedEdge : null,
          confirmDeleteNodeId: null,
          mutating: false
        };
      });

      void get().refreshPatches();
      if (get().historyOpen) void get().refreshHistory();
      if (opts?.label) {
        get().showToast("success", opts.label);
      }
      return true;
    } catch (err) {
      set({ mutating: false });
      if (err instanceof ApiRequestError) {
        if (err.code === "STALE_BASE") {
          get().showToast("error", "图谱已被其他修改更新，已自动刷新最新版本，请重试");
          void get().refreshActiveGraph();
          return false;
        }
        const firstDiag = err.diagnostics?.[0];
        get().showToast("error", firstDiag?.message ?? err.message, firstDiag?.hint);
        return false;
      }
      get().showToast("error", err instanceof Error ? err.message : String(err));
      return false;
    }
  },

  undo: async () => {
    const { activeWorkspaceId, activeGraphId, graphHash, undoStack, mutating } = get();
    if (!activeGraphId || !graphHash || undoStack.length === 0 || mutating) return;
    const entry = undoStack[undoStack.length - 1]!;
    set({ mutating: true });
    try {
      const res = await postGraphOps(
        activeGraphId,
        {
          baseHash: graphHash,
          ops: entry.inverse,
          source: "manual",
          title: `撤销：${entry.label}`,
          preserveTimestamps: true
        },
        activeWorkspaceId
      );
      set((state) => ({
        graph: res.graph,
        graphHash: res.hash,
        warnings: res.warnings,
        lastError: null,
        undoStack: state.undoStack.slice(0, -1),
        redoStack: [
          ...state.redoStack.slice(-49),
          {
            label: entry.label,
            inverse: entry.inverse,
            forward: res.inverse
          }
        ],
        mutating: false
      }));
      void get().refreshPatches();
      get().showToast("info", `已撤销：${entry.label}`);
    } catch (err) {
      set({ mutating: false });
      if (err instanceof ApiRequestError && err.code === "STALE_BASE") {
        void get().refreshActiveGraph();
      }
      get().showToast("error", err instanceof Error ? err.message : "撤销失败");
    }
  },

  redo: async () => {
    const { activeWorkspaceId, activeGraphId, graphHash, redoStack, mutating } = get();
    if (!activeGraphId || !graphHash || redoStack.length === 0 || mutating) return;
    const entry = redoStack[redoStack.length - 1]!;
    set({ mutating: true });
    try {
      const res = await postGraphOps(
        activeGraphId,
        {
          baseHash: graphHash,
          ops: entry.forward,
          source: "manual",
          title: `重做：${entry.label}`,
          preserveTimestamps: true
        },
        activeWorkspaceId
      );
      set((state) => ({
        graph: res.graph,
        graphHash: res.hash,
        warnings: res.warnings,
        lastError: null,
        redoStack: state.redoStack.slice(0, -1),
        undoStack: [
          ...state.undoStack.slice(-49),
          {
            label: entry.label,
            inverse: res.inverse,
            forward: entry.forward
          }
        ],
        mutating: false
      }));
      void get().refreshPatches();
      get().showToast("info", `已重做：${entry.label}`);
    } catch (err) {
      set({ mutating: false });
      if (err instanceof ApiRequestError && err.code === "STALE_BASE") {
        void get().refreshActiveGraph();
      }
      get().showToast("error", err instanceof Error ? err.message : "重做失败");
    }
  },

  openPatchReview: (patchId) => {
    const state = get();
    const { pendingPatches, graph } = state;
    const target = patchId
      ? pendingPatches.find((p) => p.patch.id === patchId)
      : pendingPatches[0];
    if (!target) return;
    const defaultIndices =
      target.evaluation?.defaultSelectedIndices ?? Array.from({ length: patchItemCount(target.patch) }, (_, i) => i);
    const preview = graph ? patchPreviewGraph(graph, target.patch, defaultIndices) : null;
    const navigation =
      graph && preview
        ? revealReviewNodes(
            preview,
            reviewNodeIds(
              graph,
              preview,
              target.patch.ops.filter((_, i) => defaultIndices.includes(i))
            ),
            state
          )
        : {};
    set({
      ...navigation,
      reviewTarget: { kind: "patch", patchId: target.patch.id },
      reviewSelectedIndices: defaultIndices,
      reviewDetailOpIndex: null,
      reviewDetailFullscreen: false,
      historyOpen: false,
      selectedNodeId: null,
      selectedEdge: null,
      confirmDeleteNodeId: null,
      view: state.view === "report" || state.view === "spine" ? "workspace" : state.view
    });
  },

  openExternalReview: () => {
    const state = get();
    const { pendingExternalChange, graph } = state;
    if (!pendingExternalChange) return;
    const navigation = graph
      ? revealReviewNodes(
          pendingExternalChange.nextGraph,
          reviewNodeIds(graph, pendingExternalChange.nextGraph, pendingExternalChange.ops),
          state
        )
      : {};
    set({
      ...navigation,
      reviewTarget: { kind: "external" },
      reviewSelectedIndices: pendingExternalChange.ops.map((_, i) => i),
      reviewDetailOpIndex: null,
      reviewDetailFullscreen: false,
      historyOpen: false,
      selectedNodeId: null,
      selectedEdge: null,
      confirmDeleteNodeId: null,
      view: state.view === "report" || state.view === "spine" ? "workspace" : state.view
    });
  },

  closeReview: () =>
    set({
      reviewTarget: null,
      reviewSelectedIndices: [],
      reviewDetailOpIndex: null,
      reviewDetailFullscreen: false,
      fitViewTarget: null
    }),

  openReviewOpDetail: (index) =>
    set((state) => {
      if (!state.reviewTarget || index < 0) return {};
      let opCount = 0;
      if (state.reviewTarget.kind === "external") {
        opCount = state.pendingExternalChange?.ops.length ?? 0;
      } else {
        const patchId = state.reviewTarget.patchId;
        const item = state.pendingPatches.find((p) => p.patch.id === patchId);
        opCount = item?.patch.ops.length ?? 0;
      }
      if (index >= opCount) return {};
      return { reviewDetailOpIndex: index };
    }),

  closeReviewOpDetail: () =>
    set({
      reviewDetailOpIndex: null,
      reviewDetailFullscreen: false
    }),

  setReviewDetailFullscreen: (fullscreen) =>
    set((state) => ({
      reviewDetailFullscreen: state.reviewDetailOpIndex !== null ? fullscreen : false
    })),

  toggleReviewDetailFullscreen: () =>
    set((state) => ({
      reviewDetailFullscreen:
        state.reviewDetailOpIndex !== null ? !state.reviewDetailFullscreen : false
    })),

  toggleReviewOp: (index, checked) => {
    const { reviewTarget, pendingPatches, reviewSelectedIndices, mutating } = get();
    if (reviewTarget?.kind !== "patch" || mutating) return;
    const item = pendingPatches.find((p) => p.patch.id === reviewTarget.patchId);
    if (!item) return;
    const nextSet = toggleOpSelection(
      patchSelectionItems(item.patch),
      new Set(reviewSelectedIndices),
      index,
      checked
    );
    const indices = [...nextSet].sort((a, b) => a - b);
    const state = get();
    const preview = state.graph ? patchPreviewGraph(state.graph, item.patch, indices) : null;
    const navigation =
      state.graph && preview
        ? revealReviewNodes(
            preview,
            reviewNodeIds(
              state.graph,
              preview,
              item.patch.ops.filter((_, i) => indices.includes(i))
            ),
            state
          )
        : {};
    set({
      ...navigation,
      reviewSelectedIndices: indices
    });
  },

  selectAllReviewOps: (checked) => {
    const state = get();
    if (state.reviewTarget?.kind !== "patch" || state.mutating) return;
    const patchId = state.reviewTarget.patchId;
    const item = state.pendingPatches.find((p) => p.patch.id === patchId);
    if (!item) return;
    const indices = checked ? Array.from({ length: patchItemCount(item.patch) }, (_, i) => i) : [];
    const preview = state.graph ? patchPreviewGraph(state.graph, item.patch, indices) : null;
    const navigation =
      state.graph && preview
        ? revealReviewNodes(
            preview,
            reviewNodeIds(
              state.graph,
              preview,
              item.patch.ops.filter((_, i) => indices.includes(i))
            ),
            state
          )
        : {};
    set({ ...navigation, reviewSelectedIndices: indices });
  },

  applyActivePatch: async (mode) => {
    const {
      activeWorkspaceId,
      activeGraphId,
      reviewTarget,
      reviewSelectedIndices,
      pendingPatches,
      mutating
    } = get();
    if (!activeGraphId || reviewTarget?.kind !== "patch" || mutating) return;
    const item = pendingPatches.find((p) => p.patch.id === reviewTarget.patchId);
    if (!item) return;
    const selected = mode === "recordsOnly"
      ? reviewSelectedIndices.filter(index => index >= item.patch.ops.length)
      : reviewSelectedIndices;
    if (selected.length === 0) {
      get().showToast("error", "请至少勾选一条要应用的变更操作");
      return;
    }

    set({ mutating: true });
    try {
      const res = await applyPatchApi(
        activeGraphId,
        item.patch.id,
        selected,
        activeWorkspaceId
      );
      const newlyUnlocked = res.newlyUnlockedNodes ?? [];
      set((state) => ({
        graph: res.graph,
        graphHash: res.hash,
        warnings: res.warnings,
        lastError: null,
        reviewTarget: null,
        reviewSelectedIndices: [],
        reviewDetailOpIndex: null,
        reviewDetailFullscreen: false,
        patchUnlockNotice:
          newlyUnlocked.length > 0
            ? {
                patchId: item.patch.id,
                patchTitle: item.patch.title,
                graphId: activeGraphId,
                workspaceId: activeWorkspaceId,
                nodes: newlyUnlocked
              }
            : null,
        undoStack: [
          ...state.undoStack.slice(-49),
          {
            label: `应用提案「${item.patch.title}」`,
            inverse: res.inverse,
            forward: []
          }
        ],
        redoStack: [],
        mutating: false,
        fitViewNonce: state.fitViewNonce + 1
      }));
      await get().refreshPatches();
      if (get().historyOpen) await get().refreshHistory();
      get().showToast(
        "success",
        `已应用提案「${item.patch.title}」（${res.appliedIndices.length}/${patchItemCount(item.patch)} 项；快照 rev-${String(res.savedRev.rev).padStart(4, "0")} 已留存）`
      );
    } catch (err) {
      set({ mutating: false });
      const msg =
        err instanceof ApiRequestError
          ? (err.diagnostics?.[0]?.message ?? err.message)
          : String(err);
      get().showToast("error", `应用提案失败：${msg}`);
    }
  },

  rejectActivePatch: async () => {
    const { activeWorkspaceId, activeGraphId, reviewTarget, pendingPatches, mutating } = get();
    if (!activeGraphId || reviewTarget?.kind !== "patch" || mutating) return;
    const item = pendingPatches.find((p) => p.patch.id === reviewTarget.patchId);
    if (!item) return;
    set({ mutating: true });
    try {
      await rejectPatchApi(activeGraphId, item.patch.id, activeWorkspaceId);
      set({
        reviewTarget: null,
        reviewSelectedIndices: [],
        reviewDetailOpIndex: null,
        reviewDetailFullscreen: false,
        mutating: false
      });
      await get().refreshPatches();
      get().showToast("info", `已驳回提案「${item.patch.title}」并归档`);
    } catch (err) {
      set({ mutating: false });
      get().showToast("error", err instanceof Error ? err.message : "驳回失败");
    }
  },

  rejectInvalidPatches: async () => {
    const { activeWorkspaceId, activeGraphId, pendingPatches, mutating, view } = get();
    if (!activeGraphId || mutating || view === "report" || view === "spine") return;
    const ids = pendingPatches.filter(isFullyConflictedPatch).map((item) => item.patch.id);
    if (!ids.length) return;
    set({ mutating: true });
    try {
      const result = await rejectPatchesBatchApi(activeGraphId, ids, activeWorkspaceId);
      await get().refreshPatches();
      if (
        get().activeGraphId === activeGraphId &&
        get().activeWorkspaceId === activeWorkspaceId
      ) {
        get().showToast("info", `已批量驳回并归档 ${result.rejectedIds.length} 份失效提案`);
      }
    } catch (err) {
      get().showToast("error", err instanceof Error ? err.message : "批量驳回失败");
    } finally {
      set({ mutating: false });
    }
  },

  acceptExternalChange: async () => {
    const { activeWorkspaceId, activeGraphId, mutating } = get();
    if (!activeGraphId || mutating) return;
    set({ mutating: true });
    try {
      const res = await acceptExternalChangeApi(activeGraphId, activeWorkspaceId);
      set((state) => ({
        graph: res.graph,
        graphHash: res.hash,
        warnings: res.warnings,
        pendingExternalChange: null,
        reviewTarget: null,
        reviewSelectedIndices: [],
        reviewDetailOpIndex: null,
        reviewDetailFullscreen: false,
        mutating: false,
        fitViewNonce: state.fitViewNonce + 1
      }));
      await get().refreshPatches();
      if (get().historyOpen) await get().refreshHistory();
      get().showToast(
        "success",
        `已接受外部变更并更新基线（原版本已留存为 rev-${String(res.savedRev.rev).padStart(4, "0")}）`
      );
    } catch (err) {
      set({ mutating: false });
      get().showToast("error", err instanceof Error ? err.message : "接受外部变更失败");
    }
  },

  revertExternalChange: async () => {
    const { activeWorkspaceId, activeGraphId, mutating } = get();
    if (!activeGraphId || mutating) return;
    set({ mutating: true });
    try {
      const res = await revertExternalChangeApi(activeGraphId, activeWorkspaceId);
      set({
        graph: res.graph,
        graphHash: res.hash,
        warnings: res.warnings,
        lastError: null,
        pendingExternalChange: null,
        reviewTarget: null,
        reviewSelectedIndices: [],
        reviewDetailOpIndex: null,
        reviewDetailFullscreen: false,
        mutating: false
      });
      await get().refreshPatches();
      get().showToast("success", "已一键还原文件至上一份受控基线");
    } catch (err) {
      set({ mutating: false });
      get().showToast("error", err instanceof Error ? err.message : "还原文件失败");
    }
  },

  openHistory: async () => {
    set({
      historyOpen: true,
      reviewTarget: null,
      reviewSelectedIndices: [],
      reviewDetailOpIndex: null,
      reviewDetailFullscreen: false,
      selectedEdge: null
    });
    await get().refreshHistory();
  },

  closeHistory: () => set({ historyOpen: false }),

  createCheckpoint: async (title) => {
    const { activeWorkspaceId, activeGraphId, mutating } = get();
    if (!activeGraphId || mutating) return;
    set({ mutating: true });
    try {
      const res = await createCheckpointApi(activeGraphId, title, activeWorkspaceId);
      set({ mutating: false });
      await get().refreshHistory();
      get().showToast(
        "success",
        `已保存还原点 rev-${String(res.entry.rev).padStart(4, "0")}`
      );
    } catch (err) {
      set({ mutating: false });
      get().showToast("error", err instanceof Error ? err.message : "保存还原点失败");
    }
  },

  rollbackToRev: async (rev) => {
    const { activeWorkspaceId, activeGraphId, mutating } = get();
    if (!activeGraphId || mutating) return;
    set({ mutating: true });
    try {
      const res = await rollbackGraphApi(activeGraphId, rev, activeWorkspaceId);
      set((state) => ({
        graph: res.graph,
        graphHash: res.hash,
        warnings: res.warnings,
        lastError: null,
        undoStack: [],
        redoStack: [],
        selectedNodeId: null,
        selectedEdge: null,
        patchUnlockNotice: null,
        mutating: false,
        fitViewNonce: state.fitViewNonce + 1
      }));
      await Promise.all([get().refreshHistory(), get().refreshPatches()]);
      get().showToast(
        "success",
        `已回退至 rev-${String(rev).padStart(4, "0")}（回退前状态已留存为 rev-${String(
          res.savedRev.rev
        ).padStart(4, "0")}，可随时反向回退）${
          res.restoredPatchIds.length > 0
            ? `；${res.restoredPatchIds.length} 个提案已返回 Patch 区待审`
            : ""
        }`
      );
    } catch (err) {
      set({ mutating: false });
      get().showToast("error", err instanceof Error ? err.message : "版本回退失败");
    }
  },

  setView: (view) =>
    set((state) => {
      const isPresentation = view === "report" || view === "spine";
      return {
        view,
        drillRoot: null,
        reviewTarget: isPresentation ? null : state.reviewTarget,
        reviewDetailOpIndex: isPresentation ? null : state.reviewDetailOpIndex,
        reviewDetailFullscreen: isPresentation ? false : state.reviewDetailFullscreen,
        historyOpen: isPresentation ? false : state.historyOpen,
        selectedEdge: isPresentation ? null : state.selectedEdge,
        showDiscarded: view === "report" ? false : view === "spine" ? true : state.showDiscarded,
        showParked: view === "report" ? false : view === "spine" ? true : state.showParked,
        fitViewNonce: state.fitViewNonce + 1
      };
    }),

  drillInto: (nodeId) =>
    set((state) => {
      if (nodeId === null) {
        return {
          drillRoot: null,
          activeTaskLaneIndex: null,
          hoveredTaskLaneIndex: null,
          fitViewNonce: state.fitViewNonce + 1
        };
      }
      if (!state.graph) return {};
      const derived = deriveGraph(state.graph);
      if (!derived.isContainer.has(nodeId)) return {};
      return {
        drillRoot: nodeId,
        previewFullscreen: false,
        swimlaneCollapsed: state.swimlaneCollapsed.filter((id) => id !== nodeId),
        activeTaskLaneIndex: null,
        hoveredTaskLaneIndex: null,
        fitViewNonce: state.fitViewNonce + 1
      };
    }),

  popDrill: () =>
    set((state) => {
      if (!state.drillRoot || !state.graph) return {};
      const curNode = state.graph.nodes.find((n) => n.id === state.drillRoot);
      return {
        drillRoot: curNode?.parentId ?? null,
        activeTaskLaneIndex: null,
        hoveredTaskLaneIndex: null,
        fitViewNonce: state.fitViewNonce + 1
      };
    }),

  toggleCollapse: (nodeId) =>
    set((state) => {
      if (state.swimlaneMode) {
        const exists = state.swimlaneCollapsed.includes(nodeId);
        return {
          swimlaneCollapsed: exists
            ? state.swimlaneCollapsed.filter((id) => id !== nodeId)
            : [...state.swimlaneCollapsed, nodeId]
        };
      }
      const cur = state.collapsedByView[state.view];
      const exists = cur.includes(nodeId);
      const next = exists ? cur.filter((id) => id !== nodeId) : [...cur, nodeId];
      const nextCollapsedByView = {
        ...state.collapsedByView,
        [state.view]: next
      };
      const memKey = collapseMemoryKey(state.activeWorkspaceId, state.activeGraphId);
      return {
        collapsedByView: nextCollapsedByView,
        ...(memKey
          ? {
              collapsedMemory: {
                ...state.collapsedMemory,
                [memKey]: nextCollapsedByView
              }
            }
          : {})
      };
    }),

  expandAll: () =>
    set((state) => {
      if (!state.graph) return state;
      if (state.swimlaneMode) {
        return {
          swimlaneCollapsed: [],
          drillRoot: null,
          fitViewTarget: null,
          fitViewNonce: state.fitViewNonce + 1
        };
      }
      const nextCollapsedByView = { ...state.collapsedByView, [state.view]: [] };
      const memKey = collapseMemoryKey(state.activeWorkspaceId, state.activeGraphId);
      return {
        collapsedByView: nextCollapsedByView,
        ...(memKey
          ? {
              collapsedMemory: {
                ...state.collapsedMemory,
                [memKey]: nextCollapsedByView
              }
            }
          : {}),
        drillRoot: null,
        showDiscarded: true,
        showParked: true,
        focusHideDimmed: false,
        fitViewTarget: null,
        fitViewNonce: state.fitViewNonce + 1
      };
    }),

  toggleExpandAll: () => {
    const curState = get();
    if (!curState.graph) return;
    if (!isAllExpanded(curState)) {
      get().expandAll();
      return;
    }
    if (curState.swimlaneMode) {
      const lanes = computeTaskLanes(curState.graph, { includeDone: true });
      const collapsibleIds = getSwimlaneCollapsibleContainerIds(lanes);
      set((state) => ({
        swimlaneCollapsed: collapsibleIds,
        drillRoot: null,
        fitViewTarget: null,
        fitViewNonce: state.fitViewNonce + 1
      }));
      return;
    }
    set((state) => {
      const nextCollapsedByView = {
        ...state.collapsedByView,
        [state.view]: getCollapseAllContainerIds(state.graph!)
      };
      const memKey = collapseMemoryKey(state.activeWorkspaceId, state.activeGraphId);
      return {
        collapsedByView: nextCollapsedByView,
        ...(memKey
          ? {
              collapsedMemory: {
                ...state.collapsedMemory,
                [memKey]: nextCollapsedByView
              }
            }
          : {}),
        drillRoot: null,
        showDiscarded: false,
        showParked: false,
        fitViewTarget: null,
        fitViewNonce: state.fitViewNonce + 1
      };
    });
  },

  setShowDiscarded: (show) => set({ showDiscarded: show }),
  setShowParked: (show) => set({ showParked: show }),
  setFocusHideDimmed: (hide) => set({ focusHideDimmed: hide }),
  setReviewFocusMode: (mode) =>
    set((state) => {
      if (state.reviewFocusMode === mode) return {};
      // Layout changes with the visible set, so re-fit to the changed nodes of the current review.
      let ids: string[] = [];
      if (state.graph && state.reviewTarget) {
        let preview = state.graph;
        let ops: Op[] = [];
        if (state.reviewTarget.kind === "external" && state.pendingExternalChange) {
          preview = state.pendingExternalChange.nextGraph;
          ops = state.pendingExternalChange.ops;
        } else if (state.reviewTarget.kind === "patch") {
          const patchId = state.reviewTarget.patchId;
          const item = state.pendingPatches.find((p) => p.patch.id === patchId);
          if (item) {
            preview = patchPreviewGraph(state.graph, item.patch, state.reviewSelectedIndices);
            ops = item.patch.ops.filter((_, i) => state.reviewSelectedIndices.includes(i));
          }
        }
        ids = reviewNodeIds(state.graph, preview, ops);
      }
      return {
        reviewFocusMode: mode,
        fitViewTarget: ids.length > 0 ? { nonce: state.fitViewNonce + 1, nodeIds: ids } : null,
        fitViewNonce: state.fitViewNonce + 1
      };
    }),
  setDimCrossHierarchyEdges: (dim) => set({ dimCrossHierarchyEdges: dim }),
  setSwimlaneMode: (enabled) =>
    set((state) => ({
      swimlaneMode: enabled,
      ...(enabled ? { taskLaneLegendCollapsed: false } : {}),
      activeTaskLaneIndex: null,
      hoveredTaskLaneIndex: null,
      fitViewTarget: null,
      fitViewNonce: state.fitViewNonce + 1
    })),
  toggleTaskLaneFilter: (laneIndex) =>
    set((state) => ({
      activeTaskLaneIndex: state.activeTaskLaneIndex === laneIndex ? null : laneIndex
    })),
  setHoveredTaskLane: (laneIndex) => set({ hoveredTaskLaneIndex: laneIndex }),
  setTaskLaneLegendCollapsed: (collapsed) => set({ taskLaneLegendCollapsed: collapsed }),
  focusTaskLaneNodes: (nodeIds, laneIndex) =>
    set((state) => {
      if (!state.graph || nodeIds.length === 0) return {};
      const derived = deriveGraph(state.graph);
      const collapsedSet = new Set(state.swimlaneCollapsed);
      const targetIds = new Set<string>();
      for (const nid of nodeIds) {
        const ancestors = derived.ancestorsMap.get(nid) ?? [];
        let folded: string | undefined;
        for (let i = ancestors.length - 1; i >= 0; i--) {
          const anc = ancestors[i]!;
          if (collapsedSet.has(anc)) {
            folded = anc;
            break;
          }
        }
        targetIds.add(folded ?? nid);
      }
      return {
        fitViewTarget: { nonce: state.fitViewNonce + 1, nodeIds: [...targetIds] },
        fitViewNonce: state.fitViewNonce + 1,
        ...(laneIndex !== undefined ? { activeTaskLaneIndex: laneIndex } : {})
      };
    }),

  selectNode: (nodeId) =>
    set({
      selectedNodeId: nodeId,
      selectedEdge: nodeId ? null : get().selectedEdge,
      confirmDeleteNodeId: null
    }),

  selectEdge: (edge) =>
    set({
      selectedEdge: edge,
      selectedNodeId: edge ? null : get().selectedNodeId,
      confirmDeleteNodeId: null
    }),

  setHoveredNode: (nodeId) => set({ hoveredNodeId: nodeId }),

  jumpToNode: (nodeId) =>
    set((state) => {
      if (!state.graph) return { selectedNodeId: nodeId, previewFullscreen: false };
      let preview = state.graph;
      if (state.reviewTarget?.kind === "external" && state.pendingExternalChange) {
        preview = state.pendingExternalChange.nextGraph;
      } else if (state.reviewTarget?.kind === "patch") {
        const patchId = state.reviewTarget.patchId;
        const item = state.pendingPatches.find((p) => p.patch.id === patchId);
        if (item) {
          preview = patchPreviewGraph(state.graph, item.patch, state.reviewSelectedIndices);
        }
      }
      const ids = resolveReviewNodeIds(state.graph, preview, [nodeId]);
      if (ids.length === 0) return {};
      return {
        ...revealReviewNodes(preview, ids, state, state.view === "spine" && state.reviewTarget === null),
        selectedNodeId: ids[0]!,
        selectedEdge: null,
        confirmDeleteNodeId: null,
        previewFullscreen: false
      };
    }),

  openPreviewDoc: (doc) => {
    if (isWorkspaceHtmlFile(doc.path) && typeof window !== "undefined") {
      window.open(
        buildWorkspaceFileUrl(doc.path, get().activeWorkspaceId),
        "_blank",
        "noopener,noreferrer"
      );
      return;
    }
    set((state) => {
      const current = state.previewHistory[state.previewIndex];
      if (current && current.path === doc.path) {
        return {};
      }
      const nextHist = [...state.previewHistory.slice(0, state.previewIndex + 1), doc];
      return {
        previewHistory: nextHist,
        previewIndex: nextHist.length - 1
      };
    });
  },

  navigatePreview: (delta) =>
    set((state) => {
      const nextIdx = state.previewIndex + delta;
      if (nextIdx < 0 || nextIdx >= state.previewHistory.length) return {};
      return { previewIndex: nextIdx };
    }),

  setPreviewFullscreen: (fullscreen) =>
    set((state) => ({
      previewFullscreen: state.previewIndex >= 0 ? fullscreen : false
    })),

  togglePreviewFullscreen: () =>
    set((state) => ({
      previewFullscreen: state.previewIndex >= 0 ? !state.previewFullscreen : false
    })),

  closePreviewDoc: () => set({ previewHistory: [], previewIndex: -1, previewFullscreen: false }),

  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  setLayoutStats: (ms, cacheHit) =>
    set({ lastLayoutMs: ms, lastLayoutCacheHit: cacheHit }),
  triggerFitView: () => set((state) => ({ fitViewNonce: state.fitViewNonce + 1 }))
}));

function syncGraphHistory(mode: "push" | "replace") {
  if (typeof window === "undefined") return;
  const state = useWorkbenchStore.getState();
  const search = graphRouteSearch(
    {
      workspaceId: state.activeWorkspaceId,
      graphId: state.activeGraphId,
      nodeId: state.selectedNodeId,
      drillRoot: state.drillRoot,
      view: state.view
    },
    window.location.search
  );
  const url = `${window.location.pathname}${search}${window.location.hash}`;
  const historyState = { ...window.history.state, graphNavStack: state.graphNavStack };
  if (mode === "push") window.history.pushState(historyState, "", url);
  else window.history.replaceState(historyState, "", url);
}

useWorkbenchStore.subscribe((state, previous) => {
  if (graphNavigationPending || state.loading || !state.activeGraphId) return;
  if (
    state.selectedNodeId !== previous.selectedNodeId ||
    state.drillRoot !== previous.drillRoot ||
    state.view !== previous.view ||
    state.collapsedByView !== previous.collapsedByView
  ) {
    syncGraphHistory("replace");
  }
});
