import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError, revealWorkspaceFile } from "../src/api.js";
import { useWorkbenchStore } from "../src/store.js";

beforeEach(() => {
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState());
});

afterEach(() => {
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
});
