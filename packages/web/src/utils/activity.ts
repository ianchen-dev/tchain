import type { ViewMode } from "@tchain/core";
import type {
  ActivityApiResponse,
  DecouplingBriefApiResponse,
  PlanningBriefApiResponse,
  WorkspaceActivityApiResponse,
  WorkspaceDecouplingBriefApiResponse
} from "../api.js";

export type ActivityRangePreset = "7d" | "this-week" | "last-week";
export type ActivityScope = "current" | "all";
export type AiMaterialTab = "weekly" | "plan" | "decouple";
export type PlanBriefScope = "graph" | "subtree";
export type DecouplingBriefScope = "graph" | "subtree" | "all";

export const ACTIVITY_RANGE_OPTIONS: Array<{
  id: ActivityRangePreset;
  label: string;
}> = [
  { id: "7d", label: "近 7 天" },
  { id: "this-week", label: "本周" },
  { id: "last-week", label: "上周" }
];

export function shouldShowActivityEntry(view: ViewMode): boolean {
  return view !== "report" && view !== "spine";
}

export function shouldShowScopeSelector(graphs: Array<{ valid: boolean }>): boolean {
  return graphs.filter((g) => g.valid).length > 1;
}

export function formatActivityCopyToast(
  rangeLabel: string,
  scope: ActivityScope,
  res: ActivityApiResponse | WorkspaceActivityApiResponse
): string {
  let done = 0;
  let progressed = 0;
  let ongoingBlocked = 0;
  let tradeoffs = 0;

  if ("graphs" in res.data) {
    for (const g of res.data.graphs) {
      done += g.counts.done;
      progressed += g.counts.progressed;
      ongoingBlocked += g.counts.ongoingBlocked;
      tradeoffs += g.keyTradeoffs?.counts.total ?? 0;
    }
  } else {
    done = res.data.counts.done;
    progressed = res.data.counts.progressed;
    ongoingBlocked = res.data.counts.ongoingBlocked;
    tradeoffs = res.data.keyTradeoffs?.counts.total ?? 0;
  }

  const scopePrefix = scope === "all" ? "全部图谱" : "";
  const tradeoffPart = tradeoffs > 0 ? ` / 取舍 ${tradeoffs}` : "";
  return `已复制${scopePrefix}${rangeLabel}周报素材（完成 ${done} / 推进 ${progressed} / 持续阻塞 ${ongoingBlocked}${tradeoffPart}）`;
}

export function formatPlanBriefCopyToast(
  scope: PlanBriefScope,
  res: PlanningBriefApiResponse
): string {
  const { active, ready, followingActive, todo, blocked } = res.data.counts;
  const scopeLabel =
    scope === "subtree" && res.data.scope ? `子树 ${res.data.scope.nodeId} ` : "";
  const nextCount = ready + followingActive;
  return `已复制${scopeLabel}排期素材（进行中 ${active} / 前沿 ${nextCount} / 阻塞 ${blocked} / 待办 ${todo}）`;
}

function congestionText(level: "low" | "medium" | "high"): string {
  return level === "high" ? "高" : level === "medium" ? "中" : "低";
}

export function formatDecouplingBriefCopyToast(
  scope: DecouplingBriefScope,
  res: DecouplingBriefApiResponse | WorkspaceDecouplingBriefApiResponse
): string {
  if ("graphs" in res.data) {
    const highCount = res.data.graphs.filter((g) => g.congestionLevel === "high").length;
    const medCount = res.data.graphs.filter((g) => g.congestionLevel === "medium").length;
    return `已复制全工作区解耦扫描素材（${res.data.graphCount} 张图 ｜ 高拥堵 ${highCount} / 中拥堵 ${medCount}）`;
  }

  const scopeLabel =
    scope === "subtree" && res.data.scope ? `子树 ${res.data.scope.nodeId} ` : "";
  const { congestionLevel, maxCriticalPathLength } = res.data.summary;
  const edgeCount = res.data.bottleneckEdges.length;
  return `已复制${scopeLabel}解耦素材（拥堵度 ${congestionText(congestionLevel)} ｜ 关键链 ${maxCriticalPathLength} 项 ｜ 瓶颈边 ${edgeCount} 条）`;
}
