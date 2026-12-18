import type {
  AgentKind,
  AgentSessionRecord,
  BindingRole,
  NodeSessionBinding,
  SessionStatus
} from "../api.js";

export function formatAgentShortLabel(agent: AgentKind): string {
  switch (agent) {
    case "codex":
      return "Codex";
    case "agy":
      return "AGY";
    case "claude":
      return "Claude";
  }
}

export function formatSessionStatusLabel(status: SessionStatus): string {
  switch (status) {
    case "working":
      return "工作中";
    case "waiting_user":
      return "等确认";
    case "idle":
      return "待命";
    case "ended":
      return "已结束";
  }
}

export function formatHistoryRoleLabel(role: BindingRole): string {
  switch (role) {
    case "primary":
      return "主执行";
    case "patched":
      return "提交提案";
    case "referenced":
      return "曾查阅";
  }
}

export function formatSessionElapsed(startedAt: string, nowMs = Date.now()): string {
  const startMs = Date.parse(startedAt);
  if (!Number.isFinite(startMs)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - startMs) / 1000));
  if (diffSec < 60) return "不足 1 分钟";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分钟`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours} 小时 ${remMins} 分` : `${hours} 小时`;
}

export function getBindingForNode(
  session: AgentSessionRecord,
  workspaceId: string | null,
  graphId: string | null,
  nodeId: string
): NodeSessionBinding | undefined {
  return session.bindings.find(
    (b) =>
      b.nodeId === nodeId &&
      (!graphId || b.graphId === graphId) &&
      (!workspaceId || b.workspaceId === workspaceId)
  );
}

export function getPrimaryBinding(session: AgentSessionRecord): NodeSessionBinding | undefined {
  return (
    session.bindings.find((b) => b.role === "primary" && b.state === "active") ??
    session.bindings.find((b) => b.state !== "unbound") ??
    session.bindings[0]
  );
}

export function isLiveStatus(status: SessionStatus): boolean {
  return status === "working" || status === "waiting_user";
}

/**
 * v0.3 strict anti-misbinding rule:
 * ONLY sessions with `role === "primary" && state === "active"` and `status ∈ { working, waiting_user }`
 * light up the node card / swimlane live status pill.
 */
export function getPrimaryLiveSessionsForNode(
  sessions: AgentSessionRecord[] | undefined,
  workspaceId: string | null,
  graphId: string | null,
  nodeId: string
): AgentSessionRecord[] {
  if (!sessions || sessions.length === 0) return [];
  return sessions
    .filter((s) => {
      if (!isLiveStatus(s.status)) return false;
      const binding = getBindingForNode(s, workspaceId, graphId, nodeId);
      return binding?.role === "primary" && binding.state === "active";
    })
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === "waiting_user" ? -1 : 1;
      return Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt);
    });
}

export interface LaneLiveSessionSummary {
  working: number;
  waitingUser: number;
  total: number;
  sessions: AgentSessionRecord[];
}

export function summarizeLaneLiveSessions(
  nodeIds: string[],
  sessionsByNodeId: Record<string, AgentSessionRecord[]>,
  workspaceId: string | null,
  graphId: string | null
): LaneLiveSessionSummary {
  const seen = new Map<string, AgentSessionRecord>();
  for (const nid of nodeIds) {
    const live = getPrimaryLiveSessionsForNode(
      sessionsByNodeId[nid],
      workspaceId,
      graphId,
      nid
    );
    for (const s of live) {
      if (!seen.has(s.sessionId)) {
        seen.set(s.sessionId, s);
      }
    }
  }

  let working = 0;
  let waitingUser = 0;
  const sessions = [...seen.values()].sort((a, b) => {
    if (a.status !== b.status) return a.status === "waiting_user" ? -1 : 1;
    return Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt);
  });

  for (const s of sessions) {
    if (s.status === "waiting_user") waitingUser += 1;
    else if (s.status === "working") working += 1;
  }

  return {
    working,
    waitingUser,
    total: sessions.length,
    sessions
  };
}

export interface NodeInspectorSessionBuckets {
  /** Active sessions strongly bound as primary + active ("正在执行"). */
  executing: AgentSessionRecord[];
  /** Active sessions weakly bound as referenced/patched ("正在查阅"). */
  referencing: AgentSessionRecord[];
  /** Ended sessions, or completed/unbound bindings ("历史会话记录"). */
  history: AgentSessionRecord[];
}

export function splitNodeSessionsForInspector(
  sessions: AgentSessionRecord[] | undefined,
  workspaceId: string | null,
  graphId: string | null,
  nodeId: string
): NodeInspectorSessionBuckets {
  if (!sessions || sessions.length === 0) {
    return { executing: [], referencing: [], history: [] };
  }

  const statusRank: Record<SessionStatus, number> = {
    waiting_user: 0,
    working: 1,
    idle: 2,
    ended: 3
  };

  const roleRank = (role: BindingRole | undefined): number => {
    if (role === "primary") return 0;
    if (role === "patched") return 1;
    return 2;
  };

  const executing: AgentSessionRecord[] = [];
  const referencing: AgentSessionRecord[] = [];
  const history: AgentSessionRecord[] = [];

  for (const s of sessions) {
    const binding = getBindingForNode(s, workspaceId, graphId, nodeId);
    if (!binding) continue;

    if (s.status !== "ended" && binding.role === "primary" && binding.state === "active") {
      executing.push(s);
    } else if (
      s.status !== "ended" &&
      binding.state === "active" &&
      (binding.role === "referenced" || binding.role === "patched")
    ) {
      referencing.push(s);
    } else {
      history.push(s);
    }
  }

  executing.sort((a, b) => {
    const sd = statusRank[a.status] - statusRank[b.status];
    if (sd !== 0) return sd;
    return Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt);
  });

  referencing.sort((a, b) => {
    const sd = statusRank[a.status] - statusRank[b.status];
    if (sd !== 0) return sd;
    return Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt);
  });

  history.sort((a, b) => {
    const tDiff = Date.parse(b.endedAt ?? b.lastSeenAt) - Date.parse(a.endedAt ?? a.lastSeenAt);
    if (tDiff !== 0) return tDiff;
    const ra = roleRank(getBindingForNode(a, workspaceId, graphId, nodeId)?.role);
    const rb = roleRank(getBindingForNode(b, workspaceId, graphId, nodeId)?.role);
    return ra - rb;
  });

  return { executing, referencing, history };
}
