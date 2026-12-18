import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkbenchApp } from "../src/server.js";
import { registerWorkspace } from "../src/registry.js";
import { proposePatch } from "../src/storage.js";
import { initWorkspace } from "../src/workspace.js";
import { WorkspaceManager, type HubEvent } from "../src/workspaceManager.js";
import {
  getArchiveDir,
  getSessionsFilePath,
  RuntimeStore
} from "../src/runtime/store.js";
import {
  isAgySubagentTranscript,
  isPostToolUseError,
  normalizeHookPayload,
  parseDispatchPromptAnchor,
  processHookStdin
} from "../src/runtime/hookAdapter.js";
import {
  formatHookCommand,
  getHooksStatus,
  installHooks,
  uninstallHooks
} from "../src/runtime/hooksInstaller.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createSampleWorkspace(rootDir: string, graphId = "demo"): void {
  initWorkspace(rootDir);
  const graph = {
    schemaVersion: 1,
    id: graphId,
    title: "Demo Graph",
    nodes: [
      { id: "G", type: "goal", title: "Root Goal" },
      { id: "N1", type: "task", title: "Task 1", status: "active", parentId: "G" },
      { id: "N2", type: "task", title: "Task 2", status: "todo", parentId: "G" }
    ],
    edges: [{ source: "N1", target: "N2", kind: "flow" }]
  };
  fs.writeFileSync(
    path.join(rootDir, ".thoughtchain", "graphs", `${graphId}.tgraph.json`),
    `${JSON.stringify(graph, null, 2)}\n`,
    "utf8"
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Agent Session Runtime v0.3 - Hook Adapter & Anti-Misbinding Rules", () => {
  it("parses tchain-dispatch first-line anchor in Codex UserPromptSubmit and AGY PreInvocation(0)", () => {
    const now = new Date("2026-12-18T10:00:00.000Z");

    expect(
      parseDispatchPromptAnchor(
        "> `tchain-dispatch`: `finance-news-flash` / `announcement-source-replacement` / `Q_PDF_2`\n\n请推进节点"
      )
    ).toEqual({
      workspaceHint: "finance-news-flash",
      graphId: "announcement-source-replacement",
      nodeId: "Q_PDF_2"
    });

    expect(
      parseDispatchPromptAnchor(
        "顺便提一下，不要匹配非首行的：\n> tchain-dispatch: finance-news-flash / g1 / N1"
      )
    ).toBeNull();

    const codexPrompt = normalizeHookPayload(
      "codex",
      {
        hook_event_name: "UserPromptSubmit",
        session_id: "codex-001",
        prompt:
          "> `tchain-dispatch`: `finance-news-flash` / `announcement-source-replacement` / `Q_EGRESS_GW`\n\n请推进 tchain 节点任务：**Q_EGRESS_GW**"
      },
      { now, env: {} }
    );
    expect(codexPrompt).toMatchObject({
      status: "working",
      title: "请推进 tchain 节点任务：Q_EGRESS_GW",
      bindingHint: {
        workspaceHint: "finance-news-flash",
        graphId: "announcement-source-replacement",
        nodeIds: ["Q_EGRESS_GW"],
        role: "primary",
        source: "dispatch_prompt"
      }
    });

    // AGY PreInvocation with invocationNum === 0 parses anchor; invocationNum > 0 does NOT re-trigger
    const agyTurn0 = normalizeHookPayload(
      "agy",
      {
        hook_event_name: "PreInvocation",
        conversationId: "agy-conv-1",
        invocationNum: 0,
        lastUserInput: "> tchain-dispatch: finance-news-flash / g1 / Q_PDF_2\n实现解析器"
      },
      { now, env: {} }
    );
    expect(agyTurn0?.bindingHint).toMatchObject({
      role: "primary",
      source: "dispatch_prompt",
      nodeIds: ["Q_PDF_2"]
    });

    const agyTurn2 = normalizeHookPayload(
      "agy",
      {
        hook_event_name: "PreInvocation",
        conversationId: "agy-conv-1",
        invocationNum: 2,
        lastUserInput: "> tchain-dispatch: finance-news-flash / g1 / Q_PDF_2\n实现解析器"
      },
      { now, env: {} }
    );
    expect(agyTurn2?.bindingHint).toBeUndefined();
  });

  it("never creates bindings on PreToolUse or failed PostToolUse, and only records weak referenced/patched on PostToolUse success", () => {
    const now = new Date("2026-12-18T10:05:00.000Z");

    // 1. PreToolUse NEVER binds
    const preTool = normalizeHookPayload(
      "codex",
      {
        hook_event_name: "PreToolUse",
        session_id: "codex-001",
        tool_name: "mcp__tchain__get_node_context",
        tool_input: {
          workspace: "finance-news-flash",
          graphId: "announcement-source-replacement",
          nodeId: "Q_PDF_2"
        }
      },
      { now, env: {} }
    );
    expect(preTool?.status).toBe("working");
    expect(preTool?.bindingHint).toBeUndefined();

    // 2. PostToolUse with WORKSPACE_AMBIGUOUS / ok:false / isError:true NEVER binds
    const failedPostCodex = normalizeHookPayload(
      "codex",
      {
        hook_event_name: "PostToolUse",
        session_id: "codex-001",
        tool_name: "mcp__tchain__get_node_context",
        tool_input: {
          graphId: "announcement-source-replacement",
          nodeId: "Q_PDF_2"
        },
        tool_response: {
          isError: false,
          content: [
            {
              type: "text",
              text: JSON.stringify({ ok: false, code: "WORKSPACE_AMBIGUOUS" })
            }
          ]
        }
      },
      { now, env: {} }
    );
    expect(failedPostCodex?.bindingHint).toBeUndefined();

    expect(
      isPostToolUseError({
        tool_response: { isError: true, message: "not found" }
      })
    ).toBe(true);

    // 3. Successful PostToolUse for get_node_context -> role: "referenced" (NEVER primary!)
    const okPostRead = normalizeHookPayload(
      "codex",
      {
        hook_event_name: "PostToolUse",
        session_id: "codex-001",
        tool_name: "mcp__tchain__get_node_context",
        tool_input: {
          workspace: "finance-news-flash",
          graphId: "announcement-source-replacement",
          nodeId: "Q_PDF_2"
        },
        tool_response: {
          isError: false,
          content: [{ type: "text", text: JSON.stringify({ ok: true }) }]
        }
      },
      { now, env: {} }
    );
    expect(okPostRead?.bindingHint).toEqual({
      workspaceHint: "finance-news-flash",
      graphId: "announcement-source-replacement",
      nodeIds: ["Q_PDF_2"],
      role: "referenced",
      source: "mcp_sniff"
    });

    // 4. Successful PostToolUse for AGY call_mcp_tool(propose_graph_patch) -> role: "patched" + completedNodeIds
    const okPostPatch = normalizeHookPayload(
      "agy",
      {
        hook_event_name: "PostToolUse",
        conversationId: "agy-conv-123",
        toolCall: {
          name: "call_mcp_tool",
          args: {
            ServerName: "tchain",
            ToolName: "propose_graph_patch",
            Arguments: {
              workspace: "finance-news-flash",
              graphId: "announcement-source-replacement",
              ops: [
                { op: "update_node", id: "Q_PDF_2", set: { status: "done" } },
                { op: "update_node", id: "Q_PDF_3", set: { statusNote: "ready" } }
              ]
            }
          },
          result: { ok: true }
        }
      },
      { now, env: {} }
    );
    expect(okPostPatch?.activity).toBe("MCP: tchain.propose_graph_patch");
    expect(okPostPatch?.bindingHint).toEqual({
      workspaceHint: "finance-news-flash",
      graphId: "announcement-source-replacement",
      nodeIds: ["Q_PDF_2", "Q_PDF_3"],
      role: "patched",
      source: "mcp_sniff",
      completedNodeIds: ["Q_PDF_2"]
    });
  });

  it("extracts dispatch_env only on SessionStart and supports PermissionRequest / Stop / SessionEnd", () => {
    const now = new Date("2026-12-18T10:10:00.000Z");
    const env = {
      TCHAIN_DISPATCH_WORKSPACE: "finance-news-flash",
      TCHAIN_DISPATCH_GRAPH: "announcement-source-replacement",
      TCHAIN_DISPATCH_NODE: "Q_PDF_2"
    };

    const start = normalizeHookPayload(
      "agy",
      {
        hook_event_name: "SessionStart",
        conversationId: "agy-cli-1",
        workspacePaths: ["C:\\aProject\\finance-news-flash"]
      },
      { now, env }
    );
    expect(start?.bindingHint).toEqual({
      workspaceHint: "finance-news-flash",
      graphId: "announcement-source-replacement",
      nodeIds: ["Q_PDF_2"],
      role: "primary",
      source: "dispatch_env"
    });

    // Later events do NOT re-emit dispatch_env
    const stop = normalizeHookPayload(
      "agy",
      { hook_event_name: "Stop", conversationId: "agy-cli-1" },
      { now, env }
    );
    expect(stop?.status).toBe("idle");
    expect(stop?.bindingHint).toBeUndefined();

    const perm = normalizeHookPayload(
      "codex",
      {
        hook_event_name: "PermissionRequest",
        session_id: "codex-001",
        tool_name: "Bash",
        message: "Allow running pytest?"
      },
      { now, env: {} }
    );
    expect(perm).toMatchObject({
      status: "waiting_user",
      waitingReason: "Allow running pytest?"
    });
  });

  it("detects Antigravity subagent via transcript first entry", () => {
    const brainDir = makeTempDir("tchain-agy-brain-");
    const subId = "sub-conv-999";
    const mainId = "main-conv-111";

    const subLogs = path.join(brainDir, subId, ".system_generated", "logs");
    fs.mkdirSync(subLogs, { recursive: true });
    fs.writeFileSync(
      path.join(subLogs, "transcript.jsonl"),
      `${JSON.stringify({ type: "DELEGATED_TASK", content: "research codebase" })}\n`,
      "utf8"
    );

    const mainLogs = path.join(brainDir, mainId, ".system_generated", "logs");
    fs.mkdirSync(mainLogs, { recursive: true });
    fs.writeFileSync(
      path.join(mainLogs, "transcript.jsonl"),
      `${JSON.stringify({ type: "USER_INPUT", content: "hello" })}\n`,
      "utf8"
    );

    expect(isAgySubagentTranscript(path.join(subLogs, "transcript.jsonl"))).toBe(true);
    expect(isAgySubagentTranscript(path.join(mainLogs, "transcript.jsonl"))).toBe(false);

    const evSub = normalizeHookPayload(
      "agy",
      { hook_event_name: "PreToolUse", conversationId: subId, toolCall: { name: "read_file", args: {} } },
      { antigravityBrainDir: brainDir, env: {} }
    );
    expect(evSub?.isSubagent).toBe(true);

    const evMain = normalizeHookPayload(
      "agy",
      { hook_event_name: "PreToolUse", conversationId: mainId, toolCall: { name: "read_file", args: {} } },
      { antigravityBrainDir: brainDir, env: {} }
    );
    expect(evMain?.isSubagent).toBeUndefined();
  });
});

describe("Agent Session Runtime v0.3 - Store Lifecycle, Auto-Extinguish & Strict Workspace Check", () => {
  it("separates strong primary lights from weak referenced/patched traces, auto-completes on done or next dispatch, and supports manual promote/unbind/remove", async () => {
    const tchainHome = makeTempDir("tchain-home-");
    let nowMs = Date.parse("2026-12-18T10:00:00.000Z");
    const store = new RuntimeStore({
      tchainHome,
      now: () => new Date(nowMs),
      resolveWorkspaceId: (hint) => (hint === "ws-a" || hint === "/repo-a" ? "ws-a" : null),
      hasGraphInWorkspace: (wsId, graphId) => wsId === "ws-a" && graphId === "g1"
    });

    // 1. Weak mcp_sniff on N1 ONLY creates referenced (NEVER primary)
    await store.ingestEvent({
      agent: "codex",
      sessionId: "s1",
      eventName: "PostToolUse",
      status: "working",
      cwd: "/repo-a",
      bindingHint: {
        workspaceHint: "ws-a",
        graphId: "g1",
        nodeIds: ["N1"],
        role: "referenced",
        source: "mcp_sniff"
      }
    });
    let rec = store.readFileSync().sessions[0]!;
    expect(rec.bindings.find((b) => b.nodeId === "N1")).toMatchObject({
      role: "referenced",
      state: "active"
    });
    expect(store.getGraphSessions("ws-a", "g1").summary.working).toBe(0);

    // 2. Omitted workspace + graph belonging to another repo -> strictly rejected!
    nowMs += 5_000;
    await store.ingestEvent({
      agent: "codex",
      sessionId: "s1",
      eventName: "PostToolUse",
      status: "working",
      cwd: "/repo-a",
      bindingHint: {
        graphId: "other-repo-graph",
        nodeIds: ["X99"],
        role: "referenced",
        source: "mcp_sniff"
      }
    });
    rec = store.readFileSync().sessions[0]!;
    expect(rec.bindings.find((b) => b.nodeId === "X99")).toBeUndefined();

    // 3. Explicit dispatch_prompt sets N2 as primary + active
    nowMs += 5_000;
    await store.ingestEvent({
      agent: "codex",
      sessionId: "s1",
      eventName: "UserPromptSubmit",
      status: "working",
      bindingHint: {
        workspaceHint: "ws-a",
        graphId: "g1",
        nodeIds: ["N2"],
        role: "primary",
        source: "dispatch_prompt"
      }
    });
    rec = store.readFileSync().sessions[0]!;
    expect(rec.bindings.find((b) => b.nodeId === "N2")).toMatchObject({
      role: "primary",
      state: "active",
      source: "dispatch_prompt"
    });
    expect(store.getGraphSessions("ws-a", "g1").summary.working).toBe(1);

    // 4. Subsequent mcp_sniff (referenced) on N3 does NOT disturb primary N2
    nowMs += 5_000;
    await store.ingestEvent({
      agent: "codex",
      sessionId: "s1",
      eventName: "PostToolUse",
      status: "working",
      bindingHint: {
        workspaceHint: "ws-a",
        graphId: "g1",
        nodeIds: ["N3"],
        role: "referenced",
        source: "mcp_sniff"
      }
    });
    rec = store.readFileSync().sessions[0]!;
    expect(rec.bindings.find((b) => b.nodeId === "N2")).toMatchObject({
      role: "primary",
      state: "active"
    });
    expect(rec.bindings.find((b) => b.nodeId === "N3")).toMatchObject({
      role: "referenced",
      state: "active"
    });

    // 5. propose_graph_patch marking N2 done auto-extinguishes N2 to state: "completed"!
    nowMs += 5_000;
    await store.ingestEvent({
      agent: "codex",
      sessionId: "s1",
      eventName: "PostToolUse",
      status: "working",
      bindingHint: {
        workspaceHint: "ws-a",
        graphId: "g1",
        nodeIds: ["N2", "N3"],
        role: "patched",
        source: "mcp_sniff",
        completedNodeIds: ["N2"]
      }
    });
    rec = store.readFileSync().sessions[0]!;
    expect(rec.bindings.find((b) => b.nodeId === "N2")).toMatchObject({
      role: "primary",
      state: "completed"
    });
    // N3 upgraded from referenced -> patched
    expect(rec.bindings.find((b) => b.nodeId === "N3")?.role).toBe("patched");
    expect(store.getGraphSessions("ws-a", "g1").summary.working).toBe(0);

    // 6. Pasting a new dispatch_prompt for N4 lights up N4; pasting N5 auto-completes N4 and lights N5
    nowMs += 5_000;
    await store.ingestEvent({
      agent: "codex",
      sessionId: "s1",
      eventName: "UserPromptSubmit",
      status: "working",
      bindingHint: {
        workspaceHint: "ws-a",
        graphId: "g1",
        nodeIds: ["N4"],
        role: "primary",
        source: "dispatch_prompt"
      }
    });
    nowMs += 5_000;
    await store.ingestEvent({
      agent: "codex",
      sessionId: "s1",
      eventName: "UserPromptSubmit",
      status: "working",
      bindingHint: {
        workspaceHint: "ws-a",
        graphId: "g1",
        nodeIds: ["N5"],
        role: "primary",
        source: "dispatch_prompt"
      }
    });
    rec = store.readFileSync().sessions[0]!;
    expect(rec.bindings.find((b) => b.nodeId === "N4")).toMatchObject({
      role: "primary",
      state: "completed"
    });
    expect(rec.bindings.find((b) => b.nodeId === "N5")).toMatchObject({
      role: "primary",
      state: "active"
    });

    // 7. Manual unbind sets state: "unbound" (keeps history), manual remove deletes record
    await store.manualBind("s1", {
      action: "unbind",
      workspaceId: "ws-a",
      graphId: "g1",
      nodeId: "N5"
    });
    rec = store.readFileSync().sessions[0]!;
    expect(rec.bindings.find((b) => b.nodeId === "N5")?.state).toBe("unbound");

    await store.manualBind("s1", {
      action: "remove",
      workspaceId: "ws-a",
      graphId: "g1",
      nodeId: "N5"
    });
    rec = store.readFileSync().sessions[0]!;
    expect(rec.bindings.find((b) => b.nodeId === "N5")).toBeUndefined();

    // 8. Batch referenced bindings capped at 10
    nowMs += 5_000;
    await store.ingestEvent({
      agent: "codex",
      sessionId: "s1",
      eventName: "PostToolUse",
      bindingHint: {
        workspaceHint: "ws-a",
        graphId: "g1",
        nodeIds: Array.from({ length: 15 }, (_, i) => `BATCH_${i + 1}`),
        role: "referenced",
        source: "mcp_sniff"
      }
    });
    rec = store.readFileSync().sessions[0]!;
    expect(rec.bindings.filter((b) => b.role === "referenced").length).toBeLessThanOrEqual(10);
  });

  it("folds Antigravity subagent events into parent session without hijacking bindings", async () => {
    const tchainHome = makeTempDir("tchain-home-");
    const store = new RuntimeStore({
      tchainHome,
      resolveWorkspaceId: () => "ws-demo",
      hasGraphInWorkspace: () => true
    });

    await store.ingestEvent({
      agent: "agy",
      sessionId: "agy-parent",
      eventName: "UserPromptSubmit",
      status: "working",
      cwd: "/repo/a",
      title: "主会话任务",
      bindingHint: {
        workspaceHint: "ws-demo",
        graphId: "g1",
        nodeIds: ["Q_PDF_2"],
        role: "primary",
        source: "dispatch_prompt"
      }
    });

    const subRes = await store.ingestEvent({
      agent: "agy",
      sessionId: "agy-sub-1",
      eventName: "PostToolUse",
      status: "working",
      cwd: "/repo/a",
      activity: "read_file: foo.ts",
      isSubagent: true,
      bindingHint: {
        workspaceHint: "ws-demo",
        graphId: "g1",
        nodeIds: ["OTHER_NODE"],
        role: "referenced",
        source: "mcp_sniff"
      }
    });

    expect(subRes.foldedIntoParent).toBe(true);
    const sessions = store.readFileSync().sessions;
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.sessionId).toBe("agy-parent");
    expect(sessions[0]!.subagents).toHaveLength(1);
    expect(sessions[0]!.subagents[0]).toMatchObject({
      id: "agy-sub-1",
      status: "working",
      lastActivity: "read_file: foo.ts"
    });
    expect(sessions[0]!.bindings.find((b) => b.role === "primary")?.nodeId).toBe("Q_PDF_2");

    await store.ingestEvent({
      agent: "agy",
      sessionId: "agy-sub-1",
      eventName: "Stop",
      status: "idle"
    });
    const afterStop = store.readFileSync().sessions;
    expect(afterStop).toHaveLength(1);
    expect(afterStop[0]!.subagents[0]?.status).toBe("done");
  });

  it("reaps stale working/waiting sessions (dead PID > 15m) and idle sessions (> 2h), and archives > 30d ended sessions", async () => {
    const tchainHome = makeTempDir("tchain-home-");
    let nowMs = Date.parse("2026-11-01T10:00:00.000Z");
    const alivePids = new Set<number>([2002]);
    const store = new RuntimeStore({
      tchainHome,
      now: () => new Date(nowMs),
      isPidAlive: (pid) => alivePids.has(pid),
      resolveWorkspaceId: () => "ws-demo"
    });

    await store.ingestEvent({
      agent: "codex",
      sessionId: "dead-working",
      eventName: "PreToolUse",
      status: "working",
      pid: 1001
    });
    await store.ingestEvent({
      agent: "codex",
      sessionId: "alive-waiting",
      eventName: "PermissionRequest",
      status: "waiting_user",
      waitingReason: "Allow bash?",
      pid: 2002
    });
    await store.ingestEvent({
      agent: "agy",
      sessionId: "idle-session",
      eventName: "Stop",
      status: "idle"
    });

    nowMs += 20 * 60 * 1000;
    const sweep1 = await store.sweepStaleAndArchive();
    expect(sweep1.reapedSessionIds).toEqual(["dead-working"]);
    const byId = new Map(store.readFileSync().sessions.map((s) => [s.sessionId, s]));
    expect(byId.get("dead-working")?.status).toBe("ended");
    expect(byId.get("alive-waiting")?.status).toBe("waiting_user");
    expect(byId.get("idle-session")?.status).toBe("idle");

    nowMs += 150 * 60 * 1000;
    const sweep2 = await store.sweepStaleAndArchive();
    expect(sweep2.reapedSessionIds).toEqual(["idle-session"]);

    nowMs += 31 * 24 * 60 * 60 * 1000;
    const sweep3 = await store.sweepStaleAndArchive();
    expect(sweep3.archivedCount).toBe(2);
    expect(store.readFileSync().sessions.map((s) => s.sessionId)).toEqual(["alive-waiting"]);

    const archiveFile = path.join(getArchiveDir(tchainHome), "2026-11.jsonl");
    expect(fs.existsSync(archiveFile)).toBe(true);
    const lines = fs
      .readFileSync(archiveFile, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { sessionId: string });
    expect(lines.map((l) => l.sessionId).sort()).toEqual(["dead-working", "idle-session"]);
  });
});

describe("Agent Session Runtime - Hooks Installer & Silent CLI Fallback", () => {
  it("installs, inspects, and uninstalls hooks idempotently while preserving third-party hooks", async () => {
    const fakeHome = makeTempDir("tchain-fake-home-");
    const tchainHome = path.join(fakeHome, ".tchain");
    const cliPath = "C:\\aProject\\tchain\\packages\\server\\dist\\cli.js";
    const nodePath = "C:\\Program Files\\nodejs\\node.exe";

    fs.mkdirSync(path.join(fakeHome, ".codex"), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, ".codex", "hooks.json"),
      JSON.stringify(
        {
          hooks: {
            SessionStart: [
              {
                hooks: [
                  {
                    type: "command",
                    command: '& "C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\xy\\trace-canvas\\bin\\trace-canvas.mjs" hook --agent codex',
                    timeout: 10
                  }
                ]
              }
            ]
          }
        },
        null,
        2
      )
    );

    fs.mkdirSync(path.join(fakeHome, ".gemini", "config"), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, ".gemini", "config", "hooks.json"),
      JSON.stringify(
        {
          "trace-canvas": {
            SessionStart: [{ type: "command", command: "trace-canvas hook --agent agy", timeout: 10 }]
          }
        },
        null,
        2
      )
    );

    fs.mkdirSync(path.join(fakeHome, ".claude"), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, ".claude", "settings.json"),
      JSON.stringify(
        {
          env: { ANTHROPIC_MODEL: "test-model" },
          permissions: { allow: ["mcp__trace-canvas__trace_log"] },
          hooks: {
            SessionStart: [
              { hooks: [{ type: "command", command: "trace-canvas hook", timeout: 10 }] }
            ]
          }
        },
        null,
        2
      )
    );

    expect(formatHookCommand("codex", { nodePath, cliPath, platform: "win32" })).toBe(
      `& "${nodePath}" "${cliPath}" hook --agent codex`
    );
    expect(formatHookCommand("agy", { nodePath, cliPath, platform: "win32" })).toBe(
      `"${nodePath}" "${cliPath}" hook --agent agy`
    );

    await installHooks({ homeDir: fakeHome, nodePath, cliPath, platform: "win32" });
    await installHooks({ homeDir: fakeHome, nodePath, cliPath, platform: "win32" });

    const status = getHooksStatus({ homeDir: fakeHome, tchainHome });
    expect(status.every((s) => s.installed)).toBe(true);

    const codexJson = JSON.parse(
      fs.readFileSync(path.join(fakeHome, ".codex", "hooks.json"), "utf8")
    );
    expect(codexJson.hooks.SessionStart).toHaveLength(2);

    const agyJson = JSON.parse(
      fs.readFileSync(path.join(fakeHome, ".gemini", "config", "hooks.json"), "utf8")
    );
    expect(agyJson["trace-canvas"]).toBeDefined();
    expect(agyJson.tchain.PreToolUse[0].matcher).toBe("*");

    const claudeJson = JSON.parse(
      fs.readFileSync(path.join(fakeHome, ".claude", "settings.json"), "utf8")
    );
    expect(claudeJson.env.ANTHROPIC_MODEL).toBe("test-model");
    expect(claudeJson.permissions.allow).toEqual(["mcp__trace-canvas__trace_log"]);
    expect(claudeJson.hooks.SessionStart).toHaveLength(2);

    const removed = await uninstallHooks({ homeDir: fakeHome });
    expect(removed.every((r) => r.removedCount > 0)).toBe(true);

    const statusAfter = getHooksStatus({ homeDir: fakeHome, tchainHome });
    expect(statusAfter.every((s) => !s.installed)).toBe(true);

    const codexAfter = JSON.parse(
      fs.readFileSync(path.join(fakeHome, ".codex", "hooks.json"), "utf8")
    );
    expect(codexAfter.hooks.SessionStart).toHaveLength(1);
    expect(codexAfter.hooks.SessionStart[0].hooks[0].command).toContain("trace-canvas");

    const agyAfter = JSON.parse(
      fs.readFileSync(path.join(fakeHome, ".gemini", "config", "hooks.json"), "utf8")
    );
    expect(agyAfter["trace-canvas"]).toBeDefined();
    expect(agyAfter.tchain).toBeUndefined();

    const claudeAfter = JSON.parse(
      fs.readFileSync(path.join(fakeHome, ".claude", "settings.json"), "utf8")
    );
    expect(claudeAfter.env.ANTHROPIC_MODEL).toBe("test-model");
    expect(claudeAfter.hooks.SessionStart).toHaveLength(1);
  });

  it("falls back to direct atomic file write when Hub is offline and silently ignores invalid stdin", async () => {
    const tchainHome = makeTempDir("tchain-home-offline-");

    const bad = await processHookStdin("codex", "{not valid json", { tchainHome });
    expect(bad.deliveredVia).toBe("ignored");

    const ok = await processHookStdin(
      "codex",
      JSON.stringify({
        hook_event_name: "UserPromptSubmit",
        session_id: "offline-s1",
        prompt: "离线降级写入测试"
      }),
      { tchainHome }
    );
    expect(ok.deliveredVia).toBe("file");
    expect(fs.existsSync(getSessionsFilePath(tchainHome))).toBe(true);
    const store = new RuntimeStore({ tchainHome });
    expect(store.readFileSync().sessions[0]?.title).toBe("离线降级写入测试");
  });
});

describe("Agent Session Runtime v0.3 - Hub HTTP API, Patch Auto-Extinguish & Zero Pollution", () => {
  it("handles dispatch_prompt strong binding, manual promote, Patch done auto-extinguish, and preserves .tgraph.json before approval", async () => {
    const tchainHome = makeTempDir("tchain-hub-home-");
    const wsRoot = makeTempDir("tchain-ws-");
    createSampleWorkspace(wsRoot, "demo");
    const reg = await registerWorkspace(wsRoot, { tchainHome, name: "demo-ws" });
    const wsId = reg.entry.id;

    const graphFile = path.join(wsRoot, ".thoughtchain", "graphs", "demo.tgraph.json");
    const graphBefore = fs.readFileSync(graphFile, "utf8");

    const manager = new WorkspaceManager({ mode: "hub", tchainHome, watch: false });
    const events: HubEvent[] = [];
    manager.subscribe((ev) => events.push(ev));

    const app = createWorkbenchApp({
      manager,
      getPort: () => 4377,
      webDistDir: null
    });

    const headers = {
      host: "127.0.0.1:4377",
      "content-type": "application/json"
    };

    // 1. Ingest strong dispatch_prompt bound to N1
    const hookRes = await app.request("http://127.0.0.1:4377/api/runtime/hook", {
      method: "POST",
      headers,
      body: JSON.stringify({
        agent: "codex",
        sessionId: "live-codex-1",
        eventName: "UserPromptSubmit",
        status: "working",
        cwd: wsRoot,
        title: "开发任务 N1",
        activity: "Bash: pnpm test",
        bindingHint: {
          workspaceHint: wsId,
          graphId: "demo",
          nodeIds: ["N1"],
          role: "primary",
          source: "dispatch_prompt"
        }
      })
    });
    expect(hookRes.status).toBe(200);
    expect(
      events.some((e) => e.type === "sessions:updated" && e.payload.sessionId === "live-codex-1")
    ).toBe(true);

    // 2. Verify zero pollution of .tgraph.json from hook events
    expect(fs.readFileSync(graphFile, "utf8")).toBe(graphBefore);

    // 3. Query graph sessions projection -> N1 is primary + active -> summary.working === 1
    const gs1 = (await (
      await app.request(`http://127.0.0.1:4377/api/workspaces/${wsId}/graphs/demo/sessions`, {
        headers: { host: "127.0.0.1:4377" }
      })
    ).json()) as {
      ok: boolean;
      summary: { working: number };
      byNodeId: Record<
        string,
        Array<{ sessionId: string; resumeCommand: string; bindings: Array<{ nodeId: string; role: string; state: string }> }>
      >;
    };
    expect(gs1.summary.working).toBe(1);
    expect(gs1.byNodeId.N1?.[0]?.resumeCommand).toBe("codex resume live-codex-1");
    expect(gs1.byNodeId.N1?.[0]?.bindings[0]).toMatchObject({
      nodeId: "N1",
      role: "primary",
      state: "active"
    });

    // 4. Approve a Patch that marks N1 as "done" -> binding MUST auto-extinguish to state: "completed"!
    const proposed = await proposePatch({
      workspaceRoot: wsRoot,
      graphId: "demo",
      title: "完成 N1",
      rationale: "验证完工自动熄灯",
      ops: [{ op: "update_node", id: "N1", set: { status: "done" } }]
    });

    const applyRes = await app.request(
      `http://127.0.0.1:4377/api/workspaces/${wsId}/graphs/demo/patches/${proposed.patch.id}/apply`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({})
      }
    );
    expect(applyRes.status).toBe(200);

    const gsAfterDone = (await (
      await app.request(`http://127.0.0.1:4377/api/workspaces/${wsId}/graphs/demo/sessions`, {
        headers: { host: "127.0.0.1:4377" }
      })
    ).json()) as typeof gs1;
    expect(gsAfterDone.summary.working).toBe(0);
    expect(
      gsAfterDone.byNodeId.N1?.[0]?.bindings.find((b) => b.nodeId === "N1")
    ).toMatchObject({
      role: "primary",
      state: "completed"
    });

    // 5. Manual promote ("设为正在执行") to N2
    const bindRes = await app.request(
      "http://127.0.0.1:4377/api/runtime/sessions/live-codex-1/bind",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "set_primary",
          workspaceId: wsId,
          graphId: "demo",
          nodeId: "N2"
        })
      }
    );
    expect(bindRes.status).toBe(200);

    const gsAfterPromote = (await (
      await app.request(`http://127.0.0.1:4377/api/workspaces/${wsId}/graphs/demo/sessions`, {
        headers: { host: "127.0.0.1:4377" }
      })
    ).json()) as typeof gs1;
    expect(gsAfterPromote.summary.working).toBe(1);
    expect(
      gsAfterPromote.byNodeId.N2?.[0]?.bindings.find((b) => b.nodeId === "N2")
    ).toMatchObject({
      role: "primary",
      state: "active"
    });

    await manager.close();
  });
});
