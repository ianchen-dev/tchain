export type ClipboardToastKind = "info" | "success" | "error";

export interface CopyAttachmentPathOptions {
  showToast: (kind: ClipboardToastKind, message: string) => void;
  onSuccess?: () => void;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Copies a workspace-relative attachment path to the clipboard and
 * dispatches consistent toast feedback.
 */
export async function copyAttachmentPath(
  filePath: string,
  options: CopyAttachmentPathOptions
): Promise<boolean> {
  const ok = await copyTextToClipboard(filePath);
  if (!ok) {
    options.showToast("error", "剪贴板写入失败，请检查浏览器权限");
    return false;
  }
  options.onSuccess?.();
  options.showToast("success", `已复制文件路径：${filePath}`);
  return true;
}
