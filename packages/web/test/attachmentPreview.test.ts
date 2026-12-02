import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
});
