import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import lockfile from "proper-lockfile";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";
import {
  findThoughtchainWorkspaceRoot,
  getTchainHome,
  hasThoughtchainDir,
  normalizeExistingPath,
  registerWorkspace,
  sameWorkspacePath,
  WorkspaceRegistryError
} from "./registry.js";
import { startHubServer, type RunningHubServer } from "./server.js";
import { validateWebDistDir, type WebAssetsInfo } from "./webAssets.js";
import type { WorkspaceSummaryItem } from "./workspaceManager.js";

export const HubInstanceSchema = z.object({
  version: z.literal(1),
  mode: z.literal("hub"),
  pid: z.number().int().positive(),
  instanceId: z.string().uuid(),
  host: z.literal("127.0.0.1"),
  port: z.number().int().min(1).max(65535),
  webAssets: z
    .object({
      directory: z.string().nullable(),
      source: z.enum(["explicit", "bundled"]),
      buildId: z.string().nullable()
    })
    .optional()
});

export type HubInstanceRecord = z.infer<typeof HubInstanceSchema>;

export interface EnsureHubOptions {
  /** Optional project directory to register into the Hub. */
  dir?: string;
  port?: number;
  maxPortAttempts?: number;
  webDistDir?: string;
  watch?: boolean;
  manualSnapshotIdleMs?: number;
  maxWatchedWorkspaces?: number;
  tchainHome?: string;
  initIfMissing?: boolean;
  onShutdownRequested?: () => void;
}

export interface HubService extends HubInstanceRecord {
  url: string;
  hubUrl: string;
  mcpUrl: string;
  reused: boolean;
  workspace?: string;
  workspaceId?: string;
  workspaceUrl?: string;
  workspaceMcpUrl?: string;
  registeredWorkspaces: WorkspaceSummaryItem[];
  webAssets?: WebAssetsInfo;
  /** Only the process that started the Hub listener owns shutdown. */
  server?: RunningHubServer;
}

export interface HubStatusResult {
  tchainHome: string;
  running: boolean;
  healthy: boolean;
  pid: number | null;
  instanceId: string | null;
  port: number | null;
  hubUrl: string | null;
  mcpUrl: string | null;
  webAssets: WebAssetsInfo | null;
  workspaceCount: number;
  defaultWorkspaceId: string | null;
  staleRecord?: boolean;
  error?: string;
}

export interface StopHubResult {
  stopped: boolean;
  pid: number | null;
  port: number | null;
  graceful?: boolean;
  cleanedStale?: boolean;
  message: string;
}

export function getHubRecordPath(tchainHome?: string): string {
  return path.join(getTchainHome(tchainHome), "hub.json");
}

function getHubStartLockPath(tchainHome?: string): string {
  return path.join(getTchainHome(tchainHome), ".hub-start.lock");
}

export function readHubRecord(tchainHome?: string): HubInstanceRecord | undefined {
  const file = getHubRecordPath(tchainHome);
  try {
    const parsed = HubInstanceSchema.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function resolveRegistrationTarget(dir: string, initIfMissing?: boolean): string {
  const resolved = path.resolve(dir);
  if (!fs.existsSync(resolved)) {
    throw new WorkspaceRegistryError(
      "PATH_NOT_FOUND",
      `Directory does not exist: ${resolved}`,
      400
    );
  }
  const canonical = normalizeExistingPath(resolved);
  if (hasThoughtchainDir(canonical)) {
    return canonical;
  }
  const ancestor = findThoughtchainWorkspaceRoot(canonical);
  if (ancestor) {
    return ancestor;
  }
  if (initIfMissing) {
    return canonical;
  }
  throw new WorkspaceRegistryError(
    "WORKSPACE_NOT_INITIALIZED",
    `Directory is not initialized as a tchain workspace (.thoughtchain/ missing): ${canonical}`,
    400,
    "请先在该目录执行 `tchain init`，或传入已初始化的项目路径。"
  );
}

/**
 * Ensures the single global Local Hub (`~/.tchain/hub.json`) is running and healthy.
 * - Reuses an existing healthy Hub (same PID/port) and registers `options.dir` if provided.
 * - Starts a new Hub on `port ?? 4377` if none is running or previous PID died.
 */
export async function ensureHubService(options: EnsureHubOptions = {}): Promise<HubService> {
  const tchainHome = getTchainHome(options.tchainHome);
  fs.mkdirSync(tchainHome, { recursive: true });
  const requestedWebDist =
    options.webDistDir === undefined ? undefined : validateWebDistDir(options.webDistDir);

  const targetRoot = options.dir
    ? resolveRegistrationTarget(options.dir, options.initIfMissing)
    : undefined;

  const recordFile = getHubRecordPath(tchainHome);
  const lockOptions = {
    lockfilePath: getHubStartLockPath(tchainHome),
    realpath: false,
    stale: 10_000,
    retries: { retries: 30, minTimeout: 80, maxTimeout: 200 }
  };

  const release = await lockfile.lock(tchainHome, lockOptions);
  try {
    const previous = readHubRecord(tchainHome);
    if (previous && isPidAlive(previous.pid)) {
      let health: Record<string, unknown>;
      try {
        const res = await fetch(`http://127.0.0.1:${previous.port}/api/health`, {
          signal: AbortSignal.timeout(1500)
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        health = (await res.json()) as Record<string, unknown>;
      } catch {
        throw new Error(
          `Global Hub PID ${previous.pid} is alive on port ${previous.port} but failed health checks; run 'tchain hub stop' before restarting.`
        );
      }

      const expectedMcpUrl = `http://127.0.0.1:${previous.port}/mcp`;
      if (
        health.mode !== "hub" ||
        health.pid !== previous.pid ||
        health.instanceId !== previous.instanceId ||
        health.mcpUrl !== expectedMcpUrl
      ) {
        throw new Error(
          "Global Hub identity mismatch; refusing to reuse or replace an unrelated service."
        );
      }

      const webAssets = health.webAssets as WebAssetsInfo | undefined;
      if (
        requestedWebDist &&
        (!webAssets?.directory || !sameWorkspacePath(webAssets.directory, requestedWebDist))
      ) {
        throw new Error(
          `Global Hub is already running with frontend ${webAssets?.directory ?? "unknown"}; run 'tchain hub stop' before choosing --web-dist ${requestedWebDist}.`
        );
      }

      const hubUrl = `http://127.0.0.1:${previous.port}/`;
      let registeredWorkspace: WorkspaceSummaryItem | undefined;
      let registeredWorkspaces: WorkspaceSummaryItem[] = [];

      if (targetRoot) {
        const regRes = await fetch(`http://127.0.0.1:${previous.port}/api/workspaces`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            path: targetRoot,
            initIfMissing: Boolean(options.initIfMissing)
          }),
          signal: AbortSignal.timeout(3000)
        });
        const regJson = (await regRes.json()) as {
          ok: boolean;
          message?: string;
          workspace?: WorkspaceSummaryItem;
          workspaces?: WorkspaceSummaryItem[];
        };
        if (!regRes.ok || !regJson.ok) {
          throw new Error(regJson.message ?? `Failed to register workspace on Hub (HTTP ${regRes.status})`);
        }
        registeredWorkspace = regJson.workspace;
        registeredWorkspaces = regJson.workspaces ?? [];
      } else {
        const listRes = await fetch(`http://127.0.0.1:${previous.port}/api/workspaces`, {
          signal: AbortSignal.timeout(2000)
        });
        if (listRes.ok) {
          const listJson = (await listRes.json()) as { workspaces?: WorkspaceSummaryItem[] };
          registeredWorkspaces = listJson.workspaces ?? [];
        }
      }

      return {
        ...previous,
        url: hubUrl,
        hubUrl,
        mcpUrl: expectedMcpUrl,
        reused: true,
        ...(registeredWorkspace
          ? {
              workspace: registeredWorkspace.root,
              workspaceId: registeredWorkspace.id,
              workspaceUrl: `${hubUrl}?workspace=${encodeURIComponent(registeredWorkspace.id)}`,
              workspaceMcpUrl: `http://127.0.0.1:${previous.port}/w/${encodeURIComponent(registeredWorkspace.id)}/mcp`
            }
          : {}),
        registeredWorkspaces,
        webAssets
      };
    }

    // No live Hub -> register targetRoot first (if provided), then start Hub
    let registeredEntryId: string | undefined;
    let registeredEntryRoot: string | undefined;
    if (targetRoot) {
      const reg = await registerWorkspace(targetRoot, {
        tchainHome,
        initIfMissing: options.initIfMissing,
        touchLastOpened: true
      });
      registeredEntryId = reg.entry.id;
      registeredEntryRoot = reg.entry.root;
    }

    const instanceId = crypto.randomUUID();
    let ownedServer: RunningHubServer | undefined;
    const server = await startHubServer({
      port: options.port ?? 4377,
      maxPortAttempts: options.maxPortAttempts,
      webDistDir: options.webDistDir,
      watch: options.watch,
      manualSnapshotIdleMs: options.manualSnapshotIdleMs,
      maxWatchedWorkspaces: options.maxWatchedWorkspaces,
      instanceId,
      tchainHome,
      onShutdown: () => {
        if (options.onShutdownRequested) {
          options.onShutdownRequested();
        } else {
          void ownedServer?.close();
        }
      }
    });
    ownedServer = server;

    const record: HubInstanceRecord = {
      version: 1,
      mode: "hub",
      pid: process.pid,
      instanceId,
      host: "127.0.0.1",
      port: server.port,
      webAssets: server.webAssets
    };

    try {
      await writeFileAtomic(recordFile, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    } catch (err) {
      await server.close();
      throw err;
    }

    const closeListener = server.close;
    let closing: Promise<void> | undefined;
    server.close = () =>
      (closing ??= (async () => {
        const unlock = await lockfile.lock(tchainHome, lockOptions);
        try {
          await closeListener();
          if (readHubRecord(tchainHome)?.instanceId === instanceId) {
            fs.rmSync(recordFile, { force: true });
          }
        } finally {
          await unlock();
        }
      })());

    const registeredWorkspaces = server.manager.listWorkspaces();
    const hubUrl = server.url;

    return {
      ...record,
      url: hubUrl,
      hubUrl,
      mcpUrl: server.mcpUrl,
      reused: false,
      ...(registeredEntryId && registeredEntryRoot
        ? {
            workspace: registeredEntryRoot,
            workspaceId: registeredEntryId,
            workspaceUrl: `${hubUrl}?workspace=${encodeURIComponent(registeredEntryId)}`,
            workspaceMcpUrl: `http://127.0.0.1:${server.port}/w/${encodeURIComponent(registeredEntryId)}/mcp`
          }
        : {}),
      registeredWorkspaces,
      webAssets: server.webAssets,
      server
    };
  } finally {
    await release();
  }
}

export async function getHubStatus(tchainHomeOverride?: string): Promise<HubStatusResult> {
  const tchainHome = getTchainHome(tchainHomeOverride);
  const record = readHubRecord(tchainHome);
  if (!record) {
    return {
      tchainHome,
      running: false,
      healthy: false,
      pid: null,
      instanceId: null,
      port: null,
      hubUrl: null,
      mcpUrl: null,
      webAssets: null,
      workspaceCount: 0,
      defaultWorkspaceId: null
    };
  }

  const alive = isPidAlive(record.pid);
  if (!alive) {
    return {
      tchainHome,
      running: false,
      healthy: false,
      pid: record.pid,
      instanceId: record.instanceId,
      port: record.port,
      hubUrl: `http://127.0.0.1:${record.port}/`,
      mcpUrl: `http://127.0.0.1:${record.port}/mcp`,
      webAssets: record.webAssets ?? null,
      workspaceCount: 0,
      defaultWorkspaceId: null,
      staleRecord: true
    };
  }

  try {
    const res = await fetch(`http://127.0.0.1:${record.port}/api/health`, {
      signal: AbortSignal.timeout(1500)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const health = (await res.json()) as {
      mode?: string;
      pid?: number;
      instanceId?: string;
      webAssets?: WebAssetsInfo;
      workspaceCount?: number;
      defaultWorkspaceId?: string | null;
    };
    const identityMatches =
      health.mode === "hub" &&
      health.pid === record.pid &&
      health.instanceId === record.instanceId;

    return {
      tchainHome,
      running: true,
      healthy: identityMatches,
      pid: record.pid,
      instanceId: record.instanceId,
      port: record.port,
      hubUrl: `http://127.0.0.1:${record.port}/`,
      mcpUrl: `http://127.0.0.1:${record.port}/mcp`,
      webAssets: health.webAssets ?? record.webAssets ?? null,
      workspaceCount: health.workspaceCount ?? 0,
      defaultWorkspaceId: health.defaultWorkspaceId ?? null,
      ...(identityMatches ? {} : { error: "Health endpoint identity mismatch" })
    };
  } catch (err) {
    return {
      tchainHome,
      running: true,
      healthy: false,
      pid: record.pid,
      instanceId: record.instanceId,
      port: record.port,
      hubUrl: `http://127.0.0.1:${record.port}/`,
      mcpUrl: `http://127.0.0.1:${record.port}/mcp`,
      webAssets: record.webAssets ?? null,
      workspaceCount: 0,
      defaultWorkspaceId: null,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

async function waitForPidExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return !isPidAlive(pid);
}

export async function stopHubService(tchainHomeOverride?: string): Promise<StopHubResult> {
  const tchainHome = getTchainHome(tchainHomeOverride);
  const recordFile = getHubRecordPath(tchainHome);
  const record = readHubRecord(tchainHome);
  if (!record) {
    return {
      stopped: false,
      pid: null,
      port: null,
      message: "No global Hub instance is currently recorded."
    };
  }

  if (!isPidAlive(record.pid)) {
    fs.rmSync(recordFile, { force: true });
    return {
      stopped: false,
      pid: record.pid,
      port: record.port,
      cleanedStale: true,
      message: `Cleaned up stale hub.json for dead PID ${record.pid}.`
    };
  }

  // 1. Attempt graceful HTTP shutdown first (clean on Windows & Unix)
  let graceful = false;
  try {
    const res = await fetch(`http://127.0.0.1:${record.port}/api/hub/shutdown`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instanceId: record.instanceId }),
      signal: AbortSignal.timeout(2000)
    });
    if (res.ok) {
      graceful = await waitForPidExit(record.pid, 3000);
    }
  } catch {
    // Fall through to signal termination
  }

  // 2. Fall back to process.kill if still alive
  if (!graceful && isPidAlive(record.pid)) {
    try {
      process.kill(record.pid, "SIGTERM");
    } catch {
      // ignore ESRCH
    }
    await waitForPidExit(record.pid, 2000);
  }

  // Ensure hub.json is removed if process exited forcefully
  if (!isPidAlive(record.pid) && readHubRecord(tchainHome)?.instanceId === record.instanceId) {
    fs.rmSync(recordFile, { force: true });
  }

  const stillAlive = isPidAlive(record.pid);
  if (stillAlive) {
    throw new Error(`Failed to stop Global Hub PID ${record.pid}`);
  }

  return {
    stopped: true,
    pid: record.pid,
    port: record.port,
    graceful,
    message: graceful
      ? `Gracefully stopped Global Hub (PID ${record.pid}, port ${record.port}).`
      : `Stopped Global Hub (PID ${record.pid}, port ${record.port}).`
  };
}
