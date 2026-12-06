import { useEffect, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  Check,
  FolderPlus,
  Pin,
  PinOff,
  Settings2,
  Star,
  Trash2,
  X
} from "lucide-react";
import { ApiRequestError } from "../api.js";
import { useWorkbenchStore } from "../store.js";

export function WorkspaceManagerModal() {
  const mode = useWorkbenchStore((s) => s.workspaceModalMode);
  const setMode = useWorkbenchStore((s) => s.setWorkspaceModalMode);
  const workspaces = useWorkbenchStore((s) => s.workspaces);
  const defaultWorkspaceId = useWorkbenchStore((s) => s.defaultWorkspaceId);
  const activeWorkspaceId = useWorkbenchStore((s) => s.activeWorkspaceId);
  const addWorkspace = useWorkbenchStore((s) => s.addWorkspace);
  const updateWorkspace = useWorkbenchStore((s) => s.updateWorkspace);
  const removeWorkspace = useWorkbenchStore((s) => s.removeWorkspace);
  const selectWorkspace = useWorkbenchStore((s) => s.selectWorkspace);

  const [dirPath, setDirPath] = useState("");
  const [alias, setAlias] = useState("");
  const [initIfMissing, setInitIfMissing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formHint, setFormHint] = useState<string | null>(null);
  const [needsInitHighlight, setNeedsInitHighlight] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!mode) {
      setDirPath("");
      setAlias("");
      setInitIfMissing(false);
      setFormError(null);
      setFormHint(null);
      setNeedsInitHighlight(false);
      setEditingId(null);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMode(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode, setMode]);

  if (!mode) return null;

  const handleAddSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!dirPath.trim() || submitting) return;
    setSubmitting(true);
    setFormError(null);
    setFormHint(null);
    setNeedsInitHighlight(false);
    try {
      await addWorkspace({
        path: dirPath.trim(),
        ...(alias.trim() ? { name: alias.trim() } : {}),
        initIfMissing
      });
      setMode(null);
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setFormError(err.message);
        setFormHint(err.hint ?? null);
        if (err.code === "WORKSPACE_NOT_INITIALIZED") {
          setNeedsInitHighlight(true);
        }
      } else {
        setFormError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveName = async (wsId: string) => {
    const trimmed = editingName.trim();
    if (!trimmed) return;
    setBusyId(wsId);
    try {
      await updateWorkspace(wsId, { name: trimmed });
      setEditingId(null);
    } finally {
      setBusyId(null);
    }
  };

  const handleTogglePin = async (wsId: string, pinned: boolean) => {
    setBusyId(wsId);
    try {
      await updateWorkspace(wsId, { pinned: !pinned });
    } finally {
      setBusyId(null);
    }
  };

  const handleSetDefault = async (wsId: string) => {
    setBusyId(wsId);
    try {
      await updateWorkspace(wsId, { setDefault: true });
    } finally {
      setBusyId(null);
    }
  };

  const handleRemove = async (wsId: string) => {
    setBusyId(wsId);
    try {
      await removeWorkspace(wsId);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="tc-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={mode === "add" ? "添加工作区" : "管理工作区"}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setMode(null);
      }}
    >
      <div className="tc-ws-modal">
        <div className="tc-ws-modal-header">
          <div className="tc-ws-modal-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "add"}
              className={`tc-ws-modal-tab ${mode === "add" ? "tc-ws-modal-tab-active" : ""}`}
              onClick={() => setMode("add")}
            >
              <FolderPlus size={14} />
              <span>添加工作区</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "manage"}
              className={`tc-ws-modal-tab ${mode === "manage" ? "tc-ws-modal-tab-active" : ""}`}
              onClick={() => setMode("manage")}
            >
              <Settings2 size={14} />
              <span>管理工作区 ({workspaces.length})</span>
            </button>
          </div>
          <button
            type="button"
            className="tc-icon-btn"
            aria-label="关闭弹窗"
            onClick={() => setMode(null)}
          >
            <X size={15} />
          </button>
        </div>

        <div className="tc-ws-modal-body">
          {mode === "add" ? (
            <form className="tc-ws-add-form" onSubmit={(e) => void handleAddSubmit(e)}>
              <label className="tc-ws-field">
                <span className="tc-ws-field-label">本地项目目录绝对路径</span>
                <input
                  type="text"
                  className="tc-input"
                  autoFocus
                  placeholder="例如：C:\aProject\my-repo 或 /Users/me/projects/my-repo"
                  value={dirPath}
                  onChange={(e) => {
                    setDirPath(e.target.value);
                    setFormError(null);
                    setNeedsInitHighlight(false);
                  }}
                />
              </label>

              <label className="tc-ws-field">
                <span className="tc-ws-field-label">显示别名（可选，默认取目录名）</span>
                <input
                  type="text"
                  className="tc-input"
                  placeholder="例如：公告采集管线"
                  value={alias}
                  onChange={(e) => setAlias(e.target.value)}
                />
              </label>

              <label
                className={`tc-ws-checkbox-row ${
                  needsInitHighlight ? "tc-ws-checkbox-highlight" : ""
                }`}
              >
                <input
                  type="checkbox"
                  checked={initIfMissing}
                  onChange={(e) => setInitIfMissing(e.target.checked)}
                />
                <span>若目录尚未包含 .thoughtchain/，同时初始化工作区</span>
              </label>

              {formError && (
                <div className="tc-ws-form-err" role="alert">
                  <div>{formError}</div>
                  {formHint && <div className="tc-ws-form-hint">{formHint}</div>}
                </div>
              )}

              <div className="tc-ws-modal-actions">
                <button
                  type="button"
                  className="tc-btn tc-btn-ghost"
                  onClick={() => setMode(null)}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="tc-btn tc-btn-primary"
                  disabled={submitting || !dirPath.trim()}
                >
                  {submitting ? "添加中…" : "添加到工作台"}
                </button>
              </div>
            </form>
          ) : (
            <div className="tc-ws-manage-body">
              <div className="tc-ws-manage-note">
                移出工作区仅从全局注册表（<code>~/.tchain/workspaces.json</code>）删除索引，
                <strong>绝不删除</strong>项目目录中的 <code>.thoughtchain/</code> 文件。
              </div>

              {workspaces.length === 0 ? (
                <div className="tc-ws-empty">暂无已注册工作区，点击上方「添加工作区」开始。</div>
              ) : (
                <div className="tc-ws-manage-list">
                  {workspaces.map((ws) => {
                    const isDefault = ws.id === defaultWorkspaceId;
                    const isActive = ws.id === activeWorkspaceId;
                    const isEditing = editingId === ws.id;
                    const isBusy = busyId === ws.id;

                    return (
                      <div
                        key={ws.id}
                        className={`tc-ws-manage-card ${!ws.exists ? "tc-ws-manage-card-invalid" : ""}`}
                      >
                        <div className="tc-ws-manage-info">
                          <div className="tc-ws-manage-title-row">
                            {isEditing ? (
                              <div className="tc-ws-rename-row">
                                <input
                                  type="text"
                                  className="tc-input tc-input-sm"
                                  autoFocus
                                  value={editingName}
                                  onChange={(e) => setEditingName(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") void handleSaveName(ws.id);
                                    if (e.key === "Escape") setEditingId(null);
                                  }}
                                />
                                <button
                                  type="button"
                                  className="tc-btn tc-btn-primary tc-btn-sm"
                                  disabled={isBusy || !editingName.trim()}
                                  onClick={() => void handleSaveName(ws.id)}
                                >
                                  <Check size={12} />
                                  保存
                                </button>
                                <button
                                  type="button"
                                  className="tc-btn tc-btn-ghost tc-btn-sm"
                                  onClick={() => setEditingId(null)}
                                >
                                  取消
                                </button>
                              </div>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  className="tc-ws-manage-name-btn"
                                  title="点击修改别名"
                                  onClick={() => {
                                    setEditingId(ws.id);
                                    setEditingName(ws.name);
                                  }}
                                >
                                  {ws.name}
                                </button>
                                <span className="tc-id-badge">{ws.id}</span>
                                {isDefault && (
                                  <span className="tc-ws-pill tc-ws-pill-brand">默认</span>
                                )}
                                {isActive && (
                                  <span className="tc-ws-pill tc-ws-pill-muted">当前</span>
                                )}
                                {!ws.exists && (
                                  <span className="tc-ws-pill tc-ws-pill-danger">
                                    <AlertTriangle size={10} />
                                    路径失效
                                  </span>
                                )}
                              </>
                            )}
                          </div>
                          <div className="tc-ws-manage-path" title={ws.root}>
                            {ws.root}
                          </div>
                          <div className="tc-ws-manage-meta">
                            <span>{ws.graphCount} 张图谱</span>
                            {ws.pendingPatchCount > 0 && (
                              <span className="tc-ws-meta-amber">
                                {ws.pendingPatchCount} 份待审提案
                              </span>
                            )}
                            {ws.watched && <span>实时监听中</span>}
                          </div>
                        </div>

                        <div className="tc-ws-manage-actions">
                          {!isActive && ws.exists && (
                            <button
                              type="button"
                              className="tc-tool-btn tc-tool-sm"
                              disabled={isBusy}
                              onClick={() => {
                                setMode(null);
                                void selectWorkspace(ws.id, { history: "push" });
                              }}
                            >
                              打开
                            </button>
                          )}
                          <button
                            type="button"
                            className={`tc-tool-btn tc-tool-sm ${ws.pinned ? "tc-tool-active" : ""}`}
                            disabled={isBusy}
                            title={ws.pinned ? "取消置顶" : "置顶并优先保持实时监听"}
                            onClick={() => void handleTogglePin(ws.id, ws.pinned)}
                          >
                            {ws.pinned ? <PinOff size={12} /> : <Pin size={12} />}
                          </button>
                          {!isDefault && ws.exists && (
                            <button
                              type="button"
                              className="tc-tool-btn tc-tool-sm"
                              disabled={isBusy}
                              title="设为默认工作区"
                              onClick={() => void handleSetDefault(ws.id)}
                            >
                              <Star size={12} />
                            </button>
                          )}
                          <button
                            type="button"
                            className="tc-tool-btn tc-tool-sm tc-ws-remove-btn"
                            disabled={isBusy}
                            title="仅从列表移出，不删除磁盘文件"
                            onClick={() => void handleRemove(ws.id)}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
