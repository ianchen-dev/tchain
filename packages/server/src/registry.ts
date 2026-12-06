import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import lockfile from "proper-lockfile";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";
import { initWorkspace, THOUGHTCHAIN_DIR } from "./workspace.js";

export const WORKSPACE_ID_REGEX = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const WorkspaceEntrySchema = z.object({
  id: z.string().regex(WORKSPACE_ID_REGEX),
  root: z.string().min(1),
  name: z.string().min(1),
  pinned: z.boolean().optional(),
  addedAt: z.string().datetime(),
  lastOpenedAt: z.string().datetime().optional()
});

export type WorkspaceEntry = z.infer<typeof WorkspaceEntrySchema>;

export const WorkspaceRegistrySchema = z.object({
  version: z.literal(1),
  defaultWorkspaceId: z.string().optional(),
  workspaces: z.array(WorkspaceEntrySchema)
});

export type WorkspaceRegistry = z.infer<typeof WorkspaceRegistrySchema>;

export class WorkspaceRegistryError extends Error {
  readonly code: string;
  readonly status: number;
  readonly hint?: string;

  constructor(code: string, message: string, status = 400, hint?: string) {
    super(message);
    this.name = "WorkspaceRegistryError";
    this.code = code;
    this.status = status;
    this.hint = hint;
  }
}

export function getTchainHome(override?: string): string {
  const raw = override ?? process.env.TCHAIN_HOME;
  if (raw && raw.trim().length > 0) {
    return path.resolve(raw.trim());
  }
  return path.join(os.homedir(), ".tchain");
}

export function getRegistryFilePath(tchainHome?: string): string {
  return path.join(getTchainHome(tchainHome), "workspaces.json");
}

export function getRegistryLockPath(tchainHome?: string): string {
  return path.join(getTchainHome(tchainHome), ".workspaces.lock");
}

export function sameWorkspacePath(a: string, b: string): boolean {
  const normA = path.resolve(a);
  const normB = path.resolve(b);
  return process.platform === "win32"
    ? normA.toLowerCase() === normB.toLowerCase()
    : normA === normB;
}

export function normalizeExistingPath(dir: string): string {
  return fs.realpathSync.native(path.resolve(dir));
}

export function normalizePathBestEffort(dir: string): string {
  const resolved = path.resolve(dir);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

export function hasThoughtchainDir(dir: string): boolean {
  try {
    return fs.statSync(path.join(dir, THOUGHTCHAIN_DIR)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Walks upward from `startPath` looking for the nearest directory containing `.thoughtchain/`.
 * Returns the canonical `realpathSync.native` workspace root, or `null` if none found.
 */
export function findThoughtchainWorkspaceRoot(startPath: string): string | null {
  let cur: string;
  try {
    const resolved = path.resolve(startPath);
    const stat = fs.statSync(resolved);
    cur = stat.isDirectory() ? fs.realpathSync.native(resolved) : fs.realpathSync.native(path.dirname(resolved));
  } catch {
    return null;
  }

  while (true) {
    if (hasThoughtchainDir(cur)) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) {
      return null;
    }
    cur = parent;
  }
}

export function generateWorkspaceSlug(canonicalRoot: string, existingIds: Set<string>): string {
  const baseName = path.basename(canonicalRoot);
  const cleaned = baseName
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+/g, "-")
    .replace(/-+$/, "");

  const hashSource = process.platform === "win32" ? canonicalRoot.toLowerCase() : canonicalRoot;
  const fullHash = crypto.createHash("sha256").update(hashSource).digest("hex");

  let base = cleaned.length > 0 ? cleaned.slice(0, 55).replace(/-+$/, "") : `ws-${fullHash.slice(0, 6)}`;
  if (!WORKSPACE_ID_REGEX.test(base)) {
    base = `ws-${fullHash.slice(0, 6)}`;
  }

  if (!existingIds.has(base)) {
    return base;
  }

  for (let i = 2; i <= 99; i++) {
    const candidate = `${base.slice(0, 60)}-${i}`;
    if (!existingIds.has(candidate)) {
      return candidate;
    }
  }

  const hashCandidate = `${base.slice(0, 58)}-${fullHash.slice(0, 4)}`;
  if (!existingIds.has(hashCandidate)) {
    return hashCandidate;
  }
  return `ws-${fullHash.slice(0, 12)}`;
}

export function emptyRegistry(): WorkspaceRegistry {
  return { version: 1, workspaces: [] };
}

export function readRegistry(tchainHome?: string): WorkspaceRegistry {
  const filePath = getRegistryFilePath(tchainHome);
  if (!fs.existsSync(filePath)) {
    return emptyRegistry();
  }
  const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch (err) {
    throw new WorkspaceRegistryError(
      "REGISTRY_CORRUPT",
      `Failed to parse ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
      500
    );
  }
  const validated = WorkspaceRegistrySchema.safeParse(parsedJson);
  if (!validated.success) {
    throw new WorkspaceRegistryError(
      "REGISTRY_CORRUPT",
      `Invalid registry schema in ${filePath}: ${validated.error.issues[0]?.message ?? "unknown"}`,
      500
    );
  }
  return validated.data;
}

async function withRegistryLock<T>(tchainHome: string, fn: () => Promise<T> | T): Promise<T> {
  fs.mkdirSync(tchainHome, { recursive: true });
  const registryFile = getRegistryFilePath(tchainHome);
  // Ensure workspaces.json exists atomically (O_CREAT|O_EXCL) so proper-lockfile
  // tracks a distinct lock target key from tchainHome (used by .hub-start.lock).
  try {
    fs.writeFileSync(registryFile, `${JSON.stringify(emptyRegistry(), null, 2)}\n`, {
      flag: "wx",
      mode: 0o600
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
  }
  const release = await lockfile.lock(registryFile, {
    lockfilePath: getRegistryLockPath(tchainHome),
    realpath: false,
    stale: 10_000,
    retries: { retries: 30, minTimeout: 50, maxTimeout: 200 }
  });
  try {
    return await fn();
  } finally {
    await release();
  }
}

async function writeRegistryUnlocked(tchainHome: string, registry: WorkspaceRegistry): Promise<void> {
  const filePath = getRegistryFilePath(tchainHome);
  await writeFileAtomic(filePath, `${JSON.stringify(registry, null, 2)}\n`, { mode: 0o600 });
}

export function findWorkspaceInRegistry(
  registry: WorkspaceRegistry,
  idOrDir: string
): WorkspaceEntry | undefined {
  const trimmed = idOrDir.trim();
  if (!trimmed) return undefined;

  const byId = registry.workspaces.find((w) => w.id === trimmed);
  if (byId) return byId;

  const normDirect = normalizePathBestEffort(trimmed);
  const byDirectPath = registry.workspaces.find((w) => sameWorkspacePath(w.root, normDirect));
  if (byDirectPath) return byDirectPath;

  const ancestorRoot = findThoughtchainWorkspaceRoot(trimmed);
  if (ancestorRoot) {
    return registry.workspaces.find((w) => sameWorkspacePath(w.root, ancestorRoot));
  }

  return undefined;
}

export interface RegisterWorkspaceOptions {
  name?: string;
  pinned?: boolean;
  setDefault?: boolean;
  initIfMissing?: boolean;
  touchLastOpened?: boolean;
  tchainHome?: string;
}

export interface RegisterWorkspaceResult {
  entry: WorkspaceEntry;
  created: boolean;
  registry: WorkspaceRegistry;
}

export async function registerWorkspace(
  targetDir: string,
  options?: RegisterWorkspaceOptions
): Promise<RegisterWorkspaceResult> {
  const trimmed = targetDir.trim();
  if (!trimmed) {
    throw new WorkspaceRegistryError("INVALID_PATH", "Workspace directory path cannot be empty", 400);
  }

  const resolved = path.resolve(trimmed);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new WorkspaceRegistryError(
      "PATH_NOT_FOUND",
      `Directory does not exist: ${resolved}`,
      400,
      "请确认本地目录路径存在"
    );
  }
  if (!stat.isDirectory()) {
    throw new WorkspaceRegistryError(
      "NOT_A_DIRECTORY",
      `Path is not a directory: ${resolved}`,
      400
    );
  }

  const canonicalRoot = normalizeExistingPath(resolved);
  if (!hasThoughtchainDir(canonicalRoot)) {
    if (options?.initIfMissing) {
      initWorkspace(canonicalRoot);
    } else {
      throw new WorkspaceRegistryError(
        "WORKSPACE_NOT_INITIALIZED",
        `Directory is not initialized as a tchain workspace (.thoughtchain/ missing): ${canonicalRoot}`,
        400,
        "勾选「同时初始化 .thoughtchain/」或先执行 tchain init"
      );
    }
  }

  const home = getTchainHome(options?.tchainHome);
  return await withRegistryLock(home, async () => {
    const registry = readRegistry(home);
    const now = new Date().toISOString();
    const existing = registry.workspaces.find((w) => sameWorkspacePath(w.root, canonicalRoot));

    if (existing) {
      let changed = false;
      if (existing.root !== canonicalRoot) {
        existing.root = canonicalRoot;
        changed = true;
      }
      if (options?.name !== undefined && options.name.trim().length > 0 && existing.name !== options.name.trim()) {
        existing.name = options.name.trim();
        changed = true;
      }
      if (options?.pinned !== undefined && Boolean(existing.pinned) !== options.pinned) {
        existing.pinned = options.pinned ? true : undefined;
        changed = true;
      }
      if (options?.touchLastOpened) {
        existing.lastOpenedAt = now;
        changed = true;
      }
      if (options?.setDefault || !registry.defaultWorkspaceId) {
        if (registry.defaultWorkspaceId !== existing.id) {
          registry.defaultWorkspaceId = existing.id;
          changed = true;
        }
      }
      if (changed) {
        await writeRegistryUnlocked(home, registry);
      }
      return { entry: { ...existing }, created: false, registry };
    }

    const existingIds = new Set(registry.workspaces.map((w) => w.id));
    const id = generateWorkspaceSlug(canonicalRoot, existingIds);
    const name = options?.name?.trim() || path.basename(canonicalRoot) || id;
    const entry: WorkspaceEntry = {
      id,
      root: canonicalRoot,
      name,
      ...(options?.pinned ? { pinned: true } : {}),
      addedAt: now,
      lastOpenedAt: now
    };
    registry.workspaces.push(entry);
    if (!registry.defaultWorkspaceId || options?.setDefault) {
      registry.defaultWorkspaceId = entry.id;
    }
    await writeRegistryUnlocked(home, registry);
    return { entry: { ...entry }, created: true, registry };
  });
}

export interface UpdateWorkspaceOptions {
  name?: string;
  pinned?: boolean;
  setDefault?: boolean;
  lastOpenedAt?: string;
  tchainHome?: string;
}

export async function updateWorkspaceEntry(
  wsId: string,
  patch: UpdateWorkspaceOptions
): Promise<{ entry: WorkspaceEntry; registry: WorkspaceRegistry }> {
  const home = getTchainHome(patch.tchainHome);
  return await withRegistryLock(home, async () => {
    const registry = readRegistry(home);
    const target = registry.workspaces.find((w) => w.id === wsId);
    if (!target) {
      throw new WorkspaceRegistryError(
        "WORKSPACE_NOT_FOUND",
        `Workspace not found: ${wsId}`,
        404
      );
    }

    if (patch.name !== undefined) {
      const trimmed = patch.name.trim();
      if (!trimmed) {
        throw new WorkspaceRegistryError("INVALID_NAME", "Workspace name cannot be empty", 400);
      }
      target.name = trimmed;
    }
    if (patch.pinned !== undefined) {
      target.pinned = patch.pinned ? true : undefined;
    }
    if (patch.lastOpenedAt !== undefined) {
      target.lastOpenedAt = patch.lastOpenedAt;
    }
    if (patch.setDefault) {
      registry.defaultWorkspaceId = target.id;
    }

    await writeRegistryUnlocked(home, registry);
    return { entry: { ...target }, registry };
  });
}

export async function touchWorkspaceLastOpened(
  wsId: string,
  tchainHome?: string
): Promise<void> {
  const home = getTchainHome(tchainHome);
  try {
    await withRegistryLock(home, async () => {
      const registry = readRegistry(home);
      const target = registry.workspaces.find((w) => w.id === wsId);
      if (!target) return;
      target.lastOpenedAt = new Date().toISOString();
      await writeRegistryUnlocked(home, registry);
    });
  } catch {
    // Best-effort timestamp touch should never fail read requests
  }
}

export async function removeWorkspaceEntry(
  idOrDir: string,
  tchainHome?: string
): Promise<{ removed: WorkspaceEntry; registry: WorkspaceRegistry }> {
  const home = getTchainHome(tchainHome);
  return await withRegistryLock(home, async () => {
    const registry = readRegistry(home);
    const match = findWorkspaceInRegistry(registry, idOrDir);
    if (!match) {
      throw new WorkspaceRegistryError(
        "WORKSPACE_NOT_FOUND",
        `Workspace not found in registry: ${idOrDir}`,
        404
      );
    }

    registry.workspaces = registry.workspaces.filter((w) => w.id !== match.id);
    if (registry.defaultWorkspaceId === match.id) {
      registry.defaultWorkspaceId = registry.workspaces[0]?.id;
    }
    await writeRegistryUnlocked(home, registry);
    return { removed: { ...match }, registry };
  });
}
