import { describe, expect, it } from "vitest";
import {
  applyOps, applySelectedPatchOps, evaluatePatchAgainstGraph, hashGraph, parseRecordPlan,
  preparePatchOps, readDecisions, verificationFor, resolveRecordPlan, serializeGraph, validateGraph,
  type Graph, type Op, type PatchFile, type RecordDraft, type RecordPlan
} from "../src/index.js";

const now = "2026-12-18T01:00:00.000Z";
const graph: Graph = {
  schemaVersion: 1, id: "meeting", title: "P1",
  nodes: [{ id: "A", type: "decision", title: "范围", status: "todo" }, { id: "B", type: "task", status: "todo", title: "交接", parentId: "A" },
    { id: "C", type: "task", status: "todo", title: "后续" }],
  edges: [{ source: "B", target: "C", kind: "depends_on" }]
};
const owner = { source: "owner", targets: [{ nodeId: "A" }] } as const;
const decision = (key: string) => ({
  ...owner, targets: [{ nodeId: "A", subtree: true }], type: "decision" as const, key,
  statement: "100 股", topic: "规模", scope: "一期", choice: "accept" as const, needsChanges: false
});
function patch(base: Graph, records: RecordDraft[], ops: Op[] = [], groups: RecordPlan["groups"] = []): PatchFile {
  const id = records[0]!.key;
  return { id, graphId: base.id, baseHash: hashGraph(base), title: id, author: "test", rationale: "",
    createdAt: now, state: "pending", diagnostics: [], ops: preparePatchOps(base, ops).ops,
    recordPlan: { requestId: id, records, groups } };
}
function write(base: Graph, ...records: RecordDraft[]) {
  return applySelectedPatchOps(base, patch(base, records), records.map((_, i) => i), { now }).graph;
}
const initial = write(graph, { ...decision("capacity"), basedOn: ["estimate"] },
  { key: "estimate", type: "basis", kind: "estimate", source: "estimate", statement: "500 股测算用", targets: [{ nodeId: "A" }] },
  { ...decision("handoff"), statement: "保留分项配置", choice: "reject", topic: "删除分项", targets: [{ nodeId: "A" }] });
const [capacity, handoff] = readDecisions(initial).map(d => d.decision.id);

describe("decision records", () => {
  it("A01/A03/A05 retains attribution and one late basis without inventing dates or changing execution", () => {
    const meeting = write(initial, { key: "meeting", type: "basis", kind: "reported", source: "reported",
      statement: "上级要求加快展示", explains: [capacity!, handoff!], targets: [{ nodeId: "A" }] });
    expect(meeting.nodes).toEqual(graph.nodes);
    expect(meeting.edges).toEqual(graph.edges);
    expect(meeting.records).toHaveLength(4);
    expect(meeting.records![3]).not.toHaveProperty("occurredAt");
    const views = readDecisions(meeting);
    expect(views[0]).toMatchObject({ active: true, decision: { source: "owner", statement: "100 股" },
      basedOn: [{ kind: "estimate" }], explains: [{ kind: "reported" }], sync: "unnecessary", evidence: [] });
    expect(views[1]?.explains).toEqual(views[0]?.explains);
    expect(readDecisions(meeting, "B")).toEqual([views[0]]);
    expect(readDecisions(meeting, "C")).toEqual([]);
    expect(hashGraph(JSON.parse(serializeGraph(meeting)))).toBe(hashGraph(meeting));
    expect(hashGraph(meeting)).not.toBe(hashGraph(initial));
    expect(validateGraph({ ...graph, records: [] }).ok).toBe(false);
    expect(validateGraph({ ...meeting, applications: [] }).ok).toBe(false);
    expect(validateGraph({ ...meeting, schemaVersion: 9 }).ok).toBe(false);
  });

  it("A10 rejects cycles, stale revisions, wrong scope and cross-graph references", () => {
    const v2 = write(initial, { ...decision("v2"), replaces: capacity });
    for (const replaces of [capacity, "missing", "self", "other/decision"]) {
      expect(() => write(v2, { ...decision("self"), replaces })).toThrow();
    }
    expect(() => write(initial, { ...decision("wrong"), replaces: capacity, scope: "二期" })).toThrow();
    expect(() => write(graph, { ...decision("a"), replaces: "b" }, { ...decision("b"), replaces: "a" })).toThrow();
    expect(() => write(graph, { ...decision("a"), basedOn: ["absent"] })).toThrow();
    expect(() => write(initial, decision("capacity"))).toThrow();
    expect(() => write(initial, { ...decision("new"), targets: [{ nodeId: "Z" }] })).toThrow();
    const p = patch(graph, [decision("test")]);
    expect(resolveRecordPlan("other", p.recordPlan!).records[0]!.id)
      .not.toEqual(resolveRecordPlan(graph.id, p.recordPlan!).records[0]!.id);
  });

  it("keeps historical targets detached after deletion and ID reuse", () => {
    const deleted = applyOps(initial, [{ op: "remove_node", id: "A", cascade: false },
      { op: "add_node", node: graph.nodes[0]! }]).graph;
    expect(readDecisions(deleted, "A")).toEqual([]);
    expect(deleted.records![0]!.targets[0]).toEqual({ nodeId: "A", title: "范围", deleted: true });
  });

  it("A11 separates scope, missing evidence, conflicting results and previous versions", () => {
    function observe(key: string, coverage: string, result: "passed" | "failed" = "passed"): RecordDraft {
      return { key, type: "observation", source: "test", targets: [{ nodeId: "B" }], decisionId: capacity!,
        statement: key, coverage, result, evidence: { path: "reports/" + key + ".md", revision: key, observedAt: now } };
    }
    const partial = write(initial, observe("parser", "组件"), observe("single", "单路"));
    expect(verificationFor(readDecisions(partial)[0]!, "双路")).toBe("unseen");
    expect(readDecisions(partial)[0]!.evidence.map(e => e.coverage)).toEqual(["组件", "单路"]);
    const joint = write(partial, observe("joint", "双路"));
    expect(readDecisions(joint, "B", () => true)[0]?.evidence[2]?.result).toBe("passed");
    expect(readDecisions(joint, "B", () => false)[0]?.evidence[2]?.result).toBe("missing");
    const conflict = write(joint, observe("counter", "双路", "failed"));
    expect(readDecisions(conflict)[0]?.evidence[2]?.result).toBe("conflict");
    const next = write(conflict, { ...decision("v2"), replaces: capacity });
    expect(readDecisions(next)[0]?.active).toBe(false);
    expect(readDecisions(next).at(-1)).toMatchObject({ previous: [{ id: capacity }], evidence: [] });
    expect(next.nodes).toEqual(graph.nodes);
  });

  it("requires selected prerequisites and rejects dual ownership of an operation", () => {
    const ops: Op[] = [{ op: "add_node", node: { id: "Z", title: "新任务", type: "task", status: "todo" } },
      { op: "update_node", id: "Z", set: { status: "active" } }];
    const record = { ...decision("new"), targets: [{ nodeId: "Z" }] };
    const p = patch(graph, [record], ops);
    expect(() => applySelectedPatchOps(graph, p, [2])).toThrow();
    expect(() => applySelectedPatchOps(graph, p, [1, 2])).toThrow();
    expect(applySelectedPatchOps(graph, p, [0, 2]).graph.records).toHaveLength(1);
    p.recordPlan!.groups = ["a","b"].map(key => ({ key, goal: key, opIndices: [1], kind: "optional", recordIds: ["new"] }));
    expect(() => applySelectedPatchOps(graph, p, [0,1,2])).toThrow();
  });

  it("allows independent work when another agent replaces the old version", () => {
    const old = patch(initial, [{ ...decision("late"), replaces: capacity, needsChanges: true }],
      [{ op: "update_node", id: "A", set: { title: "改口" } }, { op: "update_node", id: "C", set: { title: "独立" } }],
      [{ key: "change", goal: "改口", kind: "required", opIndices: [0], recordIds: ["late"] }]);
    const current = write(initial, { ...decision("win"), replaces: capacity });
    expect(evaluatePatchAgainstGraph(current, old).defaultSelectedIndices).toEqual([1]);
    expect(() => applySelectedPatchOps(current, old, [0,1,2])).toThrow();
    expect(applySelectedPatchOps(current, old, [1]).graph.nodes[2]!.title).toBe("独立");
  });

  it("keeps a shared obligation intact and rejects no-op implementations", () => {
    const p = patch(graph, [{ ...decision("x"), needsChanges: true }, { ...decision("y"), topic: "交接", needsChanges: true }],
      [{ op: "update_node", id: "A", set: { title: "新范围" } }],
      [{ key: "joint", goal: "共同落实", kind: "required", recordIds: ["x","y"], opIndices: [0] }]);
    expect(() => applySelectedPatchOps(graph, p, [0,1])).toThrow();
    expect(() => applySelectedPatchOps(graph, p, [1])).toThrow();
    const held = applySelectedPatchOps(graph, p, [1,2]).graph;
    expect(readDecisions(held).map(d => d.sync)).toEqual(["pending","pending"]);
    expect(readDecisions(applySelectedPatchOps(graph, p, [0,1,2]).graph).map(d => d.sync)).toEqual(["synced","synced"]);
    p.ops[0] = { op: "update_node", id: "A", set: { title: "范围" } };
    expect(() => applySelectedPatchOps(graph, p, [0,1,2])).toThrow(/未产生实际/);
  });

  it("keeps optional work deferrable and checks actual changes at field granularity", () => {
    const p = patch(graph, [{ ...decision("x"), needsChanges: true }], [
      { op: "update_node", id: "A", set: { title: "范围" } },
      { op: "update_node", id: "A", set: { description: "独立建议" } }
    ], [
      { key: "gate", goal: "更新标题", kind: "required", recordIds: ["x"], opIndices: [0] },
      { key: "extra", goal: "附说明", kind: "optional", recordIds: ["x"], opIndices: [1] }
    ]);
    expect(() => applySelectedPatchOps(graph, p, [0,1,2])).toThrow(/未产生实际/);
    p.ops[0] = { op: "update_node", id: "A", set: { description: "修改" } };
    expect(() => applySelectedPatchOps(graph, p, [0,1,2])).toThrow(/同一字段/);
    p.recordPlan!.groups[0]!.opIndices = [1];
    p.recordPlan!.groups[1]!.opIndices = [0];
    p.ops[1]!.deps = [0];
    expect(() => applySelectedPatchOps(graph, p, [0,1,2])).toThrow(/依赖可选/);
  });

  it("rejects private fields and recognizable locations without echo", () => {
    for (const extra of [{ statement: "C:/Users/private/report.md" }, { statement: "token=private" },
      { sessionId: "private" }, { statement: "codex resume private" }, { statement: "/home/private" }]) {
      const input = { requestId: "safe", records: [{ ...decision("a"), ...extra }], groups: [] };
      expect(() => parseRecordPlan(input)).toThrow(/不可共享/);
      expect(() => parseRecordPlan(input)).not.toThrow(/private/);
    }
  });
});
