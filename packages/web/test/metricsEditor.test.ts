import { afterEach, describe, expect, it, vi } from "vitest";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { applyOps, type Graph, type Metric } from "@tchain/core";
import { InspectorDrawer } from "../src/components/InspectorDrawer.js";
import { MetricsEditor } from "../src/components/MetricsEditor.js";
import { useWorkbenchStore } from "../src/store.js";
import {
  buildMetricsPatch,
  createEmptyMetricDraft,
  formatMetricsList,
  formatMetricText,
  hasMetricsChanged,
  metricsToDrafts,
  moveMetricDraft,
  validateMetricDrafts
} from "../src/utils/metrics.js";

function makeKeyGen() {
  let seq = 0;
  return () => `m-${++seq}`;
}

const baseGraph: Graph = {
  schemaVersion: 1,
  id: "metrics-test",
  title: "量化指标编辑测试图谱",
  nodes: [
    {
      id: "G1",
      type: "goal",
      title: "验证量化指标编辑",
      status: "active"
    },
    {
      id: "T1",
      parentId: "G1",
      type: "task",
      title: "无指标节点",
      status: "todo"
    },
    {
      id: "T2",
      parentId: "G1",
      type: "milestone",
      title: "含指标节点",
      status: "done",
      metrics: [
        { label: "延迟", value: "12ms" },
        { label: "成功率", value: "99.9%", tone: "positive" }
      ]
    }
  ],
  edges: []
};

afterEach(() => {
  vi.restoreAllMocks();
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState());
});

describe("metrics draft & patch helpers", () => {
  it("converts node metrics to drafts and treats omitted tone as neutral without marking dirty", () => {
    const orig: Metric[] = [
      { label: "延迟", value: "12ms" },
      { label: "成功率", value: "99.9%", tone: "positive" }
    ];
    const drafts = metricsToDrafts(orig, makeKeyGen());

    expect(drafts).toEqual([
      { key: "m-1", label: "延迟", value: "12ms", tone: "neutral" },
      { key: "m-2", label: "成功率", value: "99.9%", tone: "positive" }
    ]);
    expect(hasMetricsChanged(drafts, orig)).toBe(false);
    expect(buildMetricsPatch(drafts, orig)).toEqual({ valid: true, changed: false });
  });

  it("detects edits to label, value, tone, ordering, and count", () => {
    const orig: Metric[] = [
      { label: "延迟", value: "12ms", tone: "neutral" },
      { label: "错误率", value: "0.2%", tone: "warning" }
    ];
    const base = metricsToDrafts(orig, makeKeyGen());

    expect(hasMetricsChanged([{ ...base[0]!, value: "10ms" }, base[1]!], orig)).toBe(true);
    expect(hasMetricsChanged([{ ...base[0]!, tone: "positive" }, base[1]!], orig)).toBe(true);
    expect(hasMetricsChanged(moveMetricDraft(base, 0, 1), orig)).toBe(true);
    expect(hasMetricsChanged([...base, createEmptyMetricDraft(makeKeyGen())], orig)).toBe(true);
    expect(hasMetricsChanged([base[0]!], orig)).toBe(true);
  });

  it("validates empty and half-filled metric rows with exact field errors", () => {
    const missingBoth = validateMetricDrafts([
      { key: "k1", label: "   ", value: "", tone: "neutral" }
    ]);
    expect(missingBoth.valid).toBe(false);
    expect(missingBoth.errors).toEqual({ k1: { label: true, value: true } });
    expect(missingBoth.firstErrorKey).toBe("k1");
    expect(missingBoth.firstErrorField).toBe("label");

    const missingValue = validateMetricDrafts([
      { key: "k1", label: "延迟", value: "12ms", tone: "positive" },
      { key: "k2", label: "吞吐", value: "  ", tone: "neutral" }
    ]);
    expect(missingValue.valid).toBe(false);
    expect(missingValue.errors).toEqual({ k2: { value: true } });
    expect(missingValue.firstErrorKey).toBe("k2");
    expect(missingValue.firstErrorField).toBe("value");
    expect(missingValue.firstErrorMessage).toContain("第 2 项");

    const missingLabel = validateMetricDrafts([
      { key: "k1", label: "", value: "100%", tone: "warning" }
    ]);
    expect(missingLabel.valid).toBe(false);
    expect(missingLabel.errors).toEqual({ k1: { label: true } });
    expect(missingLabel.firstErrorField).toBe("label");
  });

  it("builds valid update_node patches and round-trips through applyOps and undo", () => {
    // 1. Add metrics to node T1 (previously no metrics)
    const addDrafts = [
      { key: "k1", label: " 成本 ", value: " 4,561 元 ", tone: "warning" as const },
      { key: "k2", label: "预计降本", value: "≥ 10%", tone: "positive" as const }
    ];
    const addPatch = buildMetricsPatch(addDrafts, undefined);
    expect(addPatch).toEqual({
      valid: true,
      changed: true,
      set: [
        { label: "成本", value: "4,561 元", tone: "warning" },
        { label: "预计降本", value: "≥ 10%", tone: "positive" }
      ]
    });

    const added = applyOps(
      baseGraph,
      [{ op: "update_node", id: "T1", set: { metrics: addPatch.valid ? addPatch.set : [] } }],
      { now: "2026-12-08T08:00:00Z" }
    );
    expect(added.graph.nodes.find((n) => n.id === "T1")?.metrics).toEqual([
      { label: "成本", value: "4,561 元", tone: "warning" },
      { label: "预计降本", value: "≥ 10%", tone: "positive" }
    ]);

    // Undo restores undefined metrics
    const undoneAdd = applyOps(added.graph, added.inverse);
    expect(undoneAdd.graph.nodes.find((n) => n.id === "T1")?.metrics).toBeUndefined();

    // 2. Clear all metrics on node T2 -> emits unset
    const origT2 = baseGraph.nodes.find((n) => n.id === "T2")!.metrics;
    const clearPatch = buildMetricsPatch([], origT2);
    expect(clearPatch).toEqual({ valid: true, changed: true, unset: true });

    const cleared = applyOps(
      baseGraph,
      [{ op: "update_node", id: "T2", unset: ["metrics"] }],
      { now: "2026-12-08T08:05:00Z" }
    );
    expect(cleared.graph.nodes.find((n) => n.id === "T2")?.metrics).toBeUndefined();

    // Undo restores previous metrics on T2
    const undoneClear = applyOps(cleared.graph, cleared.inverse);
    expect(undoneClear.graph.nodes.find((n) => n.id === "T2")?.metrics).toEqual(origT2);
  });

  it("formats single and full metric lists cleanly with tone prefix for clipboard copy", () => {
    expect(
      formatMetricText({ label: " 50股冷启动 ", value: " 369份 · 554.1 KiB/s ", tone: "positive" })
    ).toBe("正向|50股冷启动: 369份 · 554.1 KiB/s");
    expect(formatMetricText({ label: "延迟", value: "  " })).toBe("中性|延迟");
    expect(formatMetricText({ label: "", value: "12ms", tone: "warning" })).toBe("警示|12ms");
    expect(formatMetricText({ label: " ", value: " ", tone: "positive" })).toBe("");

    expect(
      formatMetricsList([
        { label: "50股冷启动", value: "369份", tone: "positive" },
        { label: " ", value: "", tone: "neutral" },
        { label: "接入形态", value: "固定隧道 HTTP CONNECT" },
        { label: "待验收", value: "24h档自动刷新", tone: "warning" }
      ])
    ).toEqual({
      text: "正向|50股冷启动: 369份\n中性|接入形态: 固定隧道 HTTP CONNECT\n警示|待验收: 24h档自动刷新",
      count: 3
    });
  });
});

describe("MetricsEditor & InspectorDrawer rendering", () => {
  it("renders editable metrics controls in workspace mode even when node has no metrics", () => {
    vi.spyOn(React, "useSyncExternalStore").mockImplementation((_subscribe, getSnapshot) =>
      getSnapshot()
    );
    useWorkbenchStore.setState({
      graph: baseGraph,
      graphHash: "hash-1",
      activeGraphId: baseGraph.id,
      selectedNodeId: "T1",
      view: "workspace",
      reviewTarget: null,
      historyOpen: false
    });

    const html = renderToStaticMarkup(createElement(InspectorDrawer));
    expect(html).toContain("量化指标");
    expect(html).toContain("添加指标");
    expect(html).toContain("暂无量化指标");
    expect(html).not.toContain("复制全部");
  });

  it("renders read-only metric cards and copy-all button in report mode without add/edit controls", () => {
    vi.spyOn(React, "useSyncExternalStore").mockImplementation((_subscribe, getSnapshot) =>
      getSnapshot()
    );
    useWorkbenchStore.setState({
      graph: baseGraph,
      graphHash: "hash-1",
      activeGraphId: baseGraph.id,
      selectedNodeId: "T2",
      view: "report",
      reviewTarget: null,
      historyOpen: false
    });

    const html = renderToStaticMarkup(createElement(InspectorDrawer));
    expect(html).toContain("量化指标 (2)");
    expect(html).toContain("复制全部");
    expect(html).toContain("tc-insp-metrics-grid");
    expect(html).toContain("延迟");
    expect(html).toContain("12ms");
    expect(html).toContain("99.9%");
    expect(html).not.toContain("添加指标");
  });

  it("renders metric rows with copy-all, per-row copy button left of delete, tone pills, reorder buttons, and error state", () => {
    const html = renderToStaticMarkup(
      createElement(MetricsEditor, {
        drafts: [
          { key: "k1", label: "延迟", value: "12ms", tone: "positive" },
          { key: "k2", label: "成本", value: "", tone: "warning" }
        ],
        errors: { k2: { value: true } },
        focusRequest: null,
        onAdd: () => {},
        onChange: () => {},
        onMove: () => {},
        onRemove: () => {},
        onSaveShortcut: () => {}
      })
    );

    expect(html).toContain("量化指标 (2)");
    expect(html).toContain("复制全部");
    expect(html).toContain('value="延迟"');
    expect(html).toContain('value="12ms"');
    expect(html).toContain("tc-metric-positive");
    expect(html).toContain("tc-metric-warning");
    expect(html).toContain("tc-input-error");
    expect(html).toContain("上移第 1 项指标");
    expect(html).toContain("复制第 1 项指标");
    expect(html).toContain("复制第 2 项指标");
    expect(html).toContain("删除第 2 项指标");

    const copyBtnIdx = html.indexOf('aria-label="复制第 1 项指标"');
    const delBtnIdx = html.indexOf('aria-label="删除第 1 项指标"');
    expect(copyBtnIdx).toBeGreaterThan(-1);
    expect(delBtnIdx).toBeGreaterThan(copyBtnIdx);

    const emptyRowHtml = renderToStaticMarkup(
      createElement(MetricsEditor, {
        drafts: [{ key: "k1", label: "", value: "", tone: "neutral" }],
        errors: {},
        focusRequest: null,
        onAdd: () => {},
        onChange: () => {},
        onMove: () => {},
        onRemove: () => {},
        onSaveShortcut: () => {}
      })
    );
    expect(emptyRowHtml).toMatch(/aria-label="复制全部量化指标"[^>]*disabled/);
    expect(emptyRowHtml).toMatch(/aria-label="复制第 1 项指标"[^>]*disabled/);
  });
});
