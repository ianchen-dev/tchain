import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { applyOps, applySelectedPatchOps, getNodeDecisions, hashGraph, type Graph, type PatchFile } from "@tchain/core";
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
