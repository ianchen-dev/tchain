import { memo, useLayoutEffect, useRef } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { normalizeMultilineText, type RenderNode, type ViewMode } from "@tchain/core";
import { BookmarkCheck, ChevronUp, Maximize2, Paperclip } from "lucide-react";
import { NODE_TYPE_META, STATUS_META } from "./statusMeta.js";
import { getContainerPadding } from "../layout/sizing.js";
import { LinkedGraphPortal } from "./LinkedGraphPortal.js";

export interface ContainerNodeData extends Record<string, unknown> {
  renderNode: RenderNode;
  view: ViewMode;
  connectable?: boolean;
  diffState?: "added" | "modified";
  statusTransition?: { before: string; after: string };
  diffTooltip?: string;
  layoutHash: string;
  onMeasureHeight: (id: string, layoutHash: string, height: number) => void;
  onToggleCollapse: (id: string) => void;
  onDrillInto: (id: string) => void;
  onOpenFirstAttachment: (id: string) => void;
}

export const ContainerNode = memo(function ContainerNode(props: NodeProps) {
  const data = props.data as ContainerNodeData;
  const {
    renderNode: rn,
    view,
    connectable,
    diffState,
    statusTransition,
    diffTooltip,
    layoutHash,
    onMeasureHeight,
    onToggleCollapse,
    onDrillInto,
    onOpenFirstAttachment
  } = data;
  const { node, effectiveStatus, dimmed, focusRole } = rn;
  const statusMeta = STATUS_META[effectiveStatus];
  const typeMeta = NODE_TYPE_META[node.type];
  const isReport = view === "report";
  const isSpine = view === "spine";
  const spineMeta = isSpine ? rn.spineMeta : undefined;
  const hasSpineBadges = Boolean(
    spineMeta &&
      (spineMeta.decisionIds.length > 0 ||
        spineMeta.pendingRecordCount > 0 ||
        spineMeta.retentionReason === "implemented_target" ||
        spineMeta.retentionReason === "decision_carrier" ||
        spineMeta.hiddenExecutionCount > 0)
  );
  const attachCount = node.attachments?.length ?? 0;

  const classes = [
    "tc-container",
    `tc-container-depth-${Math.min(rn.depth, 3)}`,
    `tc-status-${effectiveStatus}`,
    isReport ? "tc-container-report" : "",
    isSpine ? "tc-container-spine" : "",
    dimmed ? "tc-dimmed" : "",
    focusRole !== "none" ? `tc-focus-${focusRole}` : "",
    props.selected ? "tc-selected" : "",
    diffState === "added" ? "tc-diff-added" : "",
    diffState === "modified" ? "tc-diff-modified" : ""
  ]
    .filter(Boolean)
    .join(" ");

  const handleClass = connectable ? "tc-handle-connect" : "tc-handle-hidden";
  const headingRef = useRef<HTMLDivElement>(null);
  const estimatedTop = getContainerPadding(rn, view).top;

  useLayoutEffect(() => {
    const heading = headingRef.current;
    if (!heading) return;
    const measure = () => {
      // Reserve space between the entire heading and the first child node.
      const height = heading.offsetHeight + (isReport ? 24 : 16);
      if (height > estimatedTop) onMeasureHeight(rn.id, layoutHash, height);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(heading);
    return () => observer.disconnect();
  }, [rn.id, layoutHash, isReport, estimatedTop, onMeasureHeight]);

  return (
    <div
      className={classes}
      data-node-id={node.id}
      data-spine-retention={spineMeta?.retentionReason}
      title={diffTooltip}
      style={{
        width: "100%",
        height: "100%",
        ["--status-accent" as string]: statusMeta.accent
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onDrillInto(rn.id);
      }}
    >
      <Handle
        type="target"
        position={Position.Top}
        className={handleClass}
        isConnectable={Boolean(connectable)}
      />

      <div ref={headingRef} className="tc-container-heading">
        <div className="tc-container-header">
          <div className="tc-container-title-group">
            <div className="tc-container-badges">
              <span
                className="tc-type-badge"
                style={{ background: typeMeta.badgeBg, color: typeMeta.badgeText }}
              >
                {typeMeta.label}
              </span>
              <span className="tc-id-badge" title={node.id}>{node.id}</span>
            </div>
            <span className={`tc-container-title ${effectiveStatus === "discarded" ? "tc-strike" : ""}`}>
              {node.title}
            </span>
          </div>

          <div className="tc-container-actions">
            <span
              className="tc-status-pill"
              style={{
                background: statusMeta.bg,
                color: statusMeta.text,
                borderColor: statusMeta.border
              }}
            >
              {statusMeta.shortLabel}
            </span>
            {attachCount > 0 && (
              <button
                type="button"
                className="tc-icon-chip"
                title={`查看 ${attachCount} 份关联文档`}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenFirstAttachment(rn.id);
                }}
              >
                <Paperclip size={11} />
                <span>{attachCount}</span>
              </button>
            )}
            <button
              type="button"
              className="tc-icon-btn"
              title="折叠容器"
              onClick={(e) => {
                e.stopPropagation();
                onToggleCollapse(rn.id);
              }}
            >
              <ChevronUp size={13} />
            </button>
            <button
              type="button"
              className="tc-icon-btn"
              title="钻入此容器（也可双击标题栏）"
              onClick={(e) => {
                e.stopPropagation();
                onDrillInto(rn.id);
              }}
            >
              <Maximize2 size={12} />
            </button>
          </div>
          {(diffState || node.linkedGraph || hasSpineBadges) && (
            <div className="tc-container-secondary-badges">
              {diffState === "added" && <span className="tc-diff-pill tc-diff-pill-add">+ 新增</span>}
              {diffState === "modified" && (
                <span className="tc-diff-pill tc-diff-pill-mod">
                  {statusTransition
                    ? `${statusTransition.before} → ${statusTransition.after}`
                    : "已修改"}
                </span>
              )}
              {spineMeta && spineMeta.decisionIds.length > 0 && (
                <span
                  className="tc-spine-badge tc-spine-badge-decision"
                  data-spine-decisions={spineMeta.decisionIds.length}
                  title={`关联 ${spineMeta.decisionIds.length} 项已审决定（点击查看侧栏演进）`}
                >
                  <BookmarkCheck size={11} />
                  <span>{spineMeta.decisionIds.length} 决定</span>
                </span>
              )}
              {spineMeta?.retentionReason === "implemented_target" && (
                <span
                  className="tc-spine-badge tc-spine-badge-impl"
                  title="有效决定实施组直接新增的落实节点"
                >
                  落实节点
                </span>
              )}
              {spineMeta?.retentionReason === "decision_carrier" && (
                <span
                  className="tc-spine-badge tc-spine-badge-carrier"
                  title="有效决定承载节点"
                >
                  决定承载
                </span>
              )}
              {spineMeta && spineMeta.pendingRecordCount > 0 && (
                <span
                  className="tc-spine-badge tc-spine-badge-pending"
                  data-spine-pending={spineMeta.pendingRecordCount}
                  title={`有 ${spineMeta.pendingRecordCount} 条待审记录`}
                >
                  待审 {spineMeta.pendingRecordCount}
                </span>
              )}
              {spineMeta && spineMeta.hiddenExecutionCount > 0 && (
                <span
                  className="tc-spine-badge tc-spine-badge-hidden-exec"
                  title={`脉络视图下默认隐藏该容器内 ${spineMeta.hiddenExecutionCount} 个纯执行步骤（双击钻入可查看）`}
                >
                  隐藏 {spineMeta.hiddenExecutionCount} 执行步骤
                </span>
              )}
              {node.linkedGraph && <LinkedGraphPortal node={node} effectiveStatus={effectiveStatus} compact />}
            </div>
          )}
        </div>

        {((node.metrics && node.metrics.length > 0) || (isReport && node.conclusion)) && (
          <div className="tc-container-subbar">
            {node.metrics && node.metrics.length > 0 && (
              <div className="tc-metrics-row">
                {node.metrics.map((m, idx) => (
                  <span key={idx} className={`tc-metric-pill tc-metric-${m.tone ?? "neutral"}`}>
                    <span className="tc-metric-label">{m.label}</span>
                    <span className="tc-metric-val">{m.value}</span>
                  </span>
                ))}
              </div>
            )}
            {isReport && node.conclusion && (
              <div className="tc-container-conclusion">
                {normalizeMultilineText(node.conclusion)}
              </div>
            )}
          </div>
        )}
      </div>

      <Handle
        type="source"
        position={Position.Bottom}
        className={handleClass}
        isConnectable={Boolean(connectable)}
      />
    </div>
  );
});
