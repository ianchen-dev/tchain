import { useEffect } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { deriveGraph, type Diagnostic, type Status } from "@tchain/core";
import { CommandPalette } from "./components/CommandPalette.js";
import { HistoryDrawer } from "./components/HistoryDrawer.js";
import { InspectorDrawer } from "./components/InspectorDrawer.js";
import { PatchReviewDrawer } from "./components/PatchReviewDrawer.js";
import { TopBar } from "./components/TopBar.js";
import { WorkbenchCanvas } from "./components/WorkbenchCanvas.js";
import { WorkspaceManagerModal } from "./components/WorkspaceManagerModal.js";
import { STATUS_META } from "./components/statusMeta.js";
import { useWorkbenchStore } from "./store.js";
import type { WorkspaceSummaryItem } from "./api.js";

const DIGIT_STATUS_MAP: Record<string, Status> = {
  "1": "todo",
  "2": "active",
  "3": "blocked",
  "4": "done",
  "5": "parked",
  "6": "discarded"
};

export function App() {
  const bootstrap = useWorkbenchStore((s) => s.bootstrap);
  const refreshActiveGraph = useWorkbenchStore((s) => s.refreshActiveGraph);
  const handlePlanUpdated = useWorkbenchStore((s) => s.handlePlanUpdated);
  const handleSessionsUpdated = useWorkbenchStore((s) => s.handleSessionsUpdated);
  const handleWorkspacesUpdated = useWorkbenchStore((s) => s.handleWorkspacesUpdated);
  const handleWorkspaceSummary = useWorkbenchStore((s) => s.handleWorkspaceSummary);
  const setSseStatus = useWorkbenchStore((s) => s.setSseStatus);
  const setLastError = useWorkbenchStore((s) => s.setLastError);
  const setWorkspaceModalMode = useWorkbenchStore((s) => s.setWorkspaceModalMode);
  const clearToast = useWorkbenchStore((s) => s.clearToast);
  const hubMode = useWorkbenchStore((s) => s.hubMode);
  const workspaces = useWorkbenchStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkbenchStore((s) => s.activeWorkspaceId);
  const loading = useWorkbenchStore((s) => s.loading);
  const loadError = useWorkbenchStore((s) => s.loadError);
  const graph = useWorkbenchStore((s) => s.graph);
  const view = useWorkbenchStore((s) => s.view);
  const toast = useWorkbenchStore((s) => s.toast);
  const patchUnlockNotice = useWorkbenchStore((s) => s.patchUnlockNotice);
  const pendingPatches = useWorkbenchStore((s) => s.pendingPatches);
  const graphs = useWorkbenchStore((s) => s.graphs);
  const activeGraphId = useWorkbenchStore((s) => s.activeGraphId);

  useEffect(() => {
    const activeWs = workspaces.find((w) => w.id === activeWorkspaceId);
    const title = activeWs
      ? `${graph?.title ?? activeWs.name} · ${activeWs.name} - tchain`
      : `${graph?.title ?? "思维链决策工作台"} - tchain`;
    const otherGraphPending = graphs
      .filter((item) => item.id !== activeGraphId)
      .reduce((sum, item) => sum + (item.pendingPatchCount ?? 0), 0);
    const otherWsPending = workspaces
      .filter((w) => w.id !== activeWorkspaceId)
      .reduce((sum, w) => sum + w.pendingPatchCount, 0);
    document.title =
      view === "report" || view === "spine"
        ? title
        : pendingPatches.length > 0
          ? `(${pendingPatches.length}待审) ${title}`
          : otherGraphPending > 0
            ? `(其他图 ${otherGraphPending}待审) ${title}`
            : otherWsPending > 0
              ? `(其他项目 ${otherWsPending}待审) ${title}`
              : title;
  }, [graph?.title, view, pendingPatches.length, graphs, activeGraphId, workspaces, activeWorkspaceId]);

  // Initial workspace load
  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      void useWorkbenchStore.getState().restoreRouteFromHistory(event.state?.graphNavStack);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // Unified Hub SSE subscription (multi-workspace.md §5.2)
  useEffect(() => {
    const sseUrl = activeWorkspaceId
      ? `/api/events?workspace=${encodeURIComponent(activeWorkspaceId)}`
      : "/api/events";
    const es = new EventSource(sseUrl);
    setSseStatus("connecting");

    const matchesActiveWorkspace = (ev: MessageEvent): boolean => {
      try {
        const data = JSON.parse(String(ev.data)) as { workspaceId?: string };
        const curWsId = useWorkbenchStore.getState().activeWorkspaceId;
        if (data.workspaceId && curWsId && data.workspaceId !== curWsId) {
          return false;
        }
        return true;
      } catch {
        return true;
      }
    };

    es.addEventListener("hello", () => {
      setSseStatus("connected");
      handleSessionsUpdated();
    });

    es.addEventListener("sessions:updated", () => {
      handleSessionsUpdated();
    });

    es.addEventListener("workspaces:updated", (ev: MessageEvent) => {
      try {
        const data = JSON.parse(String(ev.data)) as {
          defaultWorkspaceId: string | null;
          workspaces: WorkspaceSummaryItem[];
        };
        handleWorkspacesUpdated(data);
      } catch {
        // ignore malformed event
      }
    });

    es.addEventListener("workspace:summary", (ev: MessageEvent) => {
      try {
        const data = JSON.parse(String(ev.data)) as {
          workspaceId: string;
          summary: WorkspaceSummaryItem;
        };
        handleWorkspaceSummary(data);
      } catch {
        // ignore malformed event
      }
    });

    es.addEventListener("graph:updated", (ev: MessageEvent) => {
      if (matchesActiveWorkspace(ev)) void refreshActiveGraph();
    });

    es.addEventListener("graph:removed", (ev: MessageEvent) => {
      if (matchesActiveWorkspace(ev)) void refreshActiveGraph();
    });

    es.addEventListener("patches:updated", (ev: MessageEvent) => {
      if (matchesActiveWorkspace(ev)) void refreshActiveGraph();
    });

    es.addEventListener("external:changed", (ev: MessageEvent) => {
      if (matchesActiveWorkspace(ev)) void refreshActiveGraph();
    });

    es.addEventListener("external:resolved", (ev: MessageEvent) => {
      if (matchesActiveWorkspace(ev)) void refreshActiveGraph();
    });

    es.addEventListener("plan:updated", (ev: MessageEvent) => {
      try {
        const data = JSON.parse(String(ev.data)) as {
          workspaceId?: string;
          graphId: string;
          exists: boolean;
          path: string;
          updatedAt?: string;
        };
        handlePlanUpdated(data);
      } catch {
        // ignore malformed event
      }
    });

    es.addEventListener("graph:error", (ev: MessageEvent) => {
      if (!matchesActiveWorkspace(ev)) return;
      void refreshActiveGraph();
      try {
        const data = JSON.parse(String(ev.data)) as {
          workspaceId?: string;
          graphId: string;
          message: string;
          errors: Diagnostic[];
          at: string;
        };
        const activeId = useWorkbenchStore.getState().activeGraphId;
        if (!activeId || data.graphId === activeId) {
          setLastError({
            message: data.message,
            errors: data.errors,
            at: data.at
          });
        }
      } catch {
        // ignore malformed event
      }
    });

    es.onopen = () => {
      setSseStatus("connected");
    };

    es.onerror = () => {
      setSseStatus("reconnecting");
    };

    return () => {
      es.close();
    };
  }, [
    activeWorkspaceId,
    refreshActiveGraph,
    handlePlanUpdated,
    handleSessionsUpdated,
    handleWorkspacesUpdated,
    handleWorkspaceSummary,
    setSseStatus,
    setLastError
  ]);

  // Global desktop keyboard shortcuts (PRD §6.6: Ctrl+K, Esc, F, Ctrl+Z/Shift+Z, 1-6, Delete)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        const st = useWorkbenchStore.getState();
        st.setCommandPaletteOpen(!st.commandPaletteOpen);
        return;
      }

      if (e.key === "Escape") {
        const st = useWorkbenchStore.getState();
        if (st.commandPaletteOpen) {
          st.setCommandPaletteOpen(false);
        } else if (st.workspaceModalMode) {
          st.setWorkspaceModalMode(null);
        } else if (st.previewIndex >= 0 && st.previewFullscreen) {
          st.setPreviewFullscreen(false);
        } else if (st.previewIndex >= 0) {
          st.closePreviewDoc();
        } else if (st.reviewDetailOpIndex !== null && st.reviewDetailFullscreen) {
          st.setReviewDetailFullscreen(false);
        } else if (st.reviewDetailOpIndex !== null) {
          st.closeReviewOpDetail();
        } else if (st.reviewTarget) {
          st.closeReview();
        } else if (st.historyOpen) {
          st.closeHistory();
        } else if (st.selectedEdge) {
          st.selectEdge(null);
        } else if (st.drillRoot) {
          st.popDrill();
        } else if (st.selectedNodeId) {
          st.selectNode(null);
        }
        return;
      }

      if (inInput) return;

      const st = useWorkbenchStore.getState();
      if (
        (st.previewIndex >= 0 && st.previewFullscreen) ||
        (st.reviewDetailOpIndex !== null && st.reviewDetailFullscreen)
      ) {
        return;
      }
      if (e.altKey && e.key === "ArrowLeft" && st.graphNavStack.length > 0) {
        e.preventDefault();
        void st.returnToGraph();
        return;
      }
      const canEdit = st.view !== "report" && st.view !== "spine" && st.reviewTarget === null;

      // Undo / Redo (Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y)
      if (canEdit && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) void st.redo();
        else void st.undo();
        return;
      }
      if (canEdit && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        void st.redo();
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key.toLowerCase() === "f") {
        e.preventDefault();
        st.triggerFitView();
        return;
      }

      // 1-6 quick status switch on selected node (PRD §6.6)
      if (canEdit && st.selectedNodeId && e.key in DIGIT_STATUS_MAP) {
        e.preventDefault();
        const nextStatus = DIGIT_STATUS_MAP[e.key]!;
        const nodeId = st.selectedNodeId;
        void st
          .submitOps([{ op: "update_node", id: nodeId, set: { status: nextStatus } }], {
            label: `${nodeId} 状态 → ${STATUS_META[nextStatus].shortLabel}`
          })
          .then((ok) => {
            if (
              ok &&
              (nextStatus === "blocked" ||
                nextStatus === "parked" ||
                nextStatus === "discarded")
            ) {
              useWorkbenchStore.getState().requestFocusStatusNote();
            }
          });
        return;
      }

      // Delete selected edge or node (NEVER Backspace, per PRD §6.6)
      if (canEdit && e.key === "Delete") {
        if (st.selectedEdge) {
          e.preventDefault();
          const { source, target: tgt } = st.selectedEdge;
          void st.submitOps([{ op: "remove_edge", source, target: tgt }], {
            label: `已删除连线 ${source} → ${tgt}`
          });
          return;
        }
        if (st.selectedNodeId && st.graph) {
          e.preventDefault();
          const derived = deriveGraph(st.graph);
          if (derived.isContainer.has(st.selectedNodeId)) {
            st.setConfirmDeleteNodeId(st.selectedNodeId);
          } else {
            const nid = st.selectedNodeId;
            void st.submitOps([{ op: "remove_node", id: nid, cascade: false }], {
              label: `已删除节点 ${nid}`
            });
          }
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div
      className={`tc-app ${view === "report" ? "tc-mode-report" : ""} ${
        view === "spine" ? "tc-mode-spine" : ""
      }`.trim()}
    >
      <TopBar />

      <main className="tc-main">
        {loading && !graph ? (
          <div className="tc-empty-state">正在加载本地思维链图谱…</div>
        ) : workspaces.length === 0 && hubMode === "hub" ? (
          <div className="tc-empty-state">
            <h2>欢迎使用 tchain 多工作区决策工作台</h2>
            <p>
              当前尚未添加任何项目工作区。点击下方按钮登记本地目录，或在终端执行{" "}
              <code>tchain serve &lt;项目目录&gt;</code>。
            </p>
            <button
              type="button"
              className="tc-btn tc-btn-primary"
              onClick={() => setWorkspaceModalMode("add")}
            >
              + 添加工作区
            </button>
          </div>
        ) : loadError && !graph ? (
          <div className="tc-empty-state tc-empty-err">
            <h2>无法加载工作区</h2>
            <p>{loadError}</p>
          </div>
        ) : !graph ? (
          <div className="tc-empty-state">
            <h2>当前工作区暂无图谱</h2>
            <p>
              请在 <code>.thoughtchain/graphs/</code> 目录下创建 <code>*.tgraph.json</code>{" "}
              文件，工作台将自动热刷新。
            </p>
          </div>
        ) : (
          <ReactFlowProvider>
            <WorkbenchCanvas />
          </ReactFlowProvider>
        )}

        <PatchReviewDrawer />
        <HistoryDrawer />
        <InspectorDrawer />
      </main>

      {toast && (
        <div
          className={`tc-toast tc-toast-${toast.kind}${
            patchUnlockNotice &&
            view !== "report" &&
            view !== "spine" &&
            patchUnlockNotice.graphId === activeGraphId
              ? " tc-toast-top"
              : ""
          }`}
          role="status"
          onClick={clearToast}
        >
          <div className="tc-toast-msg">{toast.message}</div>
          {toast.hint && <div className="tc-toast-hint">{toast.hint}</div>}
        </div>
      )}

      <CommandPalette />
      <WorkspaceManagerModal />
    </div>
  );
}
