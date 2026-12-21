import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  deriveGraph,
  isNonTerminalStatus,
  normalizeMultilineText,
  type MutableNodeField,
  type NodePatchSet,
  type NodeType,
  type Status
} from "@tchain/core";
import {
  ArrowDownRight,
  ArrowUpLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Code2,
  Copy,
  ExternalLink,
  FileText,
  FolderOpen,
  Info,
  Maximize2,
  Paperclip,
  Save,
  Trash2,
  X
} from "lucide-react";
import { buildWorkspaceFileUrl, fetchNodeContext, revealWorkspaceFile } from "../api.js";
import { NodeDecisionsSection } from "./NodeDecisionsSection.js";
import { useWorkbenchStore } from "../store.js";
import { copyTextToClipboard } from "../utils/clipboard.js";
import {
  compileNodeCopyPayload,
  formatNodeContextCopyToast,
  getNodeContextCopyOption,
  loadNodeContextCopyMode,
  NODE_CONTEXT_COPY_OPTIONS,
  saveNodeContextCopyMode,
  type NodeContextCopyMode
} from "../utils/contextCopy.js";
import { useAttachmentPathCopy, useCopyFeedback } from "../utils/useAttachmentPathCopy.js";
import { formatFullLocalTime, formatRelativeTime } from "../utils/time.js";
import { MarkdownPreview } from "./MarkdownPreview.js";
import { MetricsEditor, type MetricFocusRequest } from "./MetricsEditor.js";
import { NODE_TYPE_META, STATUS_META } from "./statusMeta.js";
import { StatusIcon } from "./StatusIcon.js";
import { LinkedGraphInspector } from "./LinkedGraphInspector.js";
import { NodeDispatchButton } from "./NodeDispatchButton.js";
import { NodeSessionsSection } from "./NodeSessionsSection.js";
import { buildRelationGroupSummary, type RelationGroupSummary } from "../utils/relations.js";
import {
  buildMetricsPatch,
  createEmptyMetricDraft,
  formatMetricsList,
  hasMetricsChanged,
  metricsToDrafts,
  moveMetricDraft,
  type MetricDraft,
  type MetricRowError
} from "../utils/metrics.js";

const STATUS_ORDER: Array<{ id: Status; key: string }> = [
  { id: "todo", key: "1" },
  { id: "active", key: "2" },
  { id: "blocked", key: "3" },
  { id: "done", key: "4" },
  { id: "parked", key: "5" },
  { id: "discarded", key: "6" }
];

const TYPE_OPTIONS: NodeType[] = ["goal", "decision", "option", "task", "milestone"];

const RELATION_SUMMARY_ORDER: Array<{
  key: Status;
  label: (count: number, total: number) => string;
}> = [
  { key: "blocked", label: (c) => `${c} 阻塞` },
  { key: "active", label: (c) => `${c} 进行中` },
  { key: "done", label: (c, total) => (c === total ? "全部完成" : `${c} 完成`) },
  { key: "todo", label: (c) => `${c} 待办` },
  { key: "parked", label: (c) => `${c} 搁置` },
  { key: "discarded", label: (c) => `${c} 否决` }
];

function RelationGroup({
  title,
  icon,
  summary,
  canEdit,
  onJumpToNode,
  onRemoveEdge
}: {
  title: string;
  icon: ReactNode;
  summary: RelationGroupSummary;
  canEdit: boolean;
  onJumpToNode: (id: string) => void;
  onRemoveEdge: (source: string, target: string) => void;
}) {
  const total = summary.items.length;
  if (total === 0) return null;

  return (
    <div className="tc-rel-group">
      <div className="tc-rel-sub">
        <span className="tc-rel-sub-label">
          {icon} {title} ({total})
        </span>
        {total > 1 && (
          <div className="tc-rel-summary">
            {RELATION_SUMMARY_ORDER.map(({ key, label }) => {
              const count = summary.counts[key];
              if (count <= 0) return null;
              return (
                <span key={key} className={`tc-mini-dot ${key}`}>
                  {label(count, total)}
                </span>
              );
            })}
          </div>
        )}
      </div>
      <div className="tc-rel-chips">
        {summary.items.map((item) => {
          const peerStatusMeta = item.effectiveStatus ? STATUS_META[item.effectiveStatus] : null;
          const showNote = Boolean(
            item.statusNote &&
              (item.effectiveStatus === "blocked" ||
                item.effectiveStatus === "parked" ||
                item.effectiveStatus === "discarded")
          );
          const tooltip = [
            `点击跳转到 ${item.peerId} · ${peerStatusMeta ? peerStatusMeta.label : "未知节点"}${
              item.inheritedFromId ? `（继承自 ${item.inheritedFromId}）` : ""
            }`,
            item.statusNote ? `备注：${item.statusNote}` : null
          ]
            .filter(Boolean)
            .join("\n");

          return (
            <div key={`${item.edge.source}->${item.edge.target}`} className="tc-rel-chip-wrap">
              <button
                type="button"
                className={`tc-rel-chip ${item.effectiveStatus ? `tc-rel-status-${item.effectiveStatus}` : ""}`.trim()}
                style={
                  peerStatusMeta
                    ? ({ ["--rel-accent" as string]: peerStatusMeta.accent })
                    : undefined
                }
                title={tooltip}
                onClick={() => onJumpToNode(item.peerId)}
              >
                <div className="tc-rel-chip-head">
                  <span className="tc-id-badge">{item.peerId}</span>
                  {peerStatusMeta && item.effectiveStatus ? (
                    <span
                      className="tc-status-pill tc-rel-status-pill"
                      style={{
                        background: peerStatusMeta.bg,
                        color: peerStatusMeta.text,
                        borderColor: peerStatusMeta.border
                      }}
                    >
                      <StatusIcon status={item.effectiveStatus} />
                      <span>{peerStatusMeta.shortLabel}</span>
                    </span>
                  ) : (
                    <span className="tc-status-pill tc-rel-status-unknown">未知节点</span>
                  )}
                  {item.edge.kind && item.edge.kind !== "flow" && (
                    <span className="tc-rel-kind">{item.edge.kind}</span>
                  )}
                </div>
                <div className="tc-rel-chip-title">{item.peerNode?.title ?? item.peerId}</div>
                {showNote && <div className="tc-rel-chip-note">{item.statusNote}</div>}
              </button>
              {canEdit && (
                <button
                  type="button"
                  className="tc-rel-del"
                  title={`删除连线 ${item.edge.source} → ${item.edge.target}`}
                  onClick={() => onRemoveEdge(item.edge.source, item.edge.target)}
                >
                  <X size={11} />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function buildVscodeUrl(workspaceRoot: string, posixPath: string): string {
  const root = workspaceRoot.replace(/\\/g, "/").replace(/\/+$/, "");
  const full = `${root}/${posixPath.replace(/^\/+/, "")}`;
  return `${full.startsWith("/") ? "vscode://file" : "vscode://file/"}${encodeURI(full)}`;
}

export function InspectorDrawer() {
  const graph = useWorkbenchStore((s) => s.graph);
  const graphHash = useWorkbenchStore((s) => s.graphHash);
  const pending = useWorkbenchStore((s) => s.pendingPatches);
  const hasRecords = graph?.records?.length || pending.some(item => item.patch.recordPlan);
  const activeWorkspaceId = useWorkbenchStore((s) => s.activeWorkspaceId);
  const workspaceRoot = useWorkbenchStore((s) => s.workspaceRoot);
  const selectedNodeId = useWorkbenchStore((s) => s.selectedNodeId);
  const view = useWorkbenchStore((s) => s.view);
  const collapsed = useWorkbenchStore((s) => s.collapsedByView[s.view]);
  const previewIndex = useWorkbenchStore((s) => s.previewIndex);
  const previewFullscreen = useWorkbenchStore((s) => s.previewFullscreen);
  const reviewTarget = useWorkbenchStore((s) => s.reviewTarget);
  const historyOpen = useWorkbenchStore((s) => s.historyOpen);
  const mutating = useWorkbenchStore((s) => s.mutating);
  const focusStatusNoteNonce = useWorkbenchStore((s) => s.focusStatusNoteNonce);
  const confirmDeleteNodeId = useWorkbenchStore((s) => s.confirmDeleteNodeId);

  const selectNode = useWorkbenchStore((s) => s.selectNode);
  const jumpToNode = useWorkbenchStore((s) => s.jumpToNode);
  const drillInto = useWorkbenchStore((s) => s.drillInto);
  const toggleCollapse = useWorkbenchStore((s) => s.toggleCollapse);
  const openPreviewDoc = useWorkbenchStore((s) => s.openPreviewDoc);
  const submitOps = useWorkbenchStore((s) => s.submitOps);
  const showToast = useWorkbenchStore((s) => s.showToast);
  const setConfirmDeleteNodeId = useWorkbenchStore((s) => s.setConfirmDeleteNodeId);

  const derived = useMemo(() => (graph ? deriveGraph(graph) : null), [graph]);
  const node = selectedNodeId && derived ? derived.nodeMap.get(selectedNodeId) : null;
  const hasPreview = previewIndex >= 0;
  const isReport = view === "report";
  const isSpine = view === "spine";
  const canEdit = !isReport && !isSpine && reviewTarget === null;

  // Local editable form state synced with current node
  const [draftTitle, setDraftTitle] = useState("");
  const [draftType, setDraftType] = useState<NodeType>("task");
  const [draftStatusNote, setDraftStatusNote] = useState("");
  const [draftDescription, setDraftDescription] = useState("");
  const [draftConclusion, setDraftConclusion] = useState("");
  const [draftMetrics, setDraftMetrics] = useState<MetricDraft[]>([]);
  const [metricErrors, setMetricErrors] = useState<Record<string, MetricRowError>>({});
  const [metricFocusRequest, setMetricFocusRequest] = useState<MetricFocusRequest | null>(null);
  const [copyMode, setCopyMode] = useState<NodeContextCopyMode>(() => loadNodeContextCopyMode());
  const [copyMenuOpen, setCopyMenuOpen] = useState(false);
  const [copiedContext, setCopiedContext] = useState(false);
  const [revealingPath, setRevealingPath] = useState<string | null>(null);
  const { copiedKey: copiedAttachKey, copyPath: handleCopyAttachmentPath } =
    useAttachmentPathCopy(showToast, `${node?.id ?? ""}:${graphHash ?? ""}`);
  const { copiedKey: copiedMetricKey, copyText: copyMetricText } =
    useCopyFeedback(showToast, `${node?.id ?? ""}:${graphHash ?? ""}`);

  const statusNoteRef = useRef<HTMLTextAreaElement | null>(null);
  const copyMenuRef = useRef<HTMLDivElement | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const metricKeySeqRef = useRef(0);
  const metricFocusNonceRef = useRef(0);

  const nextMetricKey = () => {
    metricKeySeqRef.current += 1;
    return `metric-${metricKeySeqRef.current}`;
  };

  const requestMetricFocus = (key: string, field: "label" | "value") => {
    metricFocusNonceRef.current += 1;
    setMetricFocusRequest({ nonce: metricFocusNonceRef.current, key, field });
  };

  useEffect(() => {
    if (!node) return;
    setDraftTitle(node.title);
    setDraftType(node.type);
    setDraftStatusNote(node.statusNote ?? "");
    setDraftDescription(node.description ?? "");
    setDraftConclusion(node.conclusion ?? "");
    setDraftMetrics(metricsToDrafts(node.metrics, nextMetricKey));
    setMetricErrors({});
    setMetricFocusRequest(null);
    setCopiedContext(false);
    setCopyMenuOpen(false);
  }, [node?.id, graphHash]);

  useEffect(() => {
    if (!copyMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (copyMenuRef.current && !copyMenuRef.current.contains(e.target as Node)) {
        setCopyMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setCopyMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [copyMenuOpen]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (focusStatusNoteNonce > 0 && canEdit) {
      setTimeout(() => {
        statusNoteRef.current?.focus();
      }, 30);
    }
  }, [focusStatusNoteNonce, canEdit]);

  const isContainer = node && derived ? derived.isContainer.has(node.id) : false;
  const subtreeUpdatedAt =
    node && isContainer && derived ? derived.subtreeUpdatedAt.get(node.id) : undefined;

  const timestampItems = useMemo(() => {
    if (!node) return [];
    const items: Array<{ key: string; label: string; value: string }> = [];
    if (node.createdAt) {
      items.push({ key: "createdAt", label: "创建", value: node.createdAt });
    }
    if (node.updatedAt) {
      items.push({ key: "updatedAt", label: "更新", value: node.updatedAt });
    }
    if (node.statusChangedAt) {
      items.push({ key: "statusChangedAt", label: "状态变更", value: node.statusChangedAt });
    }
    if (isContainer && subtreeUpdatedAt && subtreeUpdatedAt !== node.updatedAt) {
      items.push({ key: "subtreeUpdatedAt", label: "子树更新", value: subtreeUpdatedAt });
    }
    return items;
  }, [node, isContainer, subtreeUpdatedAt]);

  // Yield right dock to PatchReviewDrawer or HistoryDrawer when active
  if (reviewTarget !== null || historyOpen) {
    return hasPreview ? (
      <aside
        className={`tc-right-dock ${previewFullscreen ? "tc-right-dock-fullscreen" : ""}`.trim()}
      >
        <MarkdownPreview />
      </aside>
    ) : null;
  }

  if (!node && !hasPreview) return null;

  const effStatus = node && derived ? (derived.effectiveStatus.get(node.id) ?? "todo") : "todo";
  const resolvedStatus =
    node && derived ? (derived.resolvedStatus.get(node.id) ?? "todo") : "todo";
  const inheritedFromId =
    node && derived ? derived.inheritedStatusFrom.get(node.id) : undefined;
  const inheritedFromNode =
    inheritedFromId && derived ? derived.nodeMap.get(inheritedFromId) : undefined;
  const isCollapsed = node ? collapsed.includes(node.id) : false;

  const incoming = node && derived ? (derived.incomingEdges.get(node.id) ?? []) : [];
  const outgoing = node && derived ? (derived.outgoingEdges.get(node.id) ?? []) : [];
  const incomingSummary = buildRelationGroupSummary(derived, incoming, "incoming");
  const outgoingSummary = buildRelationGroupSummary(derived, outgoing, "outgoing");
  const ancestors =
    node && derived ? [...(derived.ancestorsMap.get(node.id) ?? [])].reverse() : [];

  const statusMeta = STATUS_META[effStatus];
  const typeMeta = node ? NODE_TYPE_META[node.type] : null;

  const metricsChanged = node ? hasMetricsChanged(draftMetrics, node.metrics) : false;

  const isDirty =
    node !== null &&
    node !== undefined &&
    (draftTitle.trim() !== node.title ||
      draftType !== node.type ||
      draftStatusNote !== (node.statusNote ?? "") ||
      draftDescription !== (node.description ?? "") ||
      draftConclusion !== (node.conclusion ?? "") ||
      metricsChanged);

  const handleAddMetric = () => {
    const draft = createEmptyMetricDraft(nextMetricKey);
    setDraftMetrics((prev) => [...prev, draft]);
    requestMetricFocus(draft.key, "label");
  };

  const handleChangeMetric = (
    key: string,
    patch: Partial<Pick<MetricDraft, "label" | "value" | "tone">>
  ) => {
    setDraftMetrics((prev) =>
      prev.map((item) => (item.key === key ? { ...item, ...patch } : item))
    );
    setMetricErrors((prev) => {
      const existing = prev[key];
      if (!existing) return prev;
      const nextRow: MetricRowError = { ...existing };
      if (patch.label !== undefined && patch.label.trim().length > 0) delete nextRow.label;
      if (patch.value !== undefined && patch.value.trim().length > 0) delete nextRow.value;
      const next = { ...prev };
      if (!nextRow.label && !nextRow.value) delete next[key];
      else next[key] = nextRow;
      return next;
    });
  };

  const handleMoveMetric = (index: number, delta: -1 | 1) => {
    setDraftMetrics((prev) => moveMetricDraft(prev, index, delta));
  };

  const handleRemoveMetric = (key: string) => {
    setDraftMetrics((prev) => prev.filter((item) => item.key !== key));
    setMetricErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handleSaveFields = async () => {
    if (!node || !canEdit || !isDirty) return;
    const trimmedTitle = draftTitle.trim();
    if (!trimmedTitle) {
      showToast("error", "节点标题不能为空");
      return;
    }

    const metricsPatch = buildMetricsPatch(draftMetrics, node.metrics);
    if (!metricsPatch.valid) {
      setMetricErrors(metricsPatch.validation.errors);
      showToast("error", metricsPatch.validation.firstErrorMessage ?? "量化指标填写不完整");
      if (metricsPatch.validation.firstErrorKey && metricsPatch.validation.firstErrorField) {
        requestMetricFocus(
          metricsPatch.validation.firstErrorKey,
          metricsPatch.validation.firstErrorField
        );
      }
      return;
    }
    setMetricErrors({});

    const setObj: NodePatchSet = {};
    const unset: MutableNodeField[] = [];

    if (trimmedTitle !== node.title) setObj.title = trimmedTitle;
    if (draftType !== node.type) setObj.type = draftType;

    const applyOptionalStr = (
      field: "statusNote" | "description" | "conclusion",
      draft: string,
      orig: string | undefined
    ) => {
      const nextTrim = draft.trim();
      const origVal = orig ?? "";
      if (nextTrim === origVal) return;
      if (nextTrim.length === 0) unset.push(field);
      else setObj[field] = nextTrim;
    };

    applyOptionalStr("statusNote", draftStatusNote, node.statusNote);
    applyOptionalStr("description", draftDescription, node.description);
    applyOptionalStr("conclusion", draftConclusion, node.conclusion);

    if (metricsPatch.changed) {
      if (metricsPatch.unset) unset.push("metrics");
      else if (metricsPatch.set) setObj.metrics = metricsPatch.set;
    }

    if (Object.keys(setObj).length === 0 && unset.length === 0) return;

    await submitOps(
      [
        {
          op: "update_node",
          id: node.id,
          ...(Object.keys(setObj).length > 0 ? { set: setObj } : {}),
          ...(unset.length > 0 ? { unset } : {})
        }
      ],
      { label: `已更新节点 ${node.id}` }
    );
  };

  const handleStatusChange = async (nextStatus: Status) => {
    if (!node || !canEdit) return;
    const ok = await submitOps(
      [{ op: "update_node", id: node.id, set: { status: nextStatus } }],
      { label: `${node.id} 状态 → ${STATUS_META[nextStatus].shortLabel}` }
    );
    if (ok && (nextStatus === "blocked" || nextStatus === "parked" || nextStatus === "discarded")) {
      setTimeout(() => statusNoteRef.current?.focus(), 40);
    }
  };

  const handleClearContainerStatus = async () => {
    if (!node || !canEdit || !isContainer || node.status === undefined) return;
    await submitOps(
      [{ op: "update_node", id: node.id, unset: ["status"] }],
      { label: `${node.id} 已恢复为子节点自动汇总状态` }
    );
  };

  const activeCopyOption = getNodeContextCopyOption(copyMode);

  const handleCopyAiContext = async (mode: NodeContextCopyMode = copyMode) => {
    if (!graph || !node) return;
    try {
      // The server checks report availability in this workspace. Keep the original
      // synchronous path for legacy graphs and the lightweight locator.
      const compiled = hasRecords && mode !== "anchor"
        ? await fetchNodeContext(graph.id, node.id, activeWorkspaceId, mode)
        : compileNodeCopyPayload(graph, node.id, mode, activeWorkspaceId);
      const state = useWorkbenchStore.getState();
      if (state.activeWorkspaceId !== activeWorkspaceId || state.graph !== graph || state.selectedNodeId !== node.id) return;
      const ok = await copyTextToClipboard(compiled.text);
      if (ok) {
        setCopiedContext(true);
        showToast("success", formatNodeContextCopyToast(node.id, mode, compiled.estimatedTokens));
        if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = setTimeout(() => setCopiedContext(false), 2000);
      } else {
        showToast("error", "剪贴板写入失败，请检查浏览器权限");
      }
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "上下文编译失败");
    }
  };

  const handleSelectCopyMode = (mode: NodeContextCopyMode) => {
    setCopyMode(mode);
    saveNodeContextCopyMode(mode);
    setCopyMenuOpen(false);
    void handleCopyAiContext(mode);
  };

  const handleRevealAttachment = async (posixPath: string) => {
    if (revealingPath === posixPath) return;
    setRevealingPath(posixPath);
    try {
      await revealWorkspaceFile(posixPath, activeWorkspaceId);
      const fileName = posixPath.split("/").pop() || posixPath;
      showToast("success", `已在资源管理器中打开：${fileName}`);
    } catch (err) {
      showToast(
        "error",
        `无法在资源管理器中打开：${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setRevealingPath((curr) => (curr === posixPath ? null : curr));
    }
  };

  const handleDeleteNode = async (cascade: boolean) => {
    if (!node || !canEdit) return;
    await submitOps(
      [{ op: "remove_node", id: node.id, cascade }],
      {
        label: cascade ? `已级联删除容器 ${node.id} 及其子树` : `已删除节点 ${node.id}`,
        snapshotBefore: cascade
      }
    );
  };

  const isConfirmingDelete = Boolean(node && confirmDeleteNodeId === node.id);

  return (
    <aside
      className={`tc-right-dock ${hasPreview ? "tc-right-dock-wide" : ""} ${
        hasPreview && previewFullscreen ? "tc-right-dock-fullscreen" : ""
      }`.trim()}
    >
      {hasPreview && <MarkdownPreview />}

      {node && (
        <div className="tc-inspector">
          <div className="tc-inspector-header">
            <div className="tc-inspector-badges">
              {typeMeta && (
                <span
                  className="tc-type-badge"
                  style={{ background: typeMeta.badgeBg, color: typeMeta.badgeText }}
                >
                  {typeMeta.label}
                </span>
              )}
              <span className="tc-id-badge">{node.id}</span>
              <span
                className="tc-status-pill"
                style={{
                  background: statusMeta.bg,
                  color: statusMeta.text,
                  borderColor: statusMeta.border
                }}
              >
                {statusMeta.label}
              </span>
            </div>

            <div className="tc-card-actions">
              <div className="tc-split-btn-anchor" ref={copyMenuRef}>
                <div className="tc-split-btn">
                  <button
                    type="button"
                    className={`tc-tool-btn tc-tool-sm tc-split-btn-main${copiedContext ? " tc-tool-active" : ""}`}
                    title={activeCopyOption.buttonTitle}
                    onClick={() => void handleCopyAiContext(copyMode)}
                  >
                    {copiedContext ? <Check size={12} /> : <Copy size={12} />}
                    <span>{copiedContext ? "已复制" : activeCopyOption.buttonLabel}</span>
                  </button>
                  <button
                    type="button"
                    className={`tc-tool-btn tc-tool-sm tc-split-btn-caret${copyMenuOpen ? " tc-tool-active" : ""}`}
                    title="切换复制模式（完整上下文 / 轻量 MCP 锚点）"
                    aria-label="切换上下文复制模式"
                    aria-haspopup="menu"
                    aria-expanded={copyMenuOpen}
                    onClick={() => setCopyMenuOpen((v) => !v)}
                  >
                    <ChevronDown size={12} />
                  </button>
                </div>

                {copyMenuOpen && (
                  <div className="tc-context-copy-menu" role="menu" aria-label="上下文复制模式">
                    {NODE_CONTEXT_COPY_OPTIONS.map((opt) => {
                      const isSelected = opt.id === copyMode;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={isSelected}
                          className={`tc-context-copy-item${isSelected ? " tc-context-copy-item-active" : ""}`}
                          onClick={() => handleSelectCopyMode(opt.id)}
                        >
                          <div className="tc-context-copy-item-head">
                            <span className="tc-context-copy-item-title">{opt.menuLabel}</span>
                            {isSelected && <Check size={13} className="tc-context-copy-check" />}
                          </div>
                          <div className="tc-context-copy-item-desc">{opt.menuDescription}</div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <button
                type="button"
                className="tc-icon-btn"
                title="关闭详情面板"
                onClick={() => selectNode(null)}
              >
                <X size={15} />
              </button>
            </div>
          </div>

          <div className="tc-inspector-body">
            {ancestors.length > 0 && (
              <div className="tc-insp-chain">
                {ancestors.map((aid, idx) => (
                  <span key={aid}>
                    {idx > 0 && " > "}
                    <button
                      type="button"
                      className="tc-inline-link"
                      onClick={() => jumpToNode(aid)}
                    >
                      {aid} {derived?.nodeMap.get(aid)?.title}
                    </button>
                  </span>
                ))}
              </div>
            )}

            {canEdit ? (
              <div className="tc-edit-title-row">
                <input
                  type="text"
                  className="tc-input tc-input-title"
                  aria-label="节点标题"
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      void handleSaveFields();
                    }
                  }}
                />
                <select
                  className="tc-select-type"
                  aria-label="节点类型"
                  value={draftType}
                  onChange={(e) => setDraftType(e.target.value as NodeType)}
                >
                  {TYPE_OPTIONS.map((t) => (
                    <option key={t} value={t}>
                      {NODE_TYPE_META[t].label}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <h2 className="tc-insp-title">{node.title}</h2>
            )}

            {isContainer && (
              <div className="tc-insp-actions">
                <button
                  type="button"
                  className="tc-tool-btn tc-tool-sm"
                  onClick={() => drillInto(node.id)}
                >
                  <Maximize2 size={13} />
                  <span>钻入子图</span>
                </button>
                <button
                  type="button"
                  className="tc-tool-btn tc-tool-sm"
                  onClick={() => toggleCollapse(node.id)}
                >
                  {isCollapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
                  <span>{isCollapsed ? "展开容器" : "折叠容器"}</span>
                </button>
              </div>
            )}

            {!isReport && !isSpine && !isContainer && graph && isNonTerminalStatus(effStatus) && (
              <div className="tc-insp-actions tc-dispatch-bar">
                <NodeDispatchButton
                  graph={graph}
                  nodeId={node.id}
                  workspaceId={activeWorkspaceId}
                  onNotify={showToast}
                />
              </div>
            )}

            {(timestampItems.length > 0 || (!isReport && !isSpine)) && (
              <div className="tc-insp-timestamps">
                {timestampItems.length > 0 ? (
                  timestampItems.map((item) => (
                    <span
                      key={item.key}
                      className="tc-insp-time-item"
                      title={`${item.label}：${formatFullLocalTime(item.value)}`}
                    >
                      <Clock size={11} />
                      <span className="tc-insp-time-label">{item.label}</span>
                      <span>{formatRelativeTime(item.value)}</span>
                    </span>
                  ))
                ) : (
                  <span className="tc-insp-time-empty">
                    <Clock size={11} />
                    <span>暂无时间记录（编辑后自动记录）</span>
                  </span>
                )}
              </div>
            )}

            {graph && !!hasRecords && (
              <NodeDecisionsSection
                key={JSON.stringify([activeWorkspaceId, graph.id, node.id, graphHash])}
                workspaceId={activeWorkspaceId}
                graphId={graph.id}
                nodeId={node.id}
                pending={pending}
                report={isReport}
                spine={isSpine}
              />
            )}

            {inheritedFromId && (
              <div className="tc-insp-inherit-banner">
                <Info size={14} />
                <span>
                  有效状态：<strong>{STATUS_META[effStatus].label}</strong>（继承自{" "}
                  <button
                    type="button"
                    className="tc-inline-link"
                    onClick={() => jumpToNode(inheritedFromId)}
                  >
                    {inheritedFromId} {inheritedFromNode?.title}
                  </button>
                  ；节点自身状态为 {STATUS_META[resolvedStatus].label}）
                </span>
              </div>
            )}

            {/* Quick Status Switcher (Phase 2 Manual Editing) */}
            {canEdit && (
              <div className="tc-insp-section">
                <div className="tc-insp-section-head">
                  <span className="tc-insp-section-label">状态切换（快捷键 1–6）</span>
                  {isContainer && node.status !== undefined && (
                    <button
                      type="button"
                      className="tc-inline-link"
                      disabled={mutating}
                      onClick={() => void handleClearContainerStatus()}
                    >
                      恢复自动汇总
                    </button>
                  )}
                </div>
                <div className="tc-status-picker">
                  {STATUS_ORDER.map(({ id, key }) => {
                    const meta = STATUS_META[id];
                    const isActive = (node.status ?? resolvedStatus) === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        disabled={mutating}
                        className={`tc-status-choice ${isActive ? "tc-status-choice-active" : ""}`}
                        style={
                          isActive
                            ? {
                                background: meta.bg,
                                color: meta.text,
                                borderColor: meta.accent
                              }
                            : undefined
                        }
                        onClick={() => void handleStatusChange(id)}
                      >
                        <kbd className="tc-kbd">{key}</kbd>
                        <span>{meta.shortLabel}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* StatusNote / Conclusion / Description (Editable in Workspace/Focus, Read-only in Report) */}
            <NodeSessionsSection nodeId={node.id} />
            <LinkedGraphInspector key={`${graph?.id}:${node.id}`} node={node} effectiveStatus={effStatus} canEdit={canEdit} />
            {canEdit ? (
              <>
                <div className="tc-insp-section">
                  <label className="tc-insp-section-label" htmlFor="tc-field-status-note">
                    {effStatus === "blocked"
                      ? "阻塞原因（statusNote）"
                      : effStatus === "parked"
                        ? "搁置原因与恢复条件（statusNote）"
                        : effStatus === "discarded"
                          ? "否决原因 / 避坑记录（statusNote）"
                          : "状态备注（statusNote）"}
                  </label>
                  <textarea
                    id="tc-field-status-note"
                    ref={statusNoteRef}
                    className="tc-textarea"
                    rows={2}
                    placeholder="填写阻塞原因、搁置恢复条件或否决原因…"
                    value={draftStatusNote}
                    onChange={(e) => setDraftStatusNote(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                        e.preventDefault();
                        void handleSaveFields();
                      }
                    }}
                  />
                </div>

                <div className="tc-insp-section">
                  <label className="tc-insp-section-label" htmlFor="tc-field-conclusion">
                    核心结论（得出了什么）
                  </label>
                  <textarea
                    id="tc-field-conclusion"
                    className="tc-textarea"
                    rows={3}
                    placeholder="1~2 句关键结论，用于汇报卡片与 AI 上下文压缩…"
                    value={draftConclusion}
                    onChange={(e) => setDraftConclusion(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                        e.preventDefault();
                        void handleSaveFields();
                      }
                    }}
                  />
                </div>

                <div className="tc-insp-section">
                  <label className="tc-insp-section-label" htmlFor="tc-field-description">
                    任务说明（做什么 / 为什么）
                  </label>
                  <textarea
                    id="tc-field-description"
                    className="tc-textarea"
                    rows={3}
                    placeholder="说明调研范围、测算口径或判断依据…"
                    value={draftDescription}
                    onChange={(e) => setDraftDescription(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                        e.preventDefault();
                        void handleSaveFields();
                      }
                    }}
                  />
                </div>

                <MetricsEditor
                  drafts={draftMetrics}
                  errors={metricErrors}
                  disabled={mutating}
                  focusRequest={metricFocusRequest}
                  resetKey={`${node.id}:${graphHash ?? ""}`}
                  onAdd={handleAddMetric}
                  onChange={handleChangeMetric}
                  onMove={handleMoveMetric}
                  onRemove={handleRemoveMetric}
                  onSaveShortcut={() => void handleSaveFields()}
                  onNotify={showToast}
                />

                {isDirty && (
                  <div className="tc-edit-save-bar">
                    <button
                      type="button"
                      className="tc-btn tc-btn-primary tc-btn-sm"
                      disabled={mutating}
                      onClick={() => void handleSaveFields()}
                    >
                      <Save size={13} />
                      <span>保存修改 (Ctrl+Enter)</span>
                    </button>
                    <button
                      type="button"
                      className="tc-btn tc-btn-ghost tc-btn-sm"
                      onClick={() => {
                        setDraftTitle(node.title);
                        setDraftType(node.type);
                        setDraftStatusNote(node.statusNote ?? "");
                        setDraftDescription(node.description ?? "");
                        setDraftConclusion(node.conclusion ?? "");
                        setDraftMetrics(metricsToDrafts(node.metrics, nextMetricKey));
                        setMetricErrors({});
                        setMetricFocusRequest(null);
                      }}
                    >
                      重置
                    </button>
                  </div>
                )}
              </>
            ) : (
              <>
                {node.statusNote && (
                  <div className={`tc-insp-callout tc-callout-${effStatus}`}>
                    <div className="tc-insp-section-label">
                      {effStatus === "blocked"
                        ? "阻塞原因"
                        : effStatus === "parked"
                          ? "搁置原因与恢复条件"
                          : effStatus === "discarded"
                            ? "否决原因（避坑记录）"
                            : "状态备注"}
                    </div>
                    <p>{normalizeMultilineText(node.statusNote)}</p>
                  </div>
                )}

                {node.conclusion && (
                  <div className="tc-insp-section">
                    <div className="tc-insp-section-label">核心结论（得出了什么）</div>
                    <div className="tc-insp-conclusion">
                      {normalizeMultilineText(node.conclusion)}
                    </div>
                  </div>
                )}

                {node.description && (
                  <div className="tc-insp-section">
                    <div className="tc-insp-section-label">任务说明（做什么 / 为什么）</div>
                    <p className="tc-insp-text">{normalizeMultilineText(node.description)}</p>
                  </div>
                )}

                {node.metrics && node.metrics.length > 0 && (() => {
                  const allMetrics = formatMetricsList(node.metrics);
                  const copiedAll = copiedMetricKey === "all-readonly";
                  return (
                    <div className="tc-insp-section">
                      <div className="tc-insp-section-head">
                        <div className="tc-insp-section-label">
                          量化指标 ({node.metrics.length})
                        </div>
                        <button
                          type="button"
                          className={`tc-tool-btn tc-tool-sm${copiedAll ? " tc-tool-active" : ""}`}
                          title={copiedAll ? "已复制全部量化指标" : "复制全部量化指标"}
                          aria-label="复制全部量化指标"
                          disabled={allMetrics.count === 0}
                          onClick={() =>
                            void copyMetricText(
                              allMetrics.text,
                              `已复制全部 ${allMetrics.count} 项量化指标`,
                              "all-readonly"
                            )
                          }
                        >
                          {copiedAll ? <Check size={12} /> : <Copy size={12} />}
                          <span>{copiedAll ? "已复制" : "复制全部"}</span>
                        </button>
                      </div>
                      <div className="tc-insp-metrics-grid">
                        {node.metrics.map((m, idx) => (
                          <div
                            key={idx}
                            className={`tc-insp-metric-card tc-metric-${m.tone ?? "neutral"}`}
                          >
                            <div className="tc-insp-metric-label">{m.label}</div>
                            <div className="tc-insp-metric-val">{m.value}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}
              </>
            )}

            {node.attachments && node.attachments.length > 0 && (
              <div className="tc-insp-section">
                <div className="tc-insp-section-label">
                  <Paperclip size={12} /> 关联证据文档 ({node.attachments.length})
                </div>
                <div className="tc-attach-list">
                  {node.attachments.map((att, idx) => {
                    if (att.path) {
                      const copyKey = `${idx}:${att.path}`;
                      const isCopied = copiedAttachKey === copyKey;
                      return (
                        <div key={idx} className="tc-attach-item">
                          <button
                            type="button"
                            className="tc-attach-open"
                            onClick={() =>
                              openPreviewDoc({
                                path: att.path!,
                                title: att.title
                              })
                            }
                          >
                            <FileText size={14} className="tc-attach-icon" />
                            <div className="tc-attach-meta">
                              <div className="tc-attach-title">
                                {att.title ?? att.path.split("/").pop()}
                              </div>
                              <div className="tc-attach-path">{att.path}</div>
                              {att.note && <div className="tc-attach-note">{att.note}</div>}
                            </div>
                          </button>
                          <div className="tc-attach-actions">
                            <a
                              href={buildWorkspaceFileUrl(att.path, activeWorkspaceId)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="tc-icon-btn"
                              title="在浏览器新标签页中打开"
                              aria-label="在浏览器新标签页中打开"
                            >
                              <ExternalLink size={14} />
                            </a>
                            <button
                              type="button"
                              className="tc-icon-btn"
                              disabled={revealingPath === att.path}
                              title="在资源管理器中打开"
                              aria-label="在资源管理器中打开"
                              onClick={() => void handleRevealAttachment(att.path!)}
                            >
                              <FolderOpen size={14} />
                            </button>
                            {workspaceRoot && (
                              <a
                                href={buildVscodeUrl(workspaceRoot, att.path)}
                                className="tc-icon-btn"
                                title="在 VS Code 中打开"
                                aria-label="在 VS Code 中打开"
                              >
                                <Code2 size={14} />
                              </a>
                            )}
                            <button
                              type="button"
                              className={`tc-icon-btn ${isCopied ? "tc-icon-btn-copied" : ""}`}
                              title={isCopied ? "已复制文件路径" : "复制文件路径"}
                              aria-label="复制文件路径"
                              onClick={() => void handleCopyAttachmentPath(att.path!, copyKey)}
                            >
                              {isCopied ? <Check size={14} /> : <Copy size={14} />}
                            </button>
                          </div>
                        </div>
                      );
                    }
                    if (att.url) {
                      return (
                        <div key={idx} className="tc-attach-item">
                          <a
                            href={att.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="tc-attach-open"
                          >
                            <ExternalLink size={14} className="tc-attach-icon" />
                            <div className="tc-attach-meta">
                              <div className="tc-attach-title">{att.title ?? att.url}</div>
                              <div className="tc-attach-path">{att.url}</div>
                            </div>
                          </a>
                        </div>
                      );
                    }
                    return null;
                  })}
                </div>
              </div>
            )}

            {(incoming.length > 0 || outgoing.length > 0) && (
              <div className="tc-insp-section">
                <div className="tc-insp-section-label">上下游依赖</div>
                <RelationGroup
                  title="前置输入"
                  icon={<ArrowUpLeft size={12} />}
                  summary={incomingSummary}
                  canEdit={canEdit}
                  onJumpToNode={jumpToNode}
                  onRemoveEdge={(source, target) =>
                    void submitOps([{ op: "remove_edge", source, target }], {
                      label: `已删除连线 ${source} → ${target}`
                    })
                  }
                />
                <RelationGroup
                  title="后续输出"
                  icon={<ArrowDownRight size={12} />}
                  summary={outgoingSummary}
                  canEdit={canEdit}
                  onJumpToNode={jumpToNode}
                  onRemoveEdge={(source, target) =>
                    void submitOps([{ op: "remove_edge", source, target }], {
                      label: `已删除连线 ${source} → ${target}`
                    })
                  }
                />
              </div>
            )}

            {/* Danger Zone: Delete Node (with dissolve vs cascade for containers) */}
            {canEdit && (
              <div className="tc-insp-danger-zone">
                {!isConfirmingDelete ? (
                  <button
                    type="button"
                    className="tc-tool-btn tc-tool-sm tc-tool-danger"
                    disabled={mutating}
                    onClick={() => setConfirmDeleteNodeId(node.id)}
                  >
                    <Trash2 size={13} />
                    <span>删除节点 (Delete)</span>
                  </button>
                ) : (
                  <div className="tc-delete-confirm-box">
                    <div className="tc-delete-confirm-msg">
                      {isContainer
                        ? `容器 ${node.id} 包含子节点，请选择删除方式（均支持 Ctrl+Z 撤销）：`
                        : `确认删除节点 ${node.id} 及与其相连的边？（支持 Ctrl+Z 撤销）`}
                    </div>
                    <div className="tc-delete-confirm-actions">
                      {isContainer ? (
                        <>
                          <button
                            type="button"
                            className="tc-btn tc-btn-amber tc-btn-sm"
                            disabled={mutating}
                            onClick={() => void handleDeleteNode(false)}
                          >
                            仅拆散（保留子节点）
                          </button>
                          <button
                            type="button"
                            className="tc-btn tc-btn-danger tc-btn-sm"
                            disabled={mutating}
                            onClick={() => void handleDeleteNode(true)}
                          >
                            级联删除子树
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="tc-btn tc-btn-danger tc-btn-sm"
                          disabled={mutating}
                          onClick={() => void handleDeleteNode(false)}
                        >
                          确认删除
                        </button>
                      )}
                      <button
                        type="button"
                        className="tc-btn tc-btn-ghost tc-btn-sm"
                        onClick={() => setConfirmDeleteNodeId(null)}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
