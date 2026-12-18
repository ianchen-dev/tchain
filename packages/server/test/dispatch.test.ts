import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compileDispatchPrompt, type Graph } from "@tchain/core";
import { createWorkbenchApp } from "../src/server.js";
import { registerWorkspace } from "../src/registry.js";
import { initWorkspace } from "../src/workspace.js";
import { WorkspaceManager } from "../src/workspaceManager.js";
import { RuntimeStore } from "../src/runtime/store.js";
import {
  normalizeHookPayload,
  parseDispatchPromptAnchor
} from "../src/runtime/hookAdapter.js";
import {
  buildLauncherPs1Script,
  buildWindowsTerminalLaunchSpec,
  buildWorktreeBranchName,
  DispatchError,
  dispatchNode,
  resolveWorktreeLocation,
  sanitizeTerminalTabTitle,
  sanitizeWorktreeSegment
} from "../src/runtime/dispatcher.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeSampleGraph(graphId = "demo"): Graph {
  return {
    schemaVersion: 1,
    id: graphId,
    title: "Demo Graph",
    nodes: [
      { id: "G", type: "goal", title: "Root Goal", status: "active" },
      { id: "N_ACTIVE", type: "task", title: "Active Task", status: "active", parentId: "G" },
      { id: "N_TODO", type: "task", title: "Todo Task", status: "todo", parentId: "G" },
      { id: "N_DONE", type: "task", title: "Done Task", status: "done", parentId: "G" },
      { id: "N_PARKED", type: "option", title: "Parked Option", status: "parked", parentId: "G" }
    ],
    edges: [{ source: "N_ACTIVE", target: "N_TODO", kind: "depends_on" }]
  };
}

function createSampleWorkspace(rootDir: string, graphId = "demo"): Graph {
  initWorkspace(rootDir);
  const graph = makeSampleGraph(graphId);
  fs.writeFileSync(
    path.join(rootDir, ".thoughtchain", "graphs", `${graphId}.tgraph.json`),
    `${JSON.stringify(graph, null, 2)}\n`,
    "utf8"
  );
  return graph;
}

function initGitRepo(rootDir: string): void {
  execFileSync("git", ["init"], { cwd: rootDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "tchain-test"], { cwd: rootDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@tchain.local"], {
    cwd: rootDir,
    stdio: "ignore"
  });
  fs.writeFileSync(path.join(rootDir, "README.md"), "# Test Repo\n", "utf8");
  execFileSync("git", ["add", "."], { cwd: rootDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: rootDir, stdio: "ignore" });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("P2 Node Dispatch - Prompt, Sanitization & Injection Defense", () => {
  it("round-trips compileDispatchPrompt first-line anchor with hookAdapter parseDispatchPromptAnchor", () => {
    const graph = makeSampleGraph("announcement-source-replacement");
    const compiled = compileDispatchPrompt(graph, "N_TODO", {
      workspaceId: "finance-news-flash"
    });
    expect(parseDispatchPromptAnchor(compiled.text)).toEqual({
      workspaceHint: "finance-news-flash",
      graphId: "announcement-source-replacement",
      nodeId: "N_TODO"
    });
  });

  it("sanitizes git worktree segments and branch names safely", () => {
    expect(sanitizeWorktreeSegment("Q_PDF_2")).toBe("Q_PDF_2");
    expect(buildWorktreeBranchName("Q_PDF_2")).toBe("tchain/Q_PDF_2");
    expect(buildWorktreeBranchName("..feat/bad:name*.lock")).toBe("tchain/feat-bad-name");
    expect(sanitizeWorktreeSegment("---my..node.lock---")).toBe("my-node");

    expect(() => sanitizeWorktreeSegment("   ")).toThrow(DispatchError);
    expect(() => sanitizeWorktreeSegment("...///")).toThrow(DispatchError);
    expect(() => sanitizeWorktreeSegment("bad\0id")).toThrow(DispatchError);

    const loc = resolveWorktreeLocation("/tmp/parent/my-repo", "my-ws", "Q_PDF_2");
    expect(loc.branchName).toBe("tchain/Q_PDF_2");
    expect(loc.worktreeDir).toBe(
      path.resolve("/tmp/parent/.tchain-worktrees/my-ws/Q_PDF_2")
    );
  });

  it("prevents PowerShell and Windows Terminal command injection in launcher script and tab title", () => {
    const hostilePrompt =
      "$(calc.exe) `whoami` '; Remove-Item -Recurse -Force C:\\; '\r\n\"quoted\" 中文任务";
    const ps1 = buildLauncherPs1Script({
      agent: "codex",
      workspaceId: "my-ws",
      graphId: "demo",
      nodeId: "N_TODO",
      targetCwd: "C:\\Users\\O'Brien\\repo",
      worktreePath: "C:\\Users\\O'Brien\\.tchain-worktrees\\my-ws\\N_TODO",
      prompt: hostilePrompt
    });

    // Prompt is strictly Base64-encoded inside a single-quoted literal: hostile payload never appears raw
    expect(ps1).not.toContain("$(calc.exe)");
    expect(ps1).not.toContain("Remove-Item -Recurse");
    expect(ps1).toContain("FromBase64String('");
    // Single quote in path is safely doubled for PowerShell single-quoted literal
    expect(ps1).toContain("C:\\Users\\O''Brien\\repo");
    // Self-delete, parent env stripping, dispatch env injection, and finally cleanup
    expect(ps1).toContain("Remove-Item -LiteralPath $PSCommandPath -Force");
    expect(ps1).toContain("Remove-Item Env:CLAUDECODE");
    expect(ps1).toContain("Remove-Item Env:TMUX");
    expect(ps1).toContain("$env:TCHAIN_DISPATCH_WORKSPACE = 'my-ws'");
    expect(ps1).toContain("$env:TCHAIN_DISPATCH_GRAPH = 'demo'");
    expect(ps1).toContain("$env:TCHAIN_DISPATCH_NODE = 'N_TODO'");
    expect(ps1).toContain("$env:TCHAIN_DISPATCH_WORKTREE = ");
    expect(ps1).toContain("} finally {");
    expect(ps1).toContain("Remove-Item Env:TCHAIN_DISPATCH_NODE -ErrorAction SilentlyContinue");

    // Tab title strips wt.exe ';' subcommand delimiter and quotes
    expect(sanitizeTerminalTabTitle("N1; new-tab cmd.exe \"evil\"")).toBe(
      "[tchain] N1new-tabcmdexeevil"
    );

    // Rejects unsafe identifiers and unsupported agents/shells
    expect(() =>
      buildLauncherPs1Script({
        agent: "codex",
        workspaceId: "ws; calc.exe",
        graphId: "demo",
        nodeId: "N_TODO",
        targetCwd: "C:\\repo",
        prompt: "hi"
      })
    ).toThrow(DispatchError);

    expect(() =>
      buildWindowsTerminalLaunchSpec({
        title: "[tchain] N1",
        targetCwd: "C:\\repo",
        shellExe: "cmd.exe",
        scriptPath: "C:\\temp\\run.ps1"
      })
    ).toThrow(DispatchError);
  });

  it("captures TCHAIN_DISPATCH_WORKTREE in SessionStart hook and persists worktreePath", async () => {
    const tchainHome = makeTempDir("tchain-dispatch-home-");
    const wsRoot = makeTempDir("tchain-dispatch-ws-");
    createSampleWorkspace(wsRoot, "demo");
    const reg = await registerWorkspace(wsRoot, { tchainHome });

    const event = normalizeHookPayload(
      "codex",
      {
        hook_event_name: "SessionStart",
        session_id: "codex-wt-1",
        cwd: wsRoot
      },
      {
        env: {
          TCHAIN_DISPATCH_WORKSPACE: reg.entry.id,
          TCHAIN_DISPATCH_GRAPH: "demo",
          TCHAIN_DISPATCH_NODE: "N_TODO",
          TCHAIN_DISPATCH_WORKTREE: "C:\\work\\.tchain-worktrees\\demo\\N_TODO"
        }
      }
    );
    expect(event?.worktreePath).toBe("C:\\work\\.tchain-worktrees\\demo\\N_TODO");

    const store = new RuntimeStore({ tchainHome });
    const ingested = await store.ingestEvent(event!);
    expect(ingested.record?.worktreePath).toBe("C:\\work\\.tchain-worktrees\\demo\\N_TODO");
    expect(ingested.record?.bindings[0]).toMatchObject({
      workspaceId: reg.entry.id,
      graphId: "demo",
      nodeId: "N_TODO",
      role: "primary",
      state: "active",
      source: "dispatch_env"
    });
  });
});

describe("P2 Node Dispatch - Windows Terminal Launch & Git Worktree", () => {
  it("writes UTF-8 BOM launcher script and invokes wt.exe, and gracefully degrades when wt.exe is missing", async () => {
    const wsRoot = makeTempDir("tchain-disp-nowt-");
    const scriptTempDir = makeTempDir("tchain-disp-scripts-");
    const graph = createSampleWorkspace(wsRoot, "demo");

    // 1. Missing wt.exe -> throws TERMINAL_UNAVAILABLE with fallbackPrompt & fallbackCommand
    await expect(
      dispatchNode(
        {
          workspaceId: "demo-ws",
          workspaceRoot: wsRoot,
          graph,
          nodeId: "N_TODO",
          agent: "codex",
          mode: "terminal"
        },
        {
          platform: "win32",
          tempDir: scriptTempDir,
          findExecutable: () => null
        }
      )
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof DispatchError &&
        err.status === 422 &&
        err.code === "TERMINAL_UNAVAILABLE" &&
        Boolean(err.fallbackPrompt?.includes("tchain-dispatch")) &&
        Boolean(err.fallbackCommand?.includes("codex"))
      );
    });

    // 2. Available wt.exe + pwsh.exe -> creates BOM .ps1 and launches wt.exe cleanly
    const spawned: Array<{ command: string; args: string[] }> = [];
    const res = await dispatchNode(
      {
        workspaceId: "demo-ws",
        workspaceRoot: wsRoot,
        graph,
        nodeId: "N_TODO",
        agent: "claude",
        mode: "terminal",
        customNote: "请重点检查边界条件"
      },
      {
        platform: "win32",
        tempDir: scriptTempDir,
        findExecutable: (name) =>
          name === "wt.exe"
            ? "C:\\WindowsApps\\wt.exe"
            : name === "pwsh.exe"
              ? "C:\\Program Files\\PowerShell\\7\\pwsh.exe"
              : null,
        spawnDetached: async (command, args) => {
          spawned.push({ command, args });
        }
      }
    );

    expect(res.launched).toBe(true);
    expect(res.targetCwd).toBe(wsRoot);
    expect(res.scriptPath).toBeTruthy();
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.command).toBe("wt.exe");
    expect(spawned[0]!.args).toEqual([
      "-w",
      "0",
      "new-tab",
      "--title",
      "[tchain] N_TODO",
      "-d",
      wsRoot,
      "pwsh.exe",
      "-NoLogo",
      "-NoExit",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      res.scriptPath!
    ]);

    const rawBytes = fs.readFileSync(res.scriptPath!);
    // UTF-8 BOM: EF BB BF
    expect(rawBytes[0]).toBe(0xef);
    expect(rawBytes[1]).toBe(0xbb);
    expect(rawBytes[2]).toBe(0xbf);
  });

  it("creates, reuses, and guards git worktrees against dirty or non-git workspaces", async () => {
    const parentDir = makeTempDir("tchain-wt-parent-");
    const repoRoot = path.join(parentDir, "repo-a");
    fs.mkdirSync(repoRoot, { recursive: true });
    const graph = createSampleWorkspace(repoRoot, "demo");
    const scriptTempDir = makeTempDir("tchain-wt-scripts-");

    const baseDeps = {
      platform: "win32" as const,
      tempDir: scriptTempDir,
      findExecutable: (name: string) => (name === "wt.exe" ? "wt.exe" : null),
      spawnDetached: async () => {}
    };

    // 1. Not a git repo -> NOT_A_GIT_REPO
    await expect(
      dispatchNode(
        {
          workspaceId: "repo-a",
          workspaceRoot: repoRoot,
          graph,
          nodeId: "N_TODO",
          agent: "codex",
          useWorktree: true
        },
        baseDeps
      )
    ).rejects.toMatchObject({ code: "NOT_A_GIT_REPO", status: 400 });

    // 2. Initialize clean git repo -> creates worktree & branch tchain/N_TODO
    initGitRepo(repoRoot);
    const first = await dispatchNode(
      {
        workspaceId: "repo-a",
        workspaceRoot: repoRoot,
        graph,
        nodeId: "N_TODO",
        agent: "codex",
        useWorktree: true
      },
      baseDeps
    );
    expect(first.worktreeReused).toBe(false);
    expect(first.worktreeBranch).toBe("tchain/N_TODO");
    expect(first.worktreePath).toBe(
      path.resolve(parentDir, ".tchain-worktrees", "repo-a", "N_TODO")
    );
    expect(first.targetCwd).toBe(first.worktreePath);
    expect(fs.existsSync(path.join(first.worktreePath!, ".git"))).toBe(true);

    // 3. Re-dispatching same node reuses existing worktree
    const second = await dispatchNode(
      {
        workspaceId: "repo-a",
        workspaceRoot: repoRoot,
        graph,
        nodeId: "N_TODO",
        agent: "codex",
        useWorktree: true
      },
      baseDeps
    );
    expect(second.worktreeReused).toBe(true);
    expect(second.worktreePath).toBe(first.worktreePath);

    // 4. Dirty main repo refuses creating a brand-new worktree for another node
    fs.writeFileSync(path.join(repoRoot, "uncommitted.txt"), "dirty\n", "utf8");
    await expect(
      dispatchNode(
        {
          workspaceId: "repo-a",
          workspaceRoot: repoRoot,
          graph,
          nodeId: "N_ACTIVE",
          agent: "codex",
          useWorktree: true
        },
        baseDeps
      )
    ).rejects.toMatchObject({ code: "GIT_WORKTREE_DIRTY", status: 409 });
  });
});

describe("P2 Node Dispatch - HTTP API Security & Validation", () => {
  it("enforces loopback-only access, rejects container/terminal nodes, and dispatches valid leaf tasks", async () => {
    const tchainHome = makeTempDir("tchain-disp-api-home-");
    const wsRoot = makeTempDir("tchain-disp-api-ws-");
    const scriptTempDir = makeTempDir("tchain-disp-api-scripts-");
    createSampleWorkspace(wsRoot, "demo");
    const reg = await registerWorkspace(wsRoot, { tchainHome });

    const manager = new WorkspaceManager({ mode: "hub", tchainHome, watch: false });
    const runtimeStore = new RuntimeStore({ tchainHome });
    const spawned: Array<{ command: string; args: string[] }> = [];

    const app = createWorkbenchApp({
      manager,
      runtimeStore,
      getPort: () => 4377,
      webDistDir: null,
      dispatchDeps: {
        platform: "win32",
        tempDir: scriptTempDir,
        findExecutable: (name) => (name === "wt.exe" ? "wt.exe" : null),
        spawnDetached: async (command, args) => {
          spawned.push({ command, args });
        }
      }
    });

    const headers = {
      host: "127.0.0.1:4377",
      "content-type": "application/json"
    };

    // 1. Non-loopback request is rejected with 403 FORBIDDEN
    const remoteRes = await app.request(
      `/api/workspaces/${reg.entry.id}/graphs/demo/nodes/N_TODO/dispatch`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ agent: "codex", mode: "terminal" })
      },
      { incoming: { socket: { remoteAddress: "192.168.1.99" } } } as Record<string, unknown>
    );
    expect(remoteRes.status).toBe(403);
    expect((await remoteRes.json()).code).toBe("FORBIDDEN");

    // 2. Container node (G) is rejected
    const containerRes = await app.request(
      `/api/workspaces/${reg.entry.id}/graphs/demo/nodes/G/dispatch`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ agent: "codex", mode: "terminal" })
      }
    );
    expect(containerRes.status).toBe(400);
    expect((await containerRes.json()).code).toBe("NODE_IS_CONTAINER");

    // 3. Terminal nodes (done / parked) are rejected
    const doneRes = await app.request(
      `/api/workspaces/${reg.entry.id}/graphs/demo/nodes/N_DONE/dispatch`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ agent: "codex", mode: "terminal" })
      }
    );
    expect(doneRes.status).toBe(400);
    expect((await doneRes.json()).code).toBe("NODE_TERMINAL");

    // 4. Unknown agent rejected by Zod schema
    const badAgentRes = await app.request(
      `/api/workspaces/${reg.entry.id}/graphs/demo/nodes/N_TODO/dispatch`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ agent: "bash -c evil", mode: "terminal" })
      }
    );
    expect(badAgentRes.status).toBe(400);
    expect((await badAgentRes.json()).code).toBe("INVALID_REQUEST");

    // 5. copy_only returns compiled prompt without spawning wt.exe
    const copyRes = await app.request(
      `/api/workspaces/${reg.entry.id}/graphs/demo/nodes/N_TODO/dispatch`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ agent: "codex", mode: "copy_only" })
      }
    );
    expect(copyRes.status).toBe(200);
    const copyJson = await copyRes.json();
    expect(copyJson.launched).toBe(false);
    expect(copyJson.prompt).toContain(`> \`tchain-dispatch\`: \`${reg.entry.id}\` / \`demo\` / \`N_TODO\``);
    expect(spawned).toHaveLength(0);

    // 6. terminal mode spawns wt.exe cleanly
    const termRes = await app.request(
      `/api/workspaces/${reg.entry.id}/graphs/demo/nodes/N_TODO/dispatch`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ agent: "agy", mode: "terminal" })
      }
    );
    expect(termRes.status).toBe(200);
    const termJson = await termRes.json();
    expect(termJson.launched).toBe(true);
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.command).toBe("wt.exe");

    manager.close();
  });
});
