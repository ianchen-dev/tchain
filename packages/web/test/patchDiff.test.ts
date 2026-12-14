import { beforeEach, describe, expect, it } from "vitest";
import {
  evaluatePatchAgainstGraph,
  extractPatchTouchedTargets,
  hashGraph,
  preparePatchOps,
  type Graph,
  type PatchFile
} from "@tchain/core";
import {
  buildCompactTextDiffSnippet,
  computeInlineDiff,
  computeTextDiff,
  diffAttachments,
  diffMetrics,
  formatLinkedGraphValue,
  isLongTextField,
  summarizeAttachmentsDiff,
  summarizeMetricsDiff
} from "../src/utils/patchDiff.js";
import { useWorkbenchStore } from "../src/store.js";

describe("patchDiff utilities", () => {
  it("focuses compact diff snippet on the actual change when long prefix is shared", () => {
    const before =
      "承接 Q0_LARGE 已确认的三原则业务黑名单与 Stage 3 阈值，按 Q10-D3 (2026-12-03) 接入公告分类结果并输出过滤清单。";
    const after =
      "承接 Q0_LARGE 已确认的三原则业务黑名单与 Stage 3 阈值，按 Q10-D3 (2026-12-04) 第一期暂不接入公告分类，直接按黑名单输出过滤清单。";

    const snippet = buildCompactTextDiffSnippet(before, after);
    expect(snippet.truncated).toBe(true);
    expect(snippet.stats.hasChanges).toBe(true);
    expect(snippet.stats.addedChars).toBeGreaterThan(0);
    expect(snippet.stats.removedChars).toBeGreaterThan(0);

    const rendered = snippet.segments.map((s) => s.text).join("");
    // Should trim the identical opening prefix and visibly reveal the edited clause
    expect(rendered.startsWith("…")).toBe(true);
    expect(snippet.segments.some((s) => s.kind === "remove" && s.text.includes("03"))).toBe(true);
    expect(snippet.segments.some((s) => s.kind === "add" && s.text.includes("第一期暂不"))).toBe(
      true
    );
  });

  it("computes multiline unified and side-by-side text diffs with inline token highlights", () => {
    const before = "第一行保持不变\n第二行旧指标 500ms\n第三行被移除";
    const after = "第一行保持不变\n第二行新指标 120ms\n第四行新增";

    const diff = computeTextDiff(before, after);
    expect(diff.stats.hasChanges).toBe(true);
    expect(diff.splitRows[0]).toMatchObject({
      kind: "equal",
      beforeLineNo: 1,
      afterLineNo: 1,
      beforeText: "第一行保持不变"
    });
    expect(diff.splitRows[1]?.kind).toBe("modify");
    expect(diff.splitRows[1]?.beforeSegments?.some((s) => s.kind === "remove")).toBe(true);
    expect(diff.splitRows[1]?.afterSegments?.some((s) => s.kind === "add")).toBe(true);
    expect(diff.unifiedLines.some((l) => l.kind === "remove")).toBe(true);
    expect(diff.unifiedLines.some((l) => l.kind === "add")).toBe(true);
  });

  it("keeps compact snippet diff stats aligned with line-aware computeTextDiff on long multiline text", () => {
    const paragraphs = Array.from(
      { length: 8 },
      (_, i) => `第${i + 1}段：这是一段用于模拟长任务说明的中文内容，包含若干业务规则与 Stage ${i + 1} 阈值说明。`
    );
    const before = paragraphs.join("\n");
    const afterParagraphs = [...paragraphs];
    afterParagraphs[2] = afterParagraphs[2]!.replace("Stage 3 阈值说明", "Stage 3 精简阈值说明（一期不做分类）");
    afterParagraphs[6] = afterParagraphs[6]!.replace("若干业务规则", "已拍板三原则黑名单");
    const after = afterParagraphs.join("\n");

    const full = computeTextDiff(before, after);
    const snippet = buildCompactTextDiffSnippet(before, after);
    expect(snippet.stats).toEqual(full.stats);
    expect(snippet.stats.addedChars).toBeLessThan(30);
    expect(snippet.stats.removedChars).toBeLessThan(20);
  });

  it("handles escaped newlines and empty/unset values cleanly", () => {
    const added = computeTextDiff(null, "第一段\\n第二段");
    expect(added.beforeText).toBe("");
    expect(added.afterText).toBe("第一段\n第二段");
    expect(added.splitRows).toHaveLength(2);
    expect(added.splitRows.every((r) => r.kind === "add")).toBe(true);

    const removed = computeTextDiff("旧说明内容", null);
    expect(removed.afterText).toBe("");
    expect(removed.splitRows).toHaveLength(1);
    expect(removed.splitRows[0]?.kind).toBe("remove");
  });

  it("falls back safely on huge completely rewritten inputs without hanging", () => {
    const bigBefore = Array.from({ length: 700 }, (_, i) => `old_${i}`).join(" ");
    const bigAfter = Array.from({ length: 700 }, (_, i) => `new_${i}`).join(" ");
    const segs = computeInlineDiff(bigBefore, bigAfter);
    expect(segs.some((s) => s.kind === "remove")).toBe(true);
    expect(segs.some((s) => s.kind === "add")).toBe(true);
  });

  it("diffs metrics by label and produces readable change summaries instead of count-only", () => {
    const before = [
      { label: "吞吐量", value: "100/s" },
      { label: "延迟", value: "500ms", tone: "warning" as const },
      { label: "废弃指标", value: "12" }
    ];
    const after = [
      { label: "吞吐量", value: "100/s" },
      { label: "延迟", value: "120ms", tone: "positive" as const },
      { label: "覆盖率", value: "98%" }
    ];

    const entries = diffMetrics(before, after);
    const summary = summarizeMetricsDiff(entries);
    expect(summary).toMatchObject({
      unchanged: 1,
      modified: 1,
      added: 1,
      removed: 1
    });
    expect(summary.highlights).toEqual(["~ 延迟: 500ms → 120ms", "+ 覆盖率: 98%"]);
  });

  it("diffs attachments by path/url and summarizes additions, modifications and removals", () => {
    const before = [
      { path: "docs/a.md", title: "架构方案", note: "初版" },
      { path: "docs/old.md", title: "旧草稿" }
    ];
    const after = [
      { path: "docs/a.md", title: "架构方案", note: "已确认终版" },
      { path: "docs/new.md", title: "新增评审纪要" }
    ];

    const entries = diffAttachments(before, after);
    const summary = summarizeAttachmentsDiff(entries);
    expect(summary).toMatchObject({
      modified: 1,
      added: 1,
      removed: 1,
      unchanged: 0
    });
    expect(summary.highlights).toEqual(["~ 架构方案", "+ 新增评审纪要"]);
  });

  it("formats linkedGraph values and detects long text fields", () => {
    expect(
      formatLinkedGraphValue({ graphId: "sub-plan", nodeId: "N1", label: "子计划" })
    ).toBe("子计划 (sub-plan#N1)");
    expect(formatLinkedGraphValue(null)).toBe("无关联图谱");
    expect(isLongTextField("description", "短", "短")).toBe(true);
    expect(isLongTextField("status", "todo", "done")).toBe(false);
    expect(isLongTextField("title", "a".repeat(40), "b")).toBe(true);
  });
});

describe("review op detail state lifecycle", () => {
  const graph: Graph = {
    schemaVersion: 1,
    id: "detail-test",
    title: "Detail Test",
    nodes: [
      { id: "N1", type: "task", title: "Task 1", status: "todo", description: "原说明内容" },
      { id: "N2", type: "task", title: "Task 2", status: "todo" }
    ],
    edges: []
  };

  function makePatch(id: string): PatchFile {
    const prepared = preparePatchOps(graph, [
      { op: "update_node", id: "N1", set: { description: "更新后的长说明内容" } },
      { op: "update_node", id: "N2", set: { status: "active" } }
    ]);
    return {
      id,
      graphId: graph.id,
      baseHash: hashGraph(graph),
      author: "test",
      title: `Patch ${id}`,
      rationale: "",
      state: "pending",
      ops: prepared.ops,
      diagnostics: []
    };
  }

  beforeEach(() => {
    const p1 = makePatch("p1");
    const p2 = makePatch("p2");
    useWorkbenchStore.setState({
      ...useWorkbenchStore.getInitialState(),
      graph,
      activeGraphId: graph.id,
      loading: false,
      pendingPatches: [p1, p2].map((patch) => ({
        patch,
        file: `${patch.id}.patch.json`,
        evaluation: evaluatePatchAgainstGraph(graph, patch),
        touched: extractPatchTouchedTargets(patch.ops, graph),
        overlap: { overlappingPatchIds: [], overlappingNodeIds: [], overlappingEdgeKeys: [] }
      }))
    });
  });

  it("opens, navigates, toggles fullscreen, and resets detail state when switching or closing review", () => {
    const store = useWorkbenchStore.getState();
    store.openPatchReview("p1");
    expect(useWorkbenchStore.getState().reviewDetailOpIndex).toBeNull();

    // Opening valid op index works; out-of-range is ignored
    store.openReviewOpDetail(1);
    expect(useWorkbenchStore.getState().reviewDetailOpIndex).toBe(1);
    store.openReviewOpDetail(99);
    expect(useWorkbenchStore.getState().reviewDetailOpIndex).toBe(1);

    // Fullscreen toggle works while detail is open
    store.toggleReviewDetailFullscreen();
    expect(useWorkbenchStore.getState().reviewDetailFullscreen).toBe(true);

    // Closing detail resets both index and fullscreen while keeping review open
    store.closeReviewOpDetail();
    expect(useWorkbenchStore.getState().reviewDetailOpIndex).toBeNull();
    expect(useWorkbenchStore.getState().reviewDetailFullscreen).toBe(false);
    expect(useWorkbenchStore.getState().reviewTarget).toEqual({ kind: "patch", patchId: "p1" });

    // Switching proposal resets detail pane
    store.openReviewOpDetail(0);
    store.setReviewDetailFullscreen(true);
    store.openPatchReview("p2");
    expect(useWorkbenchStore.getState().reviewDetailOpIndex).toBeNull();
    expect(useWorkbenchStore.getState().reviewDetailFullscreen).toBe(false);

    // Closing review resets detail pane
    store.openReviewOpDetail(0);
    store.closeReview();
    expect(useWorkbenchStore.getState().reviewDetailOpIndex).toBeNull();
  });
});
