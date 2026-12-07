import { memo } from "react";
import type { TaskLaneItem, TaskLanesResult } from "@tchain/core";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Crosshair,
  RotateCcw,
  Rows3,
  X
} from "lucide-react";
import { getTaskLaneColor } from "./taskLaneTheme.js";

interface TaskLaneLegendProps {
  result: TaskLanesResult;
  activeLaneIndex: number | null;
  hoveredLaneIndex: number | null;
  collapsed: boolean;
  onToggleCollapsed: (collapsed: boolean) => void;
  onToggleFilter: (laneIndex: number) => void;
  onHoverLane: (laneIndex: number | null) => void;
  onLocateLane: (lane: TaskLaneItem) => void;
  onClose: () => void;
}

function formatLaneStatusTag(lane: TaskLaneItem): { text: string; tone: string } {
  switch (lane.kind) {
    case "done":
      return { text: "已完结", tone: "done" };
    case "active":
      return { text: "进行中", tone: "active" };
    case "ready":
      return { text: "可立即开工", tone: "ready" };
    case "blocked":
      return { text: "阻塞中", tone: "blocked" };
    case "join":
      return { text: "汇合收口", tone: "join" };
    case "waiting": {
      const waits =
        lane.blockedByLaneIndices.length > 0
          ? `等 ${lane.blockedByLaneIndices.slice(0, 2).map((i) => `#${i}`).join("/")}${
              lane.blockedByLaneIndices.length > 2 ? "…" : ""
            }`
          : "待上游";
      return { text: waits, tone: "waiting" };
    }
  }
}

function formatLaneProgress(lane: TaskLaneItem): string {
  const { total, done, active, blocked, todo } = lane.counts;
  if (lane.kind === "done") {
    return `${done}/${total} 完成`;
  }
  const parts: string[] = [];
  if (done > 0) parts.push(`${done} 完`);
  if (active > 0) parts.push(`${active} 行`);
  if (blocked > 0) parts.push(`${blocked} 阻`);
  if (todo > 0) parts.push(`${todo} 待`);
  return parts.join(" · ");
}

export const TaskLaneLegend = memo(function TaskLaneLegend({
  result,
  activeLaneIndex,
  hoveredLaneIndex,
  collapsed,
  onToggleCollapsed,
  onToggleFilter,
  onHoverLane,
  onLocateLane,
  onClose
}: TaskLaneLegendProps) {
  const { lanes, summary } = result;
  const focusedLane = hoveredLaneIndex ?? activeLaneIndex;

  if (collapsed) {
    return (
      <aside
        className="tc-lane-hud tc-lane-hud-collapsed tc-lane-hud-right"
        aria-label="泳道任务线图例"
      >
        <button
          type="button"
          className="tc-lane-hud-pill"
          onClick={() => onToggleCollapsed(false)}
          title="展开泳道任务线悬浮图例"
        >
          <Rows3 size={13} />
          <strong>{summary.totalLanes} 条泳道</strong>
          <span className="tc-lane-hud-sep">·</span>
          <span>可并行 {summary.launchableNowCount} 项</span>
          <span className="tc-lane-hud-sep">·</span>
          <span>关键链 {summary.maxCriticalPathLength} 跳</span>
          {activeLaneIndex !== null && (
            <>
              <span className="tc-lane-hud-sep">·</span>
              <span className="tc-lane-hud-filter-chip">仅看 #{activeLaneIndex}</span>
            </>
          )}
          <ChevronDown size={13} />
        </button>
      </aside>
    );
  }

  return (
    <aside className="tc-lane-hud tc-lane-hud-right" aria-label="泳道任务线图例">
      <div className="tc-lane-hud-header">
        <div className="tc-lane-hud-title-row">
          <span className="tc-lane-hud-icon">
            <Rows3 size={13} />
          </span>
          <div className="tc-lane-hud-title-wrap">
            <span className="tc-lane-hud-title">泳道任务线总览</span>
            {result.scope && (
              <span className="tc-lane-hud-scope" title={result.scope.title}>
                范围：{result.scope.nodeId}
              </span>
            )}
          </div>
          <div className="tc-lane-hud-actions">
            {activeLaneIndex !== null && (
              <button
                type="button"
                className="tc-lane-hud-reset"
                title="清除筛选，显示全部泳道"
                onClick={() => onToggleFilter(activeLaneIndex)}
              >
                <RotateCcw size={11} />
                <span>全部</span>
              </button>
            )}
            <button
              type="button"
              className="tc-icon-btn tc-lane-hud-btn"
              title="收起悬浮图例"
              onClick={() => onToggleCollapsed(true)}
            >
              <ChevronUp size={13} />
            </button>
            <button
              type="button"
              className="tc-icon-btn tc-lane-hud-btn"
              title="退出泳道排布"
              onClick={onClose}
            >
              <X size={13} />
            </button>
          </div>
        </div>

        <div className="tc-lane-hud-metrics">
          <div className="tc-lane-metric">
            <span className="tc-lane-metric-num">{summary.activeOrPendingLanes}</span>
            <span className="tc-lane-metric-lbl">
              待推进线{summary.doneLanes > 0 ? ` (+${summary.doneLanes} 完结)` : ""}
            </span>
          </div>
          <div className="tc-lane-metric">
            <span className="tc-lane-metric-num tc-lane-metric-accent">
              {summary.launchableNowCount}
            </span>
            <span className="tc-lane-metric-lbl">此刻可并行</span>
          </div>
          <div className="tc-lane-metric">
            <span className="tc-lane-metric-num">{summary.maxCriticalPathLength}</span>
            <span className="tc-lane-metric-lbl">关键链跳数</span>
          </div>
        </div>
      </div>

      {lanes.length === 0 ? (
        <div className="tc-lane-hud-empty">当前范围内暂无可分线的任务节点</div>
      ) : (
        <ul className="tc-lane-list" onMouseLeave={() => onHoverLane(null)}>
          {lanes.map((lane) => {
            const color = getTaskLaneColor(lane.laneIndex);
            const isSelected = activeLaneIndex === lane.laneIndex;
            const isDimmed = focusedLane !== null && focusedLane !== lane.laneIndex;
            const statusTag = formatLaneStatusTag(lane);
            const donePct =
              lane.counts.total > 0
                ? Math.round((lane.counts.done / lane.counts.total) * 100)
                : 0;

            return (
              <li
                key={lane.id}
                className={`tc-lane-row ${isSelected ? "tc-lane-row-active" : ""} ${
                  isDimmed ? "tc-lane-row-dimmed" : ""
                } ${lane.kind === "done" ? "tc-lane-row-done" : ""}`}
                onMouseEnter={() => onHoverLane(lane.laneIndex)}
              >
                <button
                  type="button"
                  className="tc-lane-row-main"
                  onClick={() => onToggleFilter(lane.laneIndex)}
                  title={`${lane.title}\n包含节点：${lane.nodeIds.join("、")}\n点击${
                    isSelected ? "恢复全部任务线" : "独显该任务线"
                  }`}
                >
                  <span
                    className="tc-lane-num-badge"
                    style={{
                      background: color.accent,
                      color: color.badgeText
                    }}
                  >
                    <span>#{lane.laneIndex}</span>
                    {lane.kind === "done" && <Check size={9} strokeWidth={3} />}
                  </span>

                  <div className="tc-lane-row-body">
                    <div className="tc-lane-row-top">
                      <span className="tc-lane-row-name">{lane.title}</span>
                      <span className="tc-lane-row-count">{lane.counts.total} 项</span>
                    </div>

                    <div className="tc-lane-row-meta">
                      <span className={`tc-lane-tag tc-lane-tag-${statusTag.tone}`}>
                        {statusTag.text}
                      </span>
                      {lane.isIndependentBranch && (
                        <span className="tc-lane-tag tc-lane-tag-indep">独立分支</span>
                      )}
                      {lane.onCriticalPath && lane.kind !== "done" && !lane.isIndependentBranch && (
                        <span className="tc-lane-tag tc-lane-tag-crit">关键链</span>
                      )}
                      <span className="tc-lane-row-progress">{formatLaneProgress(lane)}</span>
                    </div>

                    {lane.counts.done > 0 && lane.kind !== "done" && (
                      <div className="tc-lane-bar" aria-hidden="true">
                        <div
                          className="tc-lane-bar-fill"
                          style={{ width: `${donePct}%`, background: color.accent }}
                        />
                      </div>
                    )}
                  </div>
                </button>

                <button
                  type="button"
                  className="tc-icon-btn tc-lane-locate-btn"
                  title={`定位并聚焦任务线 #${lane.laneIndex}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onLocateLane(lane);
                  }}
                >
                  <Crosshair size={12} />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="tc-lane-hud-footer">
        <span>点击单条任务线可独显聚焦 · 虚线为跨线交接/汇合</span>
      </div>
    </aside>
  );
});
