import { describe, expect, it } from "vitest";
import {
  applyOps,
  applySelectedPatchOps,
  classifyReasonStatus,
  compileDecisionHistory,
  computeGraphEffect,
  hashGraph,
  preparePatchOps,
  serializeGraph,
  validateGraph,
  type Graph,
  type HistorySnapshotEntry,
  type Op,
  type PatchFile,
  type RecordDraft,
  type RecordPlan
} from "../src/index.js";

const T15 = "2026-12-15T08:00:00.000Z";
const T18 = "2026-12-18T12:19:15.000Z";
const T19 = "2026-12-19T09:00:00.000Z";

function makePatch(
  base: Graph,
  id: string,
  records: RecordDraft[],
  ops: Op[] = [],
  groups: RecordPlan["groups"] = [],
  now = T18
): PatchFile {
  return {
    id,
    graphId: base.id,
    baseHash: hashGraph(base),
    title: id,
    author: "test",
    rationale: "",
    createdAt: now,
    state: "pending",
    diagnostics: [],
    ops: preparePatchOps(base, ops).ops,
    recordPlan: { requestId: id, records, groups }
  };
}

function applyAll(
  base: Graph,
  id: string,
  records: RecordDraft[],
  ops: Op[] = [],
  groups: RecordPlan["groups"] = [],
  options: { now?: string; beforeRev?: number } = {}
) {
  const p = makePatch(base, id, records, ops, groups, options.now ?? T18);
  const allIndices = Array.from({ length: p.ops.length + records.length }, (_, i) => i);
  return applySelectedPatchOps(base, p, allIndices, {
    now: options.now ?? T18,
    beforeRev: options.beforeRev ?? 1
  });
}

describe("N14_HISTORY · compileDecisionHistory & apply-time effect recording", () => {
  it("B01 returns empty history for v1 graphs without records", () => {
    const v1: Graph = {
      schemaVersion: 1,
      id: "plain",
      title: "普通 v1 图",
      nodes: [
        { id: "G", type: "goal", title: "目标", status: "active" },
        { id: "T1", type: "task", title: "任务 1", status: "todo", parentId: "G" }
      ],
      edges: []
    };
    const history = compileDecisionHistory(v1, {
      window: { sinceIso: "2026-12-12T00:00:00.000Z", untilIso: "2026-12-19T23:59:59.000Z" }
    });
    expect(history.hasDecisionHistory).toBe(false);
    expect(history.schemaVersion).toBe(1);
    expect(history.topics).toEqual([]);
    expect(history.windowBuckets).toBeUndefined();
    expect(history.deduplicatedEffects.entries).toEqual([]);
  });

  it("B11 separates per-group direct effects from batch-level joint unlocks and deduplicates totals", () => {
    // Decision A deletes 5 architecture design nodes (unblocking 6 coding tasks via direct Q_ARCH edges)
    // Decision B rewires the Q4 acceptance gate by adding Q_VERIFY_100
    // Both land in ONE patch application -> A gets the 5 deletions, B gets Q_VERIFY_100 + edges,
    // and the 6 unlocked tasks are attributed as "joint" and counted ONCE in deduplicated totals.
    const base: Graph = {
      schemaVersion: 1,
      id: "delivery",
      title: "B11 多决定同批",
      nodes: [
        { id: "Q_ARCH", type: "decision", title: "架构设计", status: "active" },
        { id: "ARCH_1", type: "task", title: "架构 1", status: "todo" },
        { id: "ARCH_2", type: "task", title: "架构 2", status: "todo" },
        { id: "ARCH_3", type: "task", title: "架构 3", status: "todo" },
        { id: "ARCH_4", type: "task", title: "架构 4", status: "todo" },
        { id: "ARCH_5", type: "task", title: "架构 5", status: "todo" },
        { id: "CODE_1", type: "task", title: "编码 1", status: "todo" },
        { id: "CODE_2", type: "task", title: "编码 2", status: "todo" },
        { id: "CODE_3", type: "task", title: "编码 3", status: "todo" },
        { id: "CODE_4", type: "task", title: "编码 4", status: "todo" },
        { id: "CODE_5", type: "task", title: "编码 5", status: "todo" },
        { id: "CODE_6", type: "task", title: "编码 6", status: "todo" },
        { id: "V_CN", type: "task", title: "巨潮真测", status: "todo" },
        { id: "V_FIN", type: "task", title: "财报真测", status: "todo" },
        { id: "Q4", type: "milestone", title: "一期交付", status: "todo" }
      ],
      edges: [
        { source: "Q_ARCH", target: "ARCH_1", kind: "depends_on" },
        { source: "ARCH_1", target: "CODE_1", kind: "depends_on" },
        { source: "ARCH_1", target: "CODE_2", kind: "depends_on" },
        { source: "ARCH_2", target: "CODE_3", kind: "depends_on" },
        { source: "ARCH_3", target: "CODE_4", kind: "depends_on" },
        { source: "ARCH_4", target: "CODE_5", kind: "depends_on" },
        { source: "ARCH_5", target: "CODE_6", kind: "depends_on" },
        { source: "V_CN", target: "Q4", kind: "depends_on" },
        { source: "V_FIN", target: "Q4", kind: "depends_on" }
      ]
    };

    const ops: Op[] = [
      // Group A (0..5): finish Q_ARCH and delete ARCH_1..5 (unblocks CODE_1..6!)
      { op: "update_node", id: "Q_ARCH", set: { status: "done", conclusion: "定案薄封装" } },
      { op: "remove_node", id: "ARCH_1", cascade: false },
      { op: "remove_node", id: "ARCH_2", cascade: false },
      { op: "remove_node", id: "ARCH_3", cascade: false },
      { op: "remove_node", id: "ARCH_4", cascade: false },
      { op: "remove_node", id: "ARCH_5", cascade: false },
      // Group B (6..11): add Q_VERIFY_100 + rewire Q4 gate
      { op: "add_node", node: { id: "Q_VERIFY_100", type: "task", title: "100 股联合验证", status: "todo" } },
      { op: "remove_edge", source: "V_CN", target: "Q4" },
      { op: "remove_edge", source: "V_FIN", target: "Q4" },
      { op: "add_edge", source: "V_CN", target: "Q_VERIFY_100", kind: "depends_on" },
      { op: "add_edge", source: "V_FIN", target: "Q_VERIFY_100", kind: "depends_on" },
      { op: "add_edge", source: "Q_VERIFY_100", target: "Q4", kind: "depends_on" }
    ];

    const records: RecordDraft[] = [
      {
        key: "dec-a",
        type: "decision",
        source: "owner",
        occurredAt: "2026-12-18",
        targets: [{ nodeId: "Q_ARCH" }],
        topic: "D10-1 · 精简编码前架构节点",
        scope: "一期",
        choice: "accept",
        needsChanges: true,
        statement: "删除 5 个独立模块架构设计节点，直接进入薄封装编码。",
        reason: "减少中间文档开销，优先跑通主流程。"
      },
      {
        key: "dec-b",
        type: "decision",
        source: "owner",
        occurredAt: "2026-12-18",
        targets: [{ nodeId: "Q4" }],
        topic: "首次展示条件",
        scope: "一期",
        choice: "accept",
        needsChanges: true,
        statement: "先完成 100 股双路联合验证再向老板展示。",
        reason: "保障量化组可正常试用接口。"
      }
    ];

    const groups: RecordPlan["groups"] = [
      { key: "g-a", kind: "required", goal: "删除 5 个架构节点", recordIds: ["dec-a"], opIndices: [0, 1, 2, 3, 4, 5] },
      { key: "g-b", kind: "required", goal: "插入联合验证门槛", recordIds: ["dec-b"], opIndices: [6, 7, 8, 9, 10, 11] }
    ];

    const applied = applyAll(base, "batch-ab", records, ops, groups, { now: T18, beforeRev: 5 });
    expect(validateGraph(applied.graph).ok).toBe(true);
    expect(hashGraph(JSON.parse(serializeGraph(applied.graph)))).toBe(hashGraph(applied.graph));

    // Persisted receipt records per-group & batch effects accurately
    const receipt = applied.graph.applications![0]!;
    expect(receipt.effect?.hasUngroupedChanges).toBe(false);
    expect(receipt.effect?.unlockedNodeIds).toEqual(["CODE_1", "CODE_2", "CODE_3", "CODE_4", "CODE_5", "CODE_6"]);
    expect(receipt.groups[0]!.effect?.removedNodeIds).toEqual(["ARCH_1", "ARCH_2", "ARCH_3", "ARCH_4", "ARCH_5"]);
    expect(receipt.groups[0]!.effect?.addedNodeIds).toEqual([]);
    expect(receipt.groups[1]!.effect?.addedNodeIds).toEqual(["Q_VERIFY_100"]);
    expect(receipt.groups[1]!.effect?.removedNodeIds).toEqual([]);
    expect(receipt.groups[1]!.effect?.addedEdgeKeys).toHaveLength(3);
    expect(receipt.groups[1]!.effect?.removedEdgeKeys).toHaveLength(2);

    const history = compileDecisionHistory(applied.graph, {
      window: { sinceIso: "2026-12-14T00:00:00.000Z", untilIso: "2026-12-19T23:59:59.000Z" }
    });
    expect(history.hasDecisionHistory).toBe(true);
    expect(history.topics).toHaveLength(2);

    const vA = history.topics.find(t => t.topic.includes("D10-1"))!.currentVersion!;
    const vB = history.topics.find(t => t.topic === "首次展示条件")!.currentVersion!;

    // A's direct group effect only has the 5 deletions + Q_ARCH update (never Q_VERIFY_100)
    const aGroup = vA.effects.find(e => e.scope === "group")!;
    expect(aGroup.attribution).toBe("direct");
    expect(aGroup.countsAsImplemented).toBe(true);
    expect(aGroup.effect.removedNodeIds).toEqual(["ARCH_1", "ARCH_2", "ARCH_3", "ARCH_4", "ARCH_5"]);
    expect(aGroup.effect.addedNodeIds).toEqual([]);
    expect(aGroup.effect.statusChanges).toEqual([{ nodeId: "Q_ARCH", from: "active", to: "done" }]);
    expect(aGroup.effect.wordingChangedNodeIds).toEqual(["Q_ARCH"]);

    // B's direct group effect only has Q_VERIFY_100 + 3 added / 2 removed edges (never ARCH_1..5)
    const bGroup = vB.effects.find(e => e.scope === "group")!;
    expect(bGroup.attribution).toBe("direct");
    expect(bGroup.countsAsImplemented).toBe(true);
    expect(bGroup.effect.addedNodeIds).toEqual(["Q_VERIFY_100"]);
    expect(bGroup.effect.removedNodeIds).toEqual([]);
    expect(bGroup.effect.addedEdgeKeys).toHaveLength(3);
    expect(bGroup.effect.removedEdgeKeys).toHaveLength(2);

    // Unlocks belong to a multi-group batch -> attributed as "joint" on both, deduplicated ONCE in totals!
    const aUnlock = vA.effects.find(e => e.scope === "unlock")!;
    const bUnlock = vB.effects.find(e => e.scope === "unlock")!;
    expect(aUnlock.attribution).toBe("joint");
    expect(bUnlock.attribution).toBe("joint");
    expect(aUnlock.dedupKey).toBe(bUnlock.dedupKey);
    expect(aUnlock.sharedDecisionIds).toHaveLength(2);

    expect(history.deduplicatedEffects.totals.removedNodeIds).toEqual(["ARCH_1", "ARCH_2", "ARCH_3", "ARCH_4", "ARCH_5"]);
    expect(history.deduplicatedEffects.totals.addedNodeIds).toEqual(["Q_VERIFY_100"]);
    expect(history.deduplicatedEffects.totals.unlockedNodeIds).toEqual(["CODE_1", "CODE_2", "CODE_3", "CODE_4", "CODE_5", "CODE_6"]);
    expect(history.deduplicatedEffects.entries.filter(e => e.scope === "unlock")).toHaveLength(1);
    expect(history.windowBuckets!.deduplicatedEffects.totals.unlockedNodeIds).toHaveLength(6);
  });

  it("attributes unlocks as direct ONLY when a single decision owns the entire application without ungrouped edits", () => {
    const base: Graph = {
      schemaVersion: 1,
      id: "single",
      title: "单决定独占应用",
      nodes: [
        { id: "A", type: "task", title: "前置", status: "active" },
        { id: "B", type: "task", title: "下游", status: "todo" },
        { id: "EXTRA", type: "task", title: "无关任务", status: "todo" }
      ],
      edges: [{ source: "A", target: "B", kind: "depends_on" }]
    };

    // Case 1: Single decision, single group, no ungrouped edits -> unlock is "direct"
    const clean = applyAll(
      base,
      "only-a",
      [{
        key: "d1",
        type: "decision",
        source: "owner",
        targets: [{ nodeId: "A" }],
        topic: "放行",
        scope: "一期",
        choice: "accept",
        needsChanges: true,
        statement: "前置确认完成"
      }],
      [{ op: "update_node", id: "A", set: { status: "done" } }],
      [{ key: "g1", kind: "required", goal: "完成 A", recordIds: ["d1"], opIndices: [0] }],
      { now: T18, beforeRev: 1 }
    ).graph;
    const cleanHist = compileDecisionHistory(clean);
    const cleanUnlock = cleanHist.topics[0]!.currentVersion!.effects.find(e => e.scope === "unlock")!;
    expect(cleanUnlock.attribution).toBe("direct");
    expect(cleanUnlock.countsAsImplemented).toBe(true);
    expect(cleanUnlock.effect.unlockedNodeIds).toEqual(["B"]);

    // Case 2: Same group + an ungrouped edit on EXTRA -> unlock downgrades to "concurrent" (includesUngroupedChanges)
    const mixed = applyAll(
      base,
      "mixed-a",
      [{
        key: "d1",
        type: "decision",
        source: "owner",
        targets: [{ nodeId: "A" }],
        topic: "放行",
        scope: "一期",
        choice: "accept",
        needsChanges: true,
        statement: "前置确认完成"
      }],
      [
        { op: "update_node", id: "A", set: { status: "done" } },
        { op: "update_node", id: "EXTRA", set: { title: "顺手改的无关任务" } }
      ],
      [{ key: "g1", kind: "required", goal: "完成 A", recordIds: ["d1"], opIndices: [0] }],
      { now: T18, beforeRev: 1 }
    ).graph;
    expect(mixed.applications![0]!.effect?.hasUngroupedChanges).toBe(true);
    const mixedHist = compileDecisionHistory(mixed);
    const mixedUnlock = mixedHist.topics[0]!.currentVersion!.effects.find(e => e.scope === "unlock")!;
    expect(mixedUnlock.attribution).toBe("concurrent");
    expect(mixedUnlock.countsAsImplemented).toBe(false);
    expect(mixedUnlock.includesUngroupedChanges).toBe(true);
    expect(mixedHist.deduplicatedEffects.totals.unlockedNodeIds).toEqual([]);
  });

  it("B02/B03/B04/B12/B13 isolates basis from relatedBackground, handles backfill snapshots, missing snapshots, and 3-column window buckets", () => {
    // Reconstruct the real announcement backfill scenario cleanly:
    // rev 72 -> rev 73 (12-15): D9 updates Q8 wording (0 status changes!)
    // rev 92 -> rev 93 (12-18): Q_VERIFY_100 added & wired before Q4
    // rev 93 -> current (12-18): pure-record backfill adding 2 basis + D9 (12-15) + Q4 v1 -> v2 (12-18) + D10-5 (12-15 reject)
    const rev72: Graph = {
      schemaVersion: 1,
      id: "ann",
      title: "公告替代",
      nodes: [
        { id: "Q8", type: "decision", title: "500 股基线", status: "done" },
        { id: "Q_HYBRID", type: "decision", title: "解析路由决策" },
        { id: "OPT_MULTI", type: "option", title: "302 多账号池", status: "parked", statusNote: "二期按需开启", parentId: "Q_HYBRID" },
        { id: "OPT_LOCAL", type: "option", title: "本地快路径", status: "parked", statusNote: "二期按需开启", parentId: "Q_HYBRID" },
        { id: "Q_COMPAT_3", type: "task", title: "四段配置", status: "todo" },
        { id: "Q4", type: "milestone", title: "一期交付", status: "todo" },
        { id: "V_CN", type: "task", title: "巨潮真测", status: "todo" },
        { id: "V_FIN", type: "task", title: "财报真测", status: "todo" }
      ],
      edges: [
        { source: "V_CN", target: "Q4", kind: "depends_on" },
        { source: "V_FIN", target: "Q4", kind: "depends_on" }
      ]
    };

    const rev73 = applyOps(rev72, [
      { op: "update_node", id: "Q8", set: { title: "一期定标：100 股冷热启动", conclusion: "500 股退回历史对照" } }
    ]).graph;

    const rev92 = rev73;
    const rev93 = applyOps(rev92, [
      { op: "add_node", node: { id: "Q_VERIFY_100", type: "task", title: "100 股联合验证", status: "todo" } },
      { op: "remove_edge", source: "V_CN", target: "Q4" },
      { op: "remove_edge", source: "V_FIN", target: "Q4" },
      { op: "add_edge", source: "V_CN", target: "Q_VERIFY_100", kind: "depends_on" },
      { op: "add_edge", source: "V_FIN", target: "Q_VERIFY_100", kind: "depends_on" },
      { op: "add_edge", source: "Q_VERIFY_100", target: "Q4", kind: "depends_on" }
    ]).graph;

    const current = applyAll(
      rev93,
      "backfill-records",
      [
        {
          key: "est-500",
          type: "basis",
          kind: "estimate",
          source: "estimate",
          targets: [{ nodeId: "Q8" }],
          statement: "500 股最初为启发式参考值，复核后退回历史对照。"
        },
        {
          key: "meeting",
          type: "basis",
          kind: "reported",
          source: "reported",
          targets: [{ nodeId: "Q8" }, { nodeId: "Q4" }],
          statement: "上级希望加快进度，先做出来给老板看效果。"
        },
        {
          key: "d9",
          type: "decision",
          source: "owner",
          occurredAt: "2026-12-15",
          targets: [{ nodeId: "Q8" }, { nodeId: "Q_HYBRID" }],
          topic: "D9 · 一期容量承诺",
          scope: "一期",
          choice: "accept",
          needsChanges: false,
          basedOn: ["est-500"],
          statement: "一期保障单批 100 股冷热启动，500 股仅作历史对照。",
          reason: "基于单账号吞吐测算，先让两路流程跑通。"
        },
        {
          key: "demo-v1",
          type: "decision",
          source: "owner",
          occurredAt: "2026-12-18",
          targets: [{ nodeId: "Q4" }],
          topic: "首次展示条件",
          scope: "一期",
          choice: "accept",
          needsChanges: false,
          statement: "两路跑通即可展示，规模和性能暂缓。"
        },
        {
          key: "demo-v2",
          type: "decision",
          source: "owner",
          occurredAt: "2026-12-18",
          targets: [{ nodeId: "Q4" }, { nodeId: "Q8" }, { nodeId: "Q_VERIFY_100" }],
          topic: "首次展示条件",
          scope: "一期",
          choice: "accept",
          needsChanges: false,
          basedOn: ["meeting"],
          replaces: "demo-v1",
          statement: "先完成 100 股联合验证再向老板展示。",
          reason: "负责人将容量保障提前到首展之前。旧口径已被此次决定取代。"
        },
        {
          key: "d10-5",
          type: "decision",
          source: "owner",
          occurredAt: "2026-12-15",
          targets: [{ nodeId: "Q_COMPAT_3" }],
          topic: "D10-5 · 合并四段配置",
          scope: "一期",
          choice: "reject",
          needsChanges: false,
          statement: "拒绝合并四段分项配置。",
          reason: "便于逐项核对配置边界。"
        }
      ],
      [],
      [],
      { now: T18, beforeRev: 93 }
    ).graph;

    const snapshots: HistorySnapshotEntry[] = [
      { rev: 72, at: T15, title: "应用提案前：D9 定标 100 股", graph: rev72 },
      { rev: 73, at: "2026-12-15T08:30:00.000Z", title: "应用提案前：后续", graph: rev73 },
      { rev: 92, at: "2026-12-18T10:14:37.000Z", title: "应用提案前：插入 Q_VERIFY_100", graph: rev92 },
      { rev: 93, at: T18, title: "应用提案前：首次决策补录", graph: rev93 }
    ];

    // Full snapshot replay for node Q4 (B02 / B03 / B13)
    const q4Hist = compileDecisionHistory(current, { nodeId: "Q4", snapshots });
    expect(q4Hist.topics).toHaveLength(1);
    const demoTopic = q4Hist.topics[0]!;
    expect(demoTopic.versions).toHaveLength(2);
    expect(demoTopic.versions[0]!.versionNumber).toBe(1);
    expect(demoTopic.versions[0]!.isCurrent).toBe(false);
    expect(demoTopic.versions[0]!.reasonStatus).toBe("missing");
    // Same-batch superseded predecessor must NOT inherit successor's concurrent snapshot diff
    expect(demoTopic.versions[0]!.effects).toEqual([]);

    const v2 = demoTopic.currentVersion!;
    expect(v2.versionNumber).toBe(2);
    // B02: strictly 1 direct basis ("meeting"); est-500 NEVER leaks into Q4 directBasis!
    expect(v2.directBasis).toHaveLength(1);
    expect(v2.directBasis[0]!.kind).toBe("reported");
    // B02: D9 appears in collapsed relatedBackground (shared target Q8), NOT directBasis
    expect(v2.relatedBackground).toHaveLength(1);
    expect(v2.relatedBackground[0]!.topic).toBe("D9 · 一期容量承诺");
    expect(v2.relatedBackground[0]!.sharedTargetNodeIds).toEqual(["Q8"]);
    // B02/B03: Q_VERIFY_100 change is marked "concurrent" and excluded from implemented totals
    expect(v2.effects).toHaveLength(1);
    expect(v2.effects[0]!.attribution).toBe("concurrent");
    expect(v2.effects[0]!.countsAsImplemented).toBe(false);
    expect(v2.effects[0]!.effect.addedNodeIds).toEqual(["Q_VERIFY_100"]);
    expect(v2.effects[0]!.effect.addedEdgeKeys).toHaveLength(3);
    expect(v2.effects[0]!.effect.removedEdgeKeys).toHaveLength(2);
    expect(v2.verification.status).toBe("unseen");
    // B13: restatement reason is flagged
    expect(v2.reasonStatus).toBe("restatement");
    expect(q4Hist.deduplicatedEffects.entries).toEqual([]);
    expect(q4Hist.deduplicatedEffects.excludedNonAttributedCount).toBe(1);

    // Whole graph with 2-week window (B12 / B13 / derived alternatives)
    const fullHist = compileDecisionHistory(current, {
      snapshots,
      window: { sinceIso: "2026-12-12T00:00:00.000Z", untilIso: "2026-12-19T23:59:59.000Z" }
    });
    const d9Version = fullHist.topics.find(t => t.topic.startsWith("D9"))!.currentVersion!;
    // B13: D9's direct basis is only an estimate -> basisOnlyEstimates === true
    expect(d9Version.basisOnlyEstimates).toBe(true);
    expect(d9Version.reasonStatus).toBe("present");
    // Derived alternatives find shelved child options OPT_MULTI & OPT_LOCAL
    expect(d9Version.alternatives.map(a => a.id).sort()).toEqual(["OPT_LOCAL", "OPT_MULTI"]);
    // D9 wording change on Q8 (0 status changes) is captured as concurrent
    expect(d9Version.effects[0]!.attribution).toBe("concurrent");
    expect(d9Version.effects[0]!.effect.wordingChangedNodeIds).toEqual(["Q8"]);
    expect(d9Version.effects[0]!.effect.statusChanges).toEqual([]);

    // B12: D9 (12-15 occurred, 12-18 recorded, not implemented) is in `backfilled` with occurredAt, NOT `implemented`
    const buckets = fullHist.windowBuckets!;
    const d9Backfill = buckets.backfilled.find(e => e.topic.startsWith("D9"));
    expect(d9Backfill).toBeDefined();
    expect(d9Backfill!.occurredAt).toBe("2026-12-15");
    expect(buckets.decided.some(e => e.topic.startsWith("D9"))).toBe(false);
    expect(buckets.implemented).toEqual([]);
    // Same-day v1 -> v2 revision collapses to ONE entry (v2) per topic in `decided` (B06)
    const demoDecided = buckets.decided.filter(e => e.topic === "首次展示条件");
    expect(demoDecided).toHaveLength(1);
    expect(demoDecided[0]!.decisionId).toBe(v2.decision.id);
    expect(demoDecided[0]!.versionNumber).toBe(2);

    // B04: Delete rev-0092 snapshot -> Q4 degrades to "undetermined", while D9 (rev 72->73) still works normally!
    const partialSnapshots = snapshots.filter(s => s.rev !== 92);
    const degraded = compileDecisionHistory(current, { snapshots: partialSnapshots });
    const q4Degraded = degraded.topics.find(t => t.topic === "首次展示条件")!.currentVersion!;
    const d9Intact = degraded.topics.find(t => t.topic.startsWith("D9"))!.currentVersion!;
    expect(q4Degraded.effects[0]!.attribution).toBe("undetermined");
    expect(q4Degraded.effects[0]!.countsAsImplemented).toBe(false);
    expect(d9Intact.effects[0]!.attribution).toBe("concurrent");
    expect(d9Intact.effects[0]!.effect.wordingChangedNodeIds).toEqual(["Q8"]);
  });

  it("B07 extracts graph-history inferred parked/discarded tradeoffs without mutating graph.records", () => {
    const rev1: Graph = {
      schemaVersion: 1,
      id: "inferred",
      title: "历史推断",
      nodes: [
        { id: "G", type: "goal", title: "目标", status: "active" },
        { id: "OPT1", type: "option", title: "废弃路线", status: "todo", parentId: "G" },
        { id: "OPT2", type: "option", title: "搁置路线", status: "todo", parentId: "G" }
      ],
      edges: []
    };
    const rev2 = applyOps(rev1, [
      { op: "update_node", id: "OPT1", set: { status: "discarded", statusNote: "接口受限" } },
      { op: "update_node", id: "OPT2", set: { status: "parked", statusNote: "二期条件开启" } }
    ]).graph;

    const beforeHash = hashGraph(rev2);
    const history = compileDecisionHistory(rev2, {
      snapshots: [{ rev: 1, at: T15, title: "剪枝前", graph: rev1 }]
    });

    // B07: never mutates graph or writes inferred tradeoffs into records
    expect(hashGraph(rev2)).toBe(beforeHash);
    expect(rev2.records).toBeUndefined();
    expect(history.inferredTradeoffs).toHaveLength(2);
    expect(history.inferredTradeoffs.map(t => `${t.nodeId}:${t.toStatus}`).sort()).toEqual([
      "OPT1:discarded",
      "OPT2:parked"
    ]);
    expect(history.inferredTradeoffs.every(t => t.origin === "graph_history_inferred" && t.mayExpire)).toBe(true);
  });

  it("preserves backward compatibility with pre-N14 v2 graphs lacking effect fields and warns on first effect write", () => {
    const base: Graph = {
      schemaVersion: 1,
      id: "legacy",
      title: "旧版 v2",
      nodes: [
        { id: "A", type: "task", title: "旧任务", status: "todo" },
        { id: "B", type: "task", title: "新任务", status: "todo" }
      ],
      edges: []
    };
    const v2 = applyAll(
      base,
      "first",
      [{
        key: "d1",
        type: "decision",
        source: "owner",
        targets: [{ nodeId: "A" }],
        topic: "任务 A",
        scope: "一期",
        choice: "accept",
        needsChanges: true,
        statement: "推进 A"
      }],
      [{ op: "update_node", id: "A", set: { status: "active" } }],
      [{ key: "g1", kind: "required", goal: "启动 A", recordIds: ["d1"], opIndices: [0] }],
      { now: T15, beforeRev: 1 }
    ).graph;

    // Strip `effect` fields to simulate a pre-N14 v2 graph already on disk
    const legacyV2: Graph = structuredClone(v2);
    delete legacyV2.applications![0]!.effect;
    delete legacyV2.applications![0]!.groups[0]!.effect;
    expect(validateGraph(legacyV2).ok).toBe(true);

    // Without snapshots -> legacy group degrades honestly to "undetermined"
    const noSnap = compileDecisionHistory(legacyV2);
    expect(noSnap.topics[0]!.currentVersion!.effects[0]!.attribution).toBe("undetermined");
    expect(noSnap.topics[0]!.currentVersion!.effects[0]!.countsAsImplemented).toBe(false);

    // With retained snapshot rev-1 -> legacy group shows "concurrent" (still excluded from implemented totals)
    const withSnap = compileDecisionHistory(legacyV2, {
      snapshots: [{ rev: 1, at: T15, graph: base }]
    });
    expect(withSnap.topics[0]!.currentVersion!.effects[0]!.attribution).toBe("concurrent");
    expect(withSnap.topics[0]!.currentVersion!.effects[0]!.effect.statusChanges).toEqual([
      { nodeId: "A", from: "todo", to: "active" }
    ]);

    // First N14 write on a legacy v2 graph emits UPGRADE_APPLICATION_EFFECT warning
    const upgraded = applyAll(
      legacyV2,
      "second",
      [{
        key: "d2",
        type: "decision",
        source: "owner",
        targets: [{ nodeId: "B" }],
        topic: "任务 B",
        scope: "一期",
        choice: "accept",
        needsChanges: false,
        statement: "保持 B"
      }],
      [],
      [],
      { now: T19, beforeRev: 2 }
    );
    expect(upgraded.warnings.some(w => w.code === "UPGRADE_APPLICATION_EFFECT")).toBe(true);
    expect(upgraded.graph.applications![1]!.effect).toBeDefined();
  });

  it("handles cascade node deletion in per-group effects and shared multi-decision groups cleanly", () => {
    const base: Graph = {
      schemaVersion: 1,
      id: "cascade",
      title: "级联删与共享组",
      nodes: [
        { id: "P", type: "task", title: "父容器", status: "todo" },
        { id: "C1", type: "task", title: "子 1", status: "todo", parentId: "P" },
        { id: "C2", type: "task", title: "子 2", status: "todo", parentId: "P" },
        { id: "D", type: "task", title: "下游", status: "todo" }
      ],
      edges: [{ source: "C1", target: "D", kind: "depends_on" }]
    };

    const applied = applyAll(
      base,
      "shared-cascade",
      [
        {
          key: "x",
          type: "decision",
          source: "owner",
          targets: [{ nodeId: "D" }],
          topic: "议题 X",
          scope: "一期",
          choice: "accept",
          needsChanges: true,
          statement: "移除旧分支"
        },
        {
          key: "y",
          type: "decision",
          source: "owner",
          targets: [{ nodeId: "D" }],
          topic: "议题 Y",
          scope: "一期",
          choice: "accept",
          needsChanges: true,
          statement: "同步精简下游前置"
        }
      ],
      [{ op: "remove_node", id: "P", cascade: true }],
      [{ key: "g-xy", kind: "required", goal: "级联删除 P", recordIds: ["x", "y"], opIndices: [0] }],
      { now: T18, beforeRev: 1 }
    ).graph;

    const grpEffect = applied.applications![0]!.groups[0]!.effect!;
    expect(grpEffect.removedNodeIds).toEqual(["C1", "C2", "P"]);
    expect(grpEffect.removedEdgeKeys).toEqual(["C1->D"]);

    const hist = compileDecisionHistory(applied);
    const eX = hist.topics[0]!.currentVersion!.effects.find(e => e.scope === "group")!;
    const eY = hist.topics[1]!.currentVersion!.effects.find(e => e.scope === "group")!;
    // Shared group -> attributed as "joint" and deduplicated once in totals
    expect(eX.attribution).toBe("joint");
    expect(eY.attribution).toBe("joint");
    expect(eX.dedupKey).toBe(eY.dedupKey);
    expect(hist.deduplicatedEffects.entries.filter(e => e.scope === "group")).toHaveLength(1);
    expect(hist.deduplicatedEffects.totals.removedNodeIds).toEqual(["C1", "C2", "P"]);
  });

  it("classifies reasonStatus deterministically and computes pure computeGraphEffect diffs", () => {
    expect(classifyReasonStatus({ statement: "先验 100 股", reason: undefined })).toBe("missing");
    expect(classifyReasonStatus({ statement: "先验 100 股再展示", reason: "先验 100 股再展示" })).toBe("restatement");
    expect(
      classifyReasonStatus({
        statement: "先完成联合验证再展示",
        reason: "负责人将容量保障提前到首展之前。旧口径已被此次决定取代。",
        replaces: "r_old"
      })
    ).toBe("restatement");
    expect(
      classifyReasonStatus({
        statement: "先完成联合验证再展示",
        reason: "基于单账号吞吐测算，保障量化组可正常试用接口。",
        replaces: "r_old"
      })
    ).toBe("present");

    const g1: Graph = {
      schemaVersion: 1,
      id: "eff",
      title: "E",
      nodes: [{ id: "A", type: "task", title: "旧", status: "todo" }],
      edges: []
    };
    const g2: Graph = {
      schemaVersion: 1,
      id: "eff",
      title: "E",
      nodes: [{ id: "A", type: "task", title: "新", status: "todo" }],
      edges: []
    };
    const diff = computeGraphEffect(g1, g2);
    expect(diff.statusChanges).toEqual([]);
    expect(diff.wordingChangedNodeIds).toEqual(["A"]);
  });
});
