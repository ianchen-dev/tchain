import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import {
  applyOps,
  applySelectedPatchOps,
  compileDecisionHistory,
  getNodeDecisions,
  hashGraph,
  type Graph,
  type HistorySnapshotEntry,
  type PatchFile
} from "@tchain/core";
import { DecisionList } from "../src/components/NodeDecisionsSection.js";
import { compileNodeCopyPayload } from "../src/utils/contextCopy.js";

const root: Graph = {
  schemaVersion: 1, id: "sample", title: "测试", edges: [],
  nodes: [
    { id: "A", type: "decision", title: "一期", status: "active" },
    { id: "B", type: "task", title: "联调", status: "todo", parentId: "A" },
    { id: "C", type: "task", title: "旧版", status: "todo" }
  ]
};
const targets = [{ nodeId: "A", subtree: true }, { nodeId: "C" }];
const draft: PatchFile = {
  id: "first", graphId: root.id, title: "联调", author: "test", state: "pending",
  baseHash: hashGraph(root), rationale: "", diagnostics: [], ops: [],
  recordPlan: { requestId: "first", groups: [], records: [
    { key: "meeting", type: "basis", source: "reported", kind: "reported", statement: "要求尽快联调", targets },
    { key: "gate", type: "decision", source: "owner", choice: "reject", topic: "文件替代", scope: "一期",
      statement: "使用在线接口", reason: "核对真实覆盖率", needsChanges: false, basedOn: ["meeting"], targets },
    { key: "obs", type: "observation", source: "test", result: "passed", coverage: "组件", statement: "组件测速",
      decisionId: "gate", evidence: { path: "test.md", revision: "run1", observedAt: "2026-12-18T02:00:00Z" }, targets }
  ] }
};
const graph = applySelectedPatchOps(root, draft, [0,1,2]).graph;
function draw(base: Graph, report = false, exists = true) {
  const decisions = getNodeDecisions(base, "B", {
    pendingPatches: base === root ? [draft] : [], expandDecisions: true, fileExists: () => exists
  });
  return renderToStaticMarkup(createElement(DecisionList, {
    report, workspaceId: "test", items: decisions?.items ?? [], jump() {}, review() {}
  }));
}

it("renders the reviewed source, implementation state and scoped evidence without claiming a session", () => {
  const html = draw(graph);
  for (const text of ["为什么", "否决「文件替代」", "无需改图", "当时依据 · 转述", "应用凭据", "无明确", "仅限「组件」通过", "test.md"]) {
    expect(html).toContain(text);
  }
  expect(draw(graph, false, false)).toContain("文件缺失");
  const removed = applyOps(graph, [{ op: "remove_node", id: "C", cascade: false }]).graph;
  expect(draw(removed)).toContain("原节点已删除");
  expect(draw(root)).toContain("查看待审提案");
  expect(draw(root, true)).toBe("");
  const presentation = draw(graph, true);
  expect(presentation).toContain("使用在线接口");
  expect(presentation).not.toContain("负责人");
  expect(presentation).not.toContain("要求尽快联调");
});

it("keeps full copy and lightweight locator distinct", () => {
  const full = compileNodeCopyPayload(graph, "B", "full-collapsed", "test");
  const anchor = compileNodeCopyPayload(graph, "B", "anchor", "test");
  expect(full.text).toContain("否决「文件替代」");
  expect(full.text).toContain("核对真实覆盖率");
  expect(anchor.text).not.toContain("使用在线接口");
  expect(anchor.text).toContain("get_node_context");
});

it("B02/B03/B04/B05/B07 renders evolution strip, collapsed relatedBackground, attribution tiers, and hides all in report view", () => {
  const rev92: Graph = {
    schemaVersion: 1,
    id: "ann",
    title: "公告替代",
    nodes: [
      { id: "Q8", type: "decision", title: "100 股基线", status: "done" },
      { id: "Q4", type: "milestone", title: "一期交付", status: "todo" },
      { id: "OPT_OLD", type: "option", title: "旧方案", status: "todo" },
      { id: "V_CN", type: "task", title: "巨潮真测", status: "todo" }
    ],
    edges: [{ source: "V_CN", target: "Q4", kind: "depends_on" }]
  };
  const rev93 = applyOps(rev92, [
    { op: "add_node", node: { id: "Q_VERIFY_100", type: "task", title: "100 股联合验证", status: "todo" } },
    { op: "remove_edge", source: "V_CN", target: "Q4" },
    { op: "add_edge", source: "V_CN", target: "Q_VERIFY_100", kind: "depends_on" },
    { op: "add_edge", source: "Q_VERIFY_100", target: "Q4", kind: "depends_on" },
    { op: "update_node", id: "OPT_OLD", set: { status: "parked", statusNote: "二期再评估" } }
  ]).graph;

  const backfill: PatchFile = {
    id: "bf",
    graphId: "ann",
    title: "补录",
    author: "test",
    state: "pending",
    baseHash: hashGraph(rev93),
    rationale: "",
    diagnostics: [],
    ops: [],
    recordPlan: {
      requestId: "bf",
      groups: [],
      records: [
        {
          key: "b-est",
          type: "basis",
          kind: "estimate",
          source: "estimate",
          statement: "500 股仅为早期测算参考值。",
          targets: [{ nodeId: "Q8" }]
        },
        {
          key: "b-meet",
          type: "basis",
          kind: "reported",
          source: "reported",
          statement: "上级希望尽快做出效果给老板看。",
          targets: [{ nodeId: "Q4" }]
        },
        {
          key: "d9",
          type: "decision",
          source: "owner",
          occurredAt: "2026-12-15",
          choice: "accept",
          topic: "D9 · 一期容量承诺",
          scope: "一期",
          statement: "一期单批 100 股冷热启动。",
          reason: "基于单账号吞吐测算。",
          needsChanges: false,
          basedOn: ["b-est"],
          targets: [{ nodeId: "Q8" }]
        },
        {
          key: "v1",
          type: "decision",
          source: "owner",
          occurredAt: "2026-12-18",
          choice: "accept",
          topic: "首次展示条件",
          scope: "一期",
          statement: "两路跑通即可，规模暂缓。",
          needsChanges: false,
          targets: [{ nodeId: "Q4" }]
        },
        {
          key: "v2",
          type: "decision",
          source: "owner",
          occurredAt: "2026-12-18",
          choice: "accept",
          topic: "首次展示条件",
          scope: "一期",
          statement: "先完成 100 股联合验证再向老板展示。",
          reason: "负责人将容量保障提前到首展之前，取代旧口径。",
          needsChanges: false,
          basedOn: ["b-meet"],
          replaces: "v1",
          targets: [{ nodeId: "Q4" }, { nodeId: "Q8" }, { nodeId: "Q_VERIFY_100" }]
        }
      ]
    }
  };
  const current = applySelectedPatchOps(rev93, backfill, [0, 1, 2, 3, 4], {
    now: "2026-12-18T12:19:15.000Z",
    beforeRev: 93
  }).graph;
  const snapshots: HistorySnapshotEntry[] = [
    { rev: 92, at: "2026-12-18T10:14:37.000Z", title: "插入前", graph: rev92 },
    { rev: 93, at: "2026-12-18T12:19:15.000Z", title: "补录前", graph: rev93 }
  ];

  const q4Decisions = getNodeDecisions(current, "Q4", { expandDecisions: true });
  const q4History = compileDecisionHistory(current, { nodeId: "Q4", snapshots });
  const html = renderToStaticMarkup(
    createElement(DecisionList, {
      report: false,
      workspaceId: "test",
      items: q4Decisions?.items ?? [],
      decisionHistory: q4History,
      jump() {},
      review() {}
    })
  );

  expect(html).toContain("演进（共 2 版）");
  expect(html).toContain("第 1 版");
  expect(html).toContain("第 2 版");
  expect(html).toContain("上级希望尽快做出效果给老板看");
  expect(html).toContain("原因未记录");
  expect(html).toContain("同期变化");
  expect(html).toContain("Q_VERIFY_100");
  expect(html).toContain("未见证据");
  // Related background is collapsed by default (no `open` attribute on <details class="tc-decision-related-bg">)
  expect(html).toContain('<details class="tc-decision-related-bg">');
  expect(html).toContain("D9 · 一期容量承诺");
  expect(html).toContain("并非本决定的直接依据");

  // B04: missing snapshot degrades to 无法判断
  const missingHistory = compileDecisionHistory(current, { nodeId: "Q4", snapshots: [snapshots[1]!] });
  const degradedHtml = renderToStaticMarkup(
    createElement(DecisionList, {
      report: false,
      workspaceId: "test",
      items: q4Decisions?.items ?? [],
      decisionHistory: missingHistory,
      jump() {},
      review() {}
    })
  );
  expect(degradedHtml).toContain("无法判断");

  // B05: report view stays clean without evolution, attribution, sources, or related background
  const reportHtml = renderToStaticMarkup(
    createElement(DecisionList, {
      report: true,
      workspaceId: "test",
      items: q4Decisions?.items ?? [],
      decisionHistory: q4History,
      jump() {},
      review() {}
    })
  );
  expect(reportHtml).toContain("先完成 100 股联合验证再向老板展示");
  expect(reportHtml).not.toContain("演进");
  expect(reportHtml).not.toContain("同期变化");
  expect(reportHtml).not.toContain("关联背景");
  expect(reportHtml).not.toContain("负责人");
});
