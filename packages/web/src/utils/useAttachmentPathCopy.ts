import { useCallback, useEffect, useRef, useState } from "react";
import { copyAttachmentPath, type ClipboardToastKind } from "./clipboard.js";

/**
 * Manages transient "copied" feedback state (with automatic timer cleanup)
 * when copying workspace-relative attachment file paths.
 */
export function useAttachmentPathCopy(
  showToast: (kind: ClipboardToastKind, message: string) => void,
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

  const copyPath = useCallback(
    async (filePath: string, key = filePath) => {
      return copyAttachmentPath(filePath, {
        showToast,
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

  return { copiedKey, copyPath };
}
