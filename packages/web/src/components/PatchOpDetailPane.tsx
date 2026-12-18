import { useMemo, useState } from "react";
import {
  getTransitiveDependents,
  normalizeMultilineText,
  type Attachment,
  type EdgeKind,
  type Graph,
  type Metric,
  type Node,
  type PatchOp,
  type RecordPlan
} from "@tchain/core";
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Copy,
  FileText,
  GitBranch,
  Link2,
  LocateFixed,
  Maximize2,
  Minimize2,
  Paperclip,
  Rows3,
  ShieldAlert,
  X
} from "lucide-react";
import { NODE_TYPE_META, STATUS_META } from "./statusMeta.js";
import {
  attachmentDisplayName,
  computeInlineDiff,
  computeTextDiff,
  diffAttachments,
  diffMetrics,
  formatLinkedGraphValue,
  isLongTextField,
  type DiffTokenSegment
} from "../utils/patchDiff.js";
import { copyTextToClipboard } from "../utils/clipboard.js";

export const OP_FIELD_LABELS: Record<string, string> = {
  title: "标题",
  type: "类型",
  status: "状态",
  statusNote: "状态备注",
  description: "任务说明",
  conclusion: "核心结论",
  parentId: "所属容器",
  metrics: "量化指标",
  attachments: "关联文档",
  linkedGraph: "关联图谱",
  report: "汇报可见",
  createdAt: "创建时间",
  updatedAt: "更新时间",
  statusChangedAt: "状态变更时间",
  after: "排序位置"
};

const EDGE_KIND_LABELS: Record<EdgeKind, string> = {
  flow: "流程推进 (flow)",
  depends_on: "前置依赖 (depends_on)",
  revises: "修订回溯 (revises)"
};

const TONE_LABELS: Record<string, string> = {
  neutral: "中性",
  positive: "正向",
  warning: "警示"
};

export interface PatchOpHeading {
  badge: string;
  badgeClass: string;
  title: string;
  targetNodeId?: string;
}

export interface PatchOpDetailPaneProps {
  ops: PatchOp[];
  index: number;
  op: PatchOp;
  heading: PatchOpHeading;
  graph: Graph | null;
  previewGraph: Graph | null;
  mode: "patch" | "external";
  checked?: boolean;
  onToggleChecked?: (checked: boolean) => void;
  group?: RecordPlan["groups"][number];
  conflicted?: boolean;
  conflictReason?: string;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  onNavigateIndex: (nextIndex: number) => void;
  onJumpToNode: (nodeId: string) => void;
  onClose: () => void;
}

type TextDiffViewMode = "inline" | "split";

function renderInlineSegments(
  segments: DiffTokenSegment[],
  filter?: "all" | "before" | "after"
) {
  return segments.map((seg, i) => {
    if (filter === "before" && seg.kind === "add") return null;
    if (filter === "after" && seg.kind === "remove") return null;
    if (seg.kind === "remove") {
      return (
        <del key={i} className="tc-diff-inline-del">
          {seg.text}
        </del>
      );
    }
    if (seg.kind === "add") {
      return (
        <ins key={i} className="tc-diff-inline-add">
          {seg.text}
        </ins>
      );
    }
    return <span key={i}>{seg.text}</span>;
  });
}

function formatNodeRef(
  id: unknown,
  nodeMap: Map<string, Node>,
  emptyLabel: string
): string {
  if (id === null || id === undefined || id === "") return emptyLabel;
  const str = String(id);
  const found = nodeMap.get(str);
  return found ? `${str} · ${found.title}` : str;
}

function formatScalarDetail(
  field: string,
  val: unknown,
  nodeMap: Map<string, Node>
): string {
  if (val === null || val === undefined) {
    if (field === "parentId") return "顶层（无父容器）";
    if (field === "after") return "首位（最前）";
    return "空";
  }
  if (field === "status" && typeof val === "string" && val in STATUS_META) {
    return STATUS_META[val as keyof typeof STATUS_META].label;
  }
  if (field === "type" && typeof val === "string" && val in NODE_TYPE_META) {
    return NODE_TYPE_META[val as keyof typeof NODE_TYPE_META].label;
  }
  if (field === "report" && typeof val === "boolean") {
    return val ? "汇报可见" : "汇报隐藏";
  }
  if (field === "parentId") {
    return formatNodeRef(val, nodeMap, "顶层（无父容器）");
  }
  if (field === "after") {
    return formatNodeRef(val, nodeMap, "首位（最前）");
  }
  if (field === "linkedGraph") {
    return formatLinkedGraphValue(val);
  }
  if (typeof val === "string") {
    return normalizeMultilineText(val);
  }
  return JSON.stringify(val, null, 2);
}

function collectDescendants(nodes: Node[], rootId: string): Node[] {
  const resultIds = new Set<string>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const n of nodes) {
      if (n.parentId && resultIds.has(n.parentId) && !resultIds.has(n.id)) {
        resultIds.add(n.id);
        changed = true;
      }
    }
  }
  resultIds.delete(rootId);
  return nodes.filter((n) => resultIds.has(n.id));
}

function TextDiffBlock({
  before,
  after,
  viewMode
}: {
  before: unknown;
  after: unknown;
  viewMode: TextDiffViewMode;
}) {
  const diff = useMemo(() => computeTextDiff(before, after), [before, after]);

  if (!diff.beforeText && !diff.afterText) {
    return <div className="tc-diff-empty">（空内容）</div>;
  }

  if (viewMode === "split") {
    return (
      <div className="tc-diff-split">
        <div className="tc-diff-split-head">
          <span className="tc-diff-split-col-label tc-diff-split-col-before">变更前（原值）</span>
          <span className="tc-diff-split-col-label tc-diff-split-col-after">变更后（新值）</span>
        </div>
        <div className="tc-diff-split-rows">
          {diff.splitRows.map((row, idx) => (
            <div key={idx} className={`tc-diff-split-row tc-diff-split-row-${row.kind}`}>
              <div
                className={`tc-diff-split-cell ${
                  row.kind === "remove" || row.kind === "modify"
                    ? "tc-diff-cell-remove"
                    : row.kind === "add"
                      ? "tc-diff-cell-placeholder"
                      : ""
                }`}
              >
                <span className="tc-diff-lineno">{row.beforeLineNo ?? ""}</span>
                <div className="tc-diff-line-text">
                  {row.beforeSegments
                    ? renderInlineSegments(row.beforeSegments, "before")
                    : (row.beforeText ?? "")}
                </div>
              </div>
              <div
                className={`tc-diff-split-cell ${
                  row.kind === "add" || row.kind === "modify"
                    ? "tc-diff-cell-add"
                    : row.kind === "remove"
                      ? "tc-diff-cell-placeholder"
                      : ""
                }`}
              >
                <span className="tc-diff-lineno">{row.afterLineNo ?? ""}</span>
                <div className="tc-diff-line-text">
                  {row.afterSegments
                    ? renderInlineSegments(row.afterSegments, "after")
                    : (row.afterText ?? "")}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // Inline track-changes view: modified lines flow as one natural inline-highlighted line
  return (
    <div className="tc-diff-inline-box">
      {diff.splitRows.map((row, idx) => {
        if (row.kind === "equal") {
          return (
            <div key={idx} className="tc-diff-u-line tc-diff-u-equal">
              <span className="tc-diff-gutter"> </span>
              <div className="tc-diff-line-text">{row.afterText ?? ""}</div>
            </div>
          );
        }
        if (row.kind === "modify") {
          const merged =
            row.mergedSegments ?? computeInlineDiff(row.beforeText ?? "", row.afterText ?? "");
          return (
            <div key={idx} className="tc-diff-u-line tc-diff-u-modify">
              <span className="tc-diff-gutter">~</span>
              <div className="tc-diff-line-text">{renderInlineSegments(merged, "all")}</div>
            </div>
          );
        }
        if (row.kind === "remove") {
          return (
            <div key={idx} className="tc-diff-u-line tc-diff-u-remove">
              <span className="tc-diff-gutter">-</span>
              <div className="tc-diff-line-text">
                <del className="tc-diff-inline-del">{row.beforeText ?? ""}</del>
              </div>
            </div>
          );
        }
        return (
          <div key={idx} className="tc-diff-u-line tc-diff-u-add">
            <span className="tc-diff-gutter">+</span>
            <div className="tc-diff-line-text">
              <ins className="tc-diff-inline-add">{row.afterText ?? ""}</ins>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function MetricsDiffBlock({ before, after }: { before: unknown; after: unknown }) {
  const entries = useMemo(() => diffMetrics(before, after), [before, after]);

  if (entries.length === 0) {
    return <div className="tc-diff-empty">（无量化指标）</div>;
  }

  return (
    <div className="tc-diff-struct-list">
      {entries.map((entry, idx) => (
        <div key={`${entry.label}-${idx}`} className={`tc-diff-struct-row tc-diff-struct-${entry.kind}`}>
          <span className="tc-diff-struct-sign">
            {entry.kind === "added"
              ? "+"
              : entry.kind === "removed"
                ? "-"
                : entry.kind === "modified"
                  ? "~"
                  : "="}
          </span>
          <span className="tc-diff-metric-label">{entry.label}</span>
          <div className="tc-diff-metric-vals">
            {entry.kind === "modified" && entry.before && entry.after ? (
              <>
                <span className="tc-op-before">{entry.before.value}</span>
                <span className="tc-op-arrow">→</span>
                <span className="tc-op-after">{entry.after.value}</span>
                {(entry.before.tone ?? "neutral") !== (entry.after.tone ?? "neutral") && (
                  <span className="tc-diff-tone-change">
                    （{TONE_LABELS[entry.before.tone ?? "neutral"]} →{" "}
                    {TONE_LABELS[entry.after.tone ?? "neutral"]}）
                  </span>
                )}
              </>
            ) : entry.kind === "added" && entry.after ? (
              <>
                <span className="tc-op-after">{entry.after.value}</span>
                {entry.after.tone && entry.after.tone !== "neutral" && (
                  <span className="tc-diff-tone-pill">{TONE_LABELS[entry.after.tone]}</span>
                )}
              </>
            ) : entry.kind === "removed" && entry.before ? (
              <span className="tc-op-before">{entry.before.value}</span>
            ) : (
              <span className="tc-diff-equal-val">{entry.after?.value ?? entry.before?.value}</span>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function AttachmentsDiffBlock({ before, after }: { before: unknown; after: unknown }) {
  const entries = useMemo(() => diffAttachments(before, after), [before, after]);

  if (entries.length === 0) {
    return <div className="tc-diff-empty">（无关联文档）</div>;
  }

  return (
    <div className="tc-diff-struct-list">
      {entries.map((entry) => {
        const target = entry.after ?? entry.before;
        const noteChanged =
          entry.kind === "modified" && (entry.before?.note ?? "") !== (entry.after?.note ?? "");
        const titleChanged =
          entry.kind === "modified" && (entry.before?.title ?? "") !== (entry.after?.title ?? "");

        return (
          <div key={entry.key} className={`tc-diff-struct-row tc-diff-struct-${entry.kind} tc-diff-att-row`}>
            <span className="tc-diff-struct-sign">
              {entry.kind === "added"
                ? "+"
                : entry.kind === "removed"
                  ? "-"
                  : entry.kind === "modified"
                    ? "~"
                    : "="}
            </span>
            <div className="tc-diff-att-body">
              <div className="tc-diff-att-title">
                <Paperclip size={12} />
                {titleChanged ? (
                  <>
                    <span className="tc-op-before">{entry.before?.title || "未命名"}</span>
                    <span className="tc-op-arrow">→</span>
                    <span className="tc-op-after">{entry.after?.title || "未命名"}</span>
                  </>
                ) : (
                  <span>{entry.displayName}</span>
                )}
              </div>
              {target?.path && <code className="tc-diff-att-path">{target.path}</code>}
              {target?.url && <code className="tc-diff-att-path">{target.url}</code>}
              {noteChanged ? (
                <div className="tc-diff-att-note">
                  {renderInlineSegments(
                    computeInlineDiff(
                      normalizeMultilineText(entry.before?.note ?? ""),
                      normalizeMultilineText(entry.after?.note ?? "")
                    ),
                    "all"
                  )}
                </div>
              ) : target?.note ? (
                <div className="tc-diff-att-note">{normalizeMultilineText(target.note)}</div>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function NodeSnapshotView({
  node,
  nodeMap,
  tone
}: {
  node: Partial<Node> & { id: string };
  nodeMap: Map<string, Node>;
  tone: "add" | "remove";
}) {
  const metrics = Array.isArray(node.metrics) ? (node.metrics as Metric[]) : [];
  const attachments = Array.isArray(node.attachments) ? (node.attachments as Attachment[]) : [];

  return (
    <div className={`tc-diff-snapshot tc-diff-snapshot-${tone}`}>
      <div className="tc-diff-kv-grid">
        <div className="tc-diff-kv">
          <span className="tc-diff-kv-label">节点 ID</span>
          <code>{node.id}</code>
        </div>
        {node.title && (
          <div className="tc-diff-kv">
            <span className="tc-diff-kv-label">标题</span>
            <strong>{node.title}</strong>
          </div>
        )}
        {node.type && (
          <div className="tc-diff-kv">
            <span className="tc-diff-kv-label">类型</span>
            <span>{NODE_TYPE_META[node.type].label}</span>
          </div>
        )}
        {node.status && (
          <div className="tc-diff-kv">
            <span className="tc-diff-kv-label">状态</span>
            <span>{STATUS_META[node.status].label}</span>
          </div>
        )}
        <div className="tc-diff-kv">
          <span className="tc-diff-kv-label">所属容器</span>
          <span>{formatNodeRef(node.parentId, nodeMap, "顶层（无父容器）")}</span>
        </div>
        {node.report !== undefined && (
          <div className="tc-diff-kv">
            <span className="tc-diff-kv-label">汇报可见</span>
            <span>{node.report ? "汇报可见" : "汇报隐藏"}</span>
          </div>
        )}
        {node.linkedGraph && (
          <div className="tc-diff-kv">
            <span className="tc-diff-kv-label">关联图谱</span>
            <span>{formatLinkedGraphValue(node.linkedGraph)}</span>
          </div>
        )}
      </div>

      {node.statusNote && (
        <div className="tc-diff-field-card">
          <div className="tc-diff-field-head">
            <span className="tc-diff-field-title">状态备注</span>
          </div>
          <div className={`tc-diff-plain-block tc-diff-plain-${tone}`}>
            {normalizeMultilineText(node.statusNote)}
          </div>
        </div>
      )}

      {node.conclusion && (
        <div className="tc-diff-field-card">
          <div className="tc-diff-field-head">
            <span className="tc-diff-field-title">核心结论</span>
          </div>
          <div className={`tc-diff-plain-block tc-diff-plain-${tone}`}>
            {normalizeMultilineText(node.conclusion)}
          </div>
        </div>
      )}

      {node.description && (
        <div className="tc-diff-field-card">
          <div className="tc-diff-field-head">
            <span className="tc-diff-field-title">任务说明</span>
          </div>
          <div className={`tc-diff-plain-block tc-diff-plain-${tone}`}>
            {normalizeMultilineText(node.description)}
          </div>
        </div>
      )}

      {metrics.length > 0 && (
        <div className="tc-diff-field-card">
          <div className="tc-diff-field-head">
            <span className="tc-diff-field-title">量化指标 ({metrics.length} 项)</span>
          </div>
          <div className="tc-diff-struct-list">
            {metrics.map((m, i) => (
              <div
                key={`${m.label}-${i}`}
                className={`tc-diff-struct-row tc-diff-struct-${tone === "add" ? "added" : "removed"}`}
              >
                <span className="tc-diff-struct-sign">{tone === "add" ? "+" : "-"}</span>
                <span className="tc-diff-metric-label">{m.label}</span>
                <span className={tone === "add" ? "tc-op-after" : "tc-op-before"}>{m.value}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {attachments.length > 0 && (
        <div className="tc-diff-field-card">
          <div className="tc-diff-field-head">
            <span className="tc-diff-field-title">关联文档 ({attachments.length} 篇)</span>
          </div>
          <div className="tc-diff-struct-list">
            {attachments.map((att, i) => (
              <div
                key={i}
                className={`tc-diff-struct-row tc-diff-struct-${tone === "add" ? "added" : "removed"} tc-diff-att-row`}
              >
                <span className="tc-diff-struct-sign">{tone === "add" ? "+" : "-"}</span>
                <div className="tc-diff-att-body">
                  <div className="tc-diff-att-title">
                    <Paperclip size={12} />
                    <span>{attachmentDisplayName(att)}</span>
                  </div>
                  {att.path && <code className="tc-diff-att-path">{att.path}</code>}
                  {att.url && <code className="tc-diff-att-path">{att.url}</code>}
                  {att.note && (
                    <div className="tc-diff-att-note">{normalizeMultilineText(att.note)}</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function PatchOpDetailPane({
  ops,
  index,
  op,
  heading,
  graph,
  previewGraph,
  mode,
  checked,
  onToggleChecked,
  group,
  conflicted,
  conflictReason,
  fullscreen,
  onToggleFullscreen,
  onNavigateIndex,
  onJumpToNode,
  onClose
}: PatchOpDetailPaneProps) {
  const [textDiffView, setTextDiffView] = useState<TextDiffViewMode>("inline");
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const nodeMap = useMemo(() => {
    const map = new Map<string, Node>();
    for (const n of graph?.nodes ?? []) map.set(n.id, n);
    for (const n of previewGraph?.nodes ?? []) map.set(n.id, n);
    return map;
  }, [graph, previewGraph]);

  const baseNodeMap = useMemo(() => {
    const map = new Map<string, Node>();
    for (const n of graph?.nodes ?? []) map.set(n.id, n);
    return map;
  }, [graph]);

  const updateRows = useMemo(() => {
    if (op.op !== "update_node") return [];
    const rows: Array<{
      field: string;
      before: unknown;
      after: unknown;
      isUnset: boolean;
    }> = [];
    const before = op.before ?? {};
    const curNode = baseNodeMap.get(op.id) as Record<string, unknown> | undefined;
    for (const [k, v] of Object.entries(op.set ?? {})) {
      const hasBefore = Object.prototype.hasOwnProperty.call(before, k);
      const beforeVal = hasBefore ? before[k] : (curNode?.[k] ?? null);
      rows.push({ field: k, before: beforeVal, after: v, isUnset: false });
    }
    for (const field of op.unset ?? []) {
      const hasBefore = Object.prototype.hasOwnProperty.call(before, field);
      const beforeVal = hasBefore ? before[field] : (curNode?.[field] ?? null);
      rows.push({ field, before: beforeVal, after: null, isUnset: true });
    }
    return rows;
  }, [op, baseNodeMap]);

  const hasTextDiffField = useMemo(
    () =>
      updateRows.some(
        (r) =>
          r.field !== "metrics" &&
          r.field !== "attachments" &&
          r.field !== "linkedGraph" &&
          isLongTextField(r.field, r.before, r.after)
      ),
    [updateRows]
  );

  const deps = op.deps ?? [];
  const dependents = useMemo(
    () => (mode === "patch" ? getTransitiveDependents(ops, index) : []),
    [mode, ops, index]
  );

  const targetNode =
    op.op === "add_node"
      ? op.node
      : op.op === "update_node" || op.op === "remove_node"
        ? (nodeMap.get(op.id) ?? baseNodeMap.get(op.id))
        : undefined;

  const detailSubtitle = useMemo(() => {
    if (op.op === "add_node") return `${op.node.id} · ${op.node.title}`;
    if (op.op === "update_node" || op.op === "remove_node") {
      const title = targetNode?.title ?? (typeof op.before?.title === "string" ? op.before.title : "");
      return title ? `${op.id} · ${title}` : op.id;
    }
    const srcTitle = nodeMap.get(op.source)?.title;
    const tgtTitle = nodeMap.get(op.target)?.title;
    return `${op.source}${srcTitle ? ` (${srcTitle})` : ""} → ${op.target}${tgtTitle ? ` (${tgtTitle})` : ""}`;
  }, [op, targetNode, nodeMap]);

  const cascadeInfo = useMemo(() => {
    if (op.op !== "remove_node" || !op.cascade || !graph) return null;
    const descendants = collectDescendants(graph.nodes, op.id);
    const removedIds = new Set([op.id, ...descendants.map((d) => d.id)]);
    const affectedEdges = graph.edges.filter(
      (e) => removedIds.has(e.source) || removedIds.has(e.target)
    );
    return { descendants, affectedEdges };
  }, [op, graph]);

  const handleCopyText = async (field: string, text: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedField(field);
      setTimeout(() => {
        setCopiedField((cur) => (cur === field ? null : cur));
      }, 1600);
    }
  };

  return (
    <section
      className={`tc-op-detail-pane ${fullscreen ? "tc-op-detail-pane-fullscreen" : ""}`}
      aria-label={`变更详情 #${index + 1}`}
    >
      <div className="tc-op-detail-header">
        <div className="tc-op-detail-title-wrap">
          <div className="tc-op-detail-badges">
            <FileText size={14} className="tc-op-detail-icon" />
            <span className="tc-op-detail-kicker">变更详情</span>
            <span className="tc-op-detail-num">#{index + 1}</span>
            <span className={`tc-op-badge ${heading.badgeClass}`}>{heading.badge}</span>
            {conflicted && <span className="tc-conflict-pill">冲突</span>}
          </div>
          <div className="tc-op-detail-target" title={detailSubtitle}>
            {detailSubtitle}
          </div>
        </div>

        <div className="tc-op-detail-actions">
          <div className="tc-op-detail-pager" aria-label="切换审查项">
            <button
              type="button"
              className="tc-icon-btn"
              title="上一项"
              disabled={index <= 0}
              onClick={() => onNavigateIndex(index - 1)}
            >
              <ChevronLeft size={15} />
            </button>
            <span className="tc-op-detail-counter">
              {index + 1} / {ops.length}
            </span>
            <button
              type="button"
              className="tc-icon-btn"
              title="下一项"
              disabled={index >= ops.length - 1}
              onClick={() => onNavigateIndex(index + 1)}
            >
              <ChevronRight size={15} />
            </button>
          </div>

          {heading.targetNodeId && (
            <button
              type="button"
              className="tc-tool-btn tc-tool-sm"
              title="在画布中定位并聚焦该节点"
              onClick={() => onJumpToNode(heading.targetNodeId!)}
            >
              <LocateFixed size={13} />
              <span>定位节点</span>
            </button>
          )}

          <button
            type="button"
            className="tc-icon-btn"
            title={fullscreen ? "退出全屏 (Esc)" : "全屏查看变更详情"}
            aria-label={fullscreen ? "退出全屏" : "全屏查看变更详情"}
            onClick={onToggleFullscreen}
          >
            {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>

          <button
            type="button"
            className="tc-icon-btn"
            title="关闭变更详情 (Esc)"
            aria-label="关闭变更详情"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>
      </div>

      <div className="tc-op-detail-toolbar">
        <div className="tc-op-detail-toolbar-left">
          {mode === "patch" && onToggleChecked && (
            <label className="tc-op-detail-check">
              <input
                type="checkbox"
                checked={Boolean(checked)}
                onChange={(e) => onToggleChecked(e.target.checked)}
              />
              <span>{checked ? "已勾选应用" : "未勾选（跳过）"}</span>
            </label>
          )}

          {group && (
            <span className="tc-op-deps">
              {group.kind === "required" ? "必需修改" : "可选建议"} · {group.goal}（整组 {group.opIndices.length} 项联动）
            </span>
          )}

          {deps.length > 0 && (
            <div className="tc-op-detail-dep-group">
              <Link2 size={11} />
              <span>依赖</span>
              {deps.map((depIdx) => (
                <button
                  key={depIdx}
                  type="button"
                  className="tc-op-detail-dep-chip"
                  onClick={() => onNavigateIndex(depIdx)}
                >
                  #{depIdx + 1}
                </button>
              ))}
            </div>
          )}

          {dependents.length > 0 && (
            <div className="tc-op-detail-dep-group tc-op-detail-dep-down">
              <GitBranch size={11} />
              <span>下游</span>
              {dependents.map((depIdx) => (
                <button
                  key={depIdx}
                  type="button"
                  className="tc-op-detail-dep-chip"
                  onClick={() => onNavigateIndex(depIdx)}
                >
                  #{depIdx + 1}
                </button>
              ))}
            </div>
          )}
        </div>

        {hasTextDiffField && (
          <div className="tc-diff-mode-toggle" role="group" aria-label="差异展示模式">
            <button
              type="button"
              className={`tc-diff-mode-btn ${textDiffView === "inline" ? "tc-diff-mode-active" : ""}`}
              onClick={() => setTextDiffView("inline")}
            >
              <Rows3 size={12} />
              <span>行内对比</span>
            </button>
            <button
              type="button"
              className={`tc-diff-mode-btn ${textDiffView === "split" ? "tc-diff-mode-active" : ""}`}
              onClick={() => setTextDiffView("split")}
            >
              <Columns2 size={12} />
              <span>左右对照</span>
            </button>
          </div>
        )}
      </div>

      <div className="tc-op-detail-body">
        {conflicted && conflictReason && (
          <div className="tc-review-warn-box tc-review-conflict-box">
            <ShieldAlert size={15} />
            <span>{conflictReason}</span>
          </div>
        )}

        {op.op === "update_node" && (
          <div className="tc-diff-fields">
            {updateRows.length === 0 ? (
              <div className="tc-diff-empty">该操作不包含字段变更。</div>
            ) : (
              updateRows.map((row) => {
                const label = OP_FIELD_LABELS[row.field] ?? row.field;
                const isMetrics = row.field === "metrics";
                const isAttachments = row.field === "attachments";
                const isText =
                  !isMetrics &&
                  !isAttachments &&
                  row.field !== "linkedGraph" &&
                  isLongTextField(row.field, row.before, row.after);

                const textStats = isText ? computeTextDiff(row.before, row.after).stats : null;
                const afterString =
                  typeof row.after === "string" ? normalizeMultilineText(row.after) : "";

                const changeTag = row.isUnset
                  ? { text: "清空字段", cls: "tc-diff-tag-del" }
                  : row.before === null || row.before === undefined || row.before === ""
                    ? { text: "新增内容", cls: "tc-diff-tag-add" }
                    : { text: "字段修改", cls: "tc-diff-tag-mod" };

                return (
                  <div key={row.field} className="tc-diff-field-card">
                    <div className="tc-diff-field-head">
                      <div className="tc-diff-field-head-left">
                        <span className="tc-diff-field-title">{label}</span>
                        <span className={`tc-diff-tag ${changeTag.cls}`}>{changeTag.text}</span>
                        {textStats && (
                          <span className="tc-diff-stats">
                            <span>
                              {textStats.beforeChars} → {textStats.afterChars} 字
                            </span>
                            {textStats.addedChars > 0 && (
                              <span className="tc-diff-stat-add">+{textStats.addedChars}</span>
                            )}
                            {textStats.removedChars > 0 && (
                              <span className="tc-diff-stat-del">-{textStats.removedChars}</span>
                            )}
                          </span>
                        )}
                      </div>
                      {isText && afterString && (
                        <button
                          type="button"
                          className="tc-btn tc-btn-sm tc-btn-ghost"
                          onClick={() => void handleCopyText(row.field, afterString)}
                        >
                          {copiedField === row.field ? <Check size={12} /> : <Copy size={12} />}
                          <span>{copiedField === row.field ? "已复制" : "复制新值"}</span>
                        </button>
                      )}
                    </div>

                    <div className="tc-diff-field-body">
                      {isText ? (
                        <TextDiffBlock
                          before={row.before}
                          after={row.after}
                          viewMode={textDiffView}
                        />
                      ) : isMetrics ? (
                        <MetricsDiffBlock before={row.before} after={row.after} />
                      ) : isAttachments ? (
                        <AttachmentsDiffBlock before={row.before} after={row.after} />
                      ) : (
                        <div className="tc-diff-scalar-row">
                          <div className="tc-diff-scalar-side">
                            <span className="tc-diff-scalar-cap">原值</span>
                            <span className="tc-op-before tc-diff-scalar-val">
                              {formatScalarDetail(row.field, row.before, nodeMap)}
                            </span>
                          </div>
                          <ArrowRight size={14} className="tc-op-arrow" />
                          <div className="tc-diff-scalar-side">
                            <span className="tc-diff-scalar-cap">新值</span>
                            <span className="tc-op-after tc-diff-scalar-val">
                              {formatScalarDetail(row.field, row.after, nodeMap)}
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {op.op === "add_node" && (
          <div className="tc-diff-fields">
            {op.after !== undefined && (
              <div className="tc-diff-info-strip">
                插入排序位置：
                <strong>
                  {op.after === null
                    ? "同级首位"
                    : `位于 ${formatNodeRef(op.after, nodeMap, "")} 之后`}
                </strong>
              </div>
            )}
            <NodeSnapshotView node={op.node} nodeMap={nodeMap} tone="add" />
          </div>
        )}

        {op.op === "remove_node" && (
          <div className="tc-diff-fields">
            <div
              className={`tc-review-warn-box ${op.cascade ? "tc-review-conflict-box" : ""}`}
            >
              <ShieldAlert size={14} />
              <span>
                {op.cascade
                  ? "级联删除模式：将一并删除该节点、其全部子孙节点以及所有关联连线。"
                  : "拆散容器模式：仅删除该节点及直连边，子节点将保留并上移至上级容器。"}
              </span>
            </div>

            <NodeSnapshotView
              node={{
                ...(baseNodeMap.get(op.id) ?? {}),
                id: op.id,
                ...(typeof op.before?.title === "string" && !baseNodeMap.has(op.id)
                  ? { title: op.before.title }
                  : {}),
                ...(typeof op.before?.type === "string" && !baseNodeMap.has(op.id)
                  ? { type: op.before.type as Node["type"] }
                  : {})
              }}
              nodeMap={baseNodeMap}
              tone="remove"
            />

            {cascadeInfo &&
              (cascadeInfo.descendants.length > 0 || cascadeInfo.affectedEdges.length > 0) && (
                <div className="tc-diff-field-card">
                  <div className="tc-diff-field-head">
                    <span className="tc-diff-field-title">
                      级联波及范围（{cascadeInfo.descendants.length} 个子节点，
                      {cascadeInfo.affectedEdges.length} 条关联边）
                    </span>
                  </div>
                  <div className="tc-diff-field-body">
                    {cascadeInfo.descendants.length > 0 && (
                      <div className="tc-diff-struct-list">
                        {cascadeInfo.descendants.map((d) => (
                          <div key={d.id} className="tc-diff-struct-row tc-diff-struct-removed">
                            <span className="tc-diff-struct-sign">-</span>
                            <code>{d.id}</code>
                            <span>{d.title}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
          </div>
        )}

        {(op.op === "add_edge" || op.op === "remove_edge") && (
          <div className="tc-diff-fields">
            <div className="tc-diff-field-card">
              <div className="tc-diff-field-head">
                <span className="tc-diff-field-title">
                  {op.op === "add_edge"
                    ? op.before?.exists
                      ? "更新连线类型"
                      : "新增连线"
                    : "移除连线"}
                </span>
              </div>
              <div className="tc-diff-field-body">
                <div className="tc-diff-edge-box">
                  <div className="tc-diff-edge-endpoint">
                    <span className="tc-diff-scalar-cap">起点 (source)</span>
                    <strong>{formatNodeRef(op.source, nodeMap, op.source)}</strong>
                  </div>
                  <ArrowRight size={16} className="tc-op-arrow" />
                  <div className="tc-diff-edge-endpoint">
                    <span className="tc-diff-scalar-cap">终点 (target)</span>
                    <strong>{formatNodeRef(op.target, nodeMap, op.target)}</strong>
                  </div>
                </div>

                {op.op === "add_edge" && (
                  <div className="tc-diff-edge-meta">
                    {op.before?.exists ? (
                      <>
                        <span>连线类型：</span>
                        <span className="tc-op-before">
                          {EDGE_KIND_LABELS[(op.before.kind as EdgeKind) ?? "flow"] ??
                            String(op.before.kind ?? "flow")}
                        </span>
                        <span className="tc-op-arrow">→</span>
                        <span className="tc-op-after">
                          {EDGE_KIND_LABELS[op.kind ?? "flow"]}
                        </span>
                      </>
                    ) : (
                      <>
                        <span>连线类型：</span>
                        <span className="tc-op-after">{EDGE_KIND_LABELS[op.kind ?? "flow"]}</span>
                      </>
                    )}
                  </div>
                )}

                {op.op === "remove_edge" && op.before?.kind !== undefined && (
                  <div className="tc-diff-edge-meta">
                    <span>原连线类型：</span>
                    <span className="tc-op-before">
                      {EDGE_KIND_LABELS[(op.before.kind as EdgeKind) ?? "flow"] ??
                        String(op.before.kind)}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
