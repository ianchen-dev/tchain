import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import type { Graph } from "@tchain/core";
import { ApiRequestError, revealWorkspaceFile } from "../src/api.js";
import { InspectorDrawer } from "../src/components/InspectorDrawer.js";
import {
  MARKDOWN_REMARK_PLUGINS,
  MarkdownPreview
} from "../src/components/MarkdownPreview.js";
import { useWorkbenchStore } from "../src/store.js";
import { copyAttachmentPath } from "../src/utils/clipboard.js";

beforeEach(() => {
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState());
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("workspace attachment preview", () => {
  it.each(["docs/交互图.html", "docs/diagram.HTM", "docs/diagram.HTML"])(
    "opens %s in a new browser tab without changing the Markdown preview",
    (path) => {
      const open = vi.fn();
      vi.stubGlobal("window", { open });
      const store = useWorkbenchStore.getState();
      store.openPreviewDoc({ path: "docs/readme.md" });
      const history = useWorkbenchStore.getState().previewHistory;

      store.openPreviewDoc({ path, title: "交互式架构图" });

      expect(open).toHaveBeenCalledExactlyOnceWith(
        `/api/files?path=${encodeURIComponent(path)}`, "_blank", "noopener,noreferrer"
      );
      expect(useWorkbenchStore.getState().previewHistory).toBe(history);
      expect(useWorkbenchStore.getState().previewIndex).toBe(0);
    }
  );

  it("keeps text preview navigation and repeated document handling", () => {
    const open = vi.fn();
    vi.stubGlobal("window", { open });
    const store = useWorkbenchStore.getState();
    store.openPreviewDoc({ path: "docs/first.md" });
    store.openPreviewDoc({ path: "docs/data.json" });
    store.openPreviewDoc({ path: "docs/data.json" });
    expect(useWorkbenchStore.getState().previewHistory).toHaveLength(2);
    store.navigatePreview(-1);
    expect(useWorkbenchStore.getState().previewIndex).toBe(0);
    expect(open).not.toHaveBeenCalled();
  });

  it("posts workspace-scoped and default reveal requests to the file explorer endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          path: "docs/readme.md",
          absPath: "C:\\ws\\docs\\readme.md",
          isDirectory: false
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const res1 = await revealWorkspaceFile("docs/readme.md");
    expect(res1.path).toBe("docs/readme.md");
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/files/reveal", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "docs/readme.md" })
    });

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          path: "docs/readme.md",
          absPath: "C:\\ws-b\\docs\\readme.md",
          isDirectory: false
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    await revealWorkspaceFile("docs/readme.md", "finance-news-flash");
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/workspaces/finance-news-flash/files/reveal", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "docs/readme.md" })
    });

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ ok: false, code: "FILE_NOT_FOUND", message: "File not found: docs/missing.md" }),
        { status: 404, headers: { "Content-Type": "application/json" } }
      )
    );
    await expect(revealWorkspaceFile("docs/missing.md")).rejects.toMatchObject({
      name: "ApiRequestError",
      status: 404,
      code: "FILE_NOT_FOUND"
    } satisfies Partial<ApiRequestError>);
  });

  it("copies workspace-relative attachment path and handles clipboard success/failure feedback", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const showToast = vi.fn();
    const onSuccess = vi.fn();
    const relPath = "docs/feature/个股公告分析管道/更换Gangtise数据源引发的8项业务影响变动与待确认口径.md";

    const ok = await copyAttachmentPath(relPath, { showToast, onSuccess });
    expect(ok).toBe(true);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(relPath);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledExactlyOnceWith("success", `已复制文件路径：${relPath}`);

    const failingWrite = vi.fn().mockRejectedValue(new Error("denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText: failingWrite } });
    const showToastErr = vi.fn();
    const onSuccessErr = vi.fn();

    const fail = await copyAttachmentPath(relPath, {
      showToast: showToastErr,
      onSuccess: onSuccessErr
    });
    expect(fail).toBe(false);
    expect(onSuccessErr).not.toHaveBeenCalled();
    expect(showToastErr).toHaveBeenCalledExactlyOnceWith("error", "剪贴板写入失败，请检查浏览器权限");

    // Fallback via document.execCommand when navigator.clipboard is unavailable
    const createdEl = { value: "", style: {} as Record<string, string>, select: vi.fn() };
    const appendChild = vi.fn();
    const removeChild = vi.fn();
    const execCommand = vi.fn().mockReturnValue(true);
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("document", {
      createElement: vi.fn().mockReturnValue(createdEl),
      body: { appendChild, removeChild },
      execCommand
    });
    const showToastFallback = vi.fn();
    const fallbackOk = await copyAttachmentPath(relPath, { showToast: showToastFallback });
    expect(fallbackOk).toBe(true);
    expect(createdEl.value).toBe(relPath);
    expect(execCommand).toHaveBeenCalledExactlyOnceWith("copy");
    expect(showToastFallback).toHaveBeenCalledExactlyOnceWith("success", `已复制文件路径：${relPath}`);
  });

  it("renders copy-path buttons in Inspector attachment items and MarkdownPreview header", () => {
    vi.spyOn(React, "useSyncExternalStore").mockImplementation((_subscribe, getSnapshot) =>
      getSnapshot()
    );
    const graph: Graph = {
      schemaVersion: 1,
      id: "attach-ui",
      title: "附件路径复制测试",
      nodes: [
        {
          id: "N1",
          type: "task",
          title: "带附件节点",
          status: "active",
          attachments: [
            { path: "docs/features/attachments.md", title: "附件规范" },
            { url: "https://example.com/spec", title: "外部链接" }
          ]
        }
      ],
      edges: []
    };

    useWorkbenchStore.setState({
      graph,
      graphHash: "h1",
      workspaceRoot: "C:\\aProject\\tchain",
      selectedNodeId: "N1",
      previewHistory: [{ path: "docs/features/attachments.md", title: "附件规范" }],
      previewIndex: 0
    });

    const inspectorHtml = renderToStaticMarkup(createElement(InspectorDrawer));
    const copyBtnMatches = inspectorHtml.match(/aria-label="复制文件路径"/g) ?? [];
    // One in MarkdownPreview header + one for the local file attachment (none for att.url)
    expect(copyBtnMatches).toHaveLength(2);
    expect(inspectorHtml).toContain("复制路径");

    // Vertical action column in Inspector attachment item includes browser-open, explorer, IDE, copy-path
    const attachActionCols = inspectorHtml.match(/class="tc-attach-actions"/g) ?? [];
    expect(attachActionCols).toHaveLength(1);
    expect(inspectorHtml).toContain('aria-label="在浏览器新标签页中打开"');
    expect(inspectorHtml).toContain(
      'href="/api/files?path=docs%2Ffeatures%2Fattachments.md"'
    );
    expect(inspectorHtml).toContain('aria-label="在资源管理器中打开"');
    expect(inspectorHtml).toContain('aria-label="在 VS Code 中打开"');

    const previewHtml = renderToStaticMarkup(createElement(MarkdownPreview));
    expect(previewHtml).toContain('aria-label="复制文件路径"');
    expect(previewHtml).toContain('title="复制文件路径：docs/features/attachments.md"');
    expect(previewHtml).toContain("复制路径");

    // Also keeps preview copy button accessible while review drawer is active
    useWorkbenchStore.setState({ reviewTarget: { kind: "patch", patchId: "p1" } });
    const reviewPreviewHtml = renderToStaticMarkup(createElement(InspectorDrawer));
    expect(reviewPreviewHtml).toContain('aria-label="复制文件路径"');
    expect(reviewPreviewHtml).toContain("复制路径");

    // Workspace-scoped browser-open URL on attachment card
    useWorkbenchStore.setState({
      reviewTarget: null,
      activeWorkspaceId: "finance-news-flash"
    });
    const wsInspectorHtml = renderToStaticMarkup(createElement(InspectorDrawer));
    expect(wsInspectorHtml).toContain(
      'href="/api/workspaces/finance-news-flash/files?path=docs%2Ffeatures%2Fattachments.md"'
    );
  });

  it("does not treat single tilde ranges as strikethrough while preserving double-tilde strikethrough", () => {
    const md =
      "常规冷启动约 **35~38 分钟**（3,450~3,700 份 / 0.90 GiB；8~12 小时），~~旧方案~~已替换。";
    const html = renderToStaticMarkup(
      createElement(ReactMarkdown, { remarkPlugins: MARKDOWN_REMARK_PLUGINS }, md)
    );

    expect(html).toContain("35~38 分钟");
    expect(html).toContain("3,450~3,700 份");
    expect(html).toContain("8~12 小时");
    expect(html).toContain("<del>旧方案</del>");
    expect(html.match(/<del>/g)).toHaveLength(1);
  });
});
