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

function formatWaitLanes(indices: number[]): string {
  if (indices.length === 0) return "上游";
  if (indices.length <= 2) {
    return indices.map((i) => `#${i}`).join("/");
  }
  return `${indices
    .slice(0, 2)
    .map((i) => `#${i}`)
    .join("/")}等${indices.length}线`;
}

function formatLaneStatusTag(lane: TaskLaneItem): { text: string; tone: string } {
  const launchableInLane = lane.counts.active + lane.counts.ready;
  switch (lane.kind) {
    case "done":
      return { text: "已完结", tone: "done" };
    case "active":
      return {
        text: launchableInLane >= 2 ? `进行中 · ${launchableInLane} 项` : "进行中",
        tone: "active"
      };
    case "ready":
      return {
        text: lane.counts.ready >= 2 ? `可立即开工 · ${lane.counts.ready} 项` : "可立即开工",
        tone: "ready"
      };
    case "blocked":
      return { text: "阻塞中", tone: "blocked" };
    case "join":
      return { text: "汇合收口", tone: "join" };
    case "waiting": {
      const waits =
        lane.blockedByLaneIndices.length > 0
          ? `等 ${formatWaitLanes(lane.blockedByLaneIndices)}`
          : "待上游";
      return { text: waits, tone: "waiting" };
    }
  }
}

function formatLaneBreakdown(summary: TaskLanesResult["summary"]): string {
  const parts: string[] = [];
  parts.push(`${summary.parallelLanes} 可并行`);
  if (summary.waitingLanes > 0) parts.push(`${summary.waitingLanes} 待上游`);
  if (summary.joinLanes > 0) parts.push(`${summary.joinLanes} 汇合收口`);
  if (summary.doneLanes > 0) parts.push(`${summary.doneLanes} 已完结`);
  return `共 ${summary.totalLanes} 条泳道：${parts.join(" · ")}`;
}

function formatLaneTitleTooltip(lane: TaskLaneItem, isSelected: boolean): string {
  const lines = [lane.title];
  if (lane.kind === "join") {
    const waits =
      lane.blockedByLaneIndices.length > 0
        ? `等待 ${lane.blockedByLaneIndices.map((i) => `#${i}`).join("、")} 完成`
        : "等待上游汇合";
    lines.push(`状态：汇合收口泳道（不可并行，${waits}）`);
  } else if (lane.isParallelizable) {
    const launchable = lane.counts.active + lane.counts.ready;
    lines.push(`状态：可并行任务线（当前 ${launchable} 项可开工/推进）`);
  }
  lines.push(`包含节点：${lane.nodeIds.join("、")}`);
  lines.push(`点击${isSelected ? "恢复全部任务线" : "独显该任务线"}`);
  return lines.join("\n");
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

interface LaneSection {
  key: string;
  label: string;
  tone: "parallel" | "waiting" | "join" | "done";
  lanes: TaskLaneItem[];
}

function groupLanesByRole(lanes: TaskLaneItem[]): LaneSection[] {
  const parallel: TaskLaneItem[] = [];
  const waiting: TaskLaneItem[] = [];
  const join: TaskLaneItem[] = [];
  const done: TaskLaneItem[] = [];

  for (const lane of lanes) {
    if (lane.isParallelizable) parallel.push(lane);
    else if (lane.kind === "join") join.push(lane);
    else if (lane.kind === "done") done.push(lane);
    else waiting.push(lane);
  }

  const sections: LaneSection[] = [];
  if (parallel.length > 0) {
    sections.push({
      key: "parallel",
      label: `可并行任务线 (${parallel.length})`,
      tone: "parallel",
      lanes: parallel
    });
  }
  if (waiting.length > 0) {
    sections.push({
      key: "waiting",
      label: `待上游 / 阻塞 (${waiting.length})`,
      tone: "waiting",
      lanes: waiting
    });
  }
  if (join.length > 0) {
    sections.push({
      key: "join",
      label: `汇合收口 · 不可并行 (${join.length})`,
      tone: "join",
      lanes: join
    });
  }
  if (done.length > 0) {
    sections.push({
      key: "done",
      label: `已完结 (${done.length})`,
      tone: "done",
      lanes: done
    });
  }
  return sections;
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
  const breakdownText = formatLaneBreakdown(summary);
  const sections = groupLanesByRole(lanes);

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
          title={`展开泳道任务线悬浮图例\n${breakdownText}`}
        >
          <Rows3 size={13} />
          <strong>可并行 {summary.parallelLanes} 线</strong>
          <span className="tc-lane-hud-sep">·</span>
          <span>{summary.launchableNowCount} 项可开工</span>
          {summary.joinLanes > 0 && (
            <>
              <span className="tc-lane-hud-sep">·</span>
              <span>{summary.joinLanes} 汇合收口</span>
            </>
          )}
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
          <div
            className="tc-lane-metric"
            title="当前可直接推进的并行任务线数量（不含汇合收口、待上游/阻塞与已完结泳道）"
          >
            <span className="tc-lane-metric-num tc-lane-metric-accent">
              {summary.parallelLanes}
            </span>
            <span className="tc-lane-metric-lbl">可并行任务线</span>
          </div>
          <div
            className="tc-lane-metric"
            title="当前所有前置已满足、可立即开工或正在推进的叶子任务总数（单条并行线可能包含多项可并行任务）"
          >
            <span className="tc-lane-metric-num">{summary.launchableNowCount}</span>
            <span className="tc-lane-metric-lbl">可开工任务项</span>
          </div>
          <div className="tc-lane-metric" title="未完成子图最长串行依赖链长度">
            <span className="tc-lane-metric-num">{summary.maxCriticalPathLength}</span>
            <span className="tc-lane-metric-lbl">关键链跳数</span>
          </div>
        </div>

        {lanes.length > 0 && (
          <div className="tc-lane-hud-breakdown">{breakdownText}</div>
        )}
      </div>

      {lanes.length === 0 ? (
        <div className="tc-lane-hud-empty">当前范围内暂无可分线的任务节点</div>
      ) : (
        <div className="tc-lane-list" onMouseLeave={() => onHoverLane(null)}>
          {sections.map((section) => (
            <div key={section.key} className="tc-lane-group">
              <div className={`tc-lane-group-header tc-lane-group-header-${section.tone}`}>
                <span>{section.label}</span>
              </div>
              <ul className="tc-lane-group-list">
                {section.lanes.map((lane) => {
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
                      } ${lane.kind === "done" ? "tc-lane-row-done" : ""} ${
                        lane.kind === "join" ? "tc-lane-row-join" : ""
                      }`}
                      onMouseEnter={() => onHoverLane(lane.laneIndex)}
                    >
                      <button
                        type="button"
                        className="tc-lane-row-main"
                        onClick={() => onToggleFilter(lane.laneIndex)}
                        title={formatLaneTitleTooltip(lane, isSelected)}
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
                            {lane.kind === "join" && (
                              <span className="tc-lane-tag tc-lane-tag-nonparallel">
                                {lane.blockedByLaneIndices.length > 0
                                  ? `不可并行 · 等 ${formatWaitLanes(lane.blockedByLaneIndices)}`
                                  : "不可并行"}
                              </span>
                            )}
                            {lane.isIndependentBranch && (
                              <span className="tc-lane-tag tc-lane-tag-indep">独立分支</span>
                            )}
                            {lane.onCriticalPath &&
                              lane.kind !== "done" &&
                              !lane.isIndependentBranch && (
                                <span className="tc-lane-tag tc-lane-tag-crit">关键链</span>
                              )}
                            <span className="tc-lane-row-progress">
                              {formatLaneProgress(lane)}
                            </span>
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
            </div>
          ))}
        </div>
      )}

      <div className="tc-lane-hud-footer">
        <span>点击单条泳道可独显聚焦 · 虚线为跨线交接/汇合</span>
      </div>
    </aside>
  );
});
