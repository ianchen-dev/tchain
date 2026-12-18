import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  applyOps, applySelectedPatchOps, evaluatePatchAgainstGraph, extractPatchTouchedTargets, hashGraph,
  preparePatchOps, readDecisions, type Graph, type PatchFile, type RecordPlan
} from "@tchain/core";
import { PatchReviewDrawer } from "../src/components/PatchReviewDrawer.js";
import { useWorkbenchStore as store } from "../src/store.js";

const graph: Graph = {
  schemaVersion: 1, id: "delivery", title: "交付", edges: [],
  nodes: ["Q4", "CONFIG"].map(id => ({ id, title: id, type: "task", status: "todo" }))
};
const plan: RecordPlan = {
  requestId: "first",
  records: [
    { key: "meeting", type: "basis", statement: "上级要求尽早展示", targets: [{ nodeId: "Q4" }],
      source: "reported", kind: "reported" },
    { key: "gate", type: "decision", statement: "展示前验证 100 股", topic: "展示", scope: "一期",
      choice: "accept", needsChanges: true, source: "owner", basedOn: ["meeting"], targets: [{ nodeId: "Q4" }] }
  ],
  groups: [
    { key: "verify", kind: "required", goal: "联合验证前置", recordIds: ["gate"], opIndices: [0, 1, 2] },
    { key: "limit", kind: "optional", goal: "101 股报错", recordIds: ["gate"], opIndices: [3] }
  ]
};
const patch: PatchFile = {
  id: "p1", graphId: graph.id, title: "调整门槛", author: "proposer", state: "pending",
  baseHash: hashGraph(graph), rationale: "会后补充", diagnostics: [], recordPlan: plan,
  ops: preparePatchOps(graph, [
    { op: "update_node", id: "Q4", set: { description: "100 股冷热启动" } },
    { op: "add_node", node: { id: "VERIFY", title: "联合验证", type: "task", status: "todo" } },
    { op: "add_edge", source: "VERIFY", target: "Q4" },
    { op: "update_node", id: "CONFIG", set: { description: "101 股报错" } }
  ]).ops
};

function open(current = graph, proposal = patch) {
  store.setState({ ...store.getInitialState(), graph: current, activeGraphId: current.id, loading: false,
    pendingPatches: [{ patch: proposal, file: "p1.patch.json", evaluation: evaluatePatchAgainstGraph(current, proposal),
      touched: extractPatchTouchedTargets(proposal.ops, current),
      overlap: { overlappingPatchIds: [], overlappingNodeIds: [], overlappingEdgeKeys: [] } }] });
  store.getState().openPatchReview();
}
const draw = () => renderToStaticMarkup(createElement(PatchReviewDrawer));
const selected = () => store.getState().reviewSelectedIndices;

beforeEach(() => {
  vi.spyOn(React, "useSyncExternalStore").mockImplementation((_subscribe, getSnapshot) => getSnapshot());
  open();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("shows distinct sources, v2 warning, evidence gap and implementation choices", () => {
  const html = draw();
  for (const line of ["提案人 · proposer", "会外转述", "确认 · 负责人", "可选建议 · Agent",
    "本版未见验证证据", "一并采纳", "只记录决定", "旧版客户端无法读写", "完整共享内容"]) {
    expect(html).toContain(line);
  }
  expect(selected()).toEqual([0, 1, 2, 3, 4, 5]);
  store.getState().openReviewOpDetail(2);
  expect(draw()).toContain("整组 3 项联动");
});

it("links group members, referenced decisions and basis without forcing optional work", () => {
  const { toggleReviewOp } = store.getState();
  toggleReviewOp(3, false);
  expect(selected()).toEqual([0, 1, 2, 4, 5]);
  toggleReviewOp(2, false);
  expect(selected()).toEqual([4, 5]);
  expect(draw()).toContain("待同步 1 组");
  toggleReviewOp(4, false);
  expect(selected()).toEqual([]);
  toggleReviewOp(0, true);
  expect(selected()).toEqual([0, 1, 2, 4, 5]);
  toggleReviewOp(3, true);
  toggleReviewOp(5, false);
  expect(selected()).toEqual([4]);
  toggleReviewOp(3, true);
  expect(selected()).toEqual([3, 4, 5]);
});

it("records only checked records in one request and keeps the schedule intact", async () => {
  const only = [4, 5];
  const saved = applySelectedPatchOps(graph, patch, only).graph;
  const http = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, graph: saved, hash: hashGraph(saved),
    appliedIndices: only, savedRev: { rev: 1 }, warnings: [], inverse: [] }))
    .mockResolvedValueOnce(Response.json({ patches: [] }));
  vi.stubGlobal("fetch", http);
  await store.getState().applyActivePatch("recordsOnly");
  expect(JSON.parse(http.mock.calls[0]![1].body)).toEqual({ only });
  expect(http.mock.calls.filter(([url]) => url.endsWith("/apply"))).toHaveLength(1);
  expect(store.getState()).toMatchObject({ reviewTarget: null, patchUnlockNotice: null,
    graph: { nodes: graph.nodes, edges: graph.edges, schemaVersion: 2 } });
  expect(readDecisions(store.getState().graph!)[0]?.sync).toBe("pending");
});

it("explains why new targets prevent a record-only approval and links creation on recheck", () => {
  const changed = structuredClone(patch);
  changed.recordPlan!.records[1]!.targets = [{ nodeId: "VERIFY" }];
  open(graph, changed);
  expect(draw()).toContain("无法单独记录 · 请一并选中新目标的建节点操作");
  store.getState().toggleReviewOp(1, false);
  expect(selected()).toEqual([4]);
  store.getState().toggleReviewOp(5, true);
  expect(selected()).toEqual([0, 1, 2, 4, 5]);
});

it("blocks stale grouped changes, preserving the independent choice and record-only option", () => {
  const newer = applyOps(graph, [{ op: "update_node", id: "Q4", set: { description: "已变更" } }]).graph;
  open(newer);
  expect(selected()).toEqual([3, 4, 5]);
  expect(draw()).toContain("待同步 1 组");
  store.getState().toggleReviewOp(0, true);
  expect(draw()).toContain('role="alert"');
});

it("keeps deferrals during a live refresh and requires stale selections to be resolved", async () => {
  store.getState().toggleReviewOp(3, false);
  const newer = applyOps(graph, [{ op: "update_node", id: "Q4", set: { description: "已变更" } }]).graph;
  const item = { ...store.getState().pendingPatches[0], evaluation: evaluatePatchAgainstGraph(newer, patch) };
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(Response.json({ graphs: [{ id: graph.id, valid: true }] }))
    .mockResolvedValueOnce(Response.json({ graph: newer, hash: hashGraph(newer) }))
    .mockResolvedValueOnce(Response.json({ patches: [item] })));
  await store.getState().refreshActiveGraph();
  expect(selected()).toEqual([0, 1, 2, 4, 5]);
  expect(draw()).toContain('role="alert"');
  store.getState().toggleReviewOp(1, false);
  expect(selected()).toEqual([4, 5]);
  expect(draw()).not.toContain('role="alert"');
});

it("keeps ordinary review free of decision controls and handles record-only proposals", () => {
  open(graph, { ...patch, recordPlan: undefined });
  expect(draw()).not.toContain("联合审阅");
  expect(draw()).toContain("应用勾选变更");
  open(graph, { ...patch, ops: [], recordPlan: {
    requestId: "keep", groups: [], records: [
      { key: "keep", type: "decision", source: "owner", statement: "保留原配置", topic: "移除配置",
        scope: "一期", choice: "reject", targets: [{ nodeId: "CONFIG" }], needsChanges: false }
    ]
  } });
  expect(draw()).toContain("否决 · 负责人");
  expect(draw()).toContain("无需改图");
  expect(draw()).toContain("采纳记录");
  expect(draw()).not.toContain("只记录决定");
});
