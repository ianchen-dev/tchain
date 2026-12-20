import { ApplyError, type ApplyResult } from "./apply.js";
import { canonicalizeGraph } from "./canonicalize.js";
import { edgeKey } from "./derive.js";
import { diffGraphs } from "./diff.js";
import type { PatchFile } from "./patch.js";
import { hasPrivateLocator } from "./records.js";
import { RecordPlanSchema, type RecordPlan, type GraphRecord, type Application, type ChangeEffect, type StatusChange } from "./recordSchema.js";
import type { Graph, Node } from "./schema.js";
import { sha256Hex } from "./sha256.js";
import { computeNewlyUnlockedNodes } from "./unfinishedDag.js";
import { validateGraph } from "./validate.js";

export function recordError(code: string, message: string): never {
  throw new ApplyError(message, [{ level: "error", path: "recordPlan", code, message }]);
}

export function parseRecordPlan(input: unknown): RecordPlan {
  const parsed = RecordPlanSchema.safeParse(input);
  if (!parsed.success || hasPrivateLocator(input))
    recordError("INVALID_RECORD_PLAN", "记录格式不正确或含不可共享的字段、凭据或定位信息");
  if (!parsed.data.records.length && !parsed.data.groups.length)
    recordError("EMPTY_RECORD_PLAN", "请提供记录或实施组");
  return parsed.data;
}

const stableId = (prefix: string, graphId: string, key: string) =>
  prefix + "_" + sha256Hex(JSON.stringify([graphId, key])).slice(0, 24);

export function resolveRecordPlan(graphId: string, plan: RecordPlan) {
  const aliases = new Map(plan.records.map(r => [r.key, stableId("r", graphId, r.key)]));
  if (aliases.size !== plan.records.length || plan.records.some(r => /^r_[a-f0-9]{24}$/.test(r.key)))
    recordError("INVALID_RECORD_KEY", "新记录请使用互异的业务键，已有记录直接引用 ID");
  const ref = (key: string) => aliases.get(key) ?? key;
  const groups = plan.groups.map(({ key, ...g }) => ({
    ...g,
    ...(g.kind === "optional" ? { source: g.source ?? "agent" as const } : {}),
    id: /^g_[a-f0-9]{24}$/.test(key) ? key : stableId("g", graphId, key),
    recordIds: g.recordIds.map(ref).sort()
  }));
  const records = plan.records.map(({ key, ...r }) => {
    const id = ref(key);
    if (r.type === "basis") return { ...r, id, explains: r.explains && [...new Set(r.explains.map(ref))] };
    if (r.type === "observation") return { ...r, id, decisionId: ref(r.decisionId) };
    const requiredGroups = groups.filter(g => g.kind === "required" && g.recordIds.includes(id))
      .map(g => ({ id: g.id, goal: g.goal, recordIds: g.recordIds }));
    return { ...r, id, basedOn: r.basedOn && [...new Set(r.basedOn.map(ref))], replaces: r.replaces && ref(r.replaces), requiredGroups };
  });
  return { records, groups };
}

export const WORDING_FIELDS = ["title", "description", "conclusion", "statusNote"] as const;

function collectNodeSubtreeIds(nodes: readonly Node[], rootId: string): Set<string> {
  const result = new Set<string>([rootId]);
  const children = new Map<string, string[]>();
  for (const n of nodes) {
    if (!n.parentId) continue;
    const list = children.get(n.parentId);
    if (list) list.push(n.id);
    else children.set(n.parentId, [n.id]);
  }
  const queue = [rootId];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const cid of children.get(cur) ?? []) {
      if (!result.has(cid)) {
        result.add(cid);
        queue.push(cid);
      }
    }
  }
  return result;
}

/**
 * Computes deterministic, net graph changes between two graphs (canonicalized).
 * Used both at Patch apply time (to persist group/application effects) and when
 * comparing retained history snapshots.
 */
export function computeGraphEffect(before: Graph, after: Graph): ChangeEffect {
  const a = canonicalizeGraph(before);
  const b = canonicalizeGraph(after);
  const aNodes = new Map(a.nodes.map(n => [n.id, n]));
  const bNodes = new Map(b.nodes.map(n => [n.id, n]));
  const aEdges = new Map(a.edges.map(e => [edgeKey(e.source, e.target), e]));
  const bEdges = new Map(b.edges.map(e => [edgeKey(e.source, e.target), e]));

  const addedNodeIds = [...bNodes.keys()].filter(id => !aNodes.has(id)).sort();
  const removedNodeIds = [...aNodes.keys()].filter(id => !bNodes.has(id)).sort();
  const addedEdgeKeys = [...bEdges.keys()].filter(k => !aEdges.has(k)).sort();
  const removedEdgeKeys = [...aEdges.keys()].filter(k => !bEdges.has(k)).sort();
  const statusChanges: StatusChange[] = [];
  const wordingChangedNodeIds: string[] = [];

  for (const id of [...bNodes.keys()].sort()) {
    const aNode = aNodes.get(id);
    if (!aNode) continue;
    const bNode = bNodes.get(id)!;
    if (aNode.status !== bNode.status) {
      statusChanges.push({
        nodeId: id,
        ...(aNode.status !== undefined ? { from: aNode.status } : {}),
        ...(bNode.status !== undefined ? { to: bNode.status } : {})
      });
    }
    if (WORDING_FIELDS.some(f => aNode[f] !== bNode[f])) {
      wordingChangedNodeIds.push(id);
    }
  }

  return {
    addedNodeIds,
    removedNodeIds,
    addedEdgeKeys,
    removedEdgeKeys,
    statusChanges,
    wordingChangedNodeIds
  };
}

export function patchItemCount(patch: Pick<PatchFile, "ops" | "recordPlan">) {
  return patch.ops.length + (patch.recordPlan?.records.length ?? 0);
}

export function applyRecordPlan(
  before: Graph, applied: ApplyResult, patch: PatchFile, indices: number[], now: string, beforeRev: number
): ApplyResult {
  if (!patch.recordPlan || patch.graphId !== before.id) recordError("GRAPH_MISMATCH", "记录必须属于当前图谱");
  const plan = parseRecordPlan(patch.recordPlan);
  const { records, groups } = resolveRecordPlan(before.id, plan);
  const selected = new Set(indices);
  const owners = new Set<number>();
  const groupIds = new Set<string>();
  const included = groups.filter(g => {
    if (groupIds.has(g.id) || new Set(g.recordIds).size !== g.recordIds.length)
      recordError("DUPLICATE_GROUP", "实施组或关联记录重复");
    groupIds.add(g.id);
    for (const i of g.opIndices) {
      if (i >= patch.ops.length || owners.has(i)) recordError("INVALID_MEMBER", "实施组操作越界或重复归组");
      owners.add(i);
    }
    const count = g.opIndices.filter(i => selected.has(i)).length;
    if (count && count !== g.opIndices.length) recordError("PARTIAL_GROUP", "请完整选择实施组或整体暂缓");
    return !!count;
  });
  const drafts = records.filter((_, i) => selected.has(patch.ops.length + i));
  if (!drafts.length && !included.length) return applied;

  // A "defer" choice must remain possible even with transitive op dependencies.
  const optional = new Set(included.filter(g => g.kind === "optional").flatMap(g => g.opIndices));
  const required = new Set(included.filter(g => g.kind === "required").flatMap(g => g.opIndices));
  for (const i of required) {
    if (optional.has(i))
      recordError("OPTIONAL_PREREQUISITE", "必需修改依赖可选建议，请先调整操作顺序或拆分提案");
    for (const dep of patch.ops[i]?.deps ?? []) required.add(dep);
  }

  const graph = applied.graph;
  const old = graph.records ?? [];
  const nodes = new Map(graph.nodes.map(n => [n.id, n]));
  const snapshot = (nodeId: string) => {
    const node = nodes.get(nodeId);
    if (!node) recordError("MISSING_TARGET", "目标已删除或尚未创建，请同时选择建节点操作或改挂已有目标");
    return { nodeId, title: node.title };
  };
  for (const draft of drafts) for (const t of draft.targets) {
    const add = patch.ops.findIndex(op => op.op === "add_node" && op.node.id === t.nodeId);
    const original = patch.recordTargets?.find(target => target.nodeId === t.nodeId);
    if (add >= 0 && !selected.has(add))
      recordError("MISSING_TARGET", "请一并选中新目标的建节点操作");
    if (original && (!nodes.has(t.nodeId) || original.createdAt !== nodes.get(t.nodeId)?.createdAt))
      recordError("STALE_TARGET", "原目标已删除或重建，请重新确认记录关联");
  }
  const appended: GraphRecord[] = [];
  // Resolve forward references within one selection without relying on proposal order.
  const pending = [...drafts];
  const known = new Set(old.map(r => r.id));
  while (pending.length) {
    const i = pending.findIndex(r => r.type === "decision"
      ? (!r.replaces || known.has(r.replaces)) && (r.basedOn ?? []).every(id => known.has(id))
      : r.type === "basis" ? (r.explains ?? []).every(id => known.has(id)) : known.has(r.decisionId));
    if (i < 0) recordError("UNRESOLVED_REFERENCE", "记录缺少前置、引用成环或引用不属于本图");
    const r = pending.splice(i, 1)[0]!;
    if (r.type === "basis" && r.explains?.some(id => !old.some(o => o.id === id)))
      recordError("INVALID_EXPLAINS", "补录应指向已落图的决定");
    const targets = r.targets.map(t => ({ ...t, ...snapshot(t.nodeId) }));
    appended.push({ ...r, targets, recordedAt: now });
    known.add(r.id);
  }
  const combined = [...old, ...appended];
  if (hasPrivateLocator(appended))
    recordError("PRIVATE_LOCATOR", "关联目标含不可共享的定位或凭据，请先清理目标标题");
  const previousGroups = old.flatMap(r => r.type === "decision" ? r.requiredGroups : []);
  const completed = new Set(graph.applications?.flatMap(a => a.groups.map(g => g.id)));
  for (const g of included) {
    if (completed.has(g.id)) recordError("ALREADY_IMPLEMENTED", "该组已落实");
    const original = previousGroups.find(x => x.id === g.id);
    if (original && (g.kind !== "required" || original.goal !== g.goal ||
        JSON.stringify(original.recordIds) !== JSON.stringify(g.recordIds)))
      recordError("GROUP_MISMATCH", "补齐实施组须沿用原目标和记录");
    if (g.kind === "required" && !g.recordIds.some(id => combined.some(r => r.id === id && r.type === "decision")))
      recordError("MISSING_DECISION", "必需组须关联决定");
    if (g.recordIds.some(id => !known.has(id) || combined.some(r => r.type === "decision" && r.replaces === id)))
      recordError("INACTIVE_RECORD", "实施组须引用生效或同时采纳的记录");
  }
  const changes = diffGraphs(before, graph);
  const nodeIds = new Set<string>();
  const edgeKeys = new Set<string>();
  for (const op of changes) {
    if ("source" in op) edgeKeys.add(edgeKey(op.source, op.target));
    else nodeIds.add(op.op === "add_node" ? op.node.id : op.id);
  }
  // A change to another field of the same node cannot fulfil an obligation.
  const changedFields = new Map<string, Set<string>>();
  for (const op of changes) if (op.op === "update_node") {
    const keys = changedFields.get(op.id) ?? new Set<string>();
    for (const key of [...Object.keys(op.set ?? {}), ...op.unset ?? []]) keys.add(key);
    changedFields.set(op.id, keys);
  }
  const fieldOwners = new Map<string, string>();
  for (const g of included) {
    let changed = false;
    for (const i of g.opIndices) {
      const op = patch.ops[i]!;
      if (op.op === "update_node") {
        for (const field of [...Object.keys(op.set ?? {}), ...op.unset ?? []]) {
          const key = op.id + "." + field;
          const owner = fieldOwners.get(key);
          if (owner && owner !== g.id)
            recordError("OVERLAPPING_FIELD", "多个实施组修改同一字段，请合组或拆分文稿");
          fieldOwners.set(key, g.id);
          if (changedFields.get(op.id)?.has(field)) changed = true;
        }
      } else if ("source" in op) changed ||= edgeKeys.has(edgeKey(op.source, op.target));
      else changed ||= nodeIds.has(op.op === "add_node" ? op.node.id : op.id);
    }
    if (!changed) recordError("EMPTY_IMPLEMENTATION", "实施组未产生实际图修改，不能记为已落实");
  }
  const canonBefore = canonicalizeGraph(before);
  const canonAfter = canonicalizeGraph(graph);
  const beforeNodes = new Map(canonBefore.nodes.map(n => [n.id, n]));
  const afterNodes = new Map(canonAfter.nodes.map(n => [n.id, n]));
  const beforeEdges = new Map(canonBefore.edges.map(e => [edgeKey(e.source, e.target), e]));
  const afterEdges = new Map(canonAfter.edges.map(e => [edgeKey(e.source, e.target), e]));
  const wholeEffect = computeGraphEffect(canonBefore, canonAfter);

  const explicitRemoveEdgeOwners = new Map<string, Set<string>>();
  for (const g of included) {
    for (const i of g.opIndices) {
      const op = patch.ops[i]!;
      if (op.op === "remove_edge") {
        const k = edgeKey(op.source, op.target);
        const set = explicitRemoveEdgeOwners.get(k) ?? new Set<string>();
        set.add(g.id);
        explicitRemoveEdgeOwners.set(k, set);
      }
    }
  }

  const executed = included.map(g => {
    const gAddedNodes = new Set<string>();
    const gRemovedNodes = new Set<string>();
    const gAddedEdges = new Set<string>();
    const gRemovedEdges = new Set<string>();
    const gStatusChangeIds = new Set<string>();
    const gWordingChangedIds = new Set<string>();

    for (const i of g.opIndices) {
      const op = patch.ops[i]!;
      if (op.op === "add_node") {
        if (!beforeNodes.has(op.node.id) && afterNodes.has(op.node.id)) gAddedNodes.add(op.node.id);
      } else if (op.op === "remove_node") {
        const ids = op.cascade ? collectNodeSubtreeIds(canonBefore.nodes, op.id) : new Set([op.id]);
        for (const id of ids) {
          if (beforeNodes.has(id) && !afterNodes.has(id)) gRemovedNodes.add(id);
        }
      } else if (op.op === "add_edge") {
        const k = edgeKey(op.source, op.target);
        if (!beforeEdges.has(k) && afterEdges.has(k)) gAddedEdges.add(k);
      } else if (op.op === "remove_edge") {
        const k = edgeKey(op.source, op.target);
        if (beforeEdges.has(k) && !afterEdges.has(k)) gRemovedEdges.add(k);
      } else if (op.op === "update_node") {
        const aNode = beforeNodes.get(op.id);
        const bNode = afterNodes.get(op.id);
        if (!aNode || !bNode) continue;
        const touched = new Set<string>([...Object.keys(op.set ?? {}), ...(op.unset ?? [])]);
        if (touched.has("status") && aNode.status !== bNode.status) gStatusChangeIds.add(op.id);
        if (WORDING_FIELDS.some(f => touched.has(f) && aNode[f] !== bNode[f])) gWordingChangedIds.add(op.id);
      }
    }

    // Include edges implicitly removed by node deletion in this group unless another group explicitly removed them.
    if (gRemovedNodes.size) {
      for (const [k, edge] of beforeEdges) {
        if (afterEdges.has(k)) continue;
        if (!gRemovedNodes.has(edge.source) && !gRemovedNodes.has(edge.target)) continue;
        const ownersOfEdge = explicitRemoveEdgeOwners.get(k);
        if (!ownersOfEdge || ownersOfEdge.has(g.id)) gRemovedEdges.add(k);
      }
    }

    const gStatusChanges: StatusChange[] = [...gStatusChangeIds].sort().map(id => {
      const aNode = beforeNodes.get(id)!;
      const bNode = afterNodes.get(id)!;
      return {
        nodeId: id,
        ...(aNode.status !== undefined ? { from: aNode.status } : {}),
        ...(bNode.status !== undefined ? { to: bNode.status } : {})
      };
    });

    const effect: ChangeEffect = {
      addedNodeIds: [...gAddedNodes].sort(),
      removedNodeIds: [...gRemovedNodes].sort(),
      addedEdgeKeys: [...gAddedEdges].sort(),
      removedEdgeKeys: [...gRemovedEdges].sort(),
      statusChanges: gStatusChanges,
      wordingChangedNodeIds: [...gWordingChangedIds].sort()
    };

    return {
      ...g,
      addedTargets: g.opIndices.flatMap(i => {
        const op = patch.ops[i]!;
        return op.op === "add_node" && nodes.has(op.node.id) ? [snapshot(op.node.id)] : [];
      }),
      effect
    };
  });

  const includedOpIndices = new Set(included.flatMap(g => g.opIndices));
  let hasUngroupedChanges = false;
  for (const i of selected) {
    if (i >= patch.ops.length || includedOpIndices.has(i)) continue;
    const op = patch.ops[i]!;
    if (op.op === "update_node") {
      for (const field of [...Object.keys(op.set ?? {}), ...(op.unset ?? [])]) {
        if (changedFields.get(op.id)?.has(field)) hasUngroupedChanges = true;
      }
    } else if ("source" in op) {
      if (edgeKeys.has(edgeKey(op.source, op.target))) hasUngroupedChanges = true;
    } else {
      const id = op.op === "add_node" ? op.node.id : op.id;
      if (nodeIds.has(id)) hasUngroupedChanges = true;
    }
  }

  const unlockedNodeIds = computeNewlyUnlockedNodes(before, graph).map(n => n.id);
  const receipt: Application = {
    id: stableId("a", graph.id, patch.id), patchId: patch.id, requestId: plan.requestId,
    appliedAt: now, beforeRev, selectedIndices: indices, recordIds: appended.map(r => r.id),
    groups: executed, nodeIds: [...nodeIds].sort(), edgeKeys: [...edgeKeys].sort(),
    unlockedNodeIds,
    effect: { ...wholeEffect, unlockedNodeIds, hasUngroupedChanges }
  };
  const result: Graph = { ...graph, schemaVersion: 2, records: combined,
    applications: [...(graph.applications ?? []), receipt] };
  const validation = validateGraph(result);
  if (!validation.ok) throw new ApplyError(validation.errors[0]!.message, validation.errors);
  if (before.schemaVersion === 1) applied.warnings.push({
    level: "warning", path: "schemaVersion", code: "UPGRADE_TO_V2",
    message: "采纳记录会保存升级前快照并升级到 v2，旧版客户端无法读写。"
  });
  else if (!(before.applications ?? []).some(a => a.effect)) applied.warnings.push({
    level: "warning", path: "applications", code: "UPGRADE_APPLICATION_EFFECT",
    message: "本次写入将新增应用效果摘要字段，写入前会保存快照，旧版构建可能无法读写该图谱。"
  });
  return { ...applied, graph: canonicalizeGraph(result) };
}
