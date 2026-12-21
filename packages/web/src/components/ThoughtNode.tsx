import { memo, useLayoutEffect, useRef } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { normalizeMultilineText, type RenderNode, type ViewMode } from "@tchain/core";
import {
  BookmarkCheck,
  Check,
  ChevronDown,
  Maximize2,
  Paperclip
} from "lucide-react";
import { NODE_TYPE_META, STATUS_META } from "./statusMeta.js";
import { StatusIcon } from "./StatusIcon.js";
import type { NodeLaneHighlight } from "./taskLaneTheme.js";
import { LinkedGraphPortal } from "./LinkedGraphPortal.js";
import { useWorkbenchStore } from "../store.js";
import type { AgentSessionRecord } from "../api.js";
import {
  formatAgentShortLabel,
  formatSessionElapsed,
  formatSessionStatusLabel
} from "../utils/runtimeSessions.js";

export interface ThoughtNodeData extends Record<string, unknown> {
  renderNode: RenderNode;
  view: ViewMode;
  selected: boolean;
  connectable?: boolean;
  diffState?: "added" | "modified";
  statusTransition?: { before: string; after: string };
  diffTooltip?: string;
  laneHighlight?: NodeLaneHighlight;
  compactSwimlane?: boolean;
  liveSessions?: AgentSessionRecord[];
  layoutHash: string;
  onMeasureHeight: (id: string, layoutHash: string, height: number) => void;
  onToggleCollapse: (id: string) => void;
  onDrillInto: (id: string) => void;
  onOpenFirstAttachment: (id: string) => void;
}

export const ThoughtNode = memo(function ThoughtNode(props: NodeProps) {
  const data = props.data as ThoughtNodeData;
  const {
    renderNode: rn,
    view,
    connectable,
    diffState,
    statusTransition,
    diffTooltip,
    laneHighlight,
    compactSwimlane,
    liveSessions,
    layoutHash,
    onMeasureHeight,
    onToggleCollapse,
    onDrillInto,
    onOpenFirstAttachment
  } = data;
  const { node, effectiveStatus, dimmed, focusRole, isCollapsed, isContainer } = rn;
  const statusMeta = STATUS_META[effectiveStatus];
  const typeMeta = NODE_TYPE_META[node.type];
  const isReport = view === "report";
  const isSpine = view === "spine";
  const spineMeta = isSpine ? rn.spineMeta : undefined;
  const isHiddenExecContainerCard = Boolean(
    isSpine && isContainer && !isCollapsed && (spineMeta?.hiddenExecutionCount ?? 0) > 0
  );
  const hasSpineBadges = Boolean(
    spineMeta &&
      (spineMeta.decisionIds.length > 0 ||
        spineMeta.pendingRecordCount > 0 ||
        spineMeta.retentionReason === "implemented_target" ||
        spineMeta.retentionReason === "decision_carrier")
  );
  const attachCount = node.attachments?.length ?? 0;
  const displayConclusion = node.conclusion ? normalizeMultilineText(node.conclusion) : undefined;
  const displayDescription = node.description ? normalizeMultilineText(node.description) : undefined;
  const displayStatusNote = node.statusNote ? normalizeMultilineText(node.statusNote) : undefined;

  const classes = [
    "tc-card",
    `tc-status-${effectiveStatus}`,
    isReport ? "tc-card-report" : "",
    isSpine ? "tc-card-spine" : "",
    spineMeta?.isShelvedCollapsedCard ? "tc-card-spine-shelved" : "",
    spineMeta?.retentionReason === "implemented_target" ? "tc-card-spine-implemented" : "",
    isCollapsed ? "tc-card-collapsed" : "",
    dimmed || laneHighlight?.dimmed ? "tc-dimmed" : "",
    focusRole !== "none" ? `tc-focus-${focusRole}` : "",
    laneHighlight ? "tc-lane-card" : "",
    laneHighlight?.isDoneLane ? "tc-lane-card-done" : "",
    laneHighlight?.focused ? "tc-lane-card-focused" : "",
    compactSwimlane ? "tc-card-swimlane" : "",
    props.selected ? "tc-selected" : "",
    diffState === "added" ? "tc-diff-added" : "",
    diffState === "modified" ? "tc-diff-modified" : ""
  ]
    .filter(Boolean)
    .join(" ");

  const activeCount = rn.statusSummary.active ?? 0;
  const doneCount = rn.statusSummary.done ?? 0;
  const todoCount = rn.statusSummary.todo ?? 0;
  const blockedCount = rn.statusSummary.blocked ?? 0;
  const parkedCount = rn.statusSummary.parked ?? 0;
  const discardedCount = rn.statusSummary.discarded ?? 0;
  const handleClass = connectable ? "tc-handle-connect" : "tc-handle-hidden";
  const cardRef = useRef<HTMLDivElement>(null);

  const visibleLiveSessions =
    !isReport && !isSpine && liveSessions && liveSessions.length > 0 ? liveSessions : null;
  const primaryLive = visibleLiveSessions?.[0] ?? null;
  const hasWaitingLive = Boolean(visibleLiveSessions?.some((s) => s.status === "waiting_user"));
  const liveTooltip = visibleLiveSessions
    ? visibleLiveSessions
        .map((s) => {
          const detail =
            s.status === "waiting_user" && s.waitingReason
              ? s.waitingReason
              : s.activity || s.title || "运行中";
          const elapsed = formatSessionElapsed(s.startedAt);
          return `${formatAgentShortLabel(s.agent)} · ${formatSessionStatusLabel(s.status)}：${detail}${
            elapsed ? `（已持续 ${elapsed}）` : ""
          }`;
        })
        .join("\n")
    : undefined;

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const measure = () => {
      // offsetHeight ignores canvas zoom; only grow beyond the current ELK box.
      const height = card.offsetHeight;
      if (height > Math.ceil(props.height ?? 0)) {
        onMeasureHeight(rn.id, layoutHash, height);
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    return () => observer.disconnect();
  }, [rn.id, layoutHash, props.height, onMeasureHeight]);

  return (
    <div
      ref={cardRef}
      className={classes}
      data-node-id={node.id}
      data-spine-retention={spineMeta?.retentionReason}
      data-spine-shelved-card={spineMeta?.isShelvedCollapsedCard ? "true" : undefined}
      title={
        laneHighlight
          ? `${diffTooltip ? `${diffTooltip}\n` : ""}任务线 #${laneHighlight.laneIndex}：${laneHighlight.laneTitle}`
          : diffTooltip
      }
      style={{
        width: "100%",
        minHeight: "100%",
        ["--status-accent" as string]: laneHighlight ? laneHighlight.color.accent : statusMeta.accent,
        ...(laneHighlight
          ? {
              ["--lane-accent" as string]: laneHighlight.color.accent,
              ["--lane-border" as string]: laneHighlight.color.border,
              ["--lane-tint" as string]: laneHighlight.color.tint,
              ["--lane-glow" as string]: laneHighlight.color.glow
            }
          : {})
      }}
      onDoubleClick={(e) => {
        if (isContainer) {
          e.stopPropagation();
          onDrillInto(rn.id);
        } else if (node.linkedGraph) {
          e.stopPropagation();
          void useWorkbenchStore.getState().openLinkedGraph(node.id);
        }
      }}
    >
      <Handle
        type="target"
        position={Position.Top}
        className={handleClass}
        isConnectable={Boolean(connectable)}
      />
      <Handle
        type="target"
        position={Position.Left}
        id="left-t"
        className={handleClass}
        isConnectable={Boolean(connectable)}
      />

      <div className="tc-card-header">
        <div className="tc-card-badges">
          {laneHighlight && (
            <span
              className="tc-lane-pill"
              style={{
                background: laneHighlight.color.accent,
                color: laneHighlight.color.badgeText
              }}
              title={`任务线 #${laneHighlight.laneIndex}：${laneHighlight.laneTitle}`}
            >
              <span>#{laneHighlight.laneIndex}</span>
              {laneHighlight.isDoneLane && <Check size={9} strokeWidth={3} />}
            </span>
          )}
          <span
            className="tc-type-badge"
            style={{ background: typeMeta.badgeBg, color: typeMeta.badgeText }}
          >
            {typeMeta.label}
          </span>
          <span className="tc-id-badge">{node.id}</span>
          <span
            className="tc-status-pill"
            style={{
              background: statusMeta.bg,
              color: statusMeta.text,
              borderColor: statusMeta.border
            }}
          >
            <StatusIcon status={effectiveStatus} />
            <span>{statusMeta.shortLabel}</span>
          </span>
          {diffState === "added" && <span className="tc-diff-pill tc-diff-pill-add">+ 新增</span>}
          {diffState === "modified" && (
            <span className="tc-diff-pill tc-diff-pill-mod">
              {statusTransition
                ? `${statusTransition.before} → ${statusTransition.after}`
                : "已修改"}
            </span>
          )}
        </div>

        <div className="tc-card-actions">
          {visibleLiveSessions && primaryLive && (
            <span
              className={`tc-live-pill ${
                hasWaitingLive ? "tc-live-pill-waiting" : "tc-live-pill-working"
              }`}
              title={liveTooltip}
            >
              <span
                className={`tc-live-dot ${
                  hasWaitingLive ? "tc-live-dot-waiting" : "tc-live-dot-working"
                }`}
              />
              <span>
                {hasWaitingLive
                  ? visibleLiveSessions.length > 1
                    ? `等确认 (${visibleLiveSessions.length})`
                    : "等确认"
                  : visibleLiveSessions.length > 1
                    ? `${formatAgentShortLabel(primaryLive.agent)} +${visibleLiveSessions.length - 1}`
                    : formatAgentShortLabel(primaryLive.agent)}
              </span>
            </span>
          )}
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
          {isCollapsed && (
            <>
              <button
                type="button"
                className="tc-icon-btn"
                title="展开容器"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleCollapse(rn.id);
                }}
              >
                <ChevronDown size={13} />
              </button>
              <button
                type="button"
                className="tc-icon-btn"
                title="双击或点击钻入子图"
                onClick={(e) => {
                  e.stopPropagation();
                  onDrillInto(rn.id);
                }}
              >
                <Maximize2 size={12} />
              </button>
            </>
          )}
          {isHiddenExecContainerCard && (
            <button
              type="button"
              className="tc-icon-btn"
              title="双击或点击钻入查看执行步骤"
              onClick={(e) => {
                e.stopPropagation();
                onDrillInto(rn.id);
              }}
            >
              <Maximize2 size={12} />
            </button>
          )}
        </div>
      </div>

      {hasSpineBadges && spineMeta && (
        <div className="tc-spine-badge-row">
          {spineMeta.decisionIds.length > 0 && (
            <span
              className="tc-spine-badge tc-spine-badge-decision"
              data-spine-decisions={spineMeta.decisionIds.length}
              title={
                spineMeta.liftedDecisionIds.length > 0 &&
                spineMeta.liftedDecisionIds.length === spineMeta.decisionIds.length
                  ? `折叠子树含 ${spineMeta.decisionIds.length} 项已审决定（展开查看详情）`
                  : `关联 ${spineMeta.decisionIds.length} 项已审决定（点击查看侧栏演进）`
              }
            >
              <BookmarkCheck size={11} />
              <span>{spineMeta.decisionIds.length} 决定</span>
            </span>
          )}
          {spineMeta.retentionReason === "implemented_target" && (
            <span
              className="tc-spine-badge tc-spine-badge-impl"
              title="有效决定实施组直接新增的落实节点"
            >
              落实节点
            </span>
          )}
          {spineMeta.retentionReason === "decision_carrier" && (
            <span
              className="tc-spine-badge tc-spine-badge-carrier"
              title="有效决定承载节点"
            >
              决定承载
            </span>
          )}
          {spineMeta.pendingRecordCount > 0 && (
            <span
              className="tc-spine-badge tc-spine-badge-pending"
              data-spine-pending={spineMeta.pendingRecordCount}
              title={`有 ${spineMeta.pendingRecordCount} 条待审记录`}
            >
              待审 {spineMeta.pendingRecordCount}
            </span>
          )}
        </div>
      )}

      <div className={`tc-card-title ${effectiveStatus === "discarded" ? "tc-strike" : ""}`}>
        {node.title}
      </div>

      {displayConclusion && (
        <div className="tc-card-conclusion" title={displayConclusion}>
          {displayConclusion}
        </div>
      )}

      {!displayConclusion && isCollapsed && displayDescription && !isReport && (
        <div className="tc-card-desc" title={displayDescription}>
          {displayDescription}
        </div>
      )}

      {!displayConclusion &&
        displayStatusNote &&
        (effectiveStatus === "blocked" ||
          effectiveStatus === "parked" ||
          effectiveStatus === "discarded") && (
          <div className="tc-card-note" title={displayStatusNote}>
            {displayStatusNote}
          </div>
        )}

      {node.metrics && node.metrics.length > 0 && (
        <div className="tc-metrics-row">
          {(compactSwimlane ? node.metrics.slice(0, 2) : node.metrics).map((m, idx) => (
            <span key={idx} className={`tc-metric-pill tc-metric-${m.tone ?? "neutral"}`}>
              <span className="tc-metric-label">{m.label}</span>
              <span className="tc-metric-val">{m.value}</span>
            </span>
          ))}
          {compactSwimlane && node.metrics.length > 2 && (
            <span className="tc-metric-pill tc-metric-neutral" title={`共 ${node.metrics.length} 项指标，点击查看详情`}>
              <span className="tc-metric-val">+{node.metrics.length - 2}</span>
            </span>
          )}
        </div>
      )}

      {isCollapsed && (
        <div className="tc-collapsed-footer">
          <span className="tc-collapsed-count">
            {spineMeta?.isShelvedCollapsedCard
              ? `${effectiveStatus === "discarded" ? "已否决折叠卡" : "已搁置折叠卡"} · ${rn.descendantCount} 子节点`
              : `已折叠 · ${rn.descendantCount} 个子节点`}
          </span>
          <div className="tc-collapsed-stats">
            {activeCount > 0 && <span className="tc-mini-dot active">{activeCount} 进行中</span>}
            {blockedCount > 0 && <span className="tc-mini-dot blocked">{blockedCount} 阻塞</span>}
            {doneCount > 0 && <span className="tc-mini-dot done">{doneCount} 完成</span>}
            {todoCount > 0 && <span className="tc-mini-dot todo">{todoCount} 待办</span>}
            {parkedCount > 0 && <span className="tc-mini-dot parked">{parkedCount} 搁置</span>}
            {discardedCount > 0 && <span className="tc-mini-dot discarded">{discardedCount} 否决</span>}
            {spineMeta?.isShelvedCollapsedCard && (
              <button
                type="button"
                className="tc-spine-expand-link"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleCollapse(rn.id);
                }}
              >
                展开
              </button>
            )}
          </div>
        </div>
      )}

      {isHiddenExecContainerCard && spineMeta && (
        <div className="tc-collapsed-footer tc-spine-hidden-footer">
          <span className="tc-collapsed-count">
            已隐藏 {spineMeta.hiddenExecutionCount} 个执行步骤
          </span>
          <button
            type="button"
            className="tc-spine-expand-link"
            onClick={(e) => {
              e.stopPropagation();
              onDrillInto(rn.id);
            }}
          >
            钻入查看
          </button>
        </div>
      )}

      {node.linkedGraph && <LinkedGraphPortal node={node} effectiveStatus={effectiveStatus} />}

      <Handle
        type="source"
        position={Position.Bottom}
        className={handleClass}
        isConnectable={Boolean(connectable)}
      />
      <Handle
        type="source"
        position={Position.Right}
        id="right-s"
        className={handleClass}
        isConnectable={Boolean(connectable)}
      />
    </div>
  );
});
