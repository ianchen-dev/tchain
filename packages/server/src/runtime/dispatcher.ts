import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  compileDispatchPrompt,
  deriveGraph,
  isNonTerminalStatus,
  type Graph
} from "@tchain/core";
import type { AgentKind, DispatchMode } from "./types.js";

export const AGENT_CLI_ALLOWLIST: Readonly<
  Record<AgentKind, { bin: string; label: string }>
> = {
  codex: { bin: "codex", label: "Codex CLI" },
  claude: { bin: "claude", label: "Claude Code CLI" },
  agy: { bin: "agy", label: "Antigravity CLI" }
};

export class DispatchError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 422 | 500;
  readonly code: string;
  readonly fallbackPrompt?: string;
  readonly fallbackCommand?: string;

  constructor(
    status: 400 | 403 | 404 | 409 | 422 | 500,
    code: string,
    message: string,
    extra?: { fallbackPrompt?: string; fallbackCommand?: string }
  ) {
    super(message);
    this.name = "DispatchError";
    this.status = status;
    this.code = code;
    this.fallbackPrompt = extra?.fallbackPrompt;
    this.fallbackCommand = extra?.fallbackCommand;
  }
}

export interface DispatchNodeParams {
  workspaceId: string;
  workspaceRoot: string;
  graph: Graph;
  nodeId: string;
  agent: AgentKind;
  mode?: DispatchMode;
  useWorktree?: boolean;
  customNote?: string;
}

export interface DispatchNodeResult {
  ok: true;
  mode: DispatchMode;
  launched: boolean;
  agent: AgentKind;
  workspaceId: string;
  graphId: string;
  nodeId: string;
  targetCwd: string;
  worktreePath?: string;
  worktreeBranch?: string;
  worktreeReused?: boolean;
  prompt: string;
  estimatedTokens: number;
  fallbackCommand: string;
  scriptPath?: string;
}

export interface WindowsTerminalLaunchSpec {
  command: string;
  args: string[];
}

export interface DispatchDependencies {
  platform?: NodeJS.Platform;
  tempDir?: string;
  findExecutable?: (name: string) => string | null;
  runGit?: (args: string[], cwd: string) => { ok: true; stdout: string } | { ok: false; stderr: string };
  spawnDetached?: (command: string, args: string[]) => Promise<void>;
}

const SAFE_IDENTIFIER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/**
 * Sanitizes a raw identifier (workspaceId / nodeId) into a safe single path segment
 * and git branch suffix. Rejects empty or control-character-only inputs.
 */
export function sanitizeWorktreeSegment(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) {
    throw new DispatchError(400, "INVALID_IDENTIFIER", `Invalid identifier for worktree: "${raw}"`);
  }
  let sanitized = trimmed
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "");

  // Git forbids ref segments ending with ".lock"
  while (sanitized.toLowerCase().endsWith(".lock")) {
    sanitized = sanitized.slice(0, -5).replace(/[.-]+$/g, "");
  }

  sanitized = sanitized.slice(0, 64).replace(/[.-]+$/g, "");
  if (!sanitized || !/^[A-Za-z0-9]/.test(sanitized)) {
    throw new DispatchError(
      400,
      "INVALID_IDENTIFIER",
      `Unable to derive safe worktree segment from "${raw}"`
    );
  }
  return sanitized;
}

export function buildWorktreeBranchName(nodeId: string): string {
  return `tchain/${sanitizeWorktreeSegment(nodeId)}`;
}

export function resolveWorktreeLocation(
  workspaceRoot: string,
  workspaceId: string,
  nodeId: string
): { baseDir: string; worktreeDir: string; branchName: string } {
  const absRoot = path.resolve(workspaceRoot);
  const parentDir = path.dirname(absRoot);
  const baseDir = path.resolve(parentDir, ".tchain-worktrees");
  const safeWs = sanitizeWorktreeSegment(workspaceId);
  const safeNode = sanitizeWorktreeSegment(nodeId);
  const worktreeDir = path.resolve(baseDir, safeWs, safeNode);

  const rel = path.relative(baseDir, worktreeDir);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new DispatchError(400, "INVALID_WORKTREE_PATH", "Resolved worktree path escaped base directory");
  }

  return {
    baseDir,
    worktreeDir,
    branchName: buildWorktreeBranchName(nodeId)
  };
}

/**
 * Escapes a string for safe embedding inside a PowerShell single-quoted literal ('...').
 * In PowerShell, single-quoted strings perform ZERO variable/subexpression/backtick expansion;
 * the only special character is the single quote itself (escaped as '').
 */
export function escapePsSingleQuoted(value: string): string {
  if (value.includes("\0")) {
    throw new DispatchError(400, "INVALID_INPUT", "Null bytes are not allowed in launcher arguments");
  }
  return `'${value.replace(/'/g, "''")}'`;
}

export function sanitizeTerminalTabTitle(nodeId: string): string {
  // Strictly strip quotes, semicolons (wt.exe subcommand delimiter), newlines, and control chars
  const safeNode = nodeId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48) || "task";
  return `[tchain] ${safeNode}`;
}

function assertSafeDispatchIdentifier(label: string, value: string): void {
  if (!SAFE_IDENTIFIER_RE.test(value)) {
    throw new DispatchError(
      400,
      "INVALID_IDENTIFIER",
      `Unsafe ${label} identifier for terminal dispatch: "${value}"`
    );
  }
}

export function buildFallbackCommand(agent: AgentKind, targetCwd: string): string {
  const spec = AGENT_CLI_ALLOWLIST[agent];
  if (!spec) {
    throw new DispatchError(400, "UNSUPPORTED_AGENT", `Unsupported agent: ${String(agent)}`);
  }
  const safeCwd = targetCwd.replace(/[\r\n\0]/g, "");
  return `Set-Location -LiteralPath ${escapePsSingleQuoted(safeCwd)}; ${spec.bin}`;
}

export function buildLauncherPs1Script(params: {
  agent: AgentKind;
  workspaceId: string;
  graphId: string;
  nodeId: string;
  targetCwd: string;
  worktreePath?: string;
  prompt: string;
}): string {
  const spec = AGENT_CLI_ALLOWLIST[params.agent];
  if (!spec) {
    throw new DispatchError(400, "UNSUPPORTED_AGENT", `Unsupported agent: ${String(params.agent)}`);
  }
  assertSafeDispatchIdentifier("workspaceId", params.workspaceId);
  assertSafeDispatchIdentifier("graphId", params.graphId);
  assertSafeDispatchIdentifier("nodeId", params.nodeId);

  // Base64-encode the prompt so arbitrary characters (quotes, $(), backticks, newlines,
  // markdown fences, CJK) can NEVER trigger PowerShell parsing or command injection.
  const promptB64 = Buffer.from(params.prompt, "utf8").toString("base64");

  const lines: string[] = [
    "$ErrorActionPreference = 'Continue'",
    "# Self-delete this one-shot launcher script immediately after PowerShell loads it",
    "if ($PSCommandPath -and (Test-Path -LiteralPath $PSCommandPath)) {",
    "  Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue",
    "}",
    "",
    "$agentBin = " + escapePsSingleQuoted(spec.bin),
    "$agentLabel = " + escapePsSingleQuoted(spec.label),
    "$nodeId = " + escapePsSingleQuoted(params.nodeId),
    "$targetCwd = " + escapePsSingleQuoted(params.targetCwd),
    "$dispatchPrompt = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String(" +
      escapePsSingleQuoted(promptB64) +
      "))",
    "",
    "# Strip leaked parent agent / multiplexer session environment variables",
    "Remove-Item Env:CLAUDECODE -ErrorAction SilentlyContinue",
    "Remove-Item Env:CLAUDE_CODE_ENTRYPOINT -ErrorAction SilentlyContinue",
    "Remove-Item Env:TMUX -ErrorAction SilentlyContinue",
    "Remove-Item Env:TMUX_PANE -ErrorAction SilentlyContinue",
    "",
    "try {",
    "  Set-Location -LiteralPath $targetCwd",
    "  $env:TCHAIN_DISPATCH_WORKSPACE = " + escapePsSingleQuoted(params.workspaceId),
    "  $env:TCHAIN_DISPATCH_GRAPH = " + escapePsSingleQuoted(params.graphId),
    "  $env:TCHAIN_DISPATCH_NODE = " + escapePsSingleQuoted(params.nodeId),
    ...(params.worktreePath
      ? ["  $env:TCHAIN_DISPATCH_WORKTREE = " + escapePsSingleQuoted(params.worktreePath)]
      : ["  Remove-Item Env:TCHAIN_DISPATCH_WORKTREE -ErrorAction SilentlyContinue"]),
    "",
    "  Write-Host (\"[tchain] 派发节点 \" + $nodeId + \" -> \" + $agentLabel) -ForegroundColor Cyan",
    ...(params.worktreePath
      ? [
          "  Write-Host (\"[tchain] Worktree 隔离目录: \" + " +
            escapePsSingleQuoted(params.worktreePath) +
            ") -ForegroundColor DarkCyan"
        ]
      : []),
    "",
    "  if (-not (Get-Command $agentBin -ErrorAction SilentlyContinue)) {",
    "    Write-Host (\"[tchain] 未在 PATH 中找到可执行文件 '\" + $agentBin + \"'，请先确认安装或手动粘贴以下开工指令：\") -ForegroundColor Red",
    "    Write-Host ''",
    "    Write-Host $dispatchPrompt",
    "  } else {",
    "    & $agentBin $dispatchPrompt",
    "  }",
    "} finally {",
    "  # Always clean up dispatch env vars so reusing this -NoExit tab never leaks bindings",
    "  Remove-Item Env:TCHAIN_DISPATCH_WORKSPACE -ErrorAction SilentlyContinue",
    "  Remove-Item Env:TCHAIN_DISPATCH_GRAPH -ErrorAction SilentlyContinue",
    "  Remove-Item Env:TCHAIN_DISPATCH_NODE -ErrorAction SilentlyContinue",
    "  Remove-Item Env:TCHAIN_DISPATCH_WORKTREE -ErrorAction SilentlyContinue",
    "}"
  ];

  return `${lines.join("\r\n")}\r\n`;
}

export function buildWindowsTerminalLaunchSpec(params: {
  title: string;
  targetCwd: string;
  shellExe: string;
  scriptPath: string;
}): WindowsTerminalLaunchSpec {
  const allowedShells = new Set(["pwsh.exe", "powershell.exe"]);
  const shellName = path.basename(params.shellExe).toLowerCase();
  if (!allowedShells.has(shellName)) {
    throw new DispatchError(400, "UNSUPPORTED_SHELL", `Unsupported shell executable: ${params.shellExe}`);
  }
  return {
    command: "wt.exe",
    args: [
      "-w",
      "0",
      "new-tab",
      "--title",
      params.title,
      "-d",
      params.targetCwd,
      params.shellExe,
      "-NoLogo",
      "-NoExit",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      params.scriptPath
    ]
  };
}

function defaultFindExecutable(name: string): string | null {
  try {
    const cmd = process.platform === "win32" ? "where.exe" : "which";
    const out = execFileSync(cmd, [name], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true
    });
    const first = out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    return first ?? null;
  } catch {
    return null;
  }
}

function defaultRunGit(
  args: string[],
  cwd: string
): { ok: true; stdout: string } | { ok: false; stderr: string } {
  try {
    const stdout = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    });
    return { ok: true, stdout };
  } catch (err) {
    const e = err as { stderr?: string | Buffer; message?: string };
    const stderr =
      typeof e.stderr === "string"
        ? e.stderr.trim()
        : Buffer.isBuffer(e.stderr)
          ? e.stderr.toString("utf8").trim()
          : (e.message ?? String(err));
    return { ok: false, stderr };
  }
}

function defaultSpawnDetached(command: string, args: string[]): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    try {
      const child = spawn(command, args, {
        detached: true,
        stdio: "ignore",
        shell: false,
        windowsHide: false
      });
      child.once("error", (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      });
      child.once("spawn", () => {
        if (settled) return;
        settled = true;
        child.unref();
        resolve();
      });
    } catch (err) {
      if (!settled) {
        settled = true;
        reject(err);
      }
    }
  });
}

export function prepareGitWorktree(
  workspaceRoot: string,
  workspaceId: string,
  nodeId: string,
  deps?: Pick<DispatchDependencies, "runGit">
): { worktreePath: string; branchName: string; reused: boolean } {
  const runGit = deps?.runGit ?? defaultRunGit;

  const insideCheck = runGit(["rev-parse", "--is-inside-work-tree"], workspaceRoot);
  if (!insideCheck.ok || insideCheck.stdout.trim() !== "true") {
    throw new DispatchError(
      400,
      "NOT_A_GIT_REPO",
      "当前工作区不是有效的 Git 仓库，无法启用 git worktree 隔离"
    );
  }

  const { worktreeDir, branchName } = resolveWorktreeLocation(
    workspaceRoot,
    workspaceId,
    nodeId
  );

  // Reuse existing worktree directory if already created
  if (fs.existsSync(worktreeDir)) {
    const gitMarker = path.join(worktreeDir, ".git");
    if (fs.existsSync(gitMarker)) {
      return { worktreePath: worktreeDir, branchName, reused: true };
    }
    throw new DispatchError(
      409,
      "WORKTREE_PATH_CONFLICT",
      `目标 worktree 路径已存在但不是有效的 Git worktree：${worktreeDir}`
    );
  }

  // Creating a new worktree requires a clean working tree so uncommitted work is not silently omitted
  const statusRes = runGit(["status", "--porcelain"], workspaceRoot);
  if (!statusRes.ok) {
    throw new DispatchError(
      500,
      "GIT_STATUS_FAILED",
      `无法检查 Git 工作区状态：${statusRes.stderr}`
    );
  }
  if (statusRes.stdout.trim().length > 0) {
    throw new DispatchError(
      409,
      "GIT_WORKTREE_DIRTY",
      "当前 Git 工作区存在未提交改动，无法安全创建新 worktree；请先提交/暂存，或关闭 worktree 隔离"
    );
  }

  fs.mkdirSync(path.dirname(worktreeDir), { recursive: true });

  const branchExists = runGit(
    ["show-ref", "--verify", "--quiet", `refs/heads/${branchName}`],
    workspaceRoot
  );

  const addArgs = branchExists.ok
    ? ["worktree", "add", worktreeDir, branchName]
    : ["worktree", "add", "-b", branchName, worktreeDir, "HEAD"];

  const addRes = runGit(addArgs, workspaceRoot);
  if (!addRes.ok) {
    throw new DispatchError(
      409,
      "WORKTREE_CREATE_FAILED",
      `创建 git worktree 失败：${addRes.stderr || "未知 Git 错误"}`
    );
  }

  return { worktreePath: worktreeDir, branchName, reused: false };
}

export async function dispatchNode(
  params: DispatchNodeParams,
  deps: DispatchDependencies = {}
): Promise<DispatchNodeResult> {
  const mode: DispatchMode = params.mode ?? "terminal";
  const useWorktree = Boolean(params.useWorktree);
  const platform = deps.platform ?? process.platform;
  const findExecutable = deps.findExecutable ?? defaultFindExecutable;
  const spawnDetached = deps.spawnDetached ?? defaultSpawnDetached;

  if (!AGENT_CLI_ALLOWLIST[params.agent]) {
    throw new DispatchError(400, "UNSUPPORTED_AGENT", `Unsupported agent: ${String(params.agent)}`);
  }

  const derived = deriveGraph(params.graph);
  const targetNode = derived.nodeMap.get(params.nodeId);
  if (!targetNode) {
    throw new DispatchError(
      404,
      "NODE_NOT_FOUND",
      `Node not found in graph "${params.graph.id}": ${params.nodeId}`
    );
  }
  if (derived.isContainer.has(params.nodeId)) {
    throw new DispatchError(
      400,
      "NODE_IS_CONTAINER",
      `容器节点 ${params.nodeId} 不能直接派发，请拆解或选择具体非终态叶子节点`
    );
  }
  const effectiveStatus = derived.effectiveStatus.get(params.nodeId) ?? "todo";
  if (!isNonTerminalStatus(effectiveStatus)) {
    throw new DispatchError(
      400,
      "NODE_TERMINAL",
      `节点 ${params.nodeId} 当前状态为 ${effectiveStatus}（终态），无需派发`
    );
  }

  if (!fs.existsSync(params.workspaceRoot)) {
    throw new DispatchError(
      404,
      "WORKSPACE_NOT_FOUND",
      `Workspace root does not exist: ${params.workspaceRoot}`
    );
  }

  const compiled = compileDispatchPrompt(params.graph, params.nodeId, {
    workspaceId: params.workspaceId,
    customNote: params.customNote
  });

  if (mode === "copy_only") {
    return {
      ok: true,
      mode: "copy_only",
      launched: false,
      agent: params.agent,
      workspaceId: params.workspaceId,
      graphId: params.graph.id,
      nodeId: params.nodeId,
      targetCwd: params.workspaceRoot,
      prompt: compiled.text,
      estimatedTokens: compiled.estimatedTokens,
      fallbackCommand: buildFallbackCommand(params.agent, params.workspaceRoot)
    };
  }

  // Mode B: Windows Terminal native launch
  const defaultFallbackCmd = buildFallbackCommand(params.agent, params.workspaceRoot);
  if (platform !== "win32") {
    throw new DispatchError(
      422,
      "TERMINAL_UNAVAILABLE",
      "当前一键终端派发仅支持 Windows Terminal (wt.exe)，请改用「复制开工指令」",
      {
        fallbackPrompt: compiled.text,
        fallbackCommand: defaultFallbackCmd
      }
    );
  }

  const wtPath = findExecutable("wt.exe");
  if (!wtPath) {
    throw new DispatchError(
      422,
      "TERMINAL_UNAVAILABLE",
      "未检测到 Windows Terminal (wt.exe)，无法自动打开终端标签页；请安装 Windows Terminal 或使用「复制开工指令」",
      {
        fallbackPrompt: compiled.text,
        fallbackCommand: defaultFallbackCmd
      }
    );
  }

  let targetCwd = params.workspaceRoot;
  let worktreePath: string | undefined;
  let worktreeBranch: string | undefined;
  let worktreeReused: boolean | undefined;

  if (useWorktree) {
    const wtInfo = prepareGitWorktree(
      params.workspaceRoot,
      params.workspaceId,
      params.nodeId,
      { runGit: deps.runGit }
    );
    targetCwd = wtInfo.worktreePath;
    worktreePath = wtInfo.worktreePath;
    worktreeBranch = wtInfo.branchName;
    worktreeReused = wtInfo.reused;
  }

  const fallbackCommand = buildFallbackCommand(params.agent, targetCwd);
  const shellExe = findExecutable("pwsh.exe") ? "pwsh.exe" : "powershell.exe";
  const scriptContent = buildLauncherPs1Script({
    agent: params.agent,
    workspaceId: params.workspaceId,
    graphId: params.graph.id,
    nodeId: params.nodeId,
    targetCwd,
    worktreePath,
    prompt: compiled.text
  });

  const tempDir = deps.tempDir ?? os.tmpdir();
  fs.mkdirSync(tempDir, { recursive: true });
  const scriptPath = path.join(tempDir, `tchain-dispatch-${crypto.randomUUID()}.ps1`);
  // Write with UTF-8 BOM so Windows PowerShell 5.1 always decodes Chinese characters as UTF-8
  fs.writeFileSync(scriptPath, `\uFEFF${scriptContent}`, {
    encoding: "utf8",
    mode: 0o600
  });

  const spec = buildWindowsTerminalLaunchSpec({
    title: sanitizeTerminalTabTitle(params.nodeId),
    targetCwd,
    shellExe,
    scriptPath
  });

  try {
    await spawnDetached(spec.command, spec.args);
  } catch (err) {
    try {
      fs.unlinkSync(scriptPath);
    } catch {
      // ignore cleanup error
    }
    throw new DispatchError(
      500,
      "TERMINAL_LAUNCH_FAILED",
      `启动 Windows Terminal 失败：${err instanceof Error ? err.message : String(err)}`,
      {
        fallbackPrompt: compiled.text,
        fallbackCommand
      }
    );
  }

  return {
    ok: true,
    mode: "terminal",
    launched: true,
    agent: params.agent,
    workspaceId: params.workspaceId,
    graphId: params.graph.id,
    nodeId: params.nodeId,
    targetCwd,
    ...(worktreePath ? { worktreePath } : {}),
    ...(worktreeBranch ? { worktreeBranch } : {}),
    ...(worktreeReused !== undefined ? { worktreeReused } : {}),
    prompt: compiled.text,
    estimatedTokens: compiled.estimatedTokens,
    fallbackCommand,
    scriptPath
  };
}
