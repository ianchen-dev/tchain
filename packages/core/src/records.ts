import { deriveGraph } from "./derive.js";
import { normalizeAttachmentPath } from "./canonicalize.js";
import type { Diagnostic, Graph } from "./schema.js";
import type { GraphRecord, DecisionRecord } from "./recordSchema.js";

export function hasPrivateLocator(value: unknown): boolean {
  if (typeof value === "string") {
    const s = normalizeAttachmentPath(value).replace(/\\/g, "/").replace(/https?:\/\//gi, "");
    const path = /[a-z]:\/|file:\/|(?:^|[\s"'（(：=])(?:~?\/)(?=\S)|\/(?:Users|home|private|var|tmp)\//i;
    const session = /\b(?:codex|claude)\s+(?:resume|--resume)|(?:session[_ -]?id|会话\s*ID)\s*["']?\s*[:=：]/i;
    const credential = /(?:api[_-]?key|access[_-]?token|password|secret|token|密码|密钥)\s*["']?\s*[:=：]|\bBearer\s+\S+|\bsk-[a-z0-9_-]{12,}/i;
    return path.test(s) || session.test(s) || credential.test(s);
  }
  return !!value && typeof value === "object" && Object.entries(value).some(([k, v]) =>
    /^(?:session[_-]?id|resume[_-]?command|transcript|credentials?|password|secret|token|access[_-]?token|api[_-]?key)$/i.test(k) || hasPrivateLocator(v));
}

export function recordDiagnostics(graph: Graph): Diagnostic[] {
  if (graph.schemaVersion === 1) return [];
  const records = graph.records!;
  const errors: Diagnostic[] = [];
  const error = (code: string, message: string) => errors.push({ level: "error", code, message, path: "records" });
  const ids = new Set(graph.nodes.map(n => n.id));
  const seen = new Map<string, GraphRecord>();
  const replaced = new Set<string>();
  const obligations = new Map<string, DecisionRecord["requiredGroups"][number]>();
  function checkTargets(targets: GraphRecord["targets"]) {
    if (new Set(targets.map(t => t.nodeId)).size !== targets.length ||
        targets.some(t => !t.deleted && !ids.has(t.nodeId))) error("INVALID_TARGET", "记录目标重复或已不存在，请检查关联节点");
  }
  // Append order is causal order, never wall-clock order. Only earlier versions
  // can be referenced. Cycles and dangling or cross-graph references fail here.
  for (const r of records) {
    if (seen.has(r.id)) error("DUPLICATE_RECORD", "记录 ID 已存在");
    checkTargets(r.targets);
    if (r.type === "basis") {
      if (r.explains?.some(id => seen.get(id)?.type !== "decision")) error("INVALID_EXPLAINS", "补录只能解释已有决定");
    } else if (r.type === "decision") {
      if (r.basedOn?.some(id => seen.get(id)?.type !== "basis")) error("INVALID_BASIS", "缺少所引用的依据");
      if (r.replaces) {
        const old = seen.get(r.replaces);
        if (old?.type !== "decision" || replaced.has(r.replaces) || old.topic !== r.topic || old.scope !== r.scope)
          error("INVALID_REPLACEMENT", "前版不存在、已被替代或议题与范围不一致");
        replaced.add(r.replaces);
      }
      if (r.needsChanges !== !!r.requiredGroups.length ||
          new Set(r.requiredGroups.map(g => g.id)).size !== r.requiredGroups.length)
        error("INVALID_REQUIREMENTS", "是否改图必须与所需实施组一致");
      for (const g of r.requiredGroups) {
        const prior = obligations.get(g.id);
        if (!g.recordIds.includes(r.id) || (prior && JSON.stringify(g) !== JSON.stringify(prior)))
          error("INVALID_GROUP", "共享实施组声明不一致");
        obligations.set(g.id, g);
      }
    } else {
      if (seen.get(r.decisionId)?.type !== "decision") error("INVALID_OBSERVATION", "验证须指定已有决定版本");
      const path = normalizeAttachmentPath(r.evidence.path);
      if (!path || /[:\0?#%]/.test(path) || path.split("/").some(p => !p || p === ".." || p === "."))
        error("INVALID_EVIDENCE", "证据须使用工作区内的相对路径");
    }
    seen.set(r.id, r);
  }
  for (const g of obligations.values()) {
    for (const id of g.recordIds) {
      const r = seen.get(id);
      if (!r || (r.type === "decision" && !r.requiredGroups.some(x => x.id === g.id)))
        error("INCOMPLETE_GROUP_REFERENCES", "须一并采纳共享实施组关联的决定");
    }
  }
  const ledger = graph.applications!;
  const unique = (values: unknown[]) => new Set(values).size === values.length;
  if (!unique(ledger.map(a => a.id)) || !unique(ledger.map(a => a.patchId)) || !unique(ledger.map(a => a.requestId)))
    error("DUPLICATE_APPLICATION", "应用凭据重复");
  if (ledger.flatMap(a => a.recordIds).join(",") !== records.map(r => r.id).join(","))
    error("INVALID_RECEIPT_ORDER", "凭据与记录顺序不一致");
  const applied = new Set<string>();
  const recorded = new Set<string>();
  const inactive = new Set<string>();
  for (const a of ledger) {
    const selected = new Set(a.selectedIndices);
    if (selected.size !== a.selectedIndices.length || selected.size < a.recordIds.length ||
        (!a.recordIds.length && !a.groups.length)) error("INVALID_SELECTION", "凭据缺少记录或实施组，或选择索引无效");
    for (const id of a.recordIds) {
      const r = seen.get(id);
      if (!r || recorded.has(id)) error("INVALID_RECEIPT", "记录缺失或重复记账");
      if (r?.type === "decision" && r.replaces) inactive.add(r.replaces);
      recorded.add(id);
    }
    const members = new Set<number>();
    for (const g of a.groups) {
      checkTargets(g.addedTargets);
      const required = obligations.get(g.id);
      if (applied.has(g.id) || g.recordIds.some(id => !recorded.has(id) || inactive.has(id)) ||
          (g.kind === "required") !== !!required ||
          (required && (required.goal !== g.goal || JSON.stringify(required.recordIds) !== JSON.stringify(g.recordIds))))
        error("INVALID_GROUP", "实施组已落实、引用失效或与原要求不一致");
      applied.add(g.id);
      for (const i of g.opIndices) {
        if (!selected.has(i) || members.has(i)) error("INVALID_GROUP_INDICES", "实施组操作重复或未选中");
        members.add(i);
      }
    }
  }
  if (recorded.size !== records.length) error("MISSING_RECEIPT", "记录与应用凭据不匹配");
  return errors;
}

export function retireRecordTargets(graph: Graph, removed: Set<string>) {
  for (const r of graph.records ?? []) {
    for (const t of r.targets) if (removed.has(t.nodeId)) t.deleted = true;
  }
  for (const a of graph.applications ?? []) {
    for (const g of a.groups) for (const t of g.addedTargets) if (removed.has(t.nodeId)) t.deleted = true;
  }
}

export function readDecisions(graph: Graph, nodeId?: string, fileExists?: (path: string) => boolean) {
  if (!graph.records) return [];
  const records = graph.records;
  const byId = new Map(records.map(r => [r.id, r]));
  const ancestors = nodeId ? new Set(deriveGraph(graph).ancestorsMap.get(nodeId)) : new Set<string>();
  const groups = (graph.applications ?? []).flatMap(a => a.groups.map(g => ({
    ...g, applicationId: a.id, patchId: a.patchId
  })));
  const done = new Set(groups.map(g => g.id));
  const decisions = records.filter((r): r is DecisionRecord => r.type === "decision");
  const replaced = new Map(decisions.filter(d => d.replaces).map(d => [d.replaces!, d.id]));
  const matches = (t: GraphRecord["targets"][number]) =>
    !t.deleted && (t.nodeId === nodeId || !!t.subtree && ancestors.has(t.nodeId));
  return decisions.flatMap(decision => {
    const implemented = groups.filter(g => g.recordIds.includes(decision.id));
    if (nodeId && !decision.targets.some(matches) && !implemented.some(g => g.addedTargets.some(matches))) return [];
    const pending = decision.requiredGroups.filter(g => !done.has(g.id));
    const conflict = pending.some(g => g.recordIds.some(id => replaced.has(id))) ||
      implemented.some(g => g.kind === "required" && g.addedTargets.some(t => t.deleted));
    const observations = records.filter(r => r.type === "observation").filter(r => r.decisionId === decision.id);
    const evidence = [...new Set(observations.map(r => r.coverage))].map(coverage => {
      const items = observations.filter(r => r.coverage === coverage);
      const results = new Set(items.map(r => r.result));
      const missing = items.some(r => fileExists && !fileExists(normalizeAttachmentPath(r.evidence.path)));
      return { coverage, items, missing, result: results.size > 1 ? "conflict" as const :
        missing ? "missing" as const : items[0]!.result };
    });
    const previous: DecisionRecord[] = [];
    let prior = decision.replaces && byId.get(decision.replaces);
    while (prior && prior.type === "decision" && previous.length < decisions.length) {
      previous.push(prior);
      prior = prior.replaces && byId.get(prior.replaces);
    }
    const sync: "unnecessary" | "conflict" | "pending" | "synced" = !decision.needsChanges ? "unnecessary" : conflict ? "conflict" : pending.length ? "pending" : "synced";
    return [{ decision, active: !replaced.has(decision.id), replacedBy: replaced.get(decision.id),
      previous, basedOn: (decision.basedOn ?? []).map(id => byId.get(id)!),
      explains: records.filter(r => r.type === "basis" && r.explains?.includes(decision.id)),
      sync, pending, implemented, evidence }];
  });
}

export type DecisionView = ReturnType<typeof readDecisions>[number];

/** A scoped lookup never promotes a component result to a broader acceptance. */
export function verificationFor(view: DecisionView, coverage: string) {
  return view.evidence.find(item => item.coverage === coverage)?.result ?? "unseen";
}
