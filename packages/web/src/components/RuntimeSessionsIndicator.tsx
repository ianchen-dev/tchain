import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Crosshair, Radio } from "lucide-react";
import type { AgentSessionRecord } from "../api.js";
import { useWorkbenchStore } from "../store.js";
import { copyTextToClipboard } from "../utils/clipboard.js";
import {
  formatAgentShortLabel,
  formatSessionElapsed,
  formatSessionStatusLabel,
  getPrimaryBinding
} from "../utils/runtimeSessions.js";
import { formatRelativeTime } from "../utils/time.js";

export function RuntimeSessionsIndicator() {
  const view = useWorkbenchStore((s) => s.view);
  const activeWorkspaceId = useWorkbenchStore((s) => s.activeWorkspaceId);
  const activeGraphId = useWorkbenchStore((s) => s.activeGraphId);
  const workspaces = useWorkbenchStore((s) => s.workspaces);
  const globalActiveSessions = useWorkbenchStore((s) => s.globalActiveSessions);
  const runtimeCounts = useWorkbenchStore((s) => s.runtimeCounts);
  const selectWorkspace = useWorkbenchStore((s) => s.selectWorkspace);
  const selectGraph = useWorkbenchStore((s) => s.selectGraph);
  const jumpToNode = useWorkbenchStore((s) => s.jumpToNode);
  const showToast = useWorkbenchStore((s) => s.showToast);

  const [open, setOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const workspaceNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const w of workspaces) map.set(w.id, w.name);
    return map;
  }, [workspaces]);

  if (view === "report" || view === "spine") return null;

  const liveCount = runtimeCounts.working + runtimeCounts.waitingUser;
  if (liveCount === 0) return null;

  const hasWaiting = runtimeCounts.waitingUser > 0;

  const pillParts: string[] = [];
  if (runtimeCounts.working > 0) pillParts.push(`${runtimeCounts.working} 运行中`);
  if (runtimeCounts.waitingUser > 0) pillParts.push(`${runtimeCounts.waitingUser} 等确认`);

  const handleLocateSession = async (session: AgentSessionRecord) => {
    const binding = getPrimaryBinding(session);
    if (!binding) return;
    setOpen(false);

    if (binding.workspaceId !== activeWorkspaceId) {
      await selectWorkspace(binding.workspaceId, {
        graphId: binding.graphId,
        nodeId: binding.nodeId
      });
      return;
    }

    if (binding.graphId !== activeGraphId) {
      await selectGraph(binding.graphId, { nodeId: binding.nodeId });
      return;
    }

    jumpToNode(binding.nodeId);
  };

  const handleCopyResume = async (session: AgentSessionRecord) => {
    const ok = await copyTextToClipboard(session.resumeCommand);
    if (ok) {
      setCopiedId(session.sessionId);
      showToast("success", `已复制恢复命令：${session.resumeCommand}`);
      setTimeout(() => {
        setCopiedId((cur) => (cur === session.sessionId ? null : cur));
      }, 1800);
    } else {
      showToast("error", "剪贴板写入失败，请检查浏览器权限");
    }
  };

  return (
    <div className="tc-runtime-anchor" ref={wrapRef}>
      <button
        type="button"
        className={`tc-tool-btn tc-runtime-pill ${
          hasWaiting ? "tc-runtime-pill-waiting" : "tc-runtime-pill-working"
        }`}
        title="查看当前活跃的 Coding Agent 会话并快速定位节点"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span
          className={`tc-live-dot ${hasWaiting ? "tc-live-dot-waiting" : "tc-live-dot-working"}`}
        />
        <span>{pillParts.join(" · ")}</span>
      </button>

      {open && (
        <div className="tc-runtime-popover" role="dialog" aria-label="活跃 Agent 会话列表">
          <div className="tc-runtime-popover-head">
            <div className="tc-runtime-popover-title">
              <Radio size={13} />
              <span>活跃 Agent 会话 ({globalActiveSessions.length})</span>
            </div>
            <span className="tc-runtime-popover-sub">
              {runtimeCounts.working} 工作中 · {runtimeCounts.waitingUser} 等确认
              {runtimeCounts.idle > 0 ? ` · ${runtimeCounts.idle} 待命` : ""}
            </span>
          </div>

          <div className="tc-runtime-popover-list">
            {globalActiveSessions.map((session) => {
              const primary = getPrimaryBinding(session);
              const wsLabel = primary
                ? (workspaceNameMap.get(primary.workspaceId) ?? primary.workspaceId)
                : session.workspaceId
                  ? (workspaceNameMap.get(session.workspaceId) ?? session.workspaceId)
                  : "未绑定工作区";
              const isCopied = copiedId === session.sessionId;
              const runningSubs = session.subagents.filter((s) => s.status === "working").length;

              return (
                <div
                  key={session.sessionId}
                  className={`tc-runtime-item tc-runtime-item-${session.status}`}
                >
                  <div className="tc-runtime-item-top">
                    <span className={`tc-live-dot tc-live-dot-${session.status}`} />
                    <span className="tc-runtime-agent-badge">
                      {formatAgentShortLabel(session.agent)}
                    </span>
                    <span className={`tc-runtime-status-tag tc-runtime-status-${session.status}`}>
                      {formatSessionStatusLabel(session.status)}
                    </span>
                    {runningSubs > 0 && (
                      <span className="tc-runtime-subagent-tag">{runningSubs} 子任务</span>
                    )}
                    <span className="tc-runtime-time" title={`持续：${formatSessionElapsed(session.startedAt)}`}>
                      {formatRelativeTime(session.lastSeenAt)}
                    </span>
                  </div>

                  <div className="tc-runtime-item-title">
                    {session.title || session.sessionId}
                  </div>

                  {(session.waitingReason || session.activity) && (
                    <div className="tc-runtime-item-activity">
                      {session.status === "waiting_user" && session.waitingReason
                        ? session.waitingReason
                        : session.activity}
                    </div>
                  )}

                  <div className="tc-runtime-item-footer">
                    <span className="tc-runtime-item-loc">
                      {wsLabel}
                      {primary ? ` · ${primary.graphId} · ${primary.nodeId}` : ""}
                    </span>
                    <div className="tc-runtime-item-actions">
                      {primary && (
                        <button
                          type="button"
                          className="tc-runtime-mini-btn"
                          title={`定位到节点 ${primary.nodeId}`}
                          onClick={() => void handleLocateSession(session)}
                        >
                          <Crosshair size={11} />
                          <span>定位</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="tc-runtime-mini-btn"
                        title={`复制恢复命令：${session.resumeCommand}`}
                        onClick={() => void handleCopyResume(session)}
                      >
                        {isCopied ? <Check size={11} /> : <Copy size={11} />}
                        <span>{isCopied ? "已复制" : "Resume"}</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
