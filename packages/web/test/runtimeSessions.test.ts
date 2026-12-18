import { describe, expect, it } from "vitest";
import type { AgentSessionRecord } from "../src/api.js";
import {
  formatAgentShortLabel,
  formatHistoryRoleLabel,
  formatSessionElapsed,
  getPrimaryLiveSessionsForNode,
  splitNodeSessionsForInspector,
  summarizeLaneLiveSessions
} from "../src/utils/runtimeSessions.js";

function makeSession(overrides: Partial<AgentSessionRecord>): AgentSessionRecord {
  return {
    version: 1,
    sessionId: "s-default",
    agent: "codex",
    status: "working",
    cwd: "C:\\aProject\\demo",
    workspaceId: "ws1",
    title: "Test task",
    activity: "Bash: pnpm test",
    resumeCommand: "codex resume s-default",
    startedAt: "2026-12-18T10:00:00.000Z",
    lastSeenAt: "2026-12-18T10:05:00.000Z",
    bindings: [
      {
        workspaceId: "ws1",
        graphId: "g1",
        nodeId: "N1",
        role: "primary",
        state: "active",
        source: "dispatch_prompt",
        boundAt: "2026-12-18T10:00:00.000Z",
        lastTouchedAt: "2026-12-18T10:05:00.000Z"
      }
    ],
    subagents: [],
    ...overrides
  };
}

describe("web runtimeSessions helpers (v0.3 anti-misbinding)", () => {
  it("formats agent labels, history roles, and elapsed durations", () => {
    expect(formatAgentShortLabel("codex")).toBe("Codex");
    expect(formatAgentShortLabel("agy")).toBe("AGY");
    expect(formatAgentShortLabel("claude")).toBe("Claude");
    expect(formatHistoryRoleLabel("primary")).toBe("主执行");
    expect(formatHistoryRoleLabel("patched")).toBe("提交提案");
    expect(formatHistoryRoleLabel("referenced")).toBe("曾查阅");

    const base = Date.parse("2026-12-18T10:00:00.000Z");
    expect(formatSessionElapsed("2026-12-18T10:00:00.000Z", base + 30_000)).toBe("不足 1 分钟");
    expect(formatSessionElapsed("2026-12-18T10:00:00.000Z", base + 12 * 60_000)).toBe("12 分钟");
    expect(formatSessionElapsed("2026-12-18T10:00:00.000Z", base + 75 * 60_000)).toBe(
      "1 小时 15 分"
    );
  });

  it("strictly requires primary + active for node card lights (rejects referenced, patched, completed, unbound)", () => {
    const sWorking = makeSession({ sessionId: "s-work", status: "working" });
    const sWaiting = makeSession({
      sessionId: "s-wait",
      status: "waiting_user",
      waitingReason: "Approve bash"
    });
    const sCompleted = makeSession({
      sessionId: "s-completed",
      status: "working",
      bindings: [
        {
          workspaceId: "ws1",
          graphId: "g1",
          nodeId: "N1",
          role: "primary",
          state: "completed",
          source: "dispatch_prompt",
          boundAt: "2026-12-18T10:00:00.000Z",
          lastTouchedAt: "2026-12-18T10:05:00.000Z"
        }
      ]
    });
    const sUnbound = makeSession({
      sessionId: "s-unbound",
      status: "working",
      bindings: [
        {
          workspaceId: "ws1",
          graphId: "g1",
          nodeId: "N1",
          role: "primary",
          state: "unbound",
          source: "manual",
          boundAt: "2026-12-18T10:00:00.000Z",
          lastTouchedAt: "2026-12-18T10:05:00.000Z"
        }
      ]
    });
    const sRef = makeSession({
      sessionId: "s-ref",
      status: "working",
      bindings: [
        {
          workspaceId: "ws1",
          graphId: "g1",
          nodeId: "N1",
          role: "referenced",
          state: "active",
          source: "mcp_sniff",
          boundAt: "2026-12-18T10:00:00.000Z",
          lastTouchedAt: "2026-12-18T10:05:00.000Z"
        }
      ]
    });
    const sPatched = makeSession({
      sessionId: "s-patched",
      status: "working",
      bindings: [
        {
          workspaceId: "ws1",
          graphId: "g1",
          nodeId: "N1",
          role: "patched",
          state: "active",
          source: "mcp_sniff",
          boundAt: "2026-12-18T10:00:00.000Z",
          lastTouchedAt: "2026-12-18T10:05:00.000Z"
        }
      ]
    });

    const live = getPrimaryLiveSessionsForNode(
      [sWorking, sWaiting, sCompleted, sUnbound, sRef, sPatched],
      "ws1",
      "g1",
      "N1"
    );
    expect(live.map((s) => s.sessionId)).toEqual(["s-wait", "s-work"]);
  });

  it("aggregates lane live sessions and splits InspectorDrawer into executing / referencing / history buckets", () => {
    const sExec = makeSession({ sessionId: "s-exec", status: "working" });
    const sWaitN2 = makeSession({
      sessionId: "s-wait-n2",
      agent: "agy",
      status: "waiting_user",
      bindings: [
        {
          workspaceId: "ws1",
          graphId: "g1",
          nodeId: "N2",
          role: "primary",
          state: "active",
          source: "dispatch_prompt",
          boundAt: "2026-12-18T10:00:00.000Z",
          lastTouchedAt: "2026-12-18T10:06:00.000Z"
        }
      ]
    });
    const sRefActive = makeSession({
      sessionId: "s-ref-active",
      status: "working",
      bindings: [
        {
          workspaceId: "ws1",
          graphId: "g1",
          nodeId: "N1",
          role: "referenced",
          state: "active",
          source: "mcp_sniff",
          boundAt: "2026-12-18T10:02:00.000Z",
          lastTouchedAt: "2026-12-18T10:06:00.000Z"
        }
      ]
    });
    const sCompletedStillOpen = makeSession({
      sessionId: "s-done-open",
      status: "idle",
      lastSeenAt: "2026-12-18T10:08:00.000Z",
      bindings: [
        {
          workspaceId: "ws1",
          graphId: "g1",
          nodeId: "N1",
          role: "primary",
          state: "completed",
          source: "dispatch_prompt",
          boundAt: "2026-12-18T09:30:00.000Z",
          lastTouchedAt: "2026-12-18T10:08:00.000Z"
        }
      ]
    });
    const sEndedPatched = makeSession({
      sessionId: "s-ended-patched",
      status: "ended",
      endedAt: "2026-12-18T09:50:00.000Z",
      bindings: [
        {
          workspaceId: "ws1",
          graphId: "g1",
          nodeId: "N1",
          role: "patched",
          state: "active",
          source: "mcp_sniff",
          boundAt: "2026-12-18T09:40:00.000Z",
          lastTouchedAt: "2026-12-18T09:50:00.000Z"
        }
      ]
    });

    const laneSummary = summarizeLaneLiveSessions(
      ["N1", "N2"],
      { N1: [sExec, sRefActive, sCompletedStillOpen], N2: [sWaitN2] },
      "ws1",
      "g1"
    );
    expect(laneSummary.working).toBe(1);
    expect(laneSummary.waitingUser).toBe(1);
    expect(laneSummary.total).toBe(2);

    const buckets = splitNodeSessionsForInspector(
      [sExec, sRefActive, sCompletedStillOpen, sEndedPatched],
      "ws1",
      "g1",
      "N1"
    );
    expect(buckets.executing.map((s) => s.sessionId)).toEqual(["s-exec"]);
    expect(buckets.referencing.map((s) => s.sessionId)).toEqual(["s-ref-active"]);
    expect(buckets.history.map((s) => s.sessionId)).toEqual(["s-done-open", "s-ended-patched"]);
  });
});
