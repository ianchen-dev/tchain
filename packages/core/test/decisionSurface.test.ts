import { describe, expect, it } from "vitest";
import {
  applyOps,
  applySelectedPatchOps,
  compileActivity,
  compileContext,
  compileWorkspaceActivity,
  hashGraph,
  preparePatchOps,
  type Graph,
  type HistorySnapshotEntry,
  type Op,
  type PatchFile,
  type RecordDraft,
  type RecordPlan
} from "../src/index.js";

const T15 = "2026-12-15T08:00:00.000Z";
const T18 = "2026-12-18T12:19:15.000Z";
const NOW = "2026-12-19T18:00:00+08:00";
const TZ = 480;

const FORBIDDEN_LEADER_JARGON = [
  "直接关联",
  "共同影响",
  "同期变化",
  "未绑定",
  "无法判断",
  "归因",
  "因为该决定"
];

function applyRecords(
  base: Graph,
  id: string,
  records: RecordDraft[],
  ops: Op[] = [],
  groups: RecordPlan["groups"] = [],
  options: { now?: string; beforeRev?: number; selectedIndices?: number[] } = {}
) {
  const patch: PatchFile = {
    id,
    graphId: base.id,
    baseHash: hashGraph(base),
    title: id,
    author: "test",
    rationale: "",
    createdAt: options.now ?? T18,
    state: "pending",
    diagnostics: [],
    ops: preparePatchOps(base, ops).ops,
    recordPlan: { requestId: id, records, groups }
  };
  const allIndices =
    options.selectedIndices ??
    Array.from({ length: patch.ops.length + records.length }, (_, i) => i);
  return applySelectedPatchOps(base, patch, allIndices, {
    now: options.now ?? T18,
    beforeRev: options.beforeRev ?? 1
  });
}

function buildAnnouncementBackfillFixture(): {
  graph: Graph;
  snapshots: HistorySnapshotEntry[];
} {
  const rev72: Graph = {
    schemaVersion: 1,
    id: "ann",
    title: "公告替代",
    nodes: [
      { id: "Q8", type: "decision", title: "500 股基线", status: "done" },
      { id: "Q_HYBRID", type: "decision", title: "解析路由决策" },
      { id: "OPT_MULTI", type: "option", title: "302 多账号池", status: "parked", statusNote: "二期按需开启", parentId: "Q_HYBRID" },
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

  const current = applyRecords(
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

  return { graph: current, snapshots };
}

describe("N14_SURFACE · weekly key tradeoffs & inspector decisionHistory", () => {
  it("B01 omits keyTradeoffs and decisionHistory completely on v1 graphs", () => {
    const v1: Graph = {
      schemaVersion: 1,
      id: "plain-v1",
      title: "普通 v1 图",
      nodes: [
        { id: "G", type: "goal", title: "目标", status: "active" },
        {
          id: "T1",
          type: "task",
          title: "任务 1",
          status: "done",
          parentId: "G",
          createdAt: T15,
          updatedAt: T18,
          statusChangedAt: T18
        }
      ],
      edges: []
    };

    const act = compileActivity(v1, { since: "14d", now: NOW, tzOffsetMinutes: TZ });
    expect(act.data.keyTradeoffs).toBeUndefined();
    expect(act.text).not.toContain("关键取舍");
    expect(act.text).not.toContain("本周拍板");

    const ctx = compileContext(v1, "T1", { expandDecisions: true });
    expect(ctx.data.decisionHistory).toBeUndefined();
  });

  it("B06/B12/B13 renders 3 buckets, max 2 lines/topic, leader-safe wording, review cues, and estimate tag", () => {
    const { graph, snapshots } = buildAnnouncementBackfillFixture();

    const leader = compileActivity(graph, {
      since: "2026-12-12",
      until: "2026-12-19",
      now: NOW,
      tzOffsetMinutes: TZ,
      snapshots
    });

    const kt = leader.data.keyTradeoffs!;
    expect(kt).toBeDefined();
    expect(kt.audience).toBe("leader");
    // B12: D9 & D10-5 (12-15 occurred, 12-18 recorded) are in backfilled with occurredAt, NOT decided or implemented
    expect(kt.buckets.decided.map((e) => e.topic)).toEqual(["首次展示条件"]);
    expect(kt.buckets.backfilled.map((e) => e.topic).sort()).toEqual([
      "D10-5 · 合并四段配置",
      "D9 · 一期容量承诺"
    ]);
    expect(kt.buckets.implemented).toEqual([]);
    expect(leader.text).toContain("### 本周拍板（1）");
    expect(leader.text).toContain("### 本周补录（2）");
    expect(leader.text).toContain("### 本周落实（0）");
    expect(leader.text).toContain("2026-12-15 拍板，2026-12-18 补录");

    // B13: Leader wording MUST NOT contain attribution jargon
    for (const term of FORBIDDEN_LEADER_JARGON) {
      expect(leader.text).not.toContain(term);
    }
    // B13: restatement reason -> "原因未记录" + reviewCue
    const demo = kt.buckets.decided[0]!;
    expect(demo.reasonStatus).toBe("restatement");
    expect(demo.reasonText).toBe("原因未记录");
    expect(kt.reviewCues.map((c) => c.topic)).toContain("首次展示条件");
    expect(leader.text).toContain("理由：原因未记录");
    expect(leader.text).toContain("待补复盘线索");
    expect(leader.text).toContain("图上现状：新增 Q_VERIFY_100");
    // B13: estimate-only basis -> "依据为测算，未实测"
    const d9 = kt.buckets.backfilled.find((e) => e.topic.startsWith("D9"))!;
    expect(d9.basisOnlyEstimates).toBe(true);
    expect(leader.text).toContain("依据为测算，未实测");

    // B06: verify every topic entry inside 关键取舍 is strictly 2 lines (bullet + indented detail)
    const ktSection = leader.text.split("## ① 本周完成")[0]!;
    const topicLines = ktSection
      .split("\n")
      .filter((line) => line.startsWith("- **[") || line.startsWith("  - 理由："));
    expect(topicLines).toHaveLength(6); // 3 topics * 2 lines each
    for (let i = 0; i < topicLines.length; i += 2) {
      expect(topicLines[i]).toMatch(/^- \*\*\[(新立|修订|否决)\]/);
      expect(topicLines[i + 1]).toMatch(/^  - 理由：.* ｜ 影响：.* ｜ 验证：/);
    }

    // Agent mode exposes explicit attribution labels
    const agent = compileActivity(graph, {
      since: "2026-12-12",
      until: "2026-12-19",
      now: NOW,
      tzOffsetMinutes: TZ,
      audience: "agent",
      snapshots
    });
    expect(agent.text).toContain("[同期变化，未计入实施效果]");
    expect(agent.text).toContain("快照 92→93");
  });

  it("B04 degrades missing snapshots cleanly in both leader and agent modes", () => {
    const { graph, snapshots } = buildAnnouncementBackfillFixture();
    const partial = snapshots.filter((s) => s.rev !== 92);

    const leader = compileActivity(graph, {
      since: "2026-12-12",
      until: "2026-12-19",
      now: NOW,
      tzOffsetMinutes: TZ,
      snapshots: partial
    });
    expect(leader.data.keyTradeoffs!.buckets.decided[0]!.effectText).toContain("暂未查到对应图变化记录");
    for (const term of FORBIDDEN_LEADER_JARGON) {
      expect(leader.text).not.toContain(term);
    }

    const agent = compileActivity(graph, {
      since: "2026-12-12",
      until: "2026-12-19",
      now: NOW,
      tzOffsetMinutes: TZ,
      audience: "agent",
      snapshots: partial
    });
    expect(agent.text).toContain("[无法判断]");
  });

  it("B11 keeps per-decision direct effects distinct, marks joint unlocks, and deduplicates weekly totals once", () => {
    const base: Graph = {
      schemaVersion: 1,
      id: "b11",
      title: "B11 周报去重",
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
        { source: "V_CN", target: "Q4", kind: "depends_on" }
      ]
    };

    const ops: Op[] = [
      { op: "update_node", id: "Q_ARCH", set: { status: "done", conclusion: "薄封装定案" } },
      { op: "remove_node", id: "ARCH_1", cascade: false },
      { op: "remove_node", id: "ARCH_2", cascade: false },
      { op: "remove_node", id: "ARCH_3", cascade: false },
      { op: "remove_node", id: "ARCH_4", cascade: false },
      { op: "remove_node", id: "ARCH_5", cascade: false },
      { op: "add_node", node: { id: "Q_VERIFY_100", type: "task", title: "100 股联合验证", status: "todo" } },
      { op: "remove_edge", source: "V_CN", target: "Q4" },
      { op: "add_edge", source: "V_CN", target: "Q_VERIFY_100", kind: "depends_on" },
      { op: "add_edge", source: "Q_VERIFY_100", target: "Q4", kind: "depends_on" }
    ];

    const records: RecordDraft[] = [
      {
        key: "dec-a",
        type: "decision",
        source: "owner",
        occurredAt: "2026-12-18",
        targets: [{ nodeId: "Q_ARCH" }],
        topic: "决定 A · 删除冗余架构节点",
        scope: "一期",
        choice: "accept",
        needsChanges: true,
        statement: "删除 5 个架构设计节点，直接进入薄封装编码。",
        reason: "减少中间文档成本。"
      },
      {
        key: "dec-b",
        type: "decision",
        source: "owner",
        occurredAt: "2026-12-18",
        targets: [{ nodeId: "Q4" }],
        topic: "决定 B · 插入联合验证门槛",
        scope: "一期",
        choice: "accept",
        needsChanges: true,
        statement: "一期交付前必须先通过 100 股联合验证。",
        reason: "保障对外展示稳定性。"
      }
    ];
    const groups: RecordPlan["groups"] = [
      { key: "g-a", kind: "required", goal: "删 5 个架构节点", recordIds: ["dec-a"], opIndices: [0, 1, 2, 3, 4, 5] },
      { key: "g-b", kind: "required", goal: "插联合验证门槛", recordIds: ["dec-b"], opIndices: [6, 7, 8, 9] }
    ];

    const graph = applyRecords(base, "batch-ab", records, ops, groups, { now: T18, beforeRev: 5 }).graph;
    const act = compileActivity(graph, {
      since: "2026-12-12",
      until: "2026-12-19",
      now: NOW,
      tzOffsetMinutes: TZ
    });

    const kt = act.data.keyTradeoffs!;
    expect(kt.buckets.implemented).toHaveLength(2);
    const itemA = kt.buckets.implemented.find((i) => i.topic.includes("决定 A"))!;
    const itemB = kt.buckets.implemented.find((i) => i.topic.includes("决定 B"))!;

    expect(itemA.effectText).toContain("删除 5 个节点");
    expect(itemA.effectText).not.toContain("Q_VERIFY_100");
    expect(itemA.effectText).toContain("本批共同解锁 6 个任务");

    expect(itemB.effectText).toContain("Q_VERIFY_100");
    expect(itemB.effectText).not.toContain("删除 5 个节点");
    expect(itemB.effectText).toContain("本批共同解锁 6 个任务");

    expect(kt.deduplicatedEffects.totals.unlockedNodeIds).toHaveLength(6);
    expect(act.text).toContain("本区间落实合计（去重）");
    expect(act.text).toContain("解锁 6 个任务");
    for (const term of FORBIDDEN_LEADER_JARGON) {
      expect(act.text).not.toContain(term);
    }
  });

  it("B06 prioritizes conflict/pending tradeoffs and preserves folded counts under tight maxTokens", () => {
    const base: Graph = {
      schemaVersion: 1,
      id: "budget",
      title: "预算截断与冲突优先",
      nodes: [
        { id: "N1", type: "task", title: "节点 1", status: "todo" },
        { id: "N2", type: "task", title: "节点 2", status: "todo" },
        { id: "N3", type: "task", title: "节点 3", status: "todo" },
        { id: "N4", type: "task", title: "节点 4", status: "todo" }
      ],
      edges: []
    };

    const g1 = applyRecords(
      base,
      "p1",
      [
        {
          key: "d-ok-1",
          type: "decision",
          source: "owner",
          occurredAt: "2026-12-18",
          targets: [{ nodeId: "N1" }],
          topic: "普通决定一",
          scope: "一期",
          choice: "accept",
          needsChanges: false,
          statement: "保持普通配置方案一，用于验证低优先级在预算不足时优先被折叠。",
          reason: "降低维护复杂度。"
        },
        {
          key: "d-ok-2",
          type: "decision",
          source: "owner",
          occurredAt: "2026-12-18",
          targets: [{ nodeId: "N2" }],
          topic: "普通决定二",
          scope: "一期",
          choice: "accept",
          needsChanges: false,
          statement: "保持普通配置方案二，用于验证低优先级在预算不足时优先被折叠。",
          reason: "保持结构清晰。"
        },
        {
          key: "d-pending",
          type: "decision",
          source: "owner",
          occurredAt: "2026-12-18",
          targets: [{ nodeId: "N3" }],
          topic: "待同步高优决定",
          scope: "一期",
          choice: "accept",
          needsChanges: true,
          statement: "必须补齐 N3 实施组，当前执行图尚未同步。",
          reason: "避免遗漏关键前置条件。"
        },
        {
          key: "obs-1",
          type: "observation",
          source: "test",
          targets: [{ nodeId: "N1" }],
          decisionId: "d-ok-1",
          coverage: "联调",
          result: "passed",
          statement: "通过",
          evidence: { path: "docs/ok.md", revision: "r1", observedAt: T18 }
        },
        {
          key: "obs-2",
          type: "observation",
          source: "test",
          targets: [{ nodeId: "N2" }],
          decisionId: "d-ok-2",
          coverage: "联调",
          result: "passed",
          statement: "通过",
          evidence: { path: "docs/ok.md", revision: "r1", observedAt: T18 }
        },
        {
          key: "d-conflict",
          type: "decision",
          source: "owner",
          occurredAt: "2026-12-18",
          targets: [{ nodeId: "N4" }],
          topic: "证据冲突最高优决定",
          scope: "一期",
          choice: "accept",
          needsChanges: false,
          statement: "要求 N4 接口满足延迟指标。",
          reason: "保障主流程体验。"
        },
        {
          key: "obs-c1",
          type: "observation",
          source: "test",
          targets: [{ nodeId: "N4" }],
          decisionId: "d-conflict",
          coverage: "整链",
          result: "passed",
          statement: "一次通过",
          evidence: { path: "docs/a.md", revision: "r1", observedAt: T18 }
        },
        {
          key: "obs-c2",
          type: "observation",
          source: "test",
          targets: [{ nodeId: "N4" }],
          decisionId: "d-conflict",
          coverage: "整链",
          result: "failed",
          statement: "另一次失败",
          evidence: { path: "docs/b.md", revision: "r2", observedAt: T18 }
        }
      ],
      [{ op: "update_node", id: "N3", set: { status: "active" } }],
      [{ key: "g-pend", kind: "required", goal: "更新 N3 执行图", recordIds: ["d-pending"], opIndices: [0] }],
      // Select only the 8 records (indices 1..8), leaving op 0 unapplied so d-pending has sync === "pending"
      { now: T18, beforeRev: 1, selectedIndices: [1, 2, 3, 4, 5, 6, 7, 8] }
    ).graph;

    const full = compileActivity(g1, {
      since: "2026-12-12",
      until: "2026-12-19",
      now: NOW,
      tzOffsetMinutes: TZ,
      fileExists: () => true
    });
    const fullTopics = full.data.keyTradeoffs!.buckets.decided.map((i) => i.topic);
    expect(fullTopics[0]).toBe("证据冲突最高优决定");
    expect(fullTopics[1]).toBe("待同步高优决定");

    // Trim aggressively so normal passed items are folded while conflict + pending survive at the front
    const tight = compileActivity(g1, {
      since: "2026-12-12",
      until: "2026-12-19",
      now: NOW,
      tzOffsetMinutes: TZ,
      fileExists: () => true,
      maxTokens: Math.max(180, Math.floor(full.estimatedTokens * 0.7))
    });
    expect(tight.data.keyTradeoffs!.truncatedCounts.decided).toBeGreaterThan(0);
    expect(tight.data.keyTradeoffs!.buckets.decided[0]!.topic).toBe("证据冲突最高优决定");
    expect(tight.text).toMatch(/…其余 \d+ 条已按预算折叠/);
    expect(tight.data.truncatedSections).toContain("关键取舍");

    // Workspace activity should NOT fold a graph whose only window activity is keyTradeoffs
    const ws = compileWorkspaceActivity([g1], {
      since: "2026-12-12",
      until: "2026-12-19",
      now: NOW,
      tzOffsetMinutes: TZ,
      fileExists: () => true
    });
    expect(ws.text).toContain("有更新");
    expect(ws.text).toContain("### 关键取舍");
  });

  it("populates compileContext decisionHistory only when expandDecisions or includeDecisionHistory is set", () => {
    const { graph, snapshots } = buildAnnouncementBackfillFixture();

    const normal = compileContext(graph, "Q4", { snapshots });
    expect(normal.data.decisionHistory).toBeUndefined();

    const inspector = compileContext(graph, "Q4", { expandDecisions: true, snapshots });
    expect(inspector.data.decisionHistory?.hasDecisionHistory).toBe(true);
    expect(inspector.data.decisionHistory?.topics).toHaveLength(1);
    expect(inspector.data.decisionHistory?.topics[0]!.versions).toHaveLength(2);
    expect(inspector.data.decisionHistory?.topics[0]!.currentVersion!.relatedBackground[0]!.topic).toBe(
      "D9 · 一期容量承诺"
    );
  });
});
