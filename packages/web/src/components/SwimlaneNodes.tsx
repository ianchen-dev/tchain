import { memo } from "react";
import type { NodeProps } from "@xyflow/react";
import type { TaskLaneItem, TaskLaneStage } from "@tchain/core";
import { Check, ChevronDown, ChevronUp } from "lucide-react";
import { getTaskLaneColor } from "./taskLaneTheme.js";
import type { LaneLiveSessionSummary } from "../utils/runtimeSessions.js";

export interface SwimlaneRowNodeData extends Record<string, unknown> {
  lane: TaskLaneItem;
  headerWidth: number;
  selected: boolean;
  dimmed: boolean;
  collapsibleContainerId?: string;
  isModuleCollapsed: boolean;
  liveSummary?: LaneLiveSessionSummary;
  onToggleCollapse?: (containerId: string) => void;
  onToggleFilter: (laneIndex: number) => void;
  onHoverLane: (laneIndex: number | null) => void;
}

export interface SwimlaneStageNodeData extends Record<string, unknown> {
  stage: TaskLaneStage;
  headerHeight: number;
}

function formatRowWaitLanes(indices: number[]): string {
  if (indices.length === 0) return "上游";
  if (indices.length <= 3) {
    return indices.map((i) => `#${i}`).join("/");
  }
  let isContiguous = true;
  for (let i = 1; i < indices.length; i++) {
    if (indices[i]! !== indices[i - 1]! + 1) {
      isContiguous = false;
      break;
    }
  }
  if (isContiguous) {
    return `#${indices[0]}~#${indices[indices.length - 1]}`;
  }
  return `${indices
    .slice(0, 3)
    .map((i) => `#${i}`)
    .join("/")}等${indices.length}线`;
}

function formatRowStatus(lane: TaskLaneItem): { text: string; tone: string } {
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
      if (lane.parallelRole === "head_start") {
        return {
          text: lane.counts.ready >= 2 ? `可先起跑 · ${lane.counts.ready} 项` : "可先起跑",
          tone: "headstart"
        };
      }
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
          ? `等 ${formatRowWaitLanes(lane.blockedByLaneIndices)}`
          : "待上游";
      return { text: waits, tone: "waiting" };
    }
  }
}

export const SwimlaneRowNode = memo(function SwimlaneRowNode(props: NodeProps) {
  const data = props.data as SwimlaneRowNodeData;
  const {
    lane,
    headerWidth,
    selected,
    dimmed,
    collapsibleContainerId,
    isModuleCollapsed,
    liveSummary,
    onToggleCollapse,
    onToggleFilter,
    onHoverLane
  } = data;
  const color = getTaskLaneColor(lane.laneIndex);
  const status = formatRowStatus(lane);

  const countsParts: string[] = [];
  if (lane.counts.done > 0) countsParts.push(`${lane.counts.done} 完`);
  if (lane.counts.active > 0) countsParts.push(`${lane.counts.active} 行`);
  if (lane.counts.blocked > 0) countsParts.push(`${lane.counts.blocked} 阻`);
  if (lane.counts.todo > 0) countsParts.push(`${lane.counts.todo} 待`);

  return (
    <div
      className={`tc-swimlane-row ${selected ? "tc-swimlane-row-selected" : ""} ${
        dimmed ? "tc-swimlane-row-dimmed" : ""
      } ${lane.kind === "done" ? "tc-swimlane-row-done" : ""} ${
        lane.kind === "join" ? "tc-swimlane-row-join" : ""
      }`}
      style={{
        width: "100%",
        height: "100%",
        ["--lane-accent" as string]: color.accent,
        ["--lane-border" as string]: color.border,
        ["--lane-tint" as string]: color.tint,
        ["--lane-tint-soft" as string]: color.tintSoft,
        ["--lane-glow" as string]: color.glow
      }}
    >
      <div
        className="tc-swimlane-row-header"
        style={{ width: headerWidth }}
        role="button"
        tabIndex={0}
        onClick={(e) => {
          e.stopPropagation();
          onToggleFilter(lane.laneIndex);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            onToggleFilter(lane.laneIndex);
          }
        }}
        onMouseEnter={() => onHoverLane(lane.laneIndex)}
        onMouseLeave={() => onHoverLane(null)}
        title={
          lane.parallelRole === "join"
            ? `汇合收口泳道 #${lane.laneIndex}：${lane.title}\n不可并行（等待 ${
                lane.blockedByLaneIndices.length > 0
                  ? lane.blockedByLaneIndices.map((i) => `#${i}`).join("、")
                  : "上游"
              } 完成）\n点击${selected ? "显示全部泳道" : "独显该泳道"}`
            : lane.parallelRole === "head_start"
              ? `可先起跑·中途汇合泳道 #${lane.laneIndex}：${lane.title}\n当前可先开工，但中后段需等待 ${lane.blockedByLaneIndices
                  .map((i) => `#${i}`)
                  .join("、")} 汇合\n点击${selected ? "显示全部泳道" : "独显该泳道"}`
              : lane.parallelRole === "independent"
                ? `真独立并行线 #${lane.laneIndex}：${lane.title}\n全线无未完成跨泳道前置\n点击${
                    selected ? "显示全部泳道" : "独显该泳道"
                  }`
                : `任务线 #${lane.laneIndex}：${lane.title}\n点击${
                    selected ? "显示全部泳道" : "独显该泳道"
                  }`
        }
      >
        <div className="tc-swimlane-row-top">
          <span
            className="tc-lane-num-badge"
            style={{ background: color.accent, color: color.badgeText }}
          >
            <span>#{lane.laneIndex}</span>
            {lane.kind === "done" && <Check size={9} strokeWidth={3} />}
          </span>
          <span className={`tc-lane-tag tc-lane-tag-${status.tone}`}>{status.text}</span>
          {lane.parallelRole === "head_start" && lane.blockedByLaneIndices.length > 0 && (
            <span className="tc-lane-tag tc-lane-tag-midwait">
              中途等 {formatRowWaitLanes(lane.blockedByLaneIndices)}
            </span>
          )}
          {lane.kind === "join" && (
            <span className="tc-lane-tag tc-lane-tag-nonparallel">不可并行</span>
          )}
          {lane.isIndependentBranch && (
            <span className="tc-lane-tag tc-lane-tag-indep">独立</span>
          )}
          {liveSummary && liveSummary.waitingUser > 0 && (
            <span
              className="tc-lane-live-badge tc-lane-live-waiting"
              title={`该泳道有 ${liveSummary.waitingUser} 个 Agent 会话等待人工确认`}
            >
              <span className="tc-live-dot tc-live-dot-waiting" />
              <span>{liveSummary.waitingUser} 等确认</span>
            </span>
          )}
          {liveSummary && liveSummary.working > 0 && (
            <span
              className="tc-lane-live-badge tc-lane-live-working"
              title={`该泳道有 ${liveSummary.working} 个 Agent 会话正在运行`}
            >
              <span className="tc-live-dot tc-live-dot-working" />
              <span>{liveSummary.working} 运行中</span>
            </span>
          )}
          {collapsibleContainerId && onToggleCollapse && (
            <button
              type="button"
              className="tc-swimlane-fold-btn"
              title={isModuleCollapsed ? "展开模块容器，显示全部子任务" : "折叠模块容器为单张汇总卡"}
              onClick={(e) => {
                e.stopPropagation();
                onToggleCollapse(collapsibleContainerId);
              }}
            >
              {isModuleCollapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
              <span>{isModuleCollapsed ? "展开" : "折叠"}</span>
            </button>
          )}
        </div>

        <div className="tc-swimlane-row-title">{lane.title}</div>

        <div className="tc-swimlane-row-stats">
          <strong>{lane.counts.total} 项</strong>
          {countsParts.length > 0 && <span>· {countsParts.join(" / ")}</span>}
          {lane.kind === "join" && lane.blockedByLaneIndices.length > 0 && (
            <span>· 等 {formatRowWaitLanes(lane.blockedByLaneIndices)}</span>
          )}
        </div>
      </div>

      <div className="tc-swimlane-row-track" />
    </div>
  );
});

export const SwimlaneStageNode = memo(function SwimlaneStageNode(props: NodeProps) {
  const data = props.data as SwimlaneStageNodeData;
  const { stage, headerHeight } = data;
  const isL0 = stage.kind === "topo" && stage.level === 0;
  const isDone = stage.kind === "done";

  return (
    <div
      className={`tc-swimlane-stage ${isL0 ? "tc-swimlane-stage-l0" : ""} ${
        isDone ? "tc-swimlane-stage-done" : ""
      }`}
      style={{ width: "100%", height: "100%" }}
    >
      <div className="tc-swimlane-stage-header" style={{ height: headerHeight }}>
        <div className="tc-swimlane-stage-title">{stage.label}</div>
        <div className="tc-swimlane-stage-sub">
          {isL0
            ? `${stage.launchableCount} 项任务可并行`
            : isDone
              ? `${stage.nodeCount} 项已完成`
              : `${stage.nodeCount} 项任务`}
        </div>
      </div>
      <div className="tc-swimlane-stage-guide" />
    </div>
  );
});
