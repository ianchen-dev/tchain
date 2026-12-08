import { describe, expect, it } from "vitest";
import { normalizeMultilineText, normalizeOpsMultilineText, type Op } from "../src/index.js";

describe("normalizeMultilineText", () => {
  it("converts single- and double-escaped literal newlines to real LF", () => {
    const q10Sample =
      "已拍板（6/7项：5项同意 / 1项拒绝）：\\\\n1. D4（2026-12-04 已同意并落盘）：青果云代理可用。\\\\n2. D5：直接砍掉计费。\\\\n待审阅：仅剩D7。";
    expect(normalizeMultilineText(q10Sample)).toBe(
      [
        "已拍板（6/7项：5项同意 / 1项拒绝）：",
        "1. D4（2026-12-04 已同意并落盘）：青果云代理可用。",
        "2. D5：直接砍掉计费。",
        "待审阅：仅剩D7。"
      ].join("\n")
    );

    expect(normalizeMultilineText("第一行\\n第二行\\n\\n第三段")).toBe("第一行\n第二行\n\n第三段");
    expect(normalizeMultilineText("Step 1\\r\\nStep 2\\\\r\\\\nStep 3")).toBe(
      "Step 1\nStep 2\nStep 3"
    );
    expect(normalizeMultilineText("D1\\nD2\\nD3")).toBe("D1\nD2\nD3");
    expect(normalizeMultilineText("line 1\\nline 2")).toBe("line 1\nline 2");
    expect(normalizeMultilineText("Summary:\\n- item A\\n- item B")).toBe(
      "Summary:\n- item A\n- item B"
    );
    expect(normalizeMultilineText("done.\\nnext step")).toBe("done.\nnext step");
  });

  it("leaves strings without backslashes or with real newlines untouched", () => {
    const real = "第一行\n第二行\n\n第三行";
    expect(normalizeMultilineText(real)).toBe(real);
    expect(normalizeMultilineText("纯单行文本")).toBe("纯单行文本");
  });

  it("preserves inline code, fenced code blocks, and standalone quoted escape literals", () => {
    expect(normalizeMultilineText("按 `\\n` 分隔字段\\n下一行说明")).toBe(
      "按 `\\n` 分隔字段\n下一行说明"
    );
    expect(normalizeMultilineText("示例：`split(\"\\\\n\")`\\n结论：有效")).toBe(
      "示例：`split(\"\\\\n\")`\n结论：有效"
    );
    expect(normalizeMultilineText('使用 "\\n" 或 \'\\r\\n\' 作为分隔符\\n第二行')).toBe(
      '使用 "\\n" 或 \'\\r\\n\' 作为分隔符\n第二行'
    );
    const fenced = "说明：\\n```ts\nconst sep = \"\\n\";\n```\\n结语";
    expect(normalizeMultilineText(fenced)).toBe("说明：\n```ts\nconst sep = \"\\n\";\n```\n结语");
  });

  it("preserves Windows drive paths, UNC paths, and relative Windows paths", () => {
    expect(normalizeMultilineText("路径：C:\\notes\\new.txt 与 D:\\\\node_modules\\\\pkg")).toBe(
      "路径：C:\\notes\\new.txt 与 D:\\\\node_modules\\\\pkg"
    );
    expect(normalizeMultilineText("共享目录：\\\\server\\new\\share")).toBe(
      "共享目录：\\\\server\\new\\share"
    );
    expect(
      normalizeMultilineText("参考 .\\node_modules、..\\next、src\\new\\file.ts 和 docs\\notes.md")
    ).toBe("参考 .\\node_modules、..\\next、src\\new\\file.ts 和 docs\\notes.md");
    expect(normalizeMultilineText("见src\\new\\file.ts说明")).toBe("见src\\new\\file.ts说明");
  });

  it("still converts an escaped newline immediately after a Windows path", () => {
    expect(normalizeMultilineText("路径：C:\\aProject\\foo\\n下一步：执行测试")).toBe(
      "路径：C:\\aProject\\foo\n下一步：执行测试"
    );
    expect(normalizeMultilineText("路径：C:\\aProject\\foo\\\\n1. 第一项\\nNext step")).toBe(
      "路径：C:\\aProject\\foo\n1. 第一项\nNext step"
    );
  });
});

describe("normalizeOpsMultilineText", () => {
  it("normalizes conclusion, description, and statusNote on add_node and update_node without mutating input", () => {
    const originalOps: Op[] = [
      {
        op: "add_node",
        node: {
          id: "N1",
          type: "decision",
          title: "保持标题原样\\n不改",
          conclusion: "第一条\\\\n第二条",
          description: "背景\\n路径 C:\\notes\\new.txt",
          statusNote: "阻塞点1\\n阻塞点2"
        }
      },
      {
        op: "update_node",
        id: "N1",
        set: {
          conclusion: "更新1\\n更新2",
          description: "详见 `\\n` 规范\\n补充说明"
        }
      }
    ];

    const normalized = normalizeOpsMultilineText(originalOps);

    // Original input is never mutated
    expect((originalOps[0] as Extract<Op, { op: "add_node" }>).node.conclusion).toBe(
      "第一条\\\\n第二条"
    );

    const addOp = normalized[0] as Extract<Op, { op: "add_node" }>;
    expect(addOp.node.title).toBe("保持标题原样\\n不改");
    expect(addOp.node.conclusion).toBe("第一条\n第二条");
    expect(addOp.node.description).toBe("背景\n路径 C:\\notes\\new.txt");
    expect(addOp.node.statusNote).toBe("阻塞点1\n阻塞点2");

    const updOp = normalized[1] as Extract<Op, { op: "update_node" }>;
    expect(updOp.set?.conclusion).toBe("更新1\n更新2");
    expect(updOp.set?.description).toBe("详见 `\\n` 规范\n补充说明");
  });
});
