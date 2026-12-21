import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Folder,
  FolderPlus,
  Pin,
  Search,
  Settings2
} from "lucide-react";
import { useWorkbenchStore } from "../store.js";

function shortenPath(fullPath: string): string {
  const normalized = fullPath.replace(/\\/g, "/");
  if (normalized.length <= 42) return normalized;
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length <= 2) return `…${normalized.slice(-38)}`;
  return `${parts[0]}/…/${parts.slice(-2).join("/")}`;
}

export function WorkspaceSelector() {
  const hubMode = useWorkbenchStore((s) => s.hubMode);
  const workspaces = useWorkbenchStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkbenchStore((s) => s.activeWorkspaceId);
  const view = useWorkbenchStore((s) => s.view);
  const selectWorkspace = useWorkbenchStore((s) => s.selectWorkspace);
  const setWorkspaceModalMode = useWorkbenchStore((s) => s.setWorkspaceModalMode);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const isReport = view === "report" || view === "spine";
  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) ?? null,
    [workspaces, activeWorkspaceId]
  );

  // Other workspaces pending review count (for cross-workspace awareness badge)
  const otherPendingSummary = useMemo(() => {
    let pendingPatches = 0;
    let externalCount = 0;
    const names: string[] = [];
    for (const w of workspaces) {
      if (w.id === activeWorkspaceId) continue;
      const hasAttention = w.pendingPatchCount > 0 || w.hasExternalChange;
      if (hasAttention) {
        pendingPatches += w.pendingPatchCount;
        if (w.hasExternalChange) externalCount += 1;
        const label = [
          w.pendingPatchCount > 0 ? `${w.pendingPatchCount} 待审` : "",
          w.hasExternalChange ? "外部变更" : ""
        ]
          .filter(Boolean)
          .join("/");
        names.push(`${w.name}(${label})`);
      }
    }
    return {
      totalAttentionCount: pendingPatches + externalCount,
      pendingPatches,
      externalCount,
      tooltip: names.length > 0 ? `其他工作区待处理：${names.join("、")}` : ""
    };
  }, [workspaces, activeWorkspaceId]);

  const filteredWorkspaces = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return workspaces;
    return workspaces.filter(
      (w) =>
        w.name.toLowerCase().includes(q) ||
        w.id.toLowerCase().includes(q) ||
        w.root.toLowerCase().includes(q)
    );
  }, [workspaces, query]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    if (workspaces.length >= 5) {
      setTimeout(() => searchInputRef.current?.focus(), 0);
    }
    const onPointerDown = (e: MouseEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, workspaces.length]);

  if (workspaces.length === 0 && hubMode === "isolated") {
    return null;
  }

  const showBadgeOnTrigger = !isReport && otherPendingSummary.totalAttentionCount > 0;
  const showDropdownChevron = workspaces.length > 1 || (!isReport && hubMode === "hub");

  return (
    <div className="tc-ws-anchor" ref={anchorRef}>
      <button
        type="button"
        className={`tc-ws-trigger ${open ? "tc-ws-trigger-open" : ""} ${
          isReport ? "tc-ws-trigger-report" : ""
        }`}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label="切换工作区"
        title={
          showBadgeOnTrigger
            ? `${activeWorkspace?.root ?? ""}\n${otherPendingSummary.tooltip}`
            : activeWorkspace?.root ?? "选择或添加工作区"
        }
        onClick={() => {
          if (showDropdownChevron) setOpen((v) => !v);
        }}
      >
        <Folder size={13} className="tc-ws-folder-icon" />
        <span className="tc-ws-trigger-name">
          {activeWorkspace ? activeWorkspace.name : "选择工作区"}
        </span>
        {showBadgeOnTrigger && (
          <span
            className="tc-ws-trigger-badge"
            title={otherPendingSummary.tooltip}
            aria-label={`其他工作区有 ${otherPendingSummary.totalAttentionCount} 项待审`}
          >
            <span className="tc-ws-badge-dot" />
            {otherPendingSummary.totalAttentionCount}
          </span>
        )}
        {showDropdownChevron && <ChevronDown size={13} className="tc-ws-chevron" />}
      </button>

      {open && (
        <div className="tc-ws-popover" role="listbox" aria-label="工作区列表">
          {workspaces.length >= 5 && (
            <div className="tc-ws-search-wrap">
              <Search size={13} className="tc-ws-search-icon" />
              <input
                ref={searchInputRef}
                type="text"
                className="tc-ws-search-input"
                placeholder="筛选工作区名称或路径…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          )}

          <div className="tc-ws-list">
            {filteredWorkspaces.length === 0 ? (
              <div className="tc-ws-empty">
                {workspaces.length === 0 ? "尚未注册任何工作区" : "未找到匹配的工作区"}
              </div>
            ) : (
              filteredWorkspaces.map((ws) => {
                const isActive = ws.id === activeWorkspaceId;
                return (
                  <button
                    key={ws.id}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    className={`tc-ws-item ${isActive ? "tc-ws-item-active" : ""} ${
                      !ws.exists ? "tc-ws-item-invalid" : ""
                    }`}
                    title={ws.root}
                    onClick={() => {
                      setOpen(false);
                      if (!isActive) {
                        void selectWorkspace(ws.id, { history: "push" });
                      }
                    }}
                  >
                    <div className="tc-ws-item-main">
                      <div className="tc-ws-item-top">
                        <span className="tc-ws-item-name">
                          {ws.pinned && <Pin size={11} className="tc-ws-pin-icon" />}
                          {ws.name}
                        </span>
                        <div className="tc-ws-item-badges">
                          {!ws.exists ? (
                            <span className="tc-ws-pill tc-ws-pill-danger">
                              <AlertTriangle size={10} />
                              路径失效
                            </span>
                          ) : (
                            <>
                              <span className="tc-ws-pill tc-ws-pill-muted">
                                {ws.graphCount} 图
                              </span>
                              {!isReport && (ws.errorGraphCount ?? 0) > 0 && (
                                <span className="tc-ws-pill tc-ws-pill-danger">
                                  {ws.errorGraphCount} 错误
                                </span>
                              )}
                              {!isReport && ws.pendingPatchCount > 0 && (
                                <span className="tc-ws-pill tc-ws-pill-amber">
                                  {ws.pendingPatchCount} 待审
                                </span>
                              )}
                              {!isReport && ws.hasExternalChange && (
                                <span className="tc-ws-pill tc-ws-pill-amber">外部变更</span>
                              )}
                            </>
                          )}
                          {isActive && <Check size={13} className="tc-ws-check-icon" />}
                        </div>
                      </div>
                      <div className="tc-ws-item-path">{shortenPath(ws.root)}</div>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {!isReport && hubMode === "hub" && (
            <div className="tc-ws-footer">
              <button
                type="button"
                className="tc-ws-footer-btn"
                onClick={() => {
                  setOpen(false);
                  setWorkspaceModalMode("add");
                }}
              >
                <FolderPlus size={13} />
                <span>添加工作区</span>
              </button>
              <button
                type="button"
                className="tc-ws-footer-btn"
                onClick={() => {
                  setOpen(false);
                  setWorkspaceModalMode("manage");
                }}
              >
                <Settings2 size={13} />
                <span>管理工作区</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
