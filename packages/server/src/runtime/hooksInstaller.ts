import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import writeFileAtomic from "write-file-atomic";
import { RuntimeStore } from "./store.js";
import type { AgentKind } from "./types.js";

export const ALL_HOOK_AGENTS: AgentKind[] = ["codex", "agy", "claude"];

const CODEX_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "Stop",
  "Interrupt",
  "SubagentStart",
  "SubagentStop",
  "SessionEnd"
] as const;

const CLAUDE_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "Notification",
  "PostToolUse",
  "SubagentStart",
  "SubagentStop",
  "Stop",
  "SessionEnd"
] as const;

const AGY_DIRECT_EVENTS = ["SessionStart", "PreInvocation", "Stop"] as const;
const AGY_MATCHER_EVENTS = ["PreToolUse", "PostToolUse"] as const;

export interface HooksInstallerOptions {
  agents?: AgentKind[];
  homeDir?: string;
  tchainHome?: string;
  nodePath?: string;
  cliPath?: string;
  platform?: NodeJS.Platform;
}

export interface AgentHookInstallResult {
  agent: AgentKind;
  configPath: string;
  installed: boolean;
  command: string;
  events: string[];
  createdFile: boolean;
}

export interface AgentHookUninstallResult {
  agent: AgentKind;
  configPath: string;
  removedCount: number;
  fileExisted: boolean;
}

export interface AgentHookStatusItem {
  agent: AgentKind;
  configPath: string;
  configExists: boolean;
  installed: boolean;
  installedEvents: string[];
  expectedEvents: string[];
  commands: string[];
  lastSeenAt: string | null;
}

export function resolveDefaultCliPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "cli.js"), // bundled dist/cli.js
    path.resolve(here, "../dist/cli.js"), // running from packages/server/src
    path.resolve(here, "../../dist/cli.js") // running from packages/server/src/runtime
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0]!;
}

export function getAgentHookConfigPath(agent: AgentKind, homeDir = os.homedir()): string {
  switch (agent) {
    case "codex":
      return path.join(homeDir, ".codex", "hooks.json");
    case "agy":
      return path.join(homeDir, ".gemini", "config", "hooks.json");
    case "claude":
      return path.join(homeDir, ".claude", "settings.json");
  }
}

export function formatHookCommand(
  agent: AgentKind,
  options: {
    nodePath?: string;
    cliPath?: string;
    platform?: NodeJS.Platform;
  } = {}
): string {
  const nodeBin = options.nodePath ?? process.execPath;
  const cliScript = options.cliPath ?? resolveDefaultCliPath();
  const platform = options.platform ?? process.platform;

  const quotedNode = `"${nodeBin.replace(/"/g, '\\"')}"`;
  const quotedCli = `"${cliScript.replace(/"/g, '\\"')}"`;
  const args = `hook --agent ${agent}`;

  // Codex on Windows executes hook commands via PowerShell, where a quoted
  // executable path requires the `&` call operator.
  if (agent === "codex" && platform === "win32") {
    return `& ${quotedNode} ${quotedCli} ${args}`;
  }

  return `${quotedNode} ${quotedCli} ${args}`;
}

export function isTchainHookCommand(
  command: unknown,
  agent?: AgentKind
): boolean {
  if (typeof command !== "string") return false;
  const trimmed = command.trim();
  if (!trimmed) return false;
  // Must invoke tchain's hook subcommand and NOT another tool like trace-canvas
  const hasTchainMarker = /\btchain\b/i.test(trimmed);
  if (!hasTchainMarker) return false;
  if (agent) {
    return new RegExp(`\\bhook\\s+--agent\\s+${agent}\\b`).test(trimmed);
  }
  return /\bhook\s+--agent\s+(?:codex|agy|claude)\b/.test(trimmed);
}

function readJsonObject(filePath: string): { existed: boolean; obj: Record<string, unknown> } {
  if (!fs.existsSync(filePath)) {
    return { existed: false, obj: {} };
  }
  const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "").trim();
  if (!raw) return { existed: true, obj: {} };
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Expected JSON object in ${filePath}`);
  }
  return { existed: true, obj: parsed as Record<string, unknown> };
}

async function writeJsonObject(filePath: string, obj: Record<string, unknown>): Promise<void> {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  await writeFileAtomic(filePath, `${JSON.stringify(obj, null, 2)}\n`);
}

function stripTchainFromGroupList(
  list: unknown,
  agent: AgentKind
): { kept: unknown[]; removed: number } {
  if (!Array.isArray(list)) return { kept: [], removed: 0 };
  const kept: unknown[] = [];
  let removed = 0;

  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      kept.push(item);
      continue;
    }
    const group = item as Record<string, unknown>;
    if (Array.isArray(group.hooks)) {
      const filteredHooks = group.hooks.filter((h) => {
        if (h && typeof h === "object" && !Array.isArray(h)) {
          const cmd = (h as Record<string, unknown>).command;
          if (isTchainHookCommand(cmd, agent)) {
            removed += 1;
            return false;
          }
        }
        return true;
      });
      if (filteredHooks.length > 0) {
        kept.push({ ...group, hooks: filteredHooks });
      }
      continue;
    }

    if (isTchainHookCommand(group.command, agent)) {
      removed += 1;
      continue;
    }

    kept.push(item);
  }

  return { kept, removed };
}

function collectTchainCommandsFromGroupList(list: unknown, agent: AgentKind): string[] {
  if (!Array.isArray(list)) return [];
  const found: string[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (Array.isArray(rec.hooks)) {
      for (const h of rec.hooks) {
        if (h && typeof h === "object" && !Array.isArray(h)) {
          const cmd = (h as Record<string, unknown>).command;
          if (isTchainHookCommand(cmd, agent)) found.push(String(cmd));
        }
      }
    } else if (isTchainHookCommand(rec.command, agent)) {
      found.push(String(rec.command));
    }
  }
  return found;
}

async function installCodexOrClaude(
  agent: "codex" | "claude",
  options: HooksInstallerOptions
): Promise<AgentHookInstallResult> {
  const configPath = getAgentHookConfigPath(agent, options.homeDir);
  const { existed, obj } = readJsonObject(configPath);
  const command = formatHookCommand(agent, options);
  const events = agent === "codex" ? [...CODEX_EVENTS] : [...CLAUDE_EVENTS];

  const hooksSection: Record<string, unknown> =
    obj.hooks && typeof obj.hooks === "object" && !Array.isArray(obj.hooks)
      ? { ...(obj.hooks as Record<string, unknown>) }
      : {};

  for (const ev of events) {
    const { kept } = stripTchainFromGroupList(hooksSection[ev], agent);
    const timeout = ev === "SessionStart" || ev === "Stop" || ev === "SessionEnd" ? 10 : 5;
    kept.push({
      hooks: [
        {
          type: "command",
          command,
          timeout
        }
      ]
    });
    hooksSection[ev] = kept;
  }

  obj.hooks = hooksSection;
  await writeJsonObject(configPath, obj);

  return {
    agent,
    configPath,
    installed: true,
    command,
    events,
    createdFile: !existed
  };
}

async function installAgy(options: HooksInstallerOptions): Promise<AgentHookInstallResult> {
  const configPath = getAgentHookConfigPath("agy", options.homeDir);
  const { existed, obj } = readJsonObject(configPath);
  const command = formatHookCommand("agy", options);

  const tchainBlock: Record<string, unknown> = {};
  for (const ev of AGY_DIRECT_EVENTS) {
    tchainBlock[ev] = [
      {
        type: "command",
        command,
        timeout: ev === "SessionStart" || ev === "Stop" ? 10 : 5
      }
    ];
  }
  for (const ev of AGY_MATCHER_EVENTS) {
    tchainBlock[ev] = [
      {
        matcher: "*",
        hooks: [
          {
            type: "command",
            command,
            timeout: 5
          }
        ]
      }
    ];
  }

  obj.tchain = tchainBlock;
  await writeJsonObject(configPath, obj);

  return {
    agent: "agy",
    configPath,
    installed: true,
    command,
    events: [...AGY_DIRECT_EVENTS, ...AGY_MATCHER_EVENTS],
    createdFile: !existed
  };
}

export async function installHooks(
  options: HooksInstallerOptions = {}
): Promise<AgentHookInstallResult[]> {
  const agents = options.agents && options.agents.length > 0 ? options.agents : ALL_HOOK_AGENTS;
  const results: AgentHookInstallResult[] = [];
  for (const agent of agents) {
    if (agent === "agy") {
      results.push(await installAgy(options));
    } else {
      results.push(await installCodexOrClaude(agent, options));
    }
  }
  return results;
}

export async function uninstallHooks(
  options: Pick<HooksInstallerOptions, "agents" | "homeDir"> = {}
): Promise<AgentHookUninstallResult[]> {
  const agents = options.agents && options.agents.length > 0 ? options.agents : ALL_HOOK_AGENTS;
  const results: AgentHookUninstallResult[] = [];

  for (const agent of agents) {
    const configPath = getAgentHookConfigPath(agent, options.homeDir);
    if (!fs.existsSync(configPath)) {
      results.push({ agent, configPath, removedCount: 0, fileExisted: false });
      continue;
    }

    const { obj } = readJsonObject(configPath);
    let removedCount = 0;

    if (agent === "agy") {
      if (obj.tchain && typeof obj.tchain === "object" && !Array.isArray(obj.tchain)) {
        removedCount = Object.keys(obj.tchain as Record<string, unknown>).length;
        delete obj.tchain;
        await writeJsonObject(configPath, obj);
      }
    } else if (obj.hooks && typeof obj.hooks === "object" && !Array.isArray(obj.hooks)) {
      const hooksSection = { ...(obj.hooks as Record<string, unknown>) };
      for (const [ev, list] of Object.entries(hooksSection)) {
        const { kept, removed } = stripTchainFromGroupList(list, agent);
        if (removed > 0) {
          removedCount += removed;
          if (kept.length > 0) {
            hooksSection[ev] = kept;
          } else {
            delete hooksSection[ev];
          }
        }
      }
      if (removedCount > 0) {
        obj.hooks = hooksSection;
        await writeJsonObject(configPath, obj);
      }
    }

    results.push({ agent, configPath, removedCount, fileExisted: true });
  }

  return results;
}

export function getHooksStatus(
  options: Pick<HooksInstallerOptions, "agents" | "homeDir" | "tchainHome"> = {}
): AgentHookStatusItem[] {
  const agents = options.agents && options.agents.length > 0 ? options.agents : ALL_HOOK_AGENTS;
  const store = new RuntimeStore({ tchainHome: options.tchainHome });
  const lastSeenByAgent = store.getLastSeenByAgent();

  return agents.map((agent) => {
    const configPath = getAgentHookConfigPath(agent, options.homeDir);
    const expectedEvents =
      agent === "codex"
        ? [...CODEX_EVENTS]
        : agent === "agy"
          ? [...AGY_DIRECT_EVENTS, ...AGY_MATCHER_EVENTS]
          : [...CLAUDE_EVENTS];

    if (!fs.existsSync(configPath)) {
      return {
        agent,
        configPath,
        configExists: false,
        installed: false,
        installedEvents: [],
        expectedEvents,
        commands: [],
        lastSeenAt: lastSeenByAgent[agent] ?? null
      };
    }

    try {
      const { obj } = readJsonObject(configPath);
      const installedEvents: string[] = [];
      const commands = new Set<string>();

      if (agent === "agy") {
        const block = obj.tchain;
        if (block && typeof block === "object" && !Array.isArray(block)) {
          for (const [ev, list] of Object.entries(block as Record<string, unknown>)) {
            const cmds = collectTchainCommandsFromGroupList(list, "agy");
            if (cmds.length > 0) {
              installedEvents.push(ev);
              for (const c of cmds) commands.add(c);
            }
          }
        }
      } else if (obj.hooks && typeof obj.hooks === "object" && !Array.isArray(obj.hooks)) {
        for (const [ev, list] of Object.entries(obj.hooks as Record<string, unknown>)) {
          const cmds = collectTchainCommandsFromGroupList(list, agent);
          if (cmds.length > 0) {
            installedEvents.push(ev);
            for (const c of cmds) commands.add(c);
          }
        }
      }

      return {
        agent,
        configPath,
        configExists: true,
        installed: expectedEvents.every((ev) => installedEvents.includes(ev)),
        installedEvents,
        expectedEvents,
        commands: [...commands],
        lastSeenAt: lastSeenByAgent[agent] ?? null
      };
    } catch {
      return {
        agent,
        configPath,
        configExists: true,
        installed: false,
        installedEvents: [],
        expectedEvents,
        commands: [],
        lastSeenAt: lastSeenByAgent[agent] ?? null
      };
    }
  });
}
