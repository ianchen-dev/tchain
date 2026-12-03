import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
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
  PlanningBriefError,
  summarizeOps
} from "@tchain/core";
import { resolveSafeWorkspaceFile } from "./files.js";
import { handleMcpHttpRequest } from "./mcp.js";
import { inspectPlanDoc } from "./workspace.js";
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
import { WorkspaceStore, type ServerEvent } from "./store.js";
import { describeWebAssets, validateWebDistDir, type WebAssetsInfo } from "./webAssets.js";

export interface StartServerOptions {
  workspaceRoot: string;
  port?: number;
  maxPortAttempts?: number;
  webDistDir?: string;
  watch?: boolean;
  manualSnapshotIdleMs?: number;
  instanceId?: string;
}

export interface RunningServer {
  host: "127.0.0.1";
  port: number;
  url: string;
  workspaceRoot: string;
  store: WorkspaceStore;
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
  ops: z.array(OpSchema).min(1),
  source: HistorySourceSchema.optional(),
  title: z.string().optional(),
  snapshotBefore: z.boolean().optional(),
  preserveTimestamps: z.boolean().optional()
});

const ProposePatchBodySchema = z.object({
  title: z.string().min(1),
  rationale: z.string().default(""),
  author: z.string().optional(),
  ops: z.array(OpSchema).min(1),
  supersedes: z.array(z.string().min(1)).optional(),
  allowOverlap: z.boolean().optional()
});

const ApplyPatchBodySchema = z.object({
  only: z.array(z.number().int().nonnegative()).optional()
});

const RollbackBodySchema = z.object({
  rev: z.number().int().positive()
});

const CheckpointBodySchema = z.object({
  title: z.string().optional()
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

export function createWorkbenchApp(params: {
  store: WorkspaceStore;
  getPort: () => number;
  webDistDir: string | null;
  instanceId?: string;
  explicitWebDist?: boolean;
}): Hono {
  const { store, getPort, webDistDir } = params;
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
      (c.req.path.startsWith("/api/") || c.req.path === "/mcp") &&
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

  app.all("/mcp", (c) => handleMcpHttpRequest(store.workspaceRoot, c.req.raw));

  // 2. Read API endpoints
  app.get("/api/health", (c) => {
    return c.json({
      ok: true,
      version: "0.1.0",
      pid: process.pid,
      instanceId: params.instanceId,
      mcpUrl: `http://127.0.0.1:${getPort()}/mcp`,
      workspaceRoot: store.workspaceRoot,
      webAssets: describeWebAssets(webDistDir, params.explicitWebDist),
      graphCount: store.listSummaries().length
    });
  });

  app.get("/api/graphs", (c) => {
    return c.json({
      ok: true,
      workspaceRoot: store.workspaceRoot,
      graphs: store.listSummaries()
    });
  });

  app.get("/api/graphs/:id", (c) => {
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

  app.get("/api/graphs/:id/context", (c) => {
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
      const result = compileContext(graph, nodeId, {
        format,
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

  const parseActivityQuery = (c: Context) => {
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

    return {
      ok: true as const,
      options: {
        ...(sinceRaw !== undefined && sinceRaw.trim() !== "" ? { since: sinceRaw } : {}),
        ...(untilRaw !== undefined && untilRaw.trim() !== "" ? { until: untilRaw } : {}),
        format,
        maxTokens,
        includeNext
      }
    };
  };

  app.get("/api/activity", (c) => {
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

  app.get("/api/graphs/:id/activity", (c) => {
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
      const result = compileActivity(entry.lastValidGraph, parsedQuery.options);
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

  app.get("/api/graphs/:id/plan-brief", (c) => {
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

  const parseDecouplingQuery = (c: Context) => {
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
  };

  app.get("/api/decoupling-brief", (c) => {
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

  app.get("/api/graphs/:id/decoupling-brief", (c) => {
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

  // 4. Unified Write Pipeline API (PRD §7.1 / §8.4)
  app.post("/api/graphs/:id/ops", async (c) => {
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

      if ((parsed.data.source ?? "manual") === "manual" && !result.savedRev) {
        store.recordManualEdit(graphId, result.previousGraph, result.graph, parsed.data.ops);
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

  // 5. Patch Review API (PRD §7.3 / §7.6)
  app.get("/api/graphs/:id/patches", (c) => {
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

  app.post("/api/graphs/:id/patches", async (c) => {
    const graphId = c.req.param("id");
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, code: "INVALID_JSON", message: "Invalid JSON body" }, 400);
    }

    const parsed = ProposePatchBodySchema.safeParse(rawBody);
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
            message: iss.message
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
        ops: parsed.data.ops
      });
      store.emit({
        type: "patches:updated",
        payload: { graphId, file: path.basename(result.filePath), at: new Date().toISOString() }
      });
      return c.json({
        ok: true,
        patch: result.patch,
        file: result.relFile,
        summary: result.summary,
        supersededPatchIds: result.supersededPatchIds,
        pendingCount: result.pendingCount
      });
    } catch (err) {
      if (err instanceof PendingPatchOverlapError) {
        return c.json({ ok: false, code: err.code, message: err.message,
          overlaps: err.overlaps, hint: err.hint }, 409);
      }
      if (err instanceof NotFoundError) {
        return c.json({ ok: false, code: "GRAPH_NOT_FOUND", message: err.message }, 404);
      }
      if (err instanceof ApplyError) {
        return c.json(
          {
            ok: false,
            code: err.diagnostics.some((d) => d.code === "INVALID_SUPERSEDES") ? "INVALID_SUPERSEDES" : "VALIDATION_ERROR",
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

  app.post("/api/graphs/:id/patches/reject-batch", async (c) => {
    const graphId = c.req.param("id");
    let raw: unknown;
    try { raw = await c.req.json(); } catch {
      return c.json({ ok: false, code: "INVALID_JSON", message: "Invalid JSON body" }, 400);
    }
    const parsed = z.object({ patchIds: z.array(z.string().min(1)).min(1) }).safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, code: "INVALID_REQUEST", message: "patchIds 必须为非空字符串数组" }, 400);
    }
    const result = await rejectPatchesBatch(store.workspaceRoot, graphId, parsed.data.patchIds);
    store.emit({ type: "patches:updated", payload: { graphId, at: new Date().toISOString() } });
    return c.json({ ok: true, graphId, ...result });
  });

  app.post("/api/graphs/:id/patches/:patchId/apply", async (c) => {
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
      const result = await applyPatchById({
        workspaceRoot: store.workspaceRoot,
        patchId,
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

      return c.json({
        ok: true,
        graph: result.graph,
        hash: result.hash,
        inverse: result.inverse,
        warnings: result.warnings,
        patch: result.patch,
        appliedIndices: result.appliedIndices,
        skippedIndices: result.skippedIndices,
        savedRev: result.savedRev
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

  app.post("/api/graphs/:id/patches/:patchId/reject", async (c) => {
    const graphId = c.req.param("id");
    const patchId = c.req.param("patchId");
    try {
      const patch = await rejectPatchById(store.workspaceRoot, patchId);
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

  // 6. External Direct Edit Review API (PRD §7.6)
  app.get("/api/graphs/:id/external", (c) => {
    const graphId = c.req.param("id");
    return c.json({
      ok: true,
      graphId,
      pendingExternalChange: store.getPendingExternalChange(graphId)
    });
  });

  app.post("/api/graphs/:id/external/accept", async (c) => {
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

  app.post("/api/graphs/:id/external/revert", async (c) => {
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

  // 7. Version History & Reversible Rollback API (PRD §7.6)
  app.get("/api/graphs/:id/history", (c) => {
    const graphId = c.req.param("id");
    const entries = readHistoryIndex(store.workspaceRoot, graphId);
    return c.json({
      ok: true,
      graphId,
      count: entries.length,
      entries
    });
  });

  app.get("/api/graphs/:id/history/:rev/diff", (c) => {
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

    // Ops that rolling back from current -> snapshot would perform
    const rollbackOps = diffGraphs(entry.lastValidGraph, snapshot);
    // Ops that happened since snapshot -> current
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

  app.post("/api/graphs/:id/history/checkpoint", async (c) => {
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

  app.post("/api/graphs/:id/rollback", async (c) => {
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

  // Safe workspace file read API (PRD §8.5)
  app.get("/api/files", (c) => {
    const rawPath = c.req.query("path") ?? "";
    const resolved = resolveSafeWorkspaceFile(store.workspaceRoot, rawPath);
    if (!resolved.ok) {
      return c.json(
        { ok: false, code: resolved.code, message: resolved.message },
        resolved.status
      );
    }

    const data = fs.readFileSync(resolved.absPath);
    const headers: Record<string, string> = {
      "Content-Type": resolved.contentType,
      "Content-Length": String(data.byteLength),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      // HTML interactions run in an opaque origin; never grant allow-same-origin.
      "Content-Security-Policy": resolved.ext === ".html" || resolved.ext === ".htm"
        ? "sandbox allow-scripts allow-popups allow-downloads"
        : "sandbox"
    };
    return new Response(data, { status: 200, headers });
  });

  // SSE live updates stream (PRD §8.1 / §8.4)
  app.get("/api/events", (c) => {
    return streamSSE(c, async (stream) => {
      await stream.writeSSE({
        event: "hello",
        data: JSON.stringify({
          workspaceRoot: store.workspaceRoot,
          graphCount: store.listSummaries().length,
          at: new Date().toISOString()
        })
      });

      const unsubscribe = store.subscribe((event: ServerEvent) => {
        void stream.writeSSE({
          event: event.type,
          data: JSON.stringify(event.payload)
        });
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
          resolve();
        });
      });
    });
  });

  // Static frontend serving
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

export async function startWorkbenchServer(
  options: StartServerOptions
): Promise<RunningServer> {
  const workspaceRoot = path.resolve(options.workspaceRoot);
  const startPort = options.port ?? 4377;
  const maxAttempts = options.maxPortAttempts ?? 50;
  const webDistDir = options.webDistDir !== undefined
    ? validateWebDistDir(options.webDistDir)
    : resolveDefaultWebDistDir();

  const store = new WorkspaceStore(workspaceRoot, {
    manualSnapshotIdleMs: options.manualSnapshotIdleMs
  });
  let boundPort = startPort;

  const app = createWorkbenchApp({
    store,
    getPort: () => boundPort,
    webDistDir,
    instanceId: options.instanceId,
    explicitWebDist: options.webDistDir !== undefined
  });

  let listener: { server: http.Server; port: number };
  try {
    listener = await listenWithPortIncrement(app, startPort, maxAttempts);
  } catch (err) {
    await store.close();
    throw err;
  }
  const { server, port } = listener;
  boundPort = port;

  if (options.watch !== false) {
    store.startWatching();
  }

  const url = `http://127.0.0.1:${port}/`;

  return {
    host: "127.0.0.1",
    port,
    url,
    workspaceRoot,
    store,
    webAssets: describeWebAssets(webDistDir, options.webDistDir !== undefined),
    close: async () => {
      await store.close();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  };
}
