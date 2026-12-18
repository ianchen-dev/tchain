import { deriveGraph } from "./derive.js";
import type { Graph } from "./schema.js";
import type { PatchEvaluation, PatchFile } from "./patch.js";
import { resolveRecordPlan } from "./recordPlan.js";
import type { GraphRecord } from "./recordSchema.js";
import { readDecisions, type DecisionView } from "./records.js";

export interface DecisionContextOptions {
  recordId?: string;
  pendingPatches?: readonly PatchFile[];
  evaluations?: ReadonlyMap<string, PatchEvaluation>;
  fileExists?: (path: string) => boolean;
  /** Inspector only. Never expand the whole history in a normal handoff. */
  expandDecisions?: boolean;
}

export const decisionSources = {
  owner: "负责人", agent: "Agent", reported: "转述", test: "测试", document: "材料", estimate: "估算"
};
export const decisionSync = {
  unnecessary: "无需改图", pending: "执行图待同步", synced: "执行图已同步", conflict: "执行图存在冲突"
};
export const evidenceResults = {
  passed: "通过", failed: "未通过，需复查", insufficient: "证据不足", missing: "文件缺失或不可用，待核对", conflict: "结果冲突，待核对"
};

type Candidate = ReturnType<typeof resolveRecordPlan>["records"][number];
type Evidence = DecisionView["evidence"][number];
interface RecordPointer {
  id: string;
  state: "pending" | "active" | "replaced" | "recorded";
  patchId?: string;
  replaces?: string;
  replacedBy?: string;
  conflict?: string;
}
export interface DecisionSummary extends RecordPointer {
  statement: string;
  source: GraphRecord["source"];
  type: GraphRecord["type"];
  choice?: "accept" | "reject";
  topic?: string;
  scope?: string;
  reason?: string;
  currentStatement?: string;
  sync?: DecisionView["sync"];
  goals?: string[];
  proposals?: { patchId: string; goal: string }[];
  evidence?: { coverage: string; result: Evidence["result"]; missing: boolean; paths: string[] }[];
  detail?: {
    record: GraphRecord | Candidate;
    view?: DecisionView;
    recordedBy?: { patchId: string; applicationId: string };
    localSource: string;
  };
}
export interface NodeDecisions {
  conflictCount: number;
  index: RecordPointer[];
  items: DecisionSummary[];
  lookup: string;
}

const localSource = "无明确的本机会话来源映射，仅提供项目摘要。";
const lookup = "用 get_node_context 在同一节点传 recordId 展开依据、实施与验证。";
const notRelated = () => { throw new Error("当前节点未关联该记录"); };

export function getNodeDecisions(
  graph: Graph, nodeId: string, options: DecisionContextOptions = {}
): NodeDecisions | undefined {
  const { recordId, expandDecisions, fileExists } = options;
  const patches = options.pendingPatches?.filter(p => p.graphId === graph.id && p.recordPlan && p.state === "pending") ?? [];
  if (!graph.records?.length && !patches.length) return recordId ? notRelated() : undefined;

  const views = readDecisions(graph, nodeId, fileExists);
  const ancestors = new Set(deriveGraph(graph).ancestorsMap.get(nodeId));
  const matches = (r: GraphRecord | Candidate) => r.targets.some(t =>
    !("deleted" in t && t.deleted) && (t.nodeId === nodeId || t.subtree && ancestors.has(t.nodeId)));
  const linked = new Set(views.flatMap(v => [
    v.decision.id, ...v.previous.map(r => r.id), ...v.basedOn.map(r => r.id),
    ...v.explains.map(r => r.id), ...v.evidence.flatMap(e => e.items.map(r => r.id))
  ]));
  const entries: DecisionSummary[] = [];
  const direct = new Set<string>();
  const detail = (record: GraphRecord | Candidate, view?: DecisionView): Pick<DecisionSummary, "detail"> => {
    if (!expandDecisions && recordId !== record.id) return {};
    const receipt = "recordedAt" in record && graph.applications?.find(a => a.recordIds.includes(record.id));
    return { detail: { record, view, localSource, ...(receipt ? {
      recordedBy: { patchId: receipt.patchId, applicationId: receipt.id }
    } : {}) } };
  };

  function describe(r: GraphRecord | Candidate) {
    if (r.targets.some(t => t.nodeId === nodeId && !("deleted" in t && t.deleted))) direct.add(r.id);
    return {
      id: r.id, source: r.source, type: r.type, statement: r.statement,
      ...(r.type === "decision" ? { choice: r.choice, topic: r.topic, scope: r.scope, reason: r.reason, replaces: r.replaces } : {})
    };
  }

  // An old version can have different targets. It is addressable through its successor
  // for audit, but its requirements and observations never count as current.
  if (recordId && linked.has(recordId) && !views.some(v => v.decision.id === recordId)) {
    const prior = readDecisions(graph, undefined, fileExists).find(v => v.decision.id === recordId);
    if (prior) views.push(prior);
  }
  for (const v of views) {
    const conflict = !v.active ? undefined : v.sync === "conflict" ? decisionSync.conflict :
      v.evidence.some(e => e.result === "conflict") ? evidenceResults.conflict :
      v.sync === "pending" ? decisionSync.pending : undefined;
    entries.push({
      ...describe(v.decision), state: v.active ? "active" : "replaced", replacedBy: v.replacedBy,
      conflict, sync: v.sync, goals: v.pending.map(g => g.goal),
      evidence: v.evidence.map(({ coverage, result, missing, items }) => ({
        coverage, result, missing, paths: items.map(o => o.evidence.path + " @ " + o.evidence.revision)
      })), ...detail(v.decision, v)
    });
  }
  // Preserve a directly targeted standalone basis or observation without presenting
  // it as a decision. Related ones are normally available under their decision.
  for (const r of graph.records ?? []) {
    if (r.type === "decision" || !(linked.has(r.id) ? r.id === recordId : matches(r))) continue;
    entries.push({ ...describe(r), state: "recorded", ...detail(r) });
  }
  for (const p of patches) {
    const { records, groups } = resolveRecordPlan(graph.id, p.recordPlan!);
    const evaluation = options.evaluations?.get(p.id);
    for (const r of records) {
      const relevant = matches(r) || (r.type === "observation" && linked.has(r.decisionId)) ||
        (r.type === "basis" && r.explains?.some(id => linked.has(id))) ||
        (r.type === "decision" && r.replaces && linked.has(r.replaces));
      if (!relevant) continue;
      const goals = r.type === "decision" ? r.requiredGroups.map(g => g.goal) : [];
      const conflict = evaluation?.records?.find(rec => rec.id === r.id)?.conflictReason
        ? "提案与当前图冲突，需重新审阅" : r.type === "decision" && (r.replaces || r.needsChanges)
          ? "待审提案与现行决定或执行图有分歧" : undefined;
      const currentStatement = r.type === "decision" && r.replaces
        ? views.find(v => v.active && v.decision.id === r.replaces)?.decision.statement : undefined;
      entries.push({ ...describe(r), state: "pending", patchId: p.id, currentStatement, goals, conflict, ...detail(r) });
    }
    for (const g of groups) {
      if (g.kind !== "required") continue;
      for (const item of entries) {
        if (item.state !== "active" || !g.recordIds.includes(item.id)) continue;
        (item.proposals ??= []).push({ patchId: p.id, goal: g.goal });
        if (g.opIndices.some(i => evaluation?.ops[i]?.conflicted)) item.conflict = "待审实施组与执行图冲突";
      }
    }
  }
  if (recordId && !entries.some(item => item.id === recordId)) notRelated();
  if (!entries.length) return;
  const priority = (item: DecisionSummary) =>
    item.state === "replaced" ? 9 : item.conflict ? 0 : item.sync === "pending" ? 1 :
    item.evidence?.some(e => e.result !== "passed") ? 2 : item.type !== "decision" ? 6 :
    item.state === "pending" ? 3 : direct.has(item.id) ? 4 : 5;
  entries.sort((a, b) => priority(a) - priority(b));
  const index = entries.map(({ id, state, replaces, replacedBy, patchId, conflict }) =>
    ({ id, state, replaces, replacedBy, patchId, conflict }));
  const items = expandDecisions ? entries : recordId ? entries.filter(item => item.id === recordId)
    : entries.filter(item => item.state !== "replaced").slice(0, 3);
  return { items, index, conflictCount: index.filter(ref => ref.conflict).length, lookup };
}

export function decisionLabel(item: DecisionSummary) {
  return item.type === "basis" ? "依据" : item.type === "observation" ? "验证" :
    item.choice === "reject" ? "否决" : item.replaces ? "修订" : "确认";
}

export function decisionMarkdown(data: NodeDecisions) {
  const lines = [`- **相关记录 ${data.index.length} 条，冲突或分歧 ${data.conflictCount} 条**。${data.lookup}`];
  for (const item of data.items) {
    const state = item.state === "pending" ? `待审提案称（${item.patchId}，尚未生效）` :
      item.state === "replaced" ? "已替代" : "已记录";
    const subject = item.choice === "reject" ? "「" + item.topic + "」" : "";
    lines.push(`  - [${item.id}] ${state} · ${decisionSources[item.source]} · ${decisionLabel(item)}${subject}${item.scope ? "（" + item.scope + "）" : ""}：${item.statement}`);
    if (item.reason) lines.push(`    - 理由：${item.reason}`);
    if (item.replaces) lines.push(`    - ${item.state === "pending" ? "拟替代" : "替代"} ${item.replaces}`);
    if (item.currentStatement) lines.push(`    - 现行决定：${item.currentStatement}`);
    if (item.conflict && (!item.sync || item.conflict !== decisionSync[item.sync])) lines.push(`    - ⚠ ${item.conflict}`);
    if (item.detail) {
      lines.push(`    - ${item.detail.localSource}`, "    ```json", JSON.stringify(item.detail), "    ```");
    }
  }
  const hidden = data.index.filter(ref => !data.items.some(i => i.id === ref.id && i.patchId === ref.patchId));
  const stateLabels = { active: "已记录", recorded: "已记录", replaced: "已替代", pending: "待审" };
  if (hidden.length) lines.push(`  - 另见 ${hidden.map(ref => ref.id + "（" + (ref.conflict ? "⚠ " + ref.conflict : stateLabels[ref.state]) + "）").join("、")}`);
  return lines;
}

export function executionMarkdown(item: DecisionSummary) {
  if (item.state === "replaced" || item.type !== "decision") return [];
  const sync = item.sync ? decisionSync[item.sync] : "待审，未改变现行排期";
  const lines = [`- [${item.id}] ${sync}${item.goals?.length ? " · " + item.goals.join("、") : ""}`];
  for (const p of item.proposals ?? []) lines.push(`  - 待审实施 ${p.patchId}：${p.goal}`);
  return lines;
}

export function verificationMarkdown(item: DecisionSummary) {
  if (item.state === "replaced" || item.type !== "decision") return [];
  if (!item.evidence?.length) return [`- [${item.id}] 本版未见证据`];
  return item.evidence.map(e =>
    `- [${item.id}] 仅限「${e.coverage}」${evidenceResults[e.result]}${e.missing && e.result !== "missing" ? "（有文件缺失）" : ""} · ${e.paths.join("、")}`);
}
