import fs from "node:fs";
import path from "node:path";
import chokidar, { type FSWatcher } from "chokidar";
import {
  emptyRegistry,
  findThoughtchainWorkspaceRoot,
  generateWorkspaceSlug,
  getRegistryFilePath,
  getTchainHome,
  hasThoughtchainDir,
  normalizeExistingPath,
  normalizePathBestEffort,
  readRegistry,
  registerWorkspace,
  removeWorkspaceEntry,
  sameWorkspacePath,
  touchWorkspaceLastOpened,
  updateWorkspaceEntry,
  WorkspaceRegistryError,
  type RegisterWorkspaceOptions,
  type UpdateWorkspaceOptions,
  type WorkspaceEntry,
  type WorkspaceRegistry
} from "./registry.js";
import { listPendingPatches } from "./storage.js";
import { listWorkspaceGraphs, WorkspaceStore, type ServerEvent } from "./store.js";
import type { SessionStatus } from "./runtime/types.js";

export interface WorkspaceSummaryItem {
  id: string;
  name: string;
  root: string;
  exists: boolean;
  graphCount: number;
  errorGraphCount: number;
  pendingPatchCount: number;
  hasExternalChange: boolean;
  watched: boolean;
  pinned: boolean;
  addedAt: string;
  lastOpenedAt?: string;
}

export type WorkspaceScopedServerEvent = {
  [K in ServerEvent["type"]]: {
    type: K;
    payload: Extract<ServerEvent, { type: K }>["payload"] & { workspaceId: string };
  };
}[ServerEvent["type"]];

export type HubEvent =
  | WorkspaceScopedServerEvent
  | {
      type: "workspaces:updated";
      payload: {
        defaultWorkspaceId: string | null;
        workspaces: WorkspaceSummaryItem[];
        at: string;
      };
    }
  | {
      type: "workspace:summary";
      payload: {
        workspaceId: string;
        summary: WorkspaceSummaryItem;
        at: string;
      };
    }
  | {
      type: "sessions:updated";
      payload: {
        workspaceId: string | null;
        graphIds: string[];
        sessionId: string;
        status: SessionStatus;
        at: string;
      };
    };

export interface WorkspaceManagerOptions {
  mode: "hub" | "isolated";
  /** Required in `isolated` mode. */
  workspaceRoot?: string;
  /** Optional pre-created store in `isolated` mode. */
  isolatedStore?: WorkspaceStore;
  tchainHome?: string;
  watch?: boolean;
  manualSnapshotIdleMs?: number;
  maxWatchedWorkspaces?: number;
}

function parseMaxWatched(override?: number): number {
  if (override !== undefined && Number.isFinite(override) && override >= 1) {
    return Math.floor(override);
  }
  const envVal = process.env.TCHAIN_MAX_WATCHED_WORKSPACES;
  if (envVal) {
    const parsed = Number.parseInt(envVal, 10);
    if (Number.isFinite(parsed) && parsed >= 1) return parsed;
  }
  return 10;
}

function sortWorkspaceSummaries(items: WorkspaceSummaryItem[]): WorkspaceSummaryItem[] {
  return [...items].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const timeA = Date.parse(a.lastOpenedAt ?? a.addedAt) || 0;
    const timeB = Date.parse(b.lastOpenedAt ?? b.addedAt) || 0;
    if (timeA !== timeB) return timeB - timeA;
    return a.name.localeCompare(b.name);
  });
}

interface ManagedStoreRecord {
  store: WorkspaceStore;
  unsubscribe: () => void;
  watched: boolean;
  lastAccessedAt: number;
}

export class WorkspaceManager {
  readonly mode: "hub" | "isolated";
  readonly tchainHome: string | null;
  readonly maxWatchedWorkspaces: number;
  private readonly watchEnabled: boolean;
  private readonly manualSnapshotIdleMs?: number;

  private registry: WorkspaceRegistry;
  private readonly stores = new Map<string, ManagedStoreRecord>();
  private readonly focusedCounts = new Map<string, number>();
  private readonly listeners = new Set<(event: HubEvent) => void>();
  private registryWatcher: FSWatcher | null = null;
  private registryReloadTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: WorkspaceManagerOptions) {
    this.mode = options.mode;
    this.watchEnabled = options.watch !== false;
    this.manualSnapshotIdleMs = options.manualSnapshotIdleMs;
    this.maxWatchedWorkspaces = parseMaxWatched(options.maxWatchedWorkspaces);

    if (options.mode === "isolated") {
      if (!options.workspaceRoot && !options.isolatedStore) {
        throw new Error("Isolated WorkspaceManager requires workspaceRoot or isolatedStore");
      }
      const root = normalizePathBestEffort(
        options.isolatedStore?.workspaceRoot ?? options.workspaceRoot!
      );
      const id = generateWorkspaceSlug(root, new Set());
      const now = new Date().toISOString();
      const entry: WorkspaceEntry = {
        id,
        root,
        name: path.basename(root) || id,
        pinned: true,
        addedAt: now,
        lastOpenedAt: now
      };
      this.tchainHome = null;
      this.registry = {
        version: 1,
        defaultWorkspaceId: id,
        workspaces: [entry]
      };
      const store =
        options.isolatedStore ??
        new WorkspaceStore(root, { manualSnapshotIdleMs: this.manualSnapshotIdleMs });
      this.attachStore(id, store, false);
    } else {
      this.tchainHome = getTchainHome(options.tchainHome);
      try {
        this.registry = readRegistry(this.tchainHome);
      } catch {
        this.registry = emptyRegistry();
      }
    }
  }

  /** Start registry hot-watch and pre-warm top priority workspace watchers. */
  start(): void {
    if (this.mode === "isolated") {
      if (this.watchEnabled) {
        for (const rec of this.stores.values()) {
          if (!rec.watched) {
            rec.store.startWatching();
            rec.watched = true;
          }
        }
      }
      return;
    }

    if (!this.watchEnabled) return;

    this.prewarmWatchers();

    if (!this.registryWatcher && this.tchainHome) {
      fs.mkdirSync(this.tchainHome, { recursive: true });
      const regFile = path.basename(getRegistryFilePath(this.tchainHome)).toLowerCase();
      this.registryWatcher = chokidar.watch(this.tchainHome, {
        ignoreInitial: true,
        depth: 0,
        awaitWriteFinish: {
          stabilityThreshold: 60,
          pollInterval: 20
        }
      });

      const onRegEvent = (changedPath: string) => {
        if (path.basename(changedPath).toLowerCase() !== regFile) return;
        if (this.registryReloadTimer) clearTimeout(this.registryReloadTimer);
        this.registryReloadTimer = setTimeout(() => {
          this.registryReloadTimer = null;
          void this.reloadRegistryFromDisk();
        }, 40);
      };

      this.registryWatcher.on("add", onRegEvent);
      this.registryWatcher.on("change", onRegEvent);
      this.registryWatcher.on("unlink", onRegEvent);
    }
  }

  private prewarmWatchers(): void {
    if (!this.watchEnabled) return;
    const sorted = this.getPriorityOrderedEntries();
    let activeCount = this.countWatchedStores();
    for (const entry of sorted) {
      if (activeCount >= this.maxWatchedWorkspaces) break;
      if (this.stores.get(entry.id)?.watched) continue;
      if (!this.workspaceExistsOnDisk(entry.root)) continue;
      this.ensureStoreMounted(entry, true);
      activeCount = this.countWatchedStores();
    }
  }

  private countWatchedStores(): number {
    let count = 0;
    for (const rec of this.stores.values()) {
      if (rec.watched) count += 1;
    }
    return count;
  }

  private workspaceExistsOnDisk(root: string): boolean {
    try {
      return fs.statSync(root).isDirectory() && hasThoughtchainDir(root);
    } catch {
      return false;
    }
  }

  private attachStore(wsId: string, store: WorkspaceStore, startWatching: boolean): ManagedStoreRecord {
    const unsubscribe = store.subscribe((event: ServerEvent) => {
      const scoped = {
        type: event.type,
        payload: {
          ...event.payload,
          workspaceId: wsId
        }
      } as WorkspaceScopedServerEvent;
      this.emit(scoped);

      if (
        event.type === "graph:updated" ||
        event.type === "graph:error" ||
        event.type === "graph:removed" ||
        event.type === "patches:updated" ||
        event.type === "external:changed" ||
        event.type === "external:resolved"
      ) {
        this.emitWorkspaceSummary(wsId);
      }
    });

    if (startWatching) {
      store.startWatching();
    }

    const rec: ManagedStoreRecord = {
      store,
      unsubscribe,
      watched: startWatching,
      lastAccessedAt: Date.now()
    };
    this.stores.set(wsId, rec);
    return rec;
  }

  private ensureStoreMounted(entry: WorkspaceEntry, wantWatch: boolean): ManagedStoreRecord {
    const existing = this.stores.get(entry.id);
    if (existing) {
      existing.lastAccessedAt = Date.now();
      if (wantWatch && !existing.watched && this.watchEnabled) {
        existing.store.startWatching();
        existing.watched = true;
        void this.evictExcessWatchers(entry.id);
      }
      return existing;
    }

    const store = new WorkspaceStore(entry.root, {
      manualSnapshotIdleMs: this.manualSnapshotIdleMs
    });
    const shouldWatch = wantWatch && this.watchEnabled;
    const rec = this.attachStore(entry.id, store, shouldWatch);
    if (shouldWatch) {
      void this.evictExcessWatchers(entry.id);
    }
    return rec;
  }

  private getPriorityOrderedEntries(): WorkspaceEntry[] {
    return [...this.registry.workspaces].sort((a, b) => {
      const focusA = (this.focusedCounts.get(a.id) ?? 0) > 0 ? 1 : 0;
      const focusB = (this.focusedCounts.get(b.id) ?? 0) > 0 ? 1 : 0;
      if (focusA !== focusB) return focusB - focusA;

      const pinA = a.pinned ? 1 : 0;
      const pinB = b.pinned ? 1 : 0;
      if (pinA !== pinB) return pinB - pinA;

      const accessA = Math.max(
        this.stores.get(a.id)?.lastAccessedAt ?? 0,
        Date.parse(a.lastOpenedAt ?? a.addedAt) || 0
      );
      const accessB = Math.max(
        this.stores.get(b.id)?.lastAccessedAt ?? 0,
        Date.parse(b.lastOpenedAt ?? b.addedAt) || 0
      );
      return accessB - accessA;
    });
  }

  private async evictExcessWatchers(protectedId?: string): Promise<void> {
    if (this.mode === "isolated") return;
    const watchedIds = [...this.stores.entries()]
      .filter(([, rec]) => rec.watched)
      .map(([id]) => id);
    if (watchedIds.length <= this.maxWatchedWorkspaces) return;

    const ordered = this.getPriorityOrderedEntries().map((e) => e.id);
    const priorityRank = new Map(ordered.map((id, idx) => [id, idx]));

    // Evict lowest-priority (highest rank) non-protected watched workspaces
    const candidates = watchedIds
      .filter((id) => id !== protectedId && (this.focusedCounts.get(id) ?? 0) === 0)
      .sort((a, b) => (priorityRank.get(b) ?? 9999) - (priorityRank.get(a) ?? 9999));

    let excess = watchedIds.length - this.maxWatchedWorkspaces;
    for (const id of candidates) {
      if (excess <= 0) break;
      const rec = this.stores.get(id);
      if (!rec) continue;
      this.stores.delete(id);
      rec.unsubscribe();
      await rec.store.close();
      excess -= 1;
    }
  }

  subscribe(listener: (event: HubEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: HubEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber failures
      }
    }
  }

  emitWorkspacesUpdated(): void {
    this.emit({
      type: "workspaces:updated",
      payload: {
        defaultWorkspaceId: this.getDefaultWorkspaceId(),
        workspaces: this.listWorkspaces(),
        at: new Date().toISOString()
      }
    });
  }

  emitWorkspaceSummary(wsId: string): void {
    const entry = this.getEntry(wsId);
    if (!entry) return;
    this.emit({
      type: "workspace:summary",
      payload: {
        workspaceId: wsId,
        summary: this.summarizeEntry(entry),
        at: new Date().toISOString()
      }
    });
  }

  emitSessionsUpdated(payload: {
    workspaceId: string | null;
    graphIds: string[];
    sessionId: string;
    status: SessionStatus;
  }): void {
    this.emit({
      type: "sessions:updated",
      payload: {
        ...payload,
        at: new Date().toISOString()
      }
    });
  }

  /** Called by MCP/HTTP mutation paths to immediately broadcast patch changes. */
  notifyPatchesUpdated(wsId: string, graphId?: string, file?: string): void {
    const rec = this.stores.get(wsId);
    if (rec) {
      rec.store.emit({
        type: "patches:updated",
        payload: {
          ...(graphId ? { graphId } : {}),
          ...(file ? { file } : {}),
          at: new Date().toISOString()
        }
      });
      return;
    }
    this.emit({
      type: "patches:updated",
      payload: {
        workspaceId: wsId,
        ...(graphId ? { graphId } : {}),
        ...(file ? { file } : {}),
        at: new Date().toISOString()
      }
    });
    this.emitWorkspaceSummary(wsId);
  }

  trackFocus(wsId: string): () => void {
    if (!this.getEntry(wsId)) return () => {};
    this.focusedCounts.set(wsId, (this.focusedCounts.get(wsId) ?? 0) + 1);
    const entry = this.getEntry(wsId);
    if (entry && this.watchEnabled && this.workspaceExistsOnDisk(entry.root)) {
      this.ensureStoreMounted(entry, true);
    }
    return () => {
      const next = (this.focusedCounts.get(wsId) ?? 1) - 1;
      if (next <= 0) this.focusedCounts.delete(wsId);
      else this.focusedCounts.set(wsId, next);
    };
  }

  getRegistry(): WorkspaceRegistry {
    return {
      version: 1,
      ...(this.registry.defaultWorkspaceId ? { defaultWorkspaceId: this.registry.defaultWorkspaceId } : {}),
      workspaces: this.registry.workspaces.map((w) => ({ ...w }))
    };
  }

  getDefaultWorkspaceId(): string | null {
    if (
      this.registry.defaultWorkspaceId &&
      this.registry.workspaces.some((w) => w.id === this.registry.defaultWorkspaceId)
    ) {
      return this.registry.defaultWorkspaceId;
    }
    return this.registry.workspaces[0]?.id ?? null;
  }

  getEntry(wsId: string): WorkspaceEntry | undefined {
    return this.registry.workspaces.find((w) => w.id === wsId);
  }

  findEntryByPath(dirPath: string): WorkspaceEntry | undefined {
    const norm = normalizePathBestEffort(dirPath);
    const direct = this.registry.workspaces.find((w) => sameWorkspacePath(w.root, norm));
    if (direct) return direct;
    const ancestor = findThoughtchainWorkspaceRoot(dirPath);
    if (ancestor) {
      return this.registry.workspaces.find((w) => sameWorkspacePath(w.root, ancestor));
    }
    return undefined;
  }

  getStore(wsId: string): WorkspaceStore | null {
    const entry = this.getEntry(wsId);
    if (!entry) return null;
    const existing = this.stores.get(wsId);
    if (existing) {
      existing.lastAccessedAt = Date.now();
      return existing.store;
    }
    if (!this.workspaceExistsOnDisk(entry.root)) {
      return null;
    }
    const rec = this.ensureStoreMounted(entry, this.watchEnabled);
    return rec.store;
  }

  getDefaultStore(): { workspaceId: string; store: WorkspaceStore } | null {
    const defaultId = this.getDefaultWorkspaceId();
    if (!defaultId) return null;
    const store = this.getStore(defaultId);
    if (!store) return null;
    return { workspaceId: defaultId, store };
  }

  summarizeEntry(entry: WorkspaceEntry): WorkspaceSummaryItem {
    const mounted = this.stores.get(entry.id);
    const exists = this.workspaceExistsOnDisk(entry.root);

    if (!exists) {
      return {
        id: entry.id,
        name: entry.name,
        root: entry.root,
        exists: false,
        graphCount: 0,
        errorGraphCount: 0,
        pendingPatchCount: 0,
        hasExternalChange: false,
        watched: false,
        pinned: Boolean(entry.pinned),
        addedAt: entry.addedAt,
        ...(entry.lastOpenedAt ? { lastOpenedAt: entry.lastOpenedAt } : {})
      };
    }

    if (mounted) {
      const summaries = mounted.store.listSummaries();
      const pendingPatchCount = summaries.reduce((sum, g) => sum + (g.pendingPatchCount ?? 0), 0);
      const hasExternalChange = summaries.some((g) => Boolean(g.hasExternalChange));
      const errorGraphCount = summaries.filter((g) => !g.valid).length;
      return {
        id: entry.id,
        name: entry.name,
        root: entry.root,
        exists: true,
        graphCount: summaries.length,
        errorGraphCount,
        pendingPatchCount,
        hasExternalChange,
        watched: mounted.watched,
        pinned: Boolean(entry.pinned),
        addedAt: entry.addedAt,
        ...(entry.lastOpenedAt ? { lastOpenedAt: entry.lastOpenedAt } : {})
      };
    }

    // Cold scan without spinning up chokidar
    const graphs = listWorkspaceGraphs(entry.root);
    const pendingPatches = listPendingPatches(entry.root);
    return {
      id: entry.id,
      name: entry.name,
      root: entry.root,
      exists: true,
      graphCount: graphs.length,
      errorGraphCount: graphs.filter((g) => !g.valid).length,
      pendingPatchCount: pendingPatches.length,
      hasExternalChange: false,
      watched: false,
      pinned: Boolean(entry.pinned),
      addedAt: entry.addedAt,
      ...(entry.lastOpenedAt ? { lastOpenedAt: entry.lastOpenedAt } : {})
    };
  }

  listWorkspaces(): WorkspaceSummaryItem[] {
    return sortWorkspaceSummaries(this.registry.workspaces.map((e) => this.summarizeEntry(e)));
  }

  async reloadRegistryFromDisk(): Promise<void> {
    if (this.mode === "isolated" || !this.tchainHome) return;
    let next: WorkspaceRegistry;
    try {
      next = readRegistry(this.tchainHome);
    } catch {
      return;
    }

    const nextIds = new Set(next.workspaces.map((w) => w.id));
    for (const [id, rec] of [...this.stores.entries()]) {
      const nextEntry = next.workspaces.find((w) => w.id === id);
      if (!nextIds.has(id) || (nextEntry && !sameWorkspacePath(nextEntry.root, rec.store.workspaceRoot))) {
        this.stores.delete(id);
        rec.unsubscribe();
        await rec.store.close();
      }
    }

    this.registry = next;
    this.prewarmWatchers();
    this.emitWorkspacesUpdated();
  }

  async registerWorkspace(
    targetDir: string,
    options?: Omit<RegisterWorkspaceOptions, "tchainHome">
  ): Promise<{ entry: WorkspaceEntry; summary: WorkspaceSummaryItem; created: boolean }> {
    if (this.mode === "isolated") {
      throw new WorkspaceRegistryError(
        "ISOLATED_MODE",
        "Cannot register additional workspaces in --isolated mode",
        403
      );
    }

    const result = await registerWorkspace(targetDir, {
      ...options,
      tchainHome: this.tchainHome!
    });
    this.registry = result.registry;
    if (this.watchEnabled && this.workspaceExistsOnDisk(result.entry.root)) {
      this.ensureStoreMounted(result.entry, true);
    }
    const summary = this.summarizeEntry(result.entry);
    this.emitWorkspacesUpdated();
    return { entry: result.entry, summary, created: result.created };
  }

  /** Used by MCP auto-registration when an explicit valid local path is passed. */
  async ensureRegisteredByPath(dirPath: string): Promise<WorkspaceEntry | null> {
    const foundRoot = findThoughtchainWorkspaceRoot(dirPath);
    if (!foundRoot) return null;

    const existing = this.registry.workspaces.find((w) => sameWorkspacePath(w.root, foundRoot));
    if (existing) {
      if (this.mode === "hub" && this.tchainHome) {
        void touchWorkspaceLastOpened(existing.id, this.tchainHome);
      }
      return existing;
    }

    if (this.mode === "isolated") return null;

    const canonical = normalizeExistingPath(foundRoot);
    const { entry } = await this.registerWorkspace(canonical, { touchLastOpened: true });
    return entry;
  }

  async updateWorkspace(
    wsId: string,
    patch: Omit<UpdateWorkspaceOptions, "tchainHome">
  ): Promise<{ entry: WorkspaceEntry; summary: WorkspaceSummaryItem }> {
    if (this.mode === "isolated") {
      throw new WorkspaceRegistryError(
        "ISOLATED_MODE",
        "Cannot modify workspace registry in --isolated mode",
        403
      );
    }

    const result = await updateWorkspaceEntry(wsId, {
      ...patch,
      tchainHome: this.tchainHome!
    });
    this.registry = result.registry;
    if (patch.pinned && this.watchEnabled && this.workspaceExistsOnDisk(result.entry.root)) {
      this.ensureStoreMounted(result.entry, true);
    }
    const summary = this.summarizeEntry(result.entry);
    this.emitWorkspacesUpdated();
    return { entry: result.entry, summary };
  }

  async removeWorkspace(wsId: string): Promise<{ removed: WorkspaceEntry }> {
    if (this.mode === "isolated") {
      throw new WorkspaceRegistryError(
        "ISOLATED_MODE",
        "Cannot remove workspaces in --isolated mode",
        403
      );
    }

    const result = await removeWorkspaceEntry(wsId, this.tchainHome!);
    this.registry = result.registry;
    const rec = this.stores.get(result.removed.id);
    if (rec) {
      this.stores.delete(result.removed.id);
      rec.unsubscribe();
      await rec.store.close();
    }
    this.emitWorkspacesUpdated();
    return { removed: result.removed };
  }

  async close(): Promise<void> {
    if (this.registryReloadTimer) {
      clearTimeout(this.registryReloadTimer);
      this.registryReloadTimer = null;
    }
    if (this.registryWatcher) {
      await this.registryWatcher.close();
      this.registryWatcher = null;
    }
    for (const rec of this.stores.values()) {
      rec.unsubscribe();
      await rec.store.close();
    }
    this.stores.clear();
    this.focusedCounts.clear();
    this.listeners.clear();
  }
}
