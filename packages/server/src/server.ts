import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import {
  decisionContextOptions,
  decisionHistoryOptions,
  workspaceDecisionHistoryOptions
} from "./decisionContext.js";
import { z } from "zod";
import {
  ActivityTimeRangeError,
  ApplyError,
  compileActivity,
  compileContext,
  compileDecouplingBrief,
  compilePlanningBrief,
  compileWorkspaceActivity,
  compileWorkspaceDecouplingBrief,
  computeFocus,
  DecouplingBriefError,
  diffGraphs,
  findPlanAttachmentNodeIds,
  HistorySourceSchema,
  OpSchema,
  RecordPlanSchema,
  RestoreSnapshotSchema,
  PlanningBriefError,
  summarizeOps
} from "@tchain/core";
import {
  resolveSafeWorkspaceFile,
  resolveSafeWorkspaceRevealTarget,
  revealInFileManager,
  type SafeRevealOk
} from "./files.js";
import { handleHubMcpHttpRequest } from "./mcp.js";
import { WorkspaceRegistryError } from "./registry.js";
import { inspectPlanDoc, resolveGraphFiles } from "./workspace.js";
import {
  applyPatchById,
  createManualCheckpoint,
  listPendingPatches,
  mutateGraph,
  NotFoundError,
  PendingPatchOverlapError,
  proposePatch,
  readHistoryIndex,
  readHistorySnapshot,
  rejectPatchById,
  rejectPatchesBatch,
  rollbackGraph,
  StaleBaseError
} from "./storage.js";
import { WorkspaceStore } from "./store.js";
import { describeWebAssets, validateWebDistDir, type WebAssetsInfo } from "./webAssets.js";
import { WorkspaceManager, type HubEvent } from "./workspaceManager.js";
import { RuntimeStore } from "./runtime/store.js";
import {
  DispatchError,
  dispatchNode,
  type DispatchDependencies
} from "./runtime/dispatcher.js";
import {
  DispatchNodeBodySchema,
  ManualBindBodySchema,
  NormalizedHookEventSchema
} from "./runtime/types.js";

export interface StartServerOptions {
  workspaceRoot: string;
  port?: number;
  maxPortAttempts?: number;
  webDistDir?: string;
  watch?: boolean;
  manualSnapshotIdleMs?: number;
  instanceId?: string;
  revealFile?: (target: SafeRevealOk) => Promise<void>;
  runtimeStore?: RuntimeStore;
}

export interface RunningServer {
  host: "127.0.0.1";
  port: number;
  url: string;
  workspaceRoot: string;
  store: WorkspaceStore;
  manager: WorkspaceManager;
  runtimeStore: RuntimeStore;
  webAssets: WebAssetsInfo;
  close: () => Promise<void>;
}

export interface StartHubServerOptions {
  port?: number;
  maxPortAttempts?: number;
  webDistDir?: string;
  watch?: boolean;
  manualSnapshotIdleMs?: number;
  maxWatchedWorkspaces?: number;
  instanceId?: string;
  tchainHome?: string;
  onShutdown?: () => void;
  revealFile?: (target: SafeRevealOk) => Promise<void>;
  runtimeStore?: RuntimeStore;
}

export interface RunningHubServer {
  host: "127.0.0.1";
  port: number;
  url: string;
  mcpUrl: string;
  manager: WorkspaceManager;
  runtimeStore: RuntimeStore;
  webAssets: WebAssetsInfo;
  close: () => Promise<void>;
}

const STATIC_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".map": "application/json; charset=utf-8"
};

const PostOpsBodySchema = z.object({
  baseHash: z.string().min(1),
  ops: z.array(z.union([OpSchema, RestoreSnapshotSchema])).min(1),
  source: HistorySourceSchema.optional(),
  title: z.string().optional(),
  snapshotBefore: z.boolean().optional(),
  preserveTimestamps: z.boolean().optional()
});

const ProposePatchBodySchema = z.object({
  graphId: z.string().optional(),
  title: z.string().min(1),
  rationale: z.string().default(""),
  author: z.string().optional(),
  ops: z.array(OpSchema),
  recordPlan: RecordPlanSchema.optional(),
  supersedes: z.array(z.string().min(1)).optional(),
  allowOverlap: z.boolean().optional()
}).strict();

const ApplyPatchBodySchema = z.object({
  only: z.array(z.number().int().nonnegative()).optional()
}).strict();

const RollbackBodySchema = z.object({
  rev: z.number().int().positive()
});

const CheckpointBodySchema = z.object({
  title: z.string().optional()
});

const RegisterWorkspaceBodySchema = z.object({
  path: z.string().min(1),
  name: z.string().min(1).optional(),
  pinned: z.boolean().optional(),
  setDefault: z.boolean().optional(),
  initIfMissing: z.boolean().optional()
});

const UpdateWorkspaceBodySchema = z.object({
  name: z.string().min(1).optional(),
  pinned: z.boolean().optional(),
  setDefault: z.boolean().optional()
});

const RevealFileBodySchema = z.object({
  path: z.string().min(1)
});

export function resolveDefaultWebDistDir(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "web"), // bundled dist/web next to dist/cli.js
    path.resolve(here, "../dist/web") // source-module execution in this package
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "index.html"))) {
      return dir;
    }
  }
  return null;
}

function isAllowedHostHeader(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return false;
  const lower = hostHeader.trim().toLowerCase();
  return lower === `127.0.0.1:${port}` || lower === `localhost:${port}`;
}

function isAllowedOriginHeader(originHeader: string | undefined, port: number): boolean {
  if (!originHeader) return true;
  const lower = originHeader.trim().toLowerCase();
  return lower === `http://127.0.0.1:${port}` || lower === `http://localhost:${port}`;
}

function isProtectedApiOrMcpPath(pathname: string): boolean {
  return (
    pathname.startsWith("/api/") ||
    pathname === "/mcp" ||
    /^\/w\/[^/]+\/mcp$/.test(pathname)
  );
}

function isLoopbackRequest(c: Context): boolean {
  const incoming = (c.env as { incoming?: http.IncomingMessage } | undefined)?.incoming;
  const addr = incoming?.socket?.remoteAddress;
  if (!addr) return true; // Synthetic / in-process Hono app.request() calls
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

function createWorkspaceResolverForManager(
  manager: WorkspaceManager
): (hintOrPath: string) => string | null {
  return (hintOrPath: string) => {
    const trimmed = hintOrPath.trim();
    if (!trimmed) return null;
    const byId = manager.getEntry(trimmed);
    if (byId) return byId.id;
    const byPath = manager.findEntryByPath(trimmed);
    return byPath?.id ?? null;
  };
}

function createDefaultRuntimeStore(manager: WorkspaceManager): RuntimeStore {
  const tchainHome =
    manager.mode === "hub" && manager.tchainHome
      ? manager.tchainHome
      : path.join(os.tmpdir(), `tchain-isolated-runtime-${process.pid}`);
  return new RuntimeStore({
    tchainHome,
    resolveWorkspaceId: createWorkspaceResolverForManager(manager),
    hasGraphInWorkspace: (wsId, graphId) => {
      const entry = manager.getEntry(wsId);
      if (!entry) return false;
      return resolveGraphFiles(entry.root, graphId).length > 0;
    }
  });
}

function findNewlyDoneNodeIds(
  beforeGraph: { nodes: Array<{ id: string; status?: string }> } | null | undefined,
  afterGraph: { nodes: Array<{ id: string; status?: string }> }
): string[] {
  const prevStatusById = new Map<string, string | undefined>();
  if (beforeGraph) {
    for (const n of beforeGraph.nodes) {
      prevStatusById.set(n.id, n.status);
    }
  }
  const doneIds: string[] = [];
  for (const n of afterGraph.nodes) {
    if (n.status === "done" && prevStatusById.get(n.id) !== "done") {
      doneIds.push(n.id);
    }
  }
  return doneIds;
}

type ResolvedStoreResult =
  | { ok: true; workspaceId: string; store: WorkspaceStore }
  | { ok: false; response: Response };

function parseActivityQuery(c: Context) {
  const sinceRaw = c.req.query("since");
  const untilRaw = c.req.query("until");
  const formatRaw = c.req.query("format");
  if (formatRaw !== undefined && formatRaw !== "md" && formatRaw !== "json") {
    return {
      ok: false as const,
      code: "INVALID_REQUEST",
      message: `Invalid format parameter: ${formatRaw}`
    };
  }
  const format: "md" | "json" = formatRaw === "json" ? "json" : "md";

  const maxTokensRaw = c.req.query("maxTokens");
  let maxTokens: number | undefined;
  if (maxTokensRaw !== undefined && maxTokensRaw.trim() !== "") {
    const parsed = Number.parseInt(maxTokensRaw, 10);
    if (!Number.isFinite(parsed) || parsed <= 0 || String(parsed) !== maxTokensRaw.trim()) {
      return {
        ok: false as const,
        code: "INVALID_REQUEST",
        message: `Invalid maxTokens parameter: ${maxTokensRaw}`
      };
    }
    maxTokens = parsed;
  }

  const includeNextRaw = c.req.query("includeNext");
  let includeNext = true;
  if (includeNextRaw !== undefined && includeNextRaw !== "") {
    if (includeNextRaw === "false") includeNext = false;
    else if (includeNextRaw === "true") includeNext = true;
    else {
      return {
        ok: false as const,
        code: "INVALID_REQUEST",
        message: `Invalid includeNext parameter: ${includeNextRaw}`
      };
    }
  }

  const audienceRaw = c.req.query("audience");
  if (audienceRaw !== undefined && audienceRaw !== "" && audienceRaw !== "leader" && audienceRaw !== "agent") {
    return {
      ok: false as const,
      code: "INVALID_REQUEST",
      message: `Invalid audience parameter: ${audienceRaw}`
    };
  }
  const audience: "leader" | "agent" | undefined =
    audienceRaw === "agent" ? "agent" : audienceRaw === "leader" ? "leader" : undefined;

  return {
    ok: true as const,
    options: {
      ...(sinceRaw !== undefined && sinceRaw.trim() !== "" ? { since: sinceRaw } : {}),
      ...(untilRaw !== undefined && untilRaw.trim() !== "" ? { until: untilRaw } : {}),
      format,
      maxTokens,
      includeNext,
      ...(audience ? { audience } : {})
    }
  };
}

function parseDecouplingQuery(c: Context) {
  const formatRaw = c.req.query("format");
  if (formatRaw !== undefined && formatRaw !== "md" && formatRaw !== "json") {
    return {
      ok: false as const,
      code: "INVALID_REQUEST",
      message: `Invalid format parameter: ${formatRaw}`
    };
  }
  const format: "md" | "json" = formatRaw === "json" ? "json" : "md";

  const maxTokensRaw = c.req.query("maxTokens");
  let maxTokens: number | undefined;
  if (maxTokensRaw !== undefined && maxTokensRaw.trim() !== "") {
    const parsed = Number.parseInt(maxTokensRaw, 10);
    if (!Number.isFinite(parsed) || parsed <= 0 || String(parsed) !== maxTokensRaw.trim()) {
      return {
        ok: false as const,
        code: "INVALID_REQUEST",
        message: `Invalid maxTokens parameter: ${maxTokensRaw}`
      };
    }
    maxTokens = parsed;
  }

  const topEdgesRaw = c.req.query("topEdges");
  let topEdges: number | undefined;
  if (topEdgesRaw !== undefined && topEdgesRaw.trim() !== "") {
    const parsed = Number.parseInt(topEdgesRaw, 10);
    if (
      !Number.isFinite(parsed) ||
      parsed < 1 ||
      parsed > 30 ||
      String(parsed) !== topEdgesRaw.trim()
    ) {
      return {
        ok: false as const,
        code: "INVALID_REQUEST",
        message: `Invalid topEdges parameter: ${topEdgesRaw}`
      };
    }
    topEdges = parsed;
  }

  const includeGuideRaw = c.req.query("includeGuide");
  let includeGuide = true;
  if (includeGuideRaw !== undefined && includeGuideRaw !== "") {
    if (includeGuideRaw === "false") includeGuide = false;
    else if (includeGuideRaw === "true") includeGuide = true;
    else {
      return {
        ok: false as const,
        code: "INVALID_REQUEST",
        message: `Invalid includeGuide parameter: ${includeGuideRaw}`
      };
    }
  }

  const nodeIdRaw = c.req.query("nodeId") ?? c.req.query("node");
  const scopeNodeId = nodeIdRaw && nodeIdRaw.trim() !== "" ? nodeIdRaw.trim() : undefined;

  return {
    ok: true as const,
    options: {
      format,
      maxTokens,
      topEdges,
      includeGuide,
      scopeNodeId
    }
  };
}

/**
 * Reusable single-workspace Hono sub-router mounted at both
 * `/api/workspaces/:wsId/*` (canonical) and `/api/*` (legacy compatibility).
 */
export function createWorkspaceRoutes(
  resolveStore: (c: Context) => ResolvedStoreResult,
  options?: {
    revealFile?: (target: SafeRevealOk) => Promise<void>;
    runtimeStore?: RuntimeStore;
    dispatchDeps?: DispatchDependencies;
    onSessionsUpdated?: (payload: {
      workspaceId: string | null;
      graphIds: string[];
      sessionId: string;
      status: "working" | "waiting_user" | "idle" | "ended";
    }) => void;
  }
): Hono {
  const routes = new Hono();

  routes.get("/graphs", (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store, workspaceId } = resolved;
    return c.json({
      ok: true,
      workspaceId,
      workspaceRoot: store.workspaceRoot,
      graphs: store.listSummaries()
    });
  });

  routes.get("/graphs/:id", (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store, workspaceId } = resolved;

    const graphId = c.req.param("id");
    const entry = store.getEntry(graphId);
    if (!entry) {
      return c.json(
        {
          ok: false,
          code: "GRAPH_NOT_FOUND",
          message: `Graph not found: ${graphId}`
        },
        404
      );
    }

    const planDocMeta = inspectPlanDoc(store.workspaceRoot, entry.id);
    const attachedNodeIds = entry.lastValidGraph
      ? findPlanAttachmentNodeIds(entry.lastValidGraph)
      : [];

    return c.json({
      ok: entry.lastValidGraph !== null,
      workspaceId,
      graphId: entry.id,
      file: entry.relFile,
      workspaceRoot: store.workspaceRoot,
      graph: entry.lastValidGraph,
      hash: entry.lastValidHash,
      warnings: entry.lastValidWarnings,
      lastError: entry.lastError,
      pendingExternalChange: store.getPendingExternalChange(entry.id),
      planDoc: {
        ...planDocMeta,
        attachedNodeIds
      }
    });
  });

  routes.get("/graphs/:id/context", (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store, workspaceId } = resolved;

    const graphId = c.req.param("id");
    const entry = store.getEntry(graphId);
    if (!entry || !entry.lastValidGraph) {
      return c.json(
        { ok: false, code: "GRAPH_NOT_FOUND", message: `Graph not available: ${graphId}` },
        404
      );
    }

    const graph = entry.lastValidGraph;
    let nodeId = c.req.query("node");
    if (!nodeId) {
      const focus = computeFocus(graph);
      nodeId = focus.activeIds[0] ?? focus.nextIds[0] ?? graph.nodes[0]?.id;
    }
    if (!nodeId) {
      return c.json({ ok: false, code: "NO_NODE", message: "Graph has no nodes" }, 400);
    }

    const format = c.req.query("format") === "json" ? "json" : "md";
    const maxTokensRaw = c.req.query("maxTokens");
    const maxTokens = maxTokensRaw ? Number.parseInt(maxTokensRaw, 10) : undefined;

    try {
      const expandDecisions = c.req.query("expandDecisions") === "1";
      const includeDecisionHistory =
        c.req.query("includeDecisionHistory") === "1" || expandDecisions;
      const historyOpts = includeDecisionHistory
        ? decisionHistoryOptions(store.workspaceRoot, graph)
        : {};
      const result = compileContext(graph, nodeId, {
        ...decisionContextOptions(store.workspaceRoot, graph.id),
        ...historyOpts,
        recordId: c.req.query("recordId"),
        expandDecisions,
        includeDecisionHistory,
        collapseRemoteEvidence: c.req.query("collapseRemoteEvidence") === "1",
        format,
        workspaceId,
        maxTokens: maxTokens && Number.isFinite(maxTokens) && maxTokens > 0 ? maxTokens : undefined
      });
      return c.json({ ok: true, ...result });
    } catch (err) {
      return c.json(
        {
          ok: false,
          code: "CONTEXT_ERROR",
          message: err instanceof Error ? err.message : String(err)
        },
        400
      );
    }
  });

  routes.get("/activity", (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store } = resolved;

    const parsedQuery = parseActivityQuery(c);
    if (!parsedQuery.ok) {
      return c.json(
        { ok: false, code: parsedQuery.code, message: parsedQuery.message },
        400
      );
    }

    try {
      const { graphs, skipped } = store.listValidGraphs();
      const result = compileWorkspaceActivity(graphs, {
        ...parsedQuery.options,
        ...workspaceDecisionHistoryOptions(store.workspaceRoot, graphs),
        skippedGraphs: skipped
      });
      return c.json({ ok: true, ...result });
    } catch (err) {
      if (err instanceof ActivityTimeRangeError) {
        return c.json(
          { ok: false, code: err.code, message: err.message, hint: err.hint },
          400
        );
      }
      return c.json(
        {
          ok: false,
          code: "ACTIVITY_ERROR",
          message: err instanceof Error ? err.message : String(err)
        },
        400
      );
    }
  });

  routes.get("/graphs/:id/activity", (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store } = resolved;

    const graphId = c.req.param("id");
    const entry = store.getEntry(graphId);
    if (!entry || !entry.lastValidGraph) {
      return c.json(
        { ok: false, code: "GRAPH_NOT_FOUND", message: `Graph not available: ${graphId}` },
        404
      );
    }

    const parsedQuery = parseActivityQuery(c);
    if (!parsedQuery.ok) {
      return c.json(
        { ok: false, code: parsedQuery.code, message: parsedQuery.message },
        400
      );
    }

    try {
      const result = compileActivity(entry.lastValidGraph, {
        ...parsedQuery.options,
        ...decisionHistoryOptions(store.workspaceRoot, entry.lastValidGraph)
      });
      return c.json({ ok: true, ...result });
    } catch (err) {
      if (err instanceof ActivityTimeRangeError) {
        return c.json(
          { ok: false, code: err.code, message: err.message, hint: err.hint },
          400
        );
      }
      return c.json(
        {
          ok: false,
          code: "ACTIVITY_ERROR",
          message: err instanceof Error ? err.message : String(err)
        },
        400
      );
    }
  });

  routes.get("/graphs/:id/plan-brief", (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store } = resolved;

    const graphId = c.req.param("id");
    const entry = store.getEntry(graphId);
    if (!entry || !entry.lastValidGraph) {
      return c.json(
        { ok: false, code: "GRAPH_NOT_FOUND", message: `Graph not available: ${graphId}` },
        404
      );
    }

    const formatRaw = c.req.query("format");
    if (formatRaw !== undefined && formatRaw !== "md" && formatRaw !== "json") {
      return c.json(
        { ok: false, code: "INVALID_REQUEST", message: `Invalid format parameter: ${formatRaw}` },
        400
      );
    }
    const format: "md" | "json" = formatRaw === "json" ? "json" : "md";

    const maxTokensRaw = c.req.query("maxTokens");
    let maxTokens: number | undefined;
    if (maxTokensRaw !== undefined && maxTokensRaw.trim() !== "") {
      const parsed = Number.parseInt(maxTokensRaw, 10);
      if (!Number.isFinite(parsed) || parsed <= 0 || String(parsed) !== maxTokensRaw.trim()) {
        return c.json(
          {
            ok: false,
            code: "INVALID_REQUEST",
            message: `Invalid maxTokens parameter: ${maxTokensRaw}`
          },
          400
        );
      }
      maxTokens = parsed;
    }

    const includeGuideRaw = c.req.query("includeGuide");
    let includeGuide = true;
    if (includeGuideRaw !== undefined && includeGuideRaw !== "") {
      if (includeGuideRaw === "false") includeGuide = false;
      else if (includeGuideRaw === "true") includeGuide = true;
      else {
        return c.json(
          {
            ok: false,
            code: "INVALID_REQUEST",
            message: `Invalid includeGuide parameter: ${includeGuideRaw}`
          },
          400
        );
      }
    }

    const nodeIdRaw = c.req.query("nodeId") ?? c.req.query("node");
    const scopeNodeId = nodeIdRaw && nodeIdRaw.trim() !== "" ? nodeIdRaw.trim() : undefined;

    try {
      const planDocMeta = inspectPlanDoc(store.workspaceRoot, entry.lastValidGraph.id);
      const result = compilePlanningBrief(entry.lastValidGraph, {
        scopeNodeId,
        format,
        maxTokens,
        includeGuide,
        planDoc: planDocMeta
      });
      return c.json({
        ok: true,
        ...result,
        planDoc: {
          ...planDocMeta,
          attachedNodeIds: findPlanAttachmentNodeIds(entry.lastValidGraph)
        }
      });
    } catch (err) {
      if (err instanceof PlanningBriefError) {
        return c.json(
          { ok: false, code: err.code, message: err.message, hint: err.hint },
          400
        );
      }
      return c.json(
        {
          ok: false,
          code: "PLAN_BRIEF_ERROR",
          message: err instanceof Error ? err.message : String(err)
        },
        400
      );
    }
  });

  routes.get("/decoupling-brief", (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store } = resolved;

    const parsedQuery = parseDecouplingQuery(c);
    if (!parsedQuery.ok) {
      return c.json(
        { ok: false, code: parsedQuery.code, message: parsedQuery.message },
        400
      );
    }

    try {
      const { graphs, skipped } = store.listValidGraphs();
      const pendingPatches = listPendingPatches(store.workspaceRoot);
      const pendingPatchCounts: Record<string, number> = {};
      for (const rec of pendingPatches) {
        pendingPatchCounts[rec.patch.graphId] =
          (pendingPatchCounts[rec.patch.graphId] ?? 0) + 1;
      }
      const result = compileWorkspaceDecouplingBrief(graphs, {
        format: parsedQuery.options.format,
        maxTokens: parsedQuery.options.maxTokens,
        includeGuide: parsedQuery.options.includeGuide,
        pendingPatchCounts,
        skippedGraphs: skipped
      });
      return c.json({ ok: true, ...result });
    } catch (err) {
      return c.json(
        {
          ok: false,
          code: "DECOUPLING_BRIEF_ERROR",
          message: err instanceof Error ? err.message : String(err)
        },
        400
      );
    }
  });

  routes.get("/graphs/:id/decoupling-brief", (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store } = resolved;

    const graphId = c.req.param("id");
    const entry = store.getEntry(graphId);
    if (!entry || !entry.lastValidGraph) {
      return c.json(
        { ok: false, code: "GRAPH_NOT_FOUND", message: `Graph not available: ${graphId}` },
        404
      );
    }

    const parsedQuery = parseDecouplingQuery(c);
    if (!parsedQuery.ok) {
      return c.json(
        { ok: false, code: parsedQuery.code, message: parsedQuery.message },
        400
      );
    }

    try {
      const planDocMeta = inspectPlanDoc(store.workspaceRoot, entry.lastValidGraph.id);
      const result = compileDecouplingBrief(entry.lastValidGraph, {
        scopeNodeId: parsedQuery.options.scopeNodeId,
        format: parsedQuery.options.format,
        maxTokens: parsedQuery.options.maxTokens,
        topEdges: parsedQuery.options.topEdges,
        includeGuide: parsedQuery.options.includeGuide,
        planDoc: planDocMeta
      });
      return c.json({ ok: true, ...result });
    } catch (err) {
      if (err instanceof DecouplingBriefError) {
        return c.json(
          { ok: false, code: err.code, message: err.message, hint: err.hint },
          400
        );
      }
      return c.json(
        {
          ok: false,
          code: "DECOUPLING_BRIEF_ERROR",
          message: err instanceof Error ? err.message : String(err)
        },
        400
      );
    }
  });

  // Unified Write Pipeline API (PRD §7.1 / §8.4)
  routes.post("/graphs/:id/ops", async (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store } = resolved;

    const graphId = c.req.param("id");
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, code: "INVALID_JSON", message: "Invalid JSON body" }, 400);
    }

    const parsed = PostOpsBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          code: "INVALID_REQUEST",
          message: "Invalid ops request payload",
          diagnostics: parsed.error.issues.map((iss) => ({
            level: "error",
            path: iss.path.join(".") || "$",
            code: "SCHEMA_ERROR",
            message: iss.message
          }))
        },
        400
      );
    }

    try {
      const result = await mutateGraph({
        workspaceRoot: store.workspaceRoot,
        graphId,
        baseHash: parsed.data.baseHash,
        ops: parsed.data.ops,
        source: parsed.data.source ?? "manual",
        title: parsed.data.title,
        snapshotBefore: parsed.data.snapshotBefore,
        preserveTimestamps: parsed.data.preserveTimestamps,
        onBeforeWriteHash: (nextHash) => store.registerOwnWriteHash(graphId, nextHash)
      });

      store.applyCommittedGraph(graphId, result.graph, result.hash, result.warnings);

      const newlyDoneOps = findNewlyDoneNodeIds(result.previousGraph, result.graph);
      if (newlyDoneOps.length > 0 && options?.runtimeStore) {
        const completed = await options.runtimeStore.completePrimaryBindingsForNodes(
          resolved.workspaceId,
          graphId,
          newlyDoneOps
        );
        for (const rec of completed.updatedSessions) {
          options.onSessionsUpdated?.({
            workspaceId: rec.workspaceId,
            graphIds: [graphId],
            sessionId: rec.sessionId,
            status: rec.status
          });
        }
      }

      if ((parsed.data.source ?? "manual") === "manual" && !result.savedRev) {
        store.recordManualEdit(graphId, result.previousGraph, result.graph, parsed.data.ops.filter(op => op.op !== "restore_snapshot"));
      }

      return c.json({
        ok: true,
        graphId,
        graph: result.graph,
        hash: result.hash,
        inverse: result.inverse,
        warnings: result.warnings,
        savedRev: result.savedRev
      });
    } catch (err) {
      if (err instanceof StaleBaseError) {
        return c.json(
          {
            ok: false,
            code: "STALE_BASE",
            message: err.message,
            expectedBaseHash: err.expectedBaseHash,
            currentHash: err.currentHash
          },
          409
        );
      }
      if (err instanceof NotFoundError) {
        return c.json({ ok: false, code: "GRAPH_NOT_FOUND", message: err.message }, 404);
      }
      if (err instanceof ApplyError) {
        return c.json(
          {
            ok: false,
            code: "VALIDATION_ERROR",
            message: err.message,
            diagnostics: err.diagnostics
          },
          400
        );
      }
      return c.json(
        {
          ok: false,
          code: "MUTATION_ERROR",
          message: err instanceof Error ? err.message : String(err)
        },
        500
      );
    }
  });

  // Patch Review API
  routes.get("/graphs/:id/patches", (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store } = resolved;

    const graphId = c.req.param("id");
    const patches = listPendingPatches(store.workspaceRoot, graphId).map((rec) => ({
      patch: rec.patch,
      file: rec.relFile,
      touched: rec.touched,
      overlap: rec.overlap,
      evaluation: rec.evaluation ?? null
    }));
    return c.json({
      ok: true,
      graphId,
      count: patches.length,
      patches
    });
  });

  routes.post("/graphs/:id/patches", async (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store } = resolved;

    const graphId = c.req.param("id");
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, code: "INVALID_JSON", message: "Invalid JSON body" }, 400);
    }

    const parsed = ProposePatchBodySchema.safeParse(rawBody);
    if (parsed.success && parsed.data.graphId && parsed.data.graphId !== graphId)
      return c.json({ ok: false, code: "GRAPH_MISMATCH" }, 400);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          code: "INVALID_REQUEST",
          message: "Invalid patch proposal payload",
          diagnostics: parsed.error.issues.map((iss) => ({
            level: "error",
            path: iss.path.join(".") || "$",
            code: "SCHEMA_ERROR",
            message: iss.path.includes("recordPlan") || iss.code === "unrecognized_keys" ? "非法字段或记录格式" : iss.message
          }))
        },
        400
      );
    }

    try {
      const result = await proposePatch({
        workspaceRoot: store.workspaceRoot,
        graphId,
        title: parsed.data.title,
        rationale: parsed.data.rationale,
        author: parsed.data.author,
        supersedes: parsed.data.supersedes,
        allowOverlap: parsed.data.allowOverlap,
        recordPlan: parsed.data.recordPlan,
        ops: parsed.data.ops
      });
      if (!result.deduplicated) store.emit({
        type: "patches:updated",
        payload: { graphId, file: path.basename(result.filePath), at: new Date().toISOString() }
      });
      return c.json({
        ok: true,
        patch: result.patch,
        file: result.relFile,
        ...(result.deduplicated ? { deduplicated: true } : {}),
        summary: result.summary,
        supersededPatchIds: result.supersededPatchIds,
        pendingCount: result.pendingCount
      });
    } catch (err) {
      if (err instanceof PendingPatchOverlapError) {
        return c.json(
          {
            ok: false,
            code: err.code,
            message: err.message,
            overlaps: err.overlaps,
            hint: err.hint
          },
          409
        );
      }
      if (err instanceof NotFoundError) {
        return c.json({ ok: false, code: "GRAPH_NOT_FOUND", message: err.message }, 404);
      }
      if (err instanceof ApplyError) {
        return c.json(
          {
            ok: false,
            code: err.diagnostics.some((d) => d.code === "INVALID_SUPERSEDES")
              ? "INVALID_SUPERSEDES"
              : "VALIDATION_ERROR",
            message: err.message,
            diagnostics: err.diagnostics
          },
          400
        );
      }
      return c.json(
        { ok: false, code: "PROPOSE_ERROR", message: err instanceof Error ? err.message : String(err) },
        500
      );
    }
  });

  routes.post("/graphs/:id/patches/reject-batch", async (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store } = resolved;

    const graphId = c.req.param("id");
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ ok: false, code: "INVALID_JSON", message: "Invalid JSON body" }, 400);
    }
    const parsed = z.object({ patchIds: z.array(z.string().min(1)).min(1) }).safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { ok: false, code: "INVALID_REQUEST", message: "patchIds 必须为非空字符串数组" },
        400
      );
    }
    const result = await rejectPatchesBatch(store.workspaceRoot, graphId, parsed.data.patchIds);
    store.emit({ type: "patches:updated", payload: { graphId, at: new Date().toISOString() } });
    return c.json({ ok: true, graphId, ...result });
  });

  routes.post("/graphs/:id/patches/:patchId/apply", async (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store } = resolved;

    const graphId = c.req.param("id");
    const patchId = c.req.param("patchId");
    let rawBody: unknown = {};
    try {
      const text = await c.req.text();
      if (text.trim().length > 0) rawBody = JSON.parse(text);
    } catch {
      return c.json({ ok: false, code: "INVALID_JSON", message: "Invalid JSON body" }, 400);
    }

    const parsed = ApplyPatchBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ ok: false, code: "INVALID_REQUEST", message: "Invalid apply options" }, 400);
    }

    try {
      const beforeGraph = store.getEntry(graphId)?.lastValidGraph;
      const result = await applyPatchById({
        workspaceRoot: store.workspaceRoot,
        patchId,
        graphId,
        only: parsed.data.only,
        onBeforeWriteHash: (nextHash) => store.registerOwnWriteHash(graphId, nextHash)
      });

      store.applyCommittedGraph(
        result.patch.graphId,
        result.graph,
        result.hash,
        result.warnings
      );
      store.emit({
        type: "patches:updated",
        payload: { graphId: result.patch.graphId, at: new Date().toISOString() }
      });

      const newlyDonePatch = findNewlyDoneNodeIds(beforeGraph, result.graph);
      if (newlyDonePatch.length > 0 && options?.runtimeStore) {
        const completed = await options.runtimeStore.completePrimaryBindingsForNodes(
          resolved.workspaceId,
          result.patch.graphId,
          newlyDonePatch
        );
        for (const rec of completed.updatedSessions) {
          options.onSessionsUpdated?.({
            workspaceId: rec.workspaceId,
            graphIds: [result.patch.graphId],
            sessionId: rec.sessionId,
            status: rec.status
          });
        }
      }

      return c.json({
        ok: true,
        graph: result.graph,
        hash: result.hash,
        inverse: result.inverse,
        warnings: result.warnings,
        patch: result.patch,
        appliedIndices: result.appliedIndices,
        skippedIndices: result.skippedIndices,
        savedRev: result.savedRev,
        newlyUnlockedNodes: result.newlyUnlockedNodes
      });
    } catch (err) {
      if (err instanceof NotFoundError) {
        return c.json({ ok: false, code: "PATCH_NOT_FOUND", message: err.message }, 404);
      }
      if (err instanceof ApplyError) {
        return c.json(
          {
            ok: false,
            code: "VALIDATION_ERROR",
            message: err.message,
            diagnostics: err.diagnostics
          },
          400
        );
      }
      return c.json(
        { ok: false, code: "APPLY_ERROR", message: err instanceof Error ? err.message : String(err) },
        500
      );
    }
  });

  routes.post("/graphs/:id/patches/:patchId/reject", async (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store } = resolved;

    const graphId = c.req.param("id");
    const patchId = c.req.param("patchId");
    try {
      const patch = await rejectPatchById(store.workspaceRoot, patchId, graphId);
      store.emit({
        type: "patches:updated",
        payload: { graphId, at: new Date().toISOString() }
      });
      return c.json({ ok: true, patch });
    } catch (err) {
      if (err instanceof NotFoundError) {
        return c.json({ ok: false, code: "PATCH_NOT_FOUND", message: err.message }, 404);
      }
      if (err instanceof ApplyError) {
        return c.json(
          { ok: false, code: "PATCH_ERROR", message: err.message, diagnostics: err.diagnostics },
          400
        );
      }
      return c.json(
        { ok: false, code: "REJECT_ERROR", message: err instanceof Error ? err.message : String(err) },
        500
      );
    }
  });

  // External Direct Edit Review API
  routes.get("/graphs/:id/external", (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store } = resolved;

    const graphId = c.req.param("id");
    return c.json({
      ok: true,
      graphId,
      pendingExternalChange: store.getPendingExternalChange(graphId)
    });
  });

  routes.post("/graphs/:id/external/accept", async (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store } = resolved;

    const graphId = c.req.param("id");
    try {
      const res = await store.acceptExternalChange(graphId);
      return c.json({ ok: true, graphId, ...res });
    } catch (err) {
      if (err instanceof NotFoundError) {
        return c.json({ ok: false, code: "NO_EXTERNAL_CHANGE", message: err.message }, 404);
      }
      return c.json(
        { ok: false, code: "EXTERNAL_ACCEPT_ERROR", message: err instanceof Error ? err.message : String(err) },
        500
      );
    }
  });

  routes.post("/graphs/:id/external/revert", async (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store } = resolved;

    const graphId = c.req.param("id");
    try {
      const res = await store.revertExternalChange(graphId);
      return c.json({ ok: true, graphId, ...res });
    } catch (err) {
      if (err instanceof NotFoundError) {
        return c.json({ ok: false, code: "NO_BASELINE", message: err.message }, 404);
      }
      return c.json(
        { ok: false, code: "EXTERNAL_REVERT_ERROR", message: err instanceof Error ? err.message : String(err) },
        500
      );
    }
  });

  // Version History & Reversible Rollback API
  routes.get("/graphs/:id/history", (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store } = resolved;

    const graphId = c.req.param("id");
    const entries = readHistoryIndex(store.workspaceRoot, graphId);
    return c.json({
      ok: true,
      graphId,
      count: entries.length,
      entries
    });
  });

  routes.get("/graphs/:id/history/:rev/diff", (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store } = resolved;

    const graphId = c.req.param("id");
    const rev = Number.parseInt(c.req.param("rev"), 10);
    if (!Number.isInteger(rev) || rev <= 0) {
      return c.json({ ok: false, code: "INVALID_REV", message: "Invalid revision number" }, 400);
    }

    const entry = store.getEntry(graphId);
    if (!entry || !entry.lastValidGraph) {
      return c.json({ ok: false, code: "GRAPH_NOT_FOUND", message: `Graph not found: ${graphId}` }, 404);
    }

    const snapshot = readHistorySnapshot(store.workspaceRoot, graphId, rev);
    if (!snapshot) {
      return c.json({ ok: false, code: "REV_NOT_FOUND", message: `Revision ${rev} not found` }, 404);
    }

    const rollbackOps = diffGraphs(entry.lastValidGraph, snapshot);
    const forwardOps = diffGraphs(snapshot, entry.lastValidGraph);

    return c.json({
      ok: true,
      graphId,
      rev,
      rollbackOps,
      forwardOps,
      rollbackSummary: summarizeOps(rollbackOps),
      forwardSummary: summarizeOps(forwardOps),
      snapshotNodeCount: snapshot.nodes.length,
      currentNodeCount: entry.lastValidGraph.nodes.length
    });
  });

  routes.post("/graphs/:id/history/checkpoint", async (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store } = resolved;

    const graphId = c.req.param("id");
    let rawBody: unknown = {};
    try {
      const text = await c.req.text();
      if (text.trim().length > 0) rawBody = JSON.parse(text);
    } catch {
      return c.json({ ok: false, code: "INVALID_JSON", message: "Invalid JSON body" }, 400);
    }

    const parsed = CheckpointBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ ok: false, code: "INVALID_REQUEST", message: "Invalid checkpoint body" }, 400);
    }

    try {
      const entry = await createManualCheckpoint(store.workspaceRoot, graphId, parsed.data.title);
      return c.json({ ok: true, graphId, entry });
    } catch (err) {
      if (err instanceof NotFoundError) {
        return c.json({ ok: false, code: "GRAPH_NOT_FOUND", message: err.message }, 404);
      }
      return c.json(
        { ok: false, code: "CHECKPOINT_ERROR", message: err instanceof Error ? err.message : String(err) },
        500
      );
    }
  });

  routes.post("/graphs/:id/rollback", async (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store } = resolved;

    const graphId = c.req.param("id");
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, code: "INVALID_JSON", message: "Invalid JSON body" }, 400);
    }

    const parsed = RollbackBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ ok: false, code: "INVALID_REQUEST", message: "Missing positive integer rev" }, 400);
    }

    try {
      const result = await rollbackGraph({
        workspaceRoot: store.workspaceRoot,
        graphId,
        rev: parsed.data.rev,
        onBeforeWriteHash: (nextHash) => store.registerOwnWriteHash(graphId, nextHash)
      });

      store.applyCommittedGraph(graphId, result.graph, result.hash, result.warnings);

      store.emit({
        type: "patches:updated",
        payload: { graphId, at: new Date().toISOString() }
      });

      return c.json({
        ok: true,
        graphId,
        graph: result.graph,
        hash: result.hash,
        rolledBackToRev: result.rolledBackToRev,
        savedRev: result.savedRev,
        restoredPatchIds: result.restoredPatchIds,
        warnings: result.warnings
      });
    } catch (err) {
      if (err instanceof NotFoundError) {
        return c.json({ ok: false, code: "REV_NOT_FOUND", message: err.message }, 404);
      }
      return c.json(
        { ok: false, code: "ROLLBACK_ERROR", message: err instanceof Error ? err.message : String(err) },
        500
      );
    }
  });

  // Strictly workspace-sandboxed file read API
  routes.get("/files", (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store } = resolved;

    const rawPath = c.req.query("path") ?? "";
    const fileRes = resolveSafeWorkspaceFile(store.workspaceRoot, rawPath);
    if (!fileRes.ok) {
      return c.json(
        { ok: false, code: fileRes.code, message: fileRes.message },
        fileRes.status
      );
    }

    const data = fs.readFileSync(fileRes.absPath);
    const headers: Record<string, string> = {
      "Content-Type": fileRes.contentType,
      "Content-Length": String(data.byteLength),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        fileRes.ext === ".html" || fileRes.ext === ".htm"
          ? "sandbox allow-scripts allow-popups allow-downloads"
          : "sandbox"
    };
    return new Response(data, { status: 200, headers });
  });

  // Strictly workspace-sandboxed reveal-in-OS-file-manager API (never executes the target file)
  routes.post("/files/reveal", async (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store } = resolved;

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, code: "INVALID_JSON", message: "Invalid JSON body" }, 400);
    }

    const parsed = RevealFileBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          code: "INVALID_PATH",
          message: "Missing or invalid file path"
        },
        400
      );
    }

    const targetRes = resolveSafeWorkspaceRevealTarget(store.workspaceRoot, parsed.data.path);
    if (!targetRes.ok) {
      return c.json(
        { ok: false, code: targetRes.code, message: targetRes.message },
        targetRes.status
      );
    }

    try {
      if (options?.revealFile) {
        await options.revealFile(targetRes);
      } else {
        await revealInFileManager(targetRes.absPath, targetRes.isDirectory);
      }
      return c.json({
        ok: true,
        path: targetRes.relPosixPath,
        absPath: targetRes.absPath,
        isDirectory: targetRes.isDirectory
      });
    } catch (err) {
      return c.json(
        {
          ok: false,
          code: "REVEAL_FAILED",
          message: err instanceof Error ? err.message : String(err)
        },
        500
      );
    }
  });

  // Agent Session Runtime projection for a specific graph
  routes.get("/graphs/:id/sessions", (c) => {
    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { workspaceId } = resolved;
    const graphId = c.req.param("id");
    const includeEndedRaw = c.req.query("includeEnded");
    const includeEnded = includeEndedRaw === "false" ? false : true;
    const nodeIdRaw = c.req.query("nodeId")?.trim();
    const nodeId = nodeIdRaw && nodeIdRaw.length > 0 ? nodeIdRaw : undefined;

    if (!options?.runtimeStore) {
      return c.json({
        ok: true,
        workspaceId,
        graphId,
        sessions: [],
        byNodeId: {},
        summary: { total: 0, working: 0, waitingUser: 0, idle: 0 }
      });
    }

    const projection = options.runtimeStore.getGraphSessions(workspaceId, graphId, {
      includeEnded,
      nodeId
    });
    return c.json({
      ok: true,
      ...projection
    });
  });

  // Agent Session Dispatch API (P2: loopback-only terminal launcher & optional git worktree)
  routes.post("/graphs/:id/nodes/:nodeId/dispatch", async (c) => {
    if (!isLoopbackRequest(c)) {
      return c.json(
        { ok: false, code: "FORBIDDEN", message: "Loopback access required" },
        403
      );
    }

    const resolved = resolveStore(c);
    if (!resolved.ok) return resolved.response;
    const { store, workspaceId } = resolved;

    const graphId = c.req.param("id");
    const nodeId = c.req.param("nodeId");
    const entry = store.getEntry(graphId);
    if (!entry || !entry.lastValidGraph) {
      return c.json(
        { ok: false, code: "GRAPH_NOT_FOUND", message: `Graph not available: ${graphId}` },
        404
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, code: "INVALID_JSON", message: "Invalid JSON body" }, 400);
    }

    const parsed = DispatchNodeBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          code: "INVALID_REQUEST",
          message: "Invalid dispatch payload",
          diagnostics: parsed.error.issues.map((iss) => ({
            level: "error",
            path: iss.path.join(".") || "$",
            code: "SCHEMA_ERROR",
            message: iss.message
          }))
        },
        400
      );
    }

    try {
      const result = await dispatchNode(
        {
          workspaceId,
          workspaceRoot: store.workspaceRoot,
          graph: entry.lastValidGraph,
          nodeId,
          agent: parsed.data.agent,
          mode: parsed.data.mode,
          useWorktree: parsed.data.useWorktree,
          customNote: parsed.data.customNote
        },
        options?.dispatchDeps
      );
      return c.json(result);
    } catch (err) {
      if (err instanceof DispatchError) {
        return c.json(
          {
            ok: false,
            code: err.code,
            message: err.message,
            ...(err.fallbackPrompt ? { fallbackPrompt: err.fallbackPrompt } : {}),
            ...(err.fallbackCommand ? { fallbackCommand: err.fallbackCommand } : {})
          },
          err.status
        );
      }
      return c.json(
        {
          ok: false,
          code: "DISPATCH_ERROR",
          message: err instanceof Error ? err.message : String(err)
        },
        500
      );
    }
  });

  return routes;
}

export type CreateWorkbenchAppParams =
  | {
      manager: WorkspaceManager;
      getPort: () => number;
      webDistDir: string | null;
      instanceId?: string;
      explicitWebDist?: boolean;
      onShutdown?: () => void;
      revealFile?: (target: SafeRevealOk) => Promise<void>;
      runtimeStore?: RuntimeStore;
      dispatchDeps?: DispatchDependencies;
    }
  | {
      store: WorkspaceStore;
      getPort: () => number;
      webDistDir: string | null;
      instanceId?: string;
      explicitWebDist?: boolean;
      onShutdown?: () => void;
      revealFile?: (target: SafeRevealOk) => Promise<void>;
      runtimeStore?: RuntimeStore;
      dispatchDeps?: DispatchDependencies;
    };

export function createWorkbenchApp(params: CreateWorkbenchAppParams): Hono {
  const manager =
    "manager" in params
      ? params.manager
      : new WorkspaceManager({ mode: "isolated", isolatedStore: params.store, watch: false });
  const runtimeStore = params.runtimeStore ?? createDefaultRuntimeStore(manager);
  const { getPort, webDistDir } = params;
  const app = new Hono();

  // 1. Strict Host & Origin validation on every request (PRD §8.5)
  app.use("*", async (c, next) => {
    const port = getPort();
    const host = c.req.header("host");
    if (!isAllowedHostHeader(host, port)) {
      return c.json(
        {
          ok: false,
          code: "INVALID_HOST",
          message: "Host header rejected (DNS rebinding protection)"
        },
        403
      );
    }

    const origin = c.req.header("origin");
    if (!isAllowedOriginHeader(origin, port)) {
      return c.json(
        {
          ok: false,
          code: "INVALID_ORIGIN",
          message: "Cross-origin requests are forbidden"
        },
        403
      );
    }

    const secFetchSite = c.req.header("sec-fetch-site");
    if (
      isProtectedApiOrMcpPath(c.req.path) &&
      secFetchSite &&
      secFetchSite !== "same-origin" &&
      secFetchSite !== "none"
    ) {
      return c.json(
        {
          ok: false,
          code: "CROSS_SITE_FORBIDDEN",
          message: "Cross-site API requests are forbidden"
        },
        403
      );
    }

    c.header("X-Content-Type-Options", "nosniff");
    await next();
  });

  // 2. Hub HTTP MCP endpoints (default shared /mcp + pinned /w/:wsId/mcp)
  app.all("/mcp", (c) =>
    handleHubMcpHttpRequest(manager, c.req.raw, {
      hubUrl: `http://127.0.0.1:${getPort()}/`
    })
  );

  app.all("/w/:wsId/mcp", (c) =>
    handleHubMcpHttpRequest(manager, c.req.raw, {
      pinnedWorkspaceId: c.req.param("wsId"),
      hubUrl: `http://127.0.0.1:${getPort()}/`
    })
  );

  // 3. Hub health, shutdown & workspace management endpoints
  app.get("/api/health", (c) => {
    const port = getPort();
    const workspaces = manager.listWorkspaces();
    const defaultId = manager.getDefaultWorkspaceId();
    const defaultSummary = defaultId ? workspaces.find((w) => w.id === defaultId) : workspaces[0];
    return c.json({
      ok: true,
      version: "0.1.0",
      mode: manager.mode,
      pid: process.pid,
      instanceId: params.instanceId,
      port,
      hubUrl: `http://127.0.0.1:${port}/`,
      mcpUrl: `http://127.0.0.1:${port}/mcp`,
      webAssets: describeWebAssets(webDistDir, params.explicitWebDist),
      workspaceCount: workspaces.length,
      defaultWorkspaceId: defaultId,
      // Legacy compatibility fields
      workspaceRoot: defaultSummary?.root ?? null,
      graphCount: defaultSummary?.graphCount ?? 0
    });
  });

  app.post("/api/hub/shutdown", async (c) => {
    if (!params.onShutdown || !params.instanceId) {
      return c.json(
        { ok: false, code: "SHUTDOWN_NOT_SUPPORTED", message: "Graceful HTTP shutdown is not enabled" },
        405
      );
    }
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, code: "INVALID_JSON", message: "Invalid JSON body" }, 400);
    }
    const parsed = z.object({ instanceId: z.string().min(1) }).safeParse(rawBody);
    if (!parsed.success || parsed.data.instanceId !== params.instanceId) {
      return c.json({ ok: false, code: "FORBIDDEN", message: "Invalid Hub instanceId" }, 403);
    }
    setTimeout(() => {
      params.onShutdown?.();
    }, 20);
    return c.json({ ok: true, shuttingDown: true, pid: process.pid });
  });

  app.get("/api/workspaces", (c) => {
    return c.json({
      ok: true,
      mode: manager.mode,
      defaultWorkspaceId: manager.getDefaultWorkspaceId(),
      workspaces: manager.listWorkspaces()
    });
  });

  app.post("/api/workspaces", async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, code: "INVALID_JSON", message: "Invalid JSON body" }, 400);
    }
    const parsed = RegisterWorkspaceBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          code: "INVALID_REQUEST",
          message: "Invalid workspace registration payload",
          diagnostics: parsed.error.issues.map((iss) => ({
            level: "error",
            path: iss.path.join(".") || "$",
            code: "SCHEMA_ERROR",
            message: iss.message
          }))
        },
        400
      );
    }

    try {
      const result = await manager.registerWorkspace(parsed.data.path, {
        name: parsed.data.name,
        pinned: parsed.data.pinned,
        setDefault: parsed.data.setDefault,
        initIfMissing: parsed.data.initIfMissing,
        touchLastOpened: true
      });
      return c.json({
        ok: true,
        created: result.created,
        workspace: result.summary,
        defaultWorkspaceId: manager.getDefaultWorkspaceId(),
        workspaces: manager.listWorkspaces()
      });
    } catch (err) {
      if (err instanceof WorkspaceRegistryError) {
        return c.json(
          {
            ok: false,
            code: err.code,
            message: err.message,
            ...(err.hint ? { hint: err.hint } : {})
          },
          err.status as 400 | 403 | 404 | 500
        );
      }
      return c.json(
        {
          ok: false,
          code: "WORKSPACE_REGISTER_ERROR",
          message: err instanceof Error ? err.message : String(err)
        },
        500
      );
    }
  });

  app.patch("/api/workspaces/:wsId", async (c) => {
    const wsId = c.req.param("wsId");
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, code: "INVALID_JSON", message: "Invalid JSON body" }, 400);
    }
    const parsed = UpdateWorkspaceBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, code: "INVALID_REQUEST", message: "Invalid workspace update payload" },
        400
      );
    }

    try {
      const result = await manager.updateWorkspace(wsId, parsed.data);
      return c.json({
        ok: true,
        workspace: result.summary,
        defaultWorkspaceId: manager.getDefaultWorkspaceId(),
        workspaces: manager.listWorkspaces()
      });
    } catch (err) {
      if (err instanceof WorkspaceRegistryError) {
        return c.json(
          { ok: false, code: err.code, message: err.message },
          err.status as 400 | 403 | 404 | 500
        );
      }
      return c.json(
        {
          ok: false,
          code: "WORKSPACE_UPDATE_ERROR",
          message: err instanceof Error ? err.message : String(err)
        },
        500
      );
    }
  });

  app.delete("/api/workspaces/:wsId", async (c) => {
    const wsId = c.req.param("wsId");
    try {
      const result = await manager.removeWorkspace(wsId);
      return c.json({
        ok: true,
        removedId: result.removed.id,
        defaultWorkspaceId: manager.getDefaultWorkspaceId(),
        workspaces: manager.listWorkspaces()
      });
    } catch (err) {
      if (err instanceof WorkspaceRegistryError) {
        return c.json(
          { ok: false, code: err.code, message: err.message },
          err.status as 400 | 403 | 404 | 500
        );
      }
      return c.json(
        {
          ok: false,
          code: "WORKSPACE_REMOVE_ERROR",
          message: err instanceof Error ? err.message : String(err)
        },
        500
      );
    }
  });

  // 3b. Agent Session Runtime APIs (P1: live monitoring & history traceability)
  app.post("/api/runtime/hook", async (c) => {
    if (!isLoopbackRequest(c)) {
      return c.json(
        { ok: false, code: "FORBIDDEN", message: "Loopback access required" },
        403
      );
    }
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, code: "INVALID_JSON", message: "Invalid JSON body" }, 400);
    }
    const parsed = NormalizedHookEventSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          code: "INVALID_REQUEST",
          message: "Invalid hook payload",
          diagnostics: parsed.error.issues.map((iss) => ({
            level: "error",
            path: iss.path.join(".") || "$",
            code: "SCHEMA_ERROR",
            message: iss.message
          }))
        },
        400
      );
    }

    try {
      const result = await runtimeStore.ingestEvent(parsed.data);
      if (result.changed && result.record) {
        manager.emitSessionsUpdated({
          workspaceId: result.record.workspaceId,
          graphIds: result.affectedGraphIds,
          sessionId: result.record.sessionId,
          status: result.record.status
        });
      }
      return c.json({
        ok: true,
        foldedIntoParent: result.foldedIntoParent,
        session: result.record
      });
    } catch (err) {
      return c.json(
        {
          ok: false,
          code: "RUNTIME_HOOK_ERROR",
          message: err instanceof Error ? err.message : String(err)
        },
        500
      );
    }
  });

  app.get("/api/runtime/sessions", (c) => {
    const workspaceId = c.req.query("workspace")?.trim() || undefined;
    const projection = runtimeStore.getGlobalSessions({ workspaceId });
    return c.json({
      ok: true,
      ...projection
    });
  });

  app.post("/api/runtime/sessions/:sessionId/bind", async (c) => {
    const sessionId = c.req.param("sessionId");
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, code: "INVALID_JSON", message: "Invalid JSON body" }, 400);
    }
    const parsed = ManualBindBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, code: "INVALID_REQUEST", message: "Invalid session bind payload" },
        400
      );
    }

    try {
      const result = await runtimeStore.manualBind(sessionId, parsed.data);
      if (!result) {
        return c.json(
          { ok: false, code: "SESSION_NOT_FOUND", message: `Session not found: ${sessionId}` },
          404
        );
      }
      manager.emitSessionsUpdated({
        workspaceId: result.record.workspaceId,
        graphIds: result.affectedGraphIds,
        sessionId: result.record.sessionId,
        status: result.record.status
      });
      return c.json({
        ok: true,
        session: result.record
      });
    } catch (err) {
      return c.json(
        {
          ok: false,
          code: "RUNTIME_BIND_ERROR",
          message: err instanceof Error ? err.message : String(err)
        },
        500
      );
    }
  });

  // 4. Unified Hub SSE stream (PRD & multi-workspace.md §5.2)
  app.get("/api/events", (c) => {
    const requestedWsId = c.req.query("workspace")?.trim() || null;

    return streamSSE(c, async (stream) => {
      const releaseFocus = requestedWsId ? manager.trackFocus(requestedWsId) : () => {};
      const workspaces = manager.listWorkspaces();
      const defaultId = manager.getDefaultWorkspaceId();
      const focusSummary =
        (requestedWsId ? workspaces.find((w) => w.id === requestedWsId) : undefined) ??
        (defaultId ? workspaces.find((w) => w.id === defaultId) : workspaces[0]);

      await stream.writeSSE({
        event: "hello",
        data: JSON.stringify({
          mode: manager.mode,
          defaultWorkspaceId: defaultId,
          workspaceId: focusSummary?.id ?? null,
          workspaceRoot: focusSummary?.root ?? null,
          workspaceCount: workspaces.length,
          graphCount: focusSummary?.graphCount ?? 0,
          workspaces,
          at: new Date().toISOString()
        })
      });

      const unsubscribe = manager.subscribe((event: HubEvent) => {
        if (
          event.type === "workspaces:updated" ||
          event.type === "workspace:summary" ||
          event.type === "sessions:updated"
        ) {
          void stream.writeSSE({
            event: event.type,
            data: JSON.stringify(event.payload)
          });
          return;
        }
        if (!requestedWsId || event.payload.workspaceId === requestedWsId) {
          void stream.writeSSE({
            event: event.type,
            data: JSON.stringify(event.payload)
          });
        }
      });

      const heartbeat = setInterval(() => {
        void stream.writeSSE({
          event: "ping",
          data: JSON.stringify({ at: new Date().toISOString() })
        });
      }, 25_000);

      await new Promise<void>((resolve) => {
        stream.onAbort(() => {
          clearInterval(heartbeat);
          unsubscribe();
          releaseFocus();
          resolve();
        });
      });
    });
  });

  // 5. Canonical workspace-scoped routes: /api/workspaces/:wsId/*
  const canonicalRoutes = createWorkspaceRoutes((c) => {
    const wsId = c.req.param("wsId");
    if (!wsId) {
      return {
        ok: false,
        response: c.json(
          { ok: false, code: "WORKSPACE_NOT_FOUND", message: "Missing workspace id" },
          404
        )
      };
    }
    const store = manager.getStore(wsId);
    if (!store) {
      return {
        ok: false,
        response: c.json(
          {
            ok: false,
            code: "WORKSPACE_NOT_FOUND",
            message: `Workspace not found or unavailable: ${wsId}`
          },
          404
        )
      };
    }
    return { ok: true, workspaceId: wsId, store };
  }, {
    revealFile: params.revealFile,
    runtimeStore,
    dispatchDeps: params.dispatchDeps,
    onSessionsUpdated: (payload) => manager.emitSessionsUpdated(payload)
  });
  app.route("/api/workspaces/:wsId", canonicalRoutes);

  // 6. Legacy compatibility routes: /api/* (resolves ?workspace= or defaultWorkspaceId)
  const legacyRoutes = createWorkspaceRoutes((c) => {
    const requested = c.req.query("workspace")?.trim();
    if (requested) {
      const store = manager.getStore(requested);
      if (!store) {
        return {
          ok: false,
          response: c.json(
            {
              ok: false,
              code: "WORKSPACE_NOT_FOUND",
              message: `Workspace not found or unavailable: ${requested}`
            },
            404
          )
        };
      }
      return { ok: true, workspaceId: requested, store };
    }

    const def = manager.getDefaultStore();
    if (!def) {
      return {
        ok: false,
        response: c.json(
          {
            ok: false,
            code: "WORKSPACE_NOT_FOUND",
            message: "No active workspace registered in Hub"
          },
          404
        )
      };
    }
    return { ok: true, workspaceId: def.workspaceId, store: def.store };
  }, {
    revealFile: params.revealFile,
    runtimeStore,
    dispatchDeps: params.dispatchDeps,
    onSessionsUpdated: (payload) => manager.emitSessionsUpdated(payload)
  });
  app.route("/api", legacyRoutes);

  // 7. Static frontend serving
  app.get("/", (c) => {
    if (!webDistDir) {
      return c.text("Web UI assets not built yet. Run `pnpm build` first.", 503);
    }
    const indexHtml = fs.readFileSync(path.join(webDistDir, "index.html"), "utf8");
    c.header("Cache-Control", "no-store");
    return c.html(indexHtml);
  });

  app.get("*", (c) => {
    if (!webDistDir) {
      return c.text("Web UI assets not built.", 503);
    }

    const reqPath = c.req.path.replace(/^\/+/, "");
    if (reqPath.includes("..") || reqPath.includes("\0")) {
      return c.text("Forbidden", 403);
    }

    const resolvedDist = path.resolve(webDistDir);
    const candidate = path.resolve(resolvedDist, reqPath);
    const rel = path.relative(resolvedDist, candidate);
    if (
      !rel.startsWith("..") &&
      !path.isAbsolute(rel) &&
      fs.existsSync(candidate) &&
      fs.statSync(candidate).isFile()
    ) {
      const ext = path.extname(candidate).toLowerCase();
      const buf = fs.readFileSync(candidate);
      return new Response(buf, {
        status: 200,
        headers: {
          "Content-Type": STATIC_MIME[ext] ?? "application/octet-stream",
          "X-Content-Type-Options": "nosniff"
        }
      });
    }

    // SPA fallback to index.html
    if (reqPath.startsWith("assets/")) return c.text("Asset not found", 404);
    c.header("Cache-Control", "no-store");
    const indexHtml = fs.readFileSync(path.join(resolvedDist, "index.html"), "utf8");
    return c.html(indexHtml);
  });

  return app;
}

async function listenWithPortIncrement(
  app: Hono,
  startPort: number,
  maxAttempts: number
): Promise<{ server: http.Server; port: number }> {
  let port = startPort;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const server = await new Promise<http.Server>((resolve, reject) => {
        const srv = serve(
          {
            fetch: app.fetch,
            hostname: "127.0.0.1",
            port
          },
          () => resolve(srv as http.Server)
        );
        srv.once("error", (err) => {
          reject(err);
        });
      });
      return { server, port };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "EADDRINUSE") {
        port += 1;
        continue;
      }
      throw err;
    }
  }
  throw new Error(
    `Unable to bind any port in range ${startPort}..${startPort + maxAttempts - 1}`
  );
}

/** Single-workspace isolated server (used by `--isolated` and legacy tests; never touches `~/.tchain/`). */
export async function startWorkbenchServer(
  options: StartServerOptions
): Promise<RunningServer> {
  const workspaceRoot = path.resolve(options.workspaceRoot);
  const startPort = options.port ?? 4377;
  const maxAttempts = options.maxPortAttempts ?? 50;
  const webDistDir =
    options.webDistDir !== undefined
      ? validateWebDistDir(options.webDistDir)
      : resolveDefaultWebDistDir();

  const store = new WorkspaceStore(workspaceRoot, {
    manualSnapshotIdleMs: options.manualSnapshotIdleMs
  });
  const manager = new WorkspaceManager({
    mode: "isolated",
    isolatedStore: store,
    watch: options.watch !== false,
    manualSnapshotIdleMs: options.manualSnapshotIdleMs
  });
  const runtimeStore = options.runtimeStore ?? createDefaultRuntimeStore(manager);
  let boundPort = startPort;

  const app = createWorkbenchApp({
    manager,
    runtimeStore,
    getPort: () => boundPort,
    webDistDir,
    instanceId: options.instanceId,
    explicitWebDist: options.webDistDir !== undefined,
    revealFile: options.revealFile
  });

  let listener: { server: http.Server; port: number };
  try {
    listener = await listenWithPortIncrement(app, startPort, maxAttempts);
  } catch (err) {
    await manager.close();
    throw err;
  }
  const { server, port } = listener;
  boundPort = port;

  if (options.watch !== false) {
    manager.start();
  }

  const url = `http://127.0.0.1:${port}/`;

  return {
    host: "127.0.0.1",
    port,
    url,
    workspaceRoot,
    store,
    manager,
    runtimeStore,
    webAssets: describeWebAssets(webDistDir, options.webDistDir !== undefined),
    close: async () => {
      runtimeStore.stopSweeper();
      await manager.close();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  };
}

/** Global multi-workspace Local Hub server (backed by `~/.tchain/workspaces.json`). */
export async function startHubServer(
  options: StartHubServerOptions = {}
): Promise<RunningHubServer> {
  const startPort = options.port ?? 4377;
  const maxAttempts = options.maxPortAttempts ?? 50;
  const webDistDir =
    options.webDistDir !== undefined
      ? validateWebDistDir(options.webDistDir)
      : resolveDefaultWebDistDir();

  const manager = new WorkspaceManager({
    mode: "hub",
    tchainHome: options.tchainHome,
    watch: options.watch !== false,
    manualSnapshotIdleMs: options.manualSnapshotIdleMs,
    maxWatchedWorkspaces: options.maxWatchedWorkspaces
  });
  const runtimeStore = options.runtimeStore ?? createDefaultRuntimeStore(manager);

  let boundPort = startPort;
  const app = createWorkbenchApp({
    manager,
    runtimeStore,
    getPort: () => boundPort,
    webDistDir,
    instanceId: options.instanceId,
    explicitWebDist: options.webDistDir !== undefined,
    onShutdown: options.onShutdown,
    revealFile: options.revealFile
  });

  let listener: { server: http.Server; port: number };
  try {
    listener = await listenWithPortIncrement(app, startPort, maxAttempts);
  } catch (err) {
    await manager.close();
    throw err;
  }
  const { server, port } = listener;
  boundPort = port;

  if (options.watch !== false) {
    manager.start();
  }
  runtimeStore.startSweeper((res) => {
    for (const sid of res.reapedSessionIds) {
      manager.emitSessionsUpdated({
        workspaceId: res.affectedWorkspaces.size === 1 ? [...res.affectedWorkspaces][0]! : null,
        graphIds: res.affectedGraphIds,
        sessionId: sid,
        status: "ended"
      });
    }
  });

  const url = `http://127.0.0.1:${port}/`;

  return {
    host: "127.0.0.1",
    port,
    url,
    mcpUrl: `http://127.0.0.1:${port}/mcp`,
    manager,
    runtimeStore,
    webAssets: describeWebAssets(webDistDir, options.webDistDir !== undefined),
    close: async () => {
      runtimeStore.stopSweeper();
      await manager.close();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  };
}
