import { useCallback, useEffect, useRef, useState } from "react";
import { copyWithToast, type ClipboardToastKind } from "./clipboard.js";

/**
 * Manages transient "copied" feedback state (with automatic timer cleanup)
 * and dispatches clipboard toast feedback.
 */
export function useCopyFeedback(
  showToast?: (kind: ClipboardToastKind, message: string) => void,
  resetKey?: string | null
) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    clearTimer();
    setCopiedKey(null);
  }, [resetKey, clearTimer]);

  useEffect(() => clearTimer, [clearTimer]);

  const copyText = useCallback(
    async (text: string, successMessage: string, key: string) => {
      return copyWithToast(text, successMessage, {
        showToast: showToast ?? (() => {}),
        onSuccess: () => {
          clearTimer();
          setCopiedKey(key);
          timerRef.current = setTimeout(() => {
            setCopiedKey((curr) => (curr === key ? null : curr));
            timerRef.current = null;
          }, 2000);
        }
      });
    },
    [showToast, clearTimer]
  );

  return { copiedKey, copyText };
}

/**
 * Manages transient "copied" feedback state (with automatic timer cleanup)
 * when copying workspace-relative attachment file paths.
 */
export function useAttachmentPathCopy(
  showToast: (kind: ClipboardToastKind, message: string) => void,
  resetKey?: string | null
) {
  const { copiedKey, copyText } = useCopyFeedback(showToast, resetKey);

  const copyPath = useCallback(
    (filePath: string, key = filePath) =>
      copyText(filePath, `已复制文件路径：${filePath}`, key),
    [copyText]
  );

  return { copiedKey, copyPath };
}
