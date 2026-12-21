import { useMemo, useState } from "react";
import { Check, ChevronDown, ChevronRight, Copy, GitBranch, Play, Radio, Trash2, Unlink } from "lucide-react";
import type { AgentSessionRecord } from "../api.js";
import { useWorkbenchStore } from "../store.js";
import { copyTextToClipboard } from "../utils/clipboard.js";
import {
  formatAgentShortLabel,
  formatHistoryRoleLabel,
  formatSessionElapsed,
  formatSessionStatusLabel,
  getBindingForNode,
  splitNodeSessionsForInspector
} from "../utils/runtimeSessions.js";
import { formatFullLocalTime, formatRelativeTime } from "../utils/time.js";

interface NodeSessionsSectionProps {
  nodeId: string;
}

export function NodeSessionsSection({ nodeId }: NodeSessionsSectionProps) {
  const activeWorkspaceId = useWorkbenchStore((s) => s.activeWorkspaceId);
  const activeGraphId = useWorkbenchStore((s) => s.activeGraphId);
  const sessionsByNodeId = useWorkbenchStore((s) => s.sessionsByNodeId);
  const view = useWorkbenchStore((s) => s.view);
  const bindSessionToNode = useWorkbenchStore((s) => s.bindSessionToNode);
  const showToast = useWorkbenchStore((s) => s.showToast);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refExpandedOverride, setRefExpandedOverride] = useState<boolean | null>(null);

  const rawSessions = sessionsByNodeId[nodeId];
  const { executing, referencing, history } = useMemo(
    () => splitNodeSessionsForInspector(rawSessions, activeWorkspaceId, activeGraphId, nodeId),
    [rawSessions, activeWorkspaceId, activeGraphId, nodeId]
  );

  if (view === "report" || view === "spine") return null;
  const totalCount = executing.length + referencing.length + history.length;
  if (totalCount === 0) return null;

  // Lightweight collapse by default when primary executing sessions are already shown
  const refExpanded = refExpandedOverride ?? executing.length === 0;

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

  const handleBindAction = async (
    sessionId: string,
    action: "set_primary" | "unbind" | "remove"
  ) => {
    if (busyId) return;
    setBusyId(sessionId);
    try {
      await bindSessionToNode(sessionId, action, nodeId);
    } finally {
      setBusyId(null);
    }
  };

  const renderCard = (
    session: AgentSessionRecord,
    bucket: "executing" | "referencing" | "history"
  ) => {
    const binding = getBindingForNode(session, activeWorkspaceId, activeGraphId, nodeId);
    const isCopied = copiedId === session.sessionId;
    const isBusy = busyId === session.sessionId;
    const runningSubs = session.subagents.filter((s) => s.status === "working").length;

    const roleTagText =
      bucket === "executing"
        ? "正在执行"
        : bucket === "referencing"
          ? binding?.role === "patched"
            ? "已提提案"
            : "查阅中"
          : formatHistoryRoleLabel(binding?.role ?? "referenced");

    const roleTagClass =
      bucket === "executing" || binding?.role === "primary"
        ? "tc-session-role-tag tc-session-role-primary"
        : binding?.role === "patched"
          ? "tc-session-role-tag tc-session-role-patched"
          : "tc-session-role-tag";

    return (
      <div
        key={session.sessionId}
        className={`tc-session-card tc-session-card-${
          bucket === "executing" ? session.status : bucket === "referencing" ? "referencing" : "ended"
        }`}
      >
        <div className="tc-session-card-head">
          <div className="tc-session-card-badges">
            <span className={`tc-live-dot tc-live-dot-${session.status}`} />
            <span className="tc-runtime-agent-badge">
              {formatAgentShortLabel(session.agent)}
            </span>
            {bucket !== "history" && (
              <span className={`tc-runtime-status-tag tc-runtime-status-${session.status}`}>
                {formatSessionStatusLabel(session.status)}
              </span>
            )}
            <span
              className={roleTagClass}
              title={`绑定来源：${binding?.source ?? "unknown"} · 状态：${binding?.state ?? "active"}`}
            >
              {roleTagText}
            </span>
            {bucket === "history" && binding?.state === "completed" && (
              <span className="tc-session-state-tag">已完工</span>
            )}
            {bucket === "history" && binding?.state === "unbound" && (
              <span className="tc-session-state-tag">已解绑</span>
            )}
            {runningSubs > 0 && bucket !== "history" && (
              <span className="tc-runtime-subagent-tag">{runningSubs} 子任务</span>
            )}
            {session.worktreePath && (
              <span
                className="tc-runtime-worktree-tag"
                title={`Git Worktree 隔离目录：${session.worktreePath}`}
              >
                <GitBranch size={10} />
                <span>worktree</span>
              </span>
            )}
          </div>
          <span
            className="tc-runtime-time"
            title={`开始：${formatFullLocalTime(session.startedAt)}\n最近活跃：${formatFullLocalTime(session.lastSeenAt)}${
              session.status !== "ended"
                ? `\n已持续：${formatSessionElapsed(session.startedAt)}`
                : ""
            }`}
          >
            {formatRelativeTime(session.endedAt ?? session.lastSeenAt)}
          </span>
        </div>

        <div className="tc-session-card-title" title={session.title || session.sessionId}>
          {session.title || session.sessionId}
        </div>

        {bucket !== "history" && (session.waitingReason || session.activity) && (
          <div className="tc-session-card-activity">
            {session.status === "waiting_user" && session.waitingReason
              ? session.waitingReason
              : session.activity}
          </div>
        )}

        <div className="tc-session-card-actions">
          <button
            type="button"
            className="tc-runtime-mini-btn"
            title={`复制恢复命令：${session.resumeCommand}`}
            onClick={() => void handleCopyResume(session)}
          >
            {isCopied ? <Check size={11} /> : <Copy size={11} />}
            <span>{isCopied ? "已复制命令" : "复制恢复命令"}</span>
          </button>

          {bucket === "referencing" && (
            <button
              type="button"
              className="tc-runtime-mini-btn tc-runtime-mini-btn-primary"
              disabled={isBusy}
              title="将该查阅会话转为当前节点的强绑定主执行会话并点亮状态灯"
              onClick={() => void handleBindAction(session.sessionId, "set_primary")}
            >
              <Play size={11} />
              <span>设为正在执行</span>
            </button>
          )}

          {bucket === "executing" && (
            <button
              type="button"
              className="tc-runtime-mini-btn tc-runtime-mini-btn-danger"
              disabled={isBusy}
              title="解除该会话与当前节点的执行绑定并熄灭状态灯（保留历史溯源）"
              onClick={() => void handleBindAction(session.sessionId, "unbind")}
            >
              <Unlink size={11} />
              <span>解除绑定</span>
            </button>
          )}

          {bucket === "history" && (
            <button
              type="button"
              className="tc-runtime-mini-btn tc-runtime-mini-btn-danger"
              disabled={isBusy}
              title="从该节点移除此条会话溯源记录"
              onClick={() => void handleBindAction(session.sessionId, "remove")}
            >
              <Trash2 size={11} />
              <span>移除记录</span>
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="tc-insp-section tc-sessions-section">
      <div className="tc-insp-section-head">
        <div className="tc-insp-section-label">
          <Radio size={12} /> 执行现场与会话溯源 ({totalCount})
        </div>
      </div>

      {executing.length > 0 && (
        <div className="tc-sessions-group">
          <div className="tc-sessions-sublabel">正在执行 ({executing.length})</div>
          <div className="tc-sessions-list">
            {executing.map((s) => renderCard(s, "executing"))}
          </div>
        </div>
      )}

      {referencing.length > 0 && (
        <div className="tc-sessions-group">
          <button
            type="button"
            className="tc-sessions-collapse-toggle"
            aria-expanded={refExpanded}
            onClick={() => setRefExpandedOverride(!refExpanded)}
          >
            {refExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <span>正在查阅 ({referencing.length})</span>
          </button>
          {refExpanded && (
            <div className="tc-sessions-list">
              {referencing.map((s) => renderCard(s, "referencing"))}
            </div>
          )}
        </div>
      )}

      {history.length > 0 && (
        <div className="tc-sessions-group">
          <div className="tc-sessions-sublabel">历史会话记录 ({history.length})</div>
          <div className="tc-sessions-list">
            {history.map((s) => renderCard(s, "history"))}
          </div>
        </div>
      )}
    </div>
  );
}
