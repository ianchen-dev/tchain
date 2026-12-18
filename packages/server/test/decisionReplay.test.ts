import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import {
  applyOps, computeNewlyUnlockedNodes, readDecisions, resolveRecordPlan,
  serializeGraph, verificationFor, type Graph, type Op, type RecordDraft, type RecordPlan
} from "@tchain/core";
import {
  applyPatchById, findPatchRecord, listPendingPatches, proposePatch, readHistoryIndex, readValidatedGraph
} from "../src/storage.js";
import { initWorkspace, makeFileExistsChecker } from "../src/workspace.js";

// Synthetic data only. Set N12_SNAPSHOTS to a NEW directory to retain portable
// workspaces. History, archive and machine-local files never enter the export.
const graphId = "delivery";
const financial = "Q_FIN_REPORT_4";
const other = "Q_COMPAT_4";
const verify = "Q_VERIFY_100";
const targets = (...ids: string[]) => ids.map(nodeId => ({ nodeId }));
const v1: Graph = {
  schemaVersion: 1, id: graphId, title: "公告分析一期",
  nodes: [
    { id: "Q4", title: "一期交付", type: "milestone", status: "todo", description: "两路分别完成即可用小样本首展。" },
    { id: "Q8", title: "批次容量", type: "decision", status: "done" },
    { id: "D6", title: "联调交接", type: "decision", status: "done" },
    { id: "CONFIG", title: "分项预算配置", type: "task", status: "done" },
    { id: "LIMIT", title: "单批股票数校验", type: "task", status: "todo" },
    { id: "REGRESSION", title: "批量回归", type: "task", status: "todo" },
    { id: "Q_FIN_REPORT_1", title: "财报接口协调", type: "task", status: "todo" },
    { id: "Q_FIN_REPORT_2", title: "财报数据源配置", type: "task", status: "todo" },
    { id: "Q_FIN_REPORT_3", title: "财报结果映射", type: "task", status: "todo" },
    { id: "Q_COMPAT_1", title: "统一提交入口", type: "task", status: "todo" },
    { id: "Q_COMPAT_2", title: "分析调度", type: "task", status: "todo" },
    { id: "Q_COMPAT_3", title: "分析结果读回", type: "task", status: "todo" },
    { id: "Q_VERIFY", title: "一期验收", type: "milestone" },
    { id: financial, title: "财报单路真测", type: "task", parentId: "Q_VERIFY", status: "todo" },
    { id: other, title: "非财报单路真测", type: "task", parentId: "Q_VERIFY", status: "todo" }
  ],
  edges: [financial, other].map(source => ({ source, target: "Q4" }))
};
const describeNode = (id: string, description: string): Op => ({ op: "update_node", id, set: { description } });
const finish = (id: string): Op => ({ op: "update_node", id, set: { status: "done" } });
// Keep Q4 text at #12 and topology at #13–18 for comparison to the P3 replay.
const ops: Op[] = [
  describeNode("LIMIT", "超过 100 股的单批请求返回容量错误。"),
  describeNode("REGRESSION", "补齐 100 股成功和 101 股拒绝的边界回归。"),
  describeNode("Q_FIN_REPORT_1", "核对在线接口授权、覆盖区间，并取得同股同窗的财报与非财报样本。"),
  describeNode("Q_FIN_REPORT_2", "展示环境配置在线财报接口。"),
  describeNode("Q_FIN_REPORT_3", "记录在线财报的来源标识与覆盖时段。"),
  describeNode("Q_COMPAT_1", "用一次请求提交股票和时间窗口。"),
  describeNode("Q_COMPAT_2", "按原请求自动触发两路分析。"),
  describeNode("Q_COMPAT_3", "按同股同窗读回双路结果，可轮询进度。"),
  describeNode("Q_VERIFY", "单路检查后进行双路冷热启动验收。"),
  describeNode(financial, "完成财报真测后参与联合验证。"),
  describeNode(other, "完成非财报真测后参与联合验证。"),
  describeNode("Q4", "联合验证通过后安排首展。"),
  { op: "add_node", node: { id: verify, title: "100 股双路冷热启动", type: "task", status: "todo", parentId: "Q_VERIFY" } },
  { op: "add_edge", source: financial, target: verify },
  { op: "add_edge", source: other, target: verify },
  { op: "add_edge", source: verify, target: "Q4" },
  { op: "remove_edge", source: financial, target: "Q4" },
  { op: "remove_edge", source: other, target: "Q4" }
];

const owner = { type: "decision", source: "owner", scope: "一期", choice: "accept", needsChanges: false } as const;
function p2(replaces: string): RecordPlan {
  return {
    requestId: "review",
    records: [
      { ...owner, key: "online", topic: "文件替代在线财报", choice: "reject", needsChanges: true,
        targets: targets("Q4", "Q_FIN_REPORT_1", financial),
        statement: "首展须在线接入财报，拒绝用导出文件替代。开发可用离线样本。" },
      { ...owner, key: "join", topic: "双路体验", needsChanges: true,
        targets: targets("Q4", "Q_FIN_REPORT_1", "Q_COMPAT_3"),
        statement: "同一请求按同一股票与时间窗口自动分析并共同读回财报与非财报。" },
      { ...owner, key: "gate", topic: "首次展示条件", needsChanges: true, replaces,
        targets: targets("Q4", "Q8"), statement: "首展前完成 100 股双路冷热启动验证，小样本只用于排障。" }
    ],
    groups: [
      { key: "extra", kind: "optional", source: "agent", goal: "101 股返回容量错误并补边界回归",
        recordIds: ["gate"], opIndices: [0, 1] },
      { key: "source", kind: "required", goal: "配置并核对在线财报接口", recordIds: ["online"], opIndices: [2, 3, 4] },
      { key: "request", kind: "required", goal: "同股同窗双路合并读回", recordIds: ["join"], opIndices: [5, 6, 7] },
      { key: "verify", kind: "required", goal: "将双路联合验证设为一期交付前置", recordIds: ["gate"],
        opIndices: [8, 9, 10, 11, 12, 13, 14, 15, 16, 17] }
    ]
  };
}

function setup(root: string, name: string) {
  const workspaceRoot = path.join(root, name);
  const base = { workspaceRoot, graphId };
  const submit = (title: string, requestId: string, records: RecordDraft[], changes: Op[] = []) =>
    proposePatch({ ...base, title, rationale: title, ops: changes, recordPlan: { requestId, records, groups: [] } });
  const apply = (patchId: string, only?: number[]) => applyPatchById({ ...base, patchId, only });
  return {
    ...base, apply,
    read: () => readValidatedGraph(workspaceRoot, graphId),
    save: async (...args: Parameters<typeof submit>) => apply((await submit(...args)).patch.id),
    review: (recordPlan: RecordPlan, changes = ops, supersedes?: string[]) => proposePatch({
      ...base, title: "一期在线接入、双路汇合与首展条件", rationale: "落实首展范围和验收要求。",
      author: "agent", ops: changes, recordPlan, supersedes
    })
  };
}
type Fixture = ReturnType<typeof setup>;

function snapshot(f: Fixture, name: string) {
  const output = process.env.N12_SNAPSHOTS;
  if (!output) return;
  const dest = path.join(output, name);
  const copy = (file: string) => {
    const target = path.join(dest, path.relative(f.workspaceRoot, file));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL);
  };
  copy(path.join(f.workspaceRoot, ".thoughtchain/graphs/delivery.tgraph.json"));
  for (const { patch } of listPendingPatches(f.workspaceRoot)) copy(findPatchRecord(f.workspaceRoot, patch.id)!.filePath);
  for (const r of f.read().graph.records ?? []) {
    if (r.type === "observation") copy(path.join(f.workspaceRoot, r.evidence.path));
  }
  expect(readValidatedGraph(dest, graphId).hash).toBe(f.read().hash);
  expect(listPendingPatches(dest).length).toBe(listPendingPatches(f.workspaceRoot).length);
}

async function seed(f: Fixture) {
  initWorkspace(f.workspaceRoot);
  fs.writeFileSync(path.join(f.workspaceRoot, ".thoughtchain/graphs/delivery.tgraph.json"), serializeGraph(v1));
  snapshot(f, "v1");
  await f.save("估算吞吐", "estimate", [
    { key: "volume", type: "basis", source: "estimate", kind: "estimate", targets: targets("Q8"),
      statement: "吞吐预算按 500 股估算。" }
  ]);
  const baseline = await f.save("范围与交接", "scope", [
    { ...owner, key: "size", topic: "容量承诺", targets: targets("Q8"), statement: "冷热启动承诺 100 股。" },
    { ...owner, key: "handover", topic: "交接", targets: targets("D6"), statement: "由新增同事接手接口联调。" },
    { ...owner, key: "demo", topic: "首次展示条件", targets: targets("Q4"), statement: "双路分别跑通后可以先展示小样本。" }
  ]);
  const [size, handover, demo] = baseline.graph.applications!.at(-1)!.recordIds;
  const meeting = await f.save("补记进度会议", "meeting", [
    { type: "basis", key: "meeting", kind: "reported", source: "reported", targets: targets("Q8", "D6"),
      statement: "负责人转述上级在进度会上要求尽快展示效果。", explains: [size!, handover!] }
  ]);
  const facts = meeting.graph.records!.filter(r => r.type === "basis");
  expect(facts).toHaveLength(2);
  expect(facts[0]).toMatchObject({ kind: "estimate", source: "estimate" });
  expect(facts[1]).not.toHaveProperty("occurredAt");
  expect(facts[1]).not.toHaveProperty("learnedAt");
  for (const id of ["Q8", "D6"]) {
    const views = readDecisions(meeting.graph, id);
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({ decision: { source: "owner" }, explains: [facts[1]] });
  }
  const kept = await f.save("保留分项配置", "config", [
    { ...owner, key: "config", topic: "删除分项", choice: "reject", targets: targets("CONFIG"),
      statement: "保留分项配置。", reason: "需要逐项核对预算。" }
  ]);
  expect(kept.graph.nodes).toEqual(v1.nodes);
  expect(kept.graph.edges).toEqual(v1.edges);
  expect(kept.newlyUnlockedNodes).toEqual([]);
  expect(readDecisions(kept.graph, "CONFIG")[0]).toMatchObject({
    sync: "unnecessary", decision: { reason: "需要逐项核对预算。" }
  });
  return p2(demo!);
}

async function corrected(f: Fixture, patchId: string, plan: RecordPlan) {
  const revised: RecordPlan = {
    requestId: "correction", records: plan.records,
    groups: plan.groups.slice(1).map(g => ({ ...g, opIndices: g.opIndices.map(i => i - 2) }))
  };
  const next = await f.review(revised, ops.slice(2), [patchId]);
  expect(findPatchRecord(f.workspaceRoot, patchId)).toMatchObject({
    archived: true, patch: { state: "superseded", supersededBy: next.patch.id }
  });
  expect(listPendingPatches(f.workspaceRoot).map(r => r.patch.id)).toEqual([next.patch.id]);
  expect(resolveRecordPlan(graphId, revised).records).toEqual(resolveRecordPlan(graphId, plan).records);
  const { graph } = await f.apply(next.patch.id);
  expect(serializeGraph(graph)).not.toContain("101 股");
  expect(readDecisions(graph, "Q4").filter(v => v.active).map(v => v.sync)).toEqual(["synced", "synced", "synced"]);
  expect(readDecisions(graph, "Q8")[0]).toMatchObject({ active: true, decision: { statement: "冷热启动承诺 100 股。" } });
}

async function recordsOnly(f: Fixture, patchId: string, plan: RecordPlan) {
  const old = f.read();
  const { graph, newlyUnlockedNodes } = await f.apply(patchId, [18, 19, 20]);
  expect(graph.nodes).toEqual(old.graph.nodes);
  expect(graph.edges).toEqual(old.graph.edges);
  expect(newlyUnlockedNodes).toEqual([]);
  expect(readDecisions(graph, "Q4").filter(v => v.active).map(v => v.sync)).toEqual(["pending", "pending", "pending"]);
  snapshot(f, "b");
  const groups = resolveRecordPlan(graphId, plan).groups.slice(1).map(({ id, ...g }) => ({
    ...g, key: id, opIndices: g.opIndices.map(i => i - 2)
  }));
  const next = await f.review({ requestId: "implement", records: [], groups }, ops.slice(2));
  const synced = await f.apply(next.patch.id);
  expect(synced.graph.records).toEqual(graph.records);
  expect(readDecisions(synced.graph, "Q4").filter(v => v.active).map(v => v.sync)).toEqual(["synced", "synced", "synced"]);
  expect(serializeGraph(synced.graph)).not.toContain("101 股");
}

async function checkGate(f: Fixture, patchId: string) {
  const before = f.read();
  const history = readHistoryIndex(f.workspaceRoot, graphId);
  const queue = listPendingPatches(f.workspaceRoot);
  for (const subset of [[11], [16, 17], [12, 13, 14, 15, 16, 17]]) {
    await expect(f.apply(patchId, [...subset, 18, 19, 20])).rejects.toThrow(/完整选择实施组/);
    expect(f.read().hash).toBe(before.hash);
    expect(readHistoryIndex(f.workspaceRoot, graphId)).toEqual(history);
    expect(listPendingPatches(f.workspaceRoot)).toEqual(queue);
  }
  const { graph, newlyUnlockedNodes } = await f.apply(patchId);
  expect(newlyUnlockedNodes).toEqual([]);
  const groups = graph.applications!.at(-1)!.groups;
  expect(groups).toHaveLength(4);
  expect(groups[0]).toMatchObject({ kind: "optional", source: "agent" });
  const views = readDecisions(graph, "Q4");
  expect(views.map(v => [v.active, v.decision.choice])).toEqual([
    [false, "accept"], [true, "reject"], [true, "accept"], [true, "accept"]
  ]);
  expect(views[3]!.previous).toEqual([views[0]!.decision]);
  for (const order of [[financial, other], [other, financial]]) {
    let current = graph;
    for (const [i, node] of [...order, verify].entries()) {
      const after = applyOps(current, [finish(node)]).graph;
      expect(computeNewlyUnlockedNodes(current, after).map(n => n.id)).toEqual([[], [verify], ["Q4"]][i]);
      current = after;
    }
    expect(readDecisions(current, "Q4").every(v => !v.evidence.length)).toBe(true);
  }
  snapshot(f, "c");
  return views.filter(v => v.active).map(v => v.decision.id);
}

async function verifyScope(f: Fixture, [online, join, gate]: string[]) {
  const coverage = "在线财报与非财报，同一请求同股同窗，100 股冷启动和热启动";
  function report(key: string, decisionId: string, area: string, result: "passed" | "failed" = "passed"): RecordDraft {
    const evidence = { path: `reports/${key}.md`, revision: `run-${key}`, observedAt: new Date().toISOString() };
    fs.mkdirSync(path.join(f.workspaceRoot, "reports"), { recursive: true });
    fs.writeFileSync(path.join(f.workspaceRoot, evidence.path),
      `# 隔离模拟报告 ${evidence.revision}\n\n${evidence.observedAt}\n\n${area}。结果为${result === "passed" ? "通过" : "失败"}。\n`);
    return { key, decisionId, type: "observation", source: "test", statement: area, coverage: area,
      targets: targets("Q4"), result, evidence };
  }
  const readGate = () => readDecisions(f.read().graph, "Q4", makeFileExistsChecker(f.workspaceRoot))
    .find(v => v.decision.id === gate)!;
  await f.save("边界回归与组件测速", "component", [report("component", gate!, "解析组件单独测速")],
    [finish("LIMIT"), finish("REGRESSION")]);
  expect(verificationFor(readGate(), coverage)).toBe("unseen");
  await f.save("财报验证", "financial", [report("financial", online!, "在线财报接口单路")],
    ["Q_FIN_REPORT_1", "Q_FIN_REPORT_2", "Q_FIN_REPORT_3", financial].map(finish));
  expect(verificationFor(readGate(), coverage)).toBe("unseen");
  const single = await f.save("非财报验证", "single", [report("single", gate!, "非财报单路")],
    ["Q_COMPAT_1", "Q_COMPAT_2", "Q_COMPAT_3", other].map(finish));
  expect(single.newlyUnlockedNodes.map(n => n.id)).toEqual([verify]);
  expect(verificationFor(readGate(), coverage)).toBe("unseen");
  const full = await f.save("双路联合验证", "combined", [
    report("request", join!, "同一请求按同股同窗共同读回双路分析结果"), report("combined", gate!, coverage)
  ], [finish(verify)]);
  expect(full.newlyUnlockedNodes.map(n => n.id)).toEqual(["Q4"]);
  expect(verificationFor(readGate(), coverage)).toBe("passed");
  snapshot(f, "d");
  const file = path.join(f.workspaceRoot, "reports/combined.md");
  const savedReport = fs.readFileSync(file);
  fs.unlinkSync(file);
  expect(verificationFor(readGate(), coverage)).toBe("missing");
  fs.writeFileSync(file, savedReport);
  const counter = await f.save("复测异常", "counter", [report("counter", gate!, coverage, "failed")]);
  expect(verificationFor(readGate(), coverage)).toBe("conflict");
  expect(readGate().active).toBe(true);
  expect(counter.graph.nodes).toEqual(full.graph.nodes);
  const updated = await f.save("复测要求", "again", [
    { ...owner, key: "again", topic: "首次展示条件", replaces: gate, targets: targets("Q4"),
      statement: "首展需连续两轮验证通过。" }
  ]);
  const next = readDecisions(updated.graph, "Q4").find(v => v.decision.replaces === gate)!;
  expect(verificationFor(next, coverage)).toBe("unseen");
  expect(readGate().active).toBe(false);
}

it("replays P1 and all 18 P2 operations through isolated approval branches (A03–A09, A11–A12)", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "n12-replay-"));
  try {
    if (process.env.N12_SNAPSHOTS) fs.mkdirSync(process.env.N12_SNAPSHOTS);
    const f = setup(root, "full");
    const plan = await seed(f);
    const { patch } = await f.review(plan);
    const old = f.read().graph;
    const both = applyOps(old, [finish(financial), finish(other)]).graph;
    expect(computeNewlyUnlockedNodes(old, both).map(n => n.id)).toEqual(["Q4"]);
    snapshot(f, "a");
    for (const branch of [corrected, recordsOnly]) {
      const copy = setup(root, branch.name);
      fs.cpSync(f.workspaceRoot, copy.workspaceRoot, { recursive: true });
      await branch(copy, patch.id, plan);
    }
    await verifyScope(f, await checkGate(f, patch.id));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("reads the retained blind workspaces using only graph, pending patch and local reports (A12, H03)", () => {
  const folder = path.resolve(import.meta.dirname, "../../../docs/testing/n12/snapshots");
  const views = ["a", "b", "c", "d"].map(name => {
    const f = setup(folder, name);
    const { graph } = f.read();
    const exists = makeFileExistsChecker(f.workspaceRoot);
    const current = readDecisions(graph, "Q4", exists).filter(d => d.active);
    const timing = current.find(d => d.decision.topic === "首次展示条件")!;
    const receipt = graph.applications!.find(a => a.recordIds.includes(timing.decision.id))!;
    expect(receipt.patchId).toBeTruthy();
    expect(findPatchRecord(f.workspaceRoot, receipt.patchId)).toBeNull();
    expect(current.flatMap(d => d.evidence).every(e => !e.missing)).toBe(true);
    expect(listPendingPatches(f.workspaceRoot)).toHaveLength(name === "a" ? 1 : 0);
    return timing;
  });
  expect(views.map(v => v.sync)).toEqual(["unnecessary", "pending", "synced", "synced"]);
  expect(views.map(v => v.evidence.length)).toEqual([0, 0, 0, 3]);
  expect(views[3]!.implemented.find(g => g.kind === "required")?.addedTargets[0]?.nodeId).toBe(verify);
});
