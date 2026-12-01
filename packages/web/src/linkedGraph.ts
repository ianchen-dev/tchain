import type { Status } from "@tchain/core";
import type { GraphSummaryItem } from "./api.js";

export function linkedGraphProgress(target?: GraphSummaryItem) {
  const counts = target?.valid ? target.counts : undefined;
  if (!counts) return null;
  const total = Math.max(0, counts.leafTotal - counts.discarded);
  return { counts, total, done: counts.done, ratio: total > 0 ? counts.done / total : 0 };
}

export function linkedGraphWarnings(status: Status, target?: GraphSummaryItem): string[] {
  const progress = linkedGraphProgress(target);
  if (!progress || status === "parked" || status === "discarded") return [];
  const { counts: c, total } = progress;
  const warnings: string[] = [];
  if (status === "done" && c.active + c.blocked + c.todo > 0) warnings.push("子图谱仍有未完成事项");
  if (status === "todo" && c.active + c.done > 0) warnings.push("子图谱已启动推进");
  if (status === "active" && total > 0 && c.done === total && c.active + c.blocked + c.todo === 0) warnings.push("子图谱已全部完成");
  if (status !== "blocked" && c.blocked > 0 && c.active === 0) warnings.push("子图谱当前处于阻塞态");
  return warnings;
}
