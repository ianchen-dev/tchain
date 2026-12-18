import { describe, expect, it } from "vitest";
import type { Graph } from "@tchain/core";
import {
  compileNodeCopyPayload,
  compileNodeDispatchPayload,
  DEFAULT_NODE_CONTEXT_COPY_MODE,
  DISPATCH_AGENT_OPTIONS,
  formatNodeContextCopyToast,
  formatNodeDispatchCopyToast,
  loadNodeContextCopyMode,
  NODE_CONTEXT_COPY_MODE_STORAGE_KEY,
  NODE_CONTEXT_COPY_OPTIONS,
  saveNodeContextCopyMode
} from "../src/utils/contextCopy.js";

function makeStorage(initial?: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    }
  };
}

const sampleGraph: Graph = {
  schemaVersion: 1,
  id: "demo-graph",
  title: "示例决策图",
  nodes: [
    {
      id: "G",
      type: "goal",
      title: "总目标",
      status: "active",
      attachments: [
        {
          path: "docs/goal.md",
          title: "顶层目标文档",
          note: "非常长的远端顶层备注内容，用于在折叠模式中验证省略行为"
        }
      ]
    },
    {
      id: "D1",
      parentId: "G",
      type: "decision",
      title: "关键决策容器",
      attachments: [
        {
          path: "docs/d1.md",
          title: "D1 决策记录",
          note: "近端直接备注必须保留"
        }
      ]
    },
    {
      id: "D1_1",
      parentId: "D1",
      type: "task",
      title: "决策子项",
      status: "todo"
    },
    {
      id: "T_OUT",
      parentId: "G",
      type: "task",
      title: "受影响的下游任务",
      status: "todo"
    }
  ],
  edges: [{ source: "D1_1", target: "T_OUT", kind: "depends_on" }]
};

describe("Inspector context copy modes", () => {
  it("exposes three copy modes and persists selection in storage", () => {
    expect(NODE_CONTEXT_COPY_OPTIONS.map((o) => o.id)).toEqual([
      "full-collapsed",
      "full-expanded",
      "anchor"
    ]);
    expect(DEFAULT_NODE_CONTEXT_COPY_MODE).toBe("full-collapsed");

    const storage = makeStorage();
    expect(loadNodeContextCopyMode(storage)).toBe("full-collapsed");

    saveNodeContextCopyMode("anchor", storage);
    expect(storage.getItem(NODE_CONTEXT_COPY_MODE_STORAGE_KEY)).toBe("anchor");
    expect(loadNodeContextCopyMode(storage)).toBe("anchor");

    const invalidStorage = makeStorage({
      [NODE_CONTEXT_COPY_MODE_STORAGE_KEY]: "invalid-mode"
    });
    expect(loadNodeContextCopyMode(invalidStorage)).toBe("full-collapsed");
  });

  it("compiles full-collapsed, full-expanded, and anchor payloads with workspaceId", () => {
    const collapsed = compileNodeCopyPayload(sampleGraph, "D1_1", "full-collapsed", "my-ws");
    const expanded = compileNodeCopyPayload(sampleGraph, "D1_1", "full-expanded", "my-ws");
    const anchor = compileNodeCopyPayload(sampleGraph, "D1", "anchor", "my-ws");

    expect(collapsed.text).toContain(
      "> `workspace`: `my-ws` | `graphId`: `demo-graph` | `nodeId`: `D1_1` | `type`: `task` | `status`: `todo`"
    );
    expect(collapsed.text).toContain("近端直接备注必须保留");
    expect(collapsed.text).toContain("远端参考证据");
    expect(collapsed.text).not.toContain("非常长的远端顶层备注内容");

    expect(expanded.text).toContain("非常长的远端顶层备注内容");
    expect(expanded.text).not.toContain("远端参考证据");

    expect(anchor.text).toContain(
      "> `workspace`: `my-ws` | `graphId`: `demo-graph` | `nodeId`: `D1` | `type`: `decision` | `status`: `todo`"
    );
    expect(anchor.text).toContain("子树对外边摘要");
    expect(anchor.text).toContain("T_OUT 受影响的下游任务 [todo]");
    expect(anchor.text).toContain("docs/d1.md");
    expect(anchor.text).not.toContain("docs/goal.md");
    expect(anchor.text).not.toContain("## ① 全局目标");
  });

  it("formats distinct toast messages for each copy mode", () => {
    expect(formatNodeContextCopyToast("Q6", "anchor", 180)).toBe(
      "已复制 Q6 的轻量 MCP 锚点（约 180 tokens）"
    );
    expect(formatNodeContextCopyToast("Q6", "full-collapsed", 620)).toBe(
      "已复制 Q6 的完整 AI 上下文（约 620 tokens）"
    );
    expect(formatNodeContextCopyToast("Q6", "full-expanded", 940)).toBe(
      "已复制 Q6 的完整 AI 上下文（全量附件）（约 940 tokens）"
    );
  });

  it("compiles dispatch prompt payload, agent options, and dispatch toast", () => {
    expect(DISPATCH_AGENT_OPTIONS.map((o) => o.id)).toEqual(["codex", "claude", "agy"]);

    const compiled = compileNodeDispatchPayload(
      sampleGraph,
      "D1_1",
      "my-ws",
      "保持接口向后兼容"
    );
    expect(compiled.text.split("\n")[0]).toBe(
      "> `tchain-dispatch`: `my-ws` / `demo-graph` / `D1_1`"
    );
    expect(compiled.text).toContain("补充说明：\n保持接口向后兼容");
    expect(formatNodeDispatchCopyToast("D1_1", compiled.estimatedTokens)).toContain(
      "已复制 D1_1 的开工指令"
    );
  });
});
