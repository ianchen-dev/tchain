#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { Command } from "commander";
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
  evaluatePatchAgainstGraph,
  hasPrivateLocator,
  hashGraph,
  parseActivityWindow,
  parseRecordPlan,
  resolveRecordPlan,
  PlanningBriefError,
  serializeGraph,
  validateGraph,
  type Diagnostic,
  type Graph,
  type Op
} from "@tchain/core";
import {
  initWorkspace,
  inspectPlanDoc,
  makeFileExistsChecker,
  makeLinkedGraphResolver,
  resolveGraphFiles,
  resolveWorkspaceRoot
} from "./workspace.js";
import { listWorkspaceGraphs } from "./store.js";
import { ensureWorkspaceService } from "./service.js";
import { ensureHubService, getHubStatus, stopHubService } from "./hub.js";
import {
  findThoughtchainWorkspaceRoot,
  getTchainHome,
  hasThoughtchainDir,
  readRegistry,
  registerWorkspace,
  removeWorkspaceEntry,
  WorkspaceRegistryError
} from "./registry.js";
import { runMcpStdioServer } from "./mcp.js";
import { processHookStdin } from "./runtime/hookAdapter.js";
import {
  ALL_HOOK_AGENTS,
  getHooksStatus,
  installHooks,
  uninstallHooks
} from "./runtime/hooksInstaller.js";
import { AgentKindSchema, type AgentKind } from "./runtime/types.js";
import {
  applyPatchById,
  findPatchRecord,
  listPendingPatches,
  loadWorkspaceValidGraphs,
  NotFoundError,
  PendingPatchOverlapError,
  proposePatch,
  readHistoryIndex,
  readValidatedGraph,
  rejectPatchById,
  rollbackGraph
} from "./storage.js";

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function readJsonFile(
  filePath: string
): { ok: true; data: unknown } | { ok: false; error: string } {
  try {
    const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    return { ok: true, data: JSON.parse(raw) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

export function createProgram(): Command {
  const program = new Command();

  program
    .name("tchain")
    .description("ThoughtChain Decision Workbench CLI, local server & MCP")
    .version("0.1.0")
    .option("-C, --dir <dir>", "Specify workspace root directory");

  program
    .command("init [dir]")
    .description("Initialize .thoughtchain/ workspace, JSON Schema, and .gitignore")
    .action((dir?: string) => {
      const globalOpts = program.opts<{ dir?: string }>();
      const target = dir ?? globalOpts.dir ?? process.cwd();
      const result = initWorkspace(target);
      printJson({
        ok: true,
        ...result
      });
    });

  program
    .command("validate [graph]")
    .description("Validate one or all .tgraph.json files with structured diagnostics")
    .option("--no-fs-check", "Skip checking whether local attachment files exist on disk")
    .action((graphArg: string | undefined, opts: { fsCheck: boolean }) => {
      const globalOpts = program.opts<{ dir?: string }>();
      const workspace = resolveWorkspaceRoot(globalOpts.dir);
      const files = resolveGraphFiles(workspace, graphArg);

      if (files.length === 0) {
        printJson({
          ok: false,
          workspace,
          error: graphArg
            ? `Graph not found: ${graphArg}`
            : "No .tgraph.json files found under .thoughtchain/graphs/"
        });
        process.exitCode = 1;
        return;
      }

      const fileExists = opts.fsCheck ? makeFileExistsChecker(workspace) : undefined;
      let allOk = true;

      const results = files.map((filePath) => {
        const relFile = path.relative(workspace, filePath).replace(/\\/g, "/");
        const parsed = readJsonFile(filePath);
        if (!parsed.ok) {
          allOk = false;
          const errDiag: Diagnostic = {
            level: "error",
            path: "$",
            code: "JSON_PARSE_ERROR",
            message: parsed.error,
            hint: "请检查 JSON 语法是否合法"
          };
          return {
            file: relFile,
            ok: false,
            errorCount: 1,
            warningCount: 0,
            errors: [errDiag],
            warnings: [] as Diagnostic[]
          };
        }

        const validation = validateGraph(parsed.data, { fileExists, resolveLinkedGraph: makeLinkedGraphResolver(workspace) });
        if (!validation.ok) allOk = false;

        const graphObj = parsed.data as Partial<Graph>;
        return {
          file: relFile,
          graphId: typeof graphObj.id === "string" ? graphObj.id : undefined,
          ok: validation.ok,
          hash: validation.ok ? hashGraph(parsed.data as Graph) : undefined,
          errorCount: validation.errors.length,
          warningCount: validation.warnings.length,
          errors: validation.errors,
          warnings: validation.warnings
        };
      });

      printJson({
        ok: allOk,
        workspace,
        results
      });

      if (!allOk) {
        process.exitCode = 1;
      }
    });

  program
    .command("fmt [graph]")
    .description("Format graph file(s) using canonical serialization rules")
    .option("--check", "Check whether files are formatted without writing changes")
    .action((graphArg: string | undefined, opts: { check?: boolean }) => {
      const globalOpts = program.opts<{ dir?: string }>();
      const workspace = resolveWorkspaceRoot(globalOpts.dir);
      const files = resolveGraphFiles(workspace, graphArg);

      if (files.length === 0) {
        printJson({
          ok: false,
          workspace,
          error: graphArg
            ? `Graph not found: ${graphArg}`
            : "No .tgraph.json files found under .thoughtchain/graphs/"
        });
        process.exitCode = 1;
        return;
      }

      const formatted: string[] = [];
      const unchanged: string[] = [];
      const failed: Array<{ file: string; errors: Diagnostic[] }> = [];

      for (const filePath of files) {
        const relFile = path.relative(workspace, filePath).replace(/\\/g, "/");
        const raw = fs.readFileSync(filePath, "utf8");
        let parsedData: unknown;
        try {
          parsedData = JSON.parse(raw);
        } catch (err) {
          failed.push({
            file: relFile,
            errors: [
              {
                level: "error",
                path: "$",
                code: "JSON_PARSE_ERROR",
                message: err instanceof Error ? err.message : String(err)
              }
            ]
          });
          continue;
        }

        const validation = validateGraph(parsedData);
        if (!validation.ok) {
          failed.push({ file: relFile, errors: validation.errors });
          continue;
        }

        const canonicalText = serializeGraph(parsedData as Graph);
        if (raw === canonicalText) {
          unchanged.push(relFile);
        } else {
          if (!opts.check) {
            fs.writeFileSync(filePath, canonicalText, "utf8");
          }
          formatted.push(relFile);
        }
      }

      const ok = failed.length === 0 && !(opts.check && formatted.length > 0);
      printJson({
        ok,
        checkOnly: Boolean(opts.check),
        workspace,
        formatted,
        unchanged,
        ...(failed.length > 0 ? { failed } : {})
      });

      if (!ok) {
        process.exitCode = 1;
      }
    });

  program
    .command("context <graph>")
    .description("Compile a token-efficient AI context brief for a target node")
    .option("--record-id <id>", "Expand a related decision, basis or observation")
    .option("-n, --node <id>", "Target node id (defaults to first active focus node)")
    .option("-f, --format <format>", "Output format: md or json", "md")
    .option("--max-tokens <n>", "Maximum estimated tokens (truncates ⑥ → ④ → ②)")
    .action(
      (
        graphArg: string,
        opts: { node?: string; format?: string; maxTokens?: string; recordId?: string }
      ) => {
        const globalOpts = program.opts<{ dir?: string }>();
        const workspace = resolveWorkspaceRoot(globalOpts.dir);
        const files = resolveGraphFiles(workspace, graphArg);

        if (files.length === 0) {
          printJson({
            ok: false,
            error: `Graph not found: ${graphArg}`
          });
          process.exitCode = 1;
          return;
        }

        const filePath = files[0]!;
        const parsed = readJsonFile(filePath);
        if (!parsed.ok) {
          printJson({ ok: false, error: parsed.error });
          process.exitCode = 1;
          return;
        }

        const validation = validateGraph(parsed.data);
        if (!validation.ok) {
          printJson({
            ok: false,
            error: "Graph failed validation; fix errors before compiling context",
            errors: validation.errors
          });
          process.exitCode = 1;
          return;
        }

        const graph = parsed.data as Graph;
        let targetNodeId = opts.node;
        if (!targetNodeId) {
          const focus = computeFocus(graph);
          targetNodeId = focus.activeIds[0] ?? focus.nextIds[0];
          if (!targetNodeId) {
            printJson({
              ok: false,
              error: "No active or ready node found; please pass --node <id>"
            });
            process.exitCode = 1;
            return;
          }
        }

        const format = opts.format === "json" ? "json" : "md";
        const maxTokens =
          opts.maxTokens !== undefined ? Number.parseInt(opts.maxTokens, 10) : undefined;
        if (
          opts.maxTokens !== undefined &&
          (!Number.isFinite(maxTokens) || (maxTokens ?? 0) <= 0)
        ) {
          printJson({
            ok: false,
            error: `Invalid --max-tokens value: ${opts.maxTokens}`
          });
          process.exitCode = 1;
          return;
        }

        try {
          const result = compileContext(graph, targetNodeId, {
            ...decisionContextOptions(workspace, graph.id),
            recordId: opts.recordId,
            format,
            maxTokens
          });
          process.stdout.write(result.text);
        } catch (err) {
          printJson({
            ok: false,
            error: err instanceof Error ? err.message : String(err)
          });
          process.exitCode = 1;
        }
      }
    );

  program
    .command("activity [graph]")
    .description("Compile time-windowed activity / weekly report materials (Markdown or JSON)")
    .option("--since <expr>", "Start time expression (24h/7d/4w, this-week, last-week, YYYY-MM-DD, ISO-8601)", "7d")
    .option("--until <expr>", "End time expression (YYYY-MM-DD or ISO-8601)")
    .option("-f, --format <format>", "Output format: md or json", "md")
    .option("--max-tokens <n>", "Maximum estimated tokens (truncates ⑥ → ④ → ⑤(进行中) → ②)")
    .option("--no-next", "Omit section ⑥ next ready frontier")
    .option("--audience <mode>", "Key-tradeoffs wording mode: leader (default) or agent")
    .action(
      (
        graphArg: string | undefined,
        opts: {
          since?: string;
          until?: string;
          format?: string;
          maxTokens?: string;
          next: boolean;
          audience?: string;
        }
      ) => {
        const globalOpts = program.opts<{ dir?: string }>();
        const workspace = resolveWorkspaceRoot(globalOpts.dir);

        if (opts.format !== undefined && opts.format !== "md" && opts.format !== "json") {
          printJson({
            ok: false,
            code: "INVALID_FORMAT",
            error: `Invalid --format value: ${opts.format}`
          });
          process.exitCode = 1;
          return;
        }
        const format = opts.format === "json" ? "json" : "md";

        if (opts.audience !== undefined && opts.audience !== "leader" && opts.audience !== "agent") {
          printJson({
            ok: false,
            code: "INVALID_AUDIENCE",
            error: `Invalid --audience value: ${opts.audience}`
          });
          process.exitCode = 1;
          return;
        }
        const audience: "leader" | "agent" | undefined =
          opts.audience === "agent" ? "agent" : opts.audience === "leader" ? "leader" : undefined;

        let maxTokens: number | undefined;
        if (opts.maxTokens !== undefined) {
          const parsedMax = Number.parseInt(opts.maxTokens, 10);
          if (!Number.isFinite(parsedMax) || parsedMax <= 0 || String(parsedMax) !== opts.maxTokens.trim()) {
            printJson({
              ok: false,
              code: "INVALID_MAX_TOKENS",
              error: `Invalid --max-tokens value: ${opts.maxTokens}`
            });
            process.exitCode = 1;
            return;
          }
          maxTokens = parsedMax;
        }

        try {
          parseActivityWindow({ since: opts.since, until: opts.until });
        } catch (err) {
          if (err instanceof ActivityTimeRangeError) {
            printJson({
              ok: false,
              code: err.code,
              error: err.message,
              hint: err.hint
            });
          } else {
            printJson({
              ok: false,
              code: "INVALID_TIME_RANGE",
              error: err instanceof Error ? err.message : String(err)
            });
          }
          process.exitCode = 1;
          return;
        }

        const compileOpts = {
          since: opts.since,
          until: opts.until,
          format,
          maxTokens,
          includeNext: opts.next,
          ...(audience ? { audience } : {})
        } as const;

        if (!graphArg) {
          try {
            const { graphs, skipped } = loadWorkspaceValidGraphs(workspace);
            const result = compileWorkspaceActivity(graphs, {
              ...compileOpts,
              ...workspaceDecisionHistoryOptions(workspace, graphs),
              skippedGraphs: skipped
            });
            process.stdout.write(result.text);
          } catch (err) {
            printJson({
              ok: false,
              code: err instanceof ActivityTimeRangeError ? err.code : "ACTIVITY_ERROR",
              error: err instanceof Error ? err.message : String(err),
              ...(err instanceof ActivityTimeRangeError ? { hint: err.hint } : {})
            });
            process.exitCode = 1;
          }
          return;
        }

        const files = resolveGraphFiles(workspace, graphArg);
        if (files.length === 0) {
          printJson({
            ok: false,
            code: "GRAPH_NOT_FOUND",
            error: `Graph not found: ${graphArg}`
          });
          process.exitCode = 1;
          return;
        }

        const parsed = readJsonFile(files[0]!);
        if (!parsed.ok) {
          printJson({ ok: false, code: "JSON_PARSE_ERROR", error: parsed.error });
          process.exitCode = 1;
          return;
        }

        const fileExists = makeFileExistsChecker(workspace);
        const validation = validateGraph(parsed.data, { fileExists, resolveLinkedGraph: makeLinkedGraphResolver(workspace) });
        if (!validation.ok) {
          printJson({
            ok: false,
            code: "VALIDATION_ERROR",
            error: "Graph failed validation; fix errors before compiling activity",
            errors: validation.errors
          });
          process.exitCode = 1;
          return;
        }

        try {
          const graph = parsed.data as Graph;
          const result = compileActivity(graph, {
            ...compileOpts,
            ...decisionHistoryOptions(workspace, graph)
          });
          process.stdout.write(result.text);
        } catch (err) {
          printJson({
            ok: false,
            code: err instanceof ActivityTimeRangeError ? err.code : "ACTIVITY_ERROR",
            error: err instanceof Error ? err.message : String(err),
            ...(err instanceof ActivityTimeRangeError ? { hint: err.hint } : {})
          });
          process.exitCode = 1;
        }
      }
    );

  program
    .command("plan-brief <graph>")
    .description("Compile deterministic topology & execution planning brief (Markdown or JSON)")
    .option("-n, --node <id>", "Optional scope container node id")
    .option("-f, --format <format>", "Output format: md or json", "md")
    .option("--max-tokens <n>", "Maximum estimated tokens")
    .option("--no-guide", "Omit section ⑥ execution planning & playbook guide")
    .action(
      (
        graphArg: string,
        opts: {
          node?: string;
          format?: string;
          maxTokens?: string;
          guide: boolean;
        }
      ) => {
        const globalOpts = program.opts<{ dir?: string }>();
        const workspace = resolveWorkspaceRoot(globalOpts.dir);

        if (opts.format !== undefined && opts.format !== "md" && opts.format !== "json") {
          printJson({
            ok: false,
            code: "INVALID_FORMAT",
            error: `Invalid --format value: ${opts.format}`
          });
          process.exitCode = 1;
          return;
        }
        const format = opts.format === "json" ? "json" : "md";

        let maxTokens: number | undefined;
        if (opts.maxTokens !== undefined) {
          const parsedMax = Number.parseInt(opts.maxTokens, 10);
          if (
            !Number.isFinite(parsedMax) ||
            parsedMax <= 0 ||
            String(parsedMax) !== opts.maxTokens.trim()
          ) {
            printJson({
              ok: false,
              code: "INVALID_MAX_TOKENS",
              error: `Invalid --max-tokens value: ${opts.maxTokens}`
            });
            process.exitCode = 1;
            return;
          }
          maxTokens = parsedMax;
        }

        const files = resolveGraphFiles(workspace, graphArg);
        if (files.length === 0) {
          printJson({
            ok: false,
            code: "GRAPH_NOT_FOUND",
            error: `Graph not found: ${graphArg}`
          });
          process.exitCode = 1;
          return;
        }

        const parsed = readJsonFile(files[0]!);
        if (!parsed.ok) {
          printJson({ ok: false, code: "JSON_PARSE_ERROR", error: parsed.error });
          process.exitCode = 1;
          return;
        }

        const fileExists = makeFileExistsChecker(workspace);
        const validation = validateGraph(parsed.data, {
          fileExists,
          resolveLinkedGraph: makeLinkedGraphResolver(workspace)
        });
        if (!validation.ok) {
          printJson({
            ok: false,
            code: "VALIDATION_ERROR",
            error: "Graph failed validation; fix errors before compiling planning brief",
            errors: validation.errors
          });
          process.exitCode = 1;
          return;
        }

        try {
          const graph = parsed.data as Graph;
          const planDoc = inspectPlanDoc(workspace, graph.id);
          const result = compilePlanningBrief(graph, {
            scopeNodeId: opts.node,
            format,
            maxTokens,
            includeGuide: opts.guide,
            planDoc
          });
          process.stdout.write(result.text);
        } catch (err) {
          printJson({
            ok: false,
            code: err instanceof PlanningBriefError ? err.code : "PLAN_BRIEF_ERROR",
            error: err instanceof Error ? err.message : String(err),
            ...(err instanceof PlanningBriefError ? { hint: err.hint } : {})
          });
          process.exitCode = 1;
        }
      }
    );

  program
    .command("decouple-brief [graph]")
    .description(
      "Compile deterministic task & architecture decoupling diagnostic brief (Markdown or JSON)"
    )
    .option("-n, --node <id>", "Optional scope container node id (single-graph mode only)")
    .option("-f, --format <format>", "Output format: md or json", "md")
    .option("--max-tokens <n>", "Maximum estimated tokens")
    .option("--top-edges <n>", "Maximum bottleneck edge candidates (1..30)", "8")
    .option("--no-guide", "Omit section ⑦ decoupling review & two-stage proposal guide")
    .action(
      (
        graphArg: string | undefined,
        opts: {
          node?: string;
          format?: string;
          maxTokens?: string;
          topEdges?: string;
          guide: boolean;
        }
      ) => {
        const globalOpts = program.opts<{ dir?: string }>();
        const workspace = resolveWorkspaceRoot(globalOpts.dir);

        if (opts.format !== undefined && opts.format !== "md" && opts.format !== "json") {
          printJson({
            ok: false,
            code: "INVALID_FORMAT",
            error: `Invalid --format value: ${opts.format}`
          });
          process.exitCode = 1;
          return;
        }
        const format = opts.format === "json" ? "json" : "md";

        let maxTokens: number | undefined;
        if (opts.maxTokens !== undefined) {
          const parsedMax = Number.parseInt(opts.maxTokens, 10);
          if (
            !Number.isFinite(parsedMax) ||
            parsedMax <= 0 ||
            String(parsedMax) !== opts.maxTokens.trim()
          ) {
            printJson({
              ok: false,
              code: "INVALID_MAX_TOKENS",
              error: `Invalid --max-tokens value: ${opts.maxTokens}`
            });
            process.exitCode = 1;
            return;
          }
          maxTokens = parsedMax;
        }

        let topEdges: number | undefined;
        if (opts.topEdges !== undefined) {
          const parsedTop = Number.parseInt(opts.topEdges, 10);
          if (
            !Number.isFinite(parsedTop) ||
            parsedTop < 1 ||
            parsedTop > 30 ||
            String(parsedTop) !== opts.topEdges.trim()
          ) {
            printJson({
              ok: false,
              code: "INVALID_TOP_EDGES",
              error: `Invalid --top-edges value: ${opts.topEdges} (expected integer 1..30)`
            });
            process.exitCode = 1;
            return;
          }
          topEdges = parsedTop;
        }

        if (!graphArg) {
          try {
            const { graphs, skipped } = loadWorkspaceValidGraphs(workspace);
            const pendingPatches = listPendingPatches(workspace);
            const pendingPatchCounts: Record<string, number> = {};
            for (const rec of pendingPatches) {
              pendingPatchCounts[rec.patch.graphId] =
                (pendingPatchCounts[rec.patch.graphId] ?? 0) + 1;
            }
            const result = compileWorkspaceDecouplingBrief(graphs, {
              format,
              maxTokens,
              includeGuide: opts.guide,
              pendingPatchCounts,
              skippedGraphs: skipped
            });
            process.stdout.write(result.text);
          } catch (err) {
            printJson({
              ok: false,
              code: "DECOUPLING_BRIEF_ERROR",
              error: err instanceof Error ? err.message : String(err)
            });
            process.exitCode = 1;
          }
          return;
        }

        const files = resolveGraphFiles(workspace, graphArg);
        if (files.length === 0) {
          printJson({
            ok: false,
            code: "GRAPH_NOT_FOUND",
            error: `Graph not found: ${graphArg}`
          });
          process.exitCode = 1;
          return;
        }

        const parsed = readJsonFile(files[0]!);
        if (!parsed.ok) {
          printJson({ ok: false, code: "JSON_PARSE_ERROR", error: parsed.error });
          process.exitCode = 1;
          return;
        }

        const fileExists = makeFileExistsChecker(workspace);
        const validation = validateGraph(parsed.data, {
          fileExists,
          resolveLinkedGraph: makeLinkedGraphResolver(workspace)
        });
        if (!validation.ok) {
          printJson({
            ok: false,
            code: "VALIDATION_ERROR",
            error: "Graph failed validation; fix errors before compiling decoupling brief",
            errors: validation.errors
          });
          process.exitCode = 1;
          return;
        }

        try {
          const graph = parsed.data as Graph;
          const planDoc = inspectPlanDoc(workspace, graph.id);
          const result = compileDecouplingBrief(graph, {
            scopeNodeId: opts.node,
            format,
            maxTokens,
            topEdges,
            includeGuide: opts.guide,
            planDoc
          });
          process.stdout.write(result.text);
        } catch (err) {
          printJson({
            ok: false,
            code: err instanceof DecouplingBriefError ? err.code : "DECOUPLING_BRIEF_ERROR",
            error: err instanceof Error ? err.message : String(err),
            ...(err instanceof DecouplingBriefError ? { hint: err.hint } : {})
          });
          process.exitCode = 1;
        }
      }
    );

  program
    .command("list [dir]")
    .description("List all graphs in workspace with status summaries")
    .action((dir?: string) => {
      const globalOpts = program.opts<{ dir?: string }>();
      const workspace = resolveWorkspaceRoot(dir ?? globalOpts.dir);
      const graphs = listWorkspaceGraphs(workspace);
      printJson({
        ok: true,
        workspace,
        count: graphs.length,
        graphs
      });
    });

  program
    .command("serve [dir]")
    .description("Start or reuse the global multi-workspace Hub (127.0.0.1:4377), or run --isolated for one workspace")
    .option("-p, --port <port>", "Preferred port (auto-increments if occupied)", "4377")
    .option("--web-dist <dir>", "Explicit frontend build directory (default: bundled dist/web)")
    .option("--isolated", "Run an isolated single-workspace server without touching ~/.tchain/")
    .action(
      async (
        dir: string | undefined,
        opts: { port: string; webDist?: string; isolated?: boolean }
      ) => {
        const globalOpts = program.opts<{ dir?: string }>();
        const parsedPort = Number.parseInt(opts.port, 10);
        if (!Number.isFinite(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
          printJson({
            ok: false,
            error: `Invalid --port value: ${opts.port}`
          });
          process.exitCode = 1;
          return;
        }

        try {
          if (opts.isolated) {
            const workspace = resolveWorkspaceRoot(dir ?? globalOpts.dir);
            const running = await ensureWorkspaceService({
              workspaceRoot: workspace,
              port: parsedPort,
              webDistDir: opts.webDist
            });

            printJson({
              ok: true,
              mode: "isolated",
              workspace: running.workspaceRoot,
              host: running.host,
              port: running.port,
              url: running.url,
              mcpUrl: running.mcpUrl,
              reused: running.reused,
              pid: running.pid,
              webAssets: running.webAssets ?? null,
              graphs: listWorkspaceGraphs(running.workspaceRoot).map((g) => ({
                id: g.id,
                title: g.title,
                valid: g.valid,
                counts: g.counts
              }))
            });

            if (!running.server) return;
            const ownedServer = running.server;
            const shutdown = async () => {
              await ownedServer.close();
              process.exit(0);
            };
            process.once("SIGINT", () => void shutdown());
            process.once("SIGTERM", () => void shutdown());
            return;
          }

          const explicitDir = dir ?? globalOpts.dir;
          const targetDir = explicitDir ?? findThoughtchainWorkspaceRoot(process.cwd()) ?? undefined;
          let ownedServerRef: { close: () => Promise<void> } | undefined;
          const shutdown = async () => {
            await ownedServerRef?.close();
            process.exit(0);
          };
          const running = await ensureHubService({
            dir: targetDir,
            port: parsedPort,
            webDistDir: opts.webDist,
            onShutdownRequested: () => void shutdown()
          });
          ownedServerRef = running.server;

          printJson({
            ok: true,
            mode: "hub",
            host: running.host,
            port: running.port,
            url: running.url,
            hubUrl: running.hubUrl,
            mcpUrl: running.mcpUrl,
            reused: running.reused,
            pid: running.pid,
            webAssets: running.webAssets ?? null,
            ...(running.workspace ? { workspace: running.workspace } : {}),
            ...(running.workspaceId ? { workspaceId: running.workspaceId } : {}),
            ...(running.workspaceUrl ? { workspaceUrl: running.workspaceUrl } : {}),
            ...(running.workspaceMcpUrl ? { workspaceMcpUrl: running.workspaceMcpUrl } : {}),
            registeredWorkspaces: running.registeredWorkspaces
          });

          if (!running.server) return;
          process.once("SIGINT", () => void shutdown());
          process.once("SIGTERM", () => void shutdown());
        } catch (err) {
          printJson({
            ok: false,
            ...(err instanceof WorkspaceRegistryError ? { code: err.code, hint: err.hint } : {}),
            error: err instanceof Error ? err.message : String(err)
          });
          process.exitCode = 1;
        }
      }
    );

  // ── Multi-Workspace Registry & Global Hub commands ───────────────────────
  const workspaceCmd = program
    .command("workspace")
    .description("Manage workspaces registered in the global tchain Hub (~/.tchain/workspaces.json)");

  workspaceCmd
    .command("list")
    .description("List all registered workspaces with path validity, graph count, and pending patch count")
    .action(() => {
      try {
        const tchainHome = getTchainHome();
        const registry = readRegistry(tchainHome);
        const workspaces = registry.workspaces.map((entry) => {
          const exists = fs.existsSync(entry.root) && hasThoughtchainDir(entry.root);
          const graphs = exists ? listWorkspaceGraphs(entry.root) : [];
          const pending = exists ? listPendingPatches(entry.root) : [];
          return {
            id: entry.id,
            name: entry.name,
            root: entry.root,
            exists,
            pinned: Boolean(entry.pinned),
            graphCount: graphs.length,
            errorGraphCount: graphs.filter((g) => !g.valid).length,
            pendingPatchCount: pending.length,
            addedAt: entry.addedAt,
            ...(entry.lastOpenedAt ? { lastOpenedAt: entry.lastOpenedAt } : {})
          };
        });
        printJson({
          ok: true,
          tchainHome,
          defaultWorkspaceId: registry.defaultWorkspaceId ?? workspaces[0]?.id ?? null,
          count: workspaces.length,
          workspaces
        });
      } catch (err) {
        printJson({
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        });
        process.exitCode = 1;
      }
    });

  workspaceCmd
    .command("add [dir]")
    .description("Register a workspace directory into the global Hub")
    .option("--name <alias>", "Custom display name for the workspace")
    .option("--pin", "Pin the workspace to top and keep its watcher prioritized")
    .option("--init", "Initialize .thoughtchain/ if missing")
    .option("--default", "Set as the default workspace")
    .action(
      async (
        dir: string | undefined,
        opts: { name?: string; pin?: boolean; init?: boolean; default?: boolean }
      ) => {
        const globalOpts = program.opts<{ dir?: string }>();
        const target = dir ?? globalOpts.dir ?? process.cwd();
        try {
          const hubStatus = await getHubStatus();
          if (hubStatus.running && hubStatus.healthy && hubStatus.port) {
            const res = await fetch(`http://127.0.0.1:${hubStatus.port}/api/workspaces`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                path: path.resolve(target),
                ...(opts.name ? { name: opts.name } : {}),
                ...(opts.pin ? { pinned: true } : {}),
                ...(opts.init ? { initIfMissing: true } : {}),
                ...(opts.default ? { setDefault: true } : {})
              }),
              signal: AbortSignal.timeout(3000)
            });
            const body = (await res.json()) as Record<string, unknown>;
            if (!res.ok || !body.ok) {
              printJson({
                ok: false,
                code: body.code ?? "WORKSPACE_REGISTER_ERROR",
                error: body.message ?? `HTTP ${res.status}`,
                ...(body.hint ? { hint: body.hint } : {})
              });
              process.exitCode = 1;
              return;
            }
            const ws = body.workspace as { id: string; root: string };
            printJson({
              ok: true,
              created: body.created,
              workspace: ws,
              hubUrl: hubStatus.hubUrl,
              workspaceUrl: `${hubStatus.hubUrl}?workspace=${encodeURIComponent(ws.id)}`
            });
            return;
          }

          const result = await registerWorkspace(target, {
            name: opts.name,
            pinned: opts.pin,
            initIfMissing: opts.init,
            setDefault: opts.default,
            touchLastOpened: true
          });
          printJson({
            ok: true,
            created: result.created,
            workspace: result.entry
          });
        } catch (err) {
          printJson({
            ok: false,
            ...(err instanceof WorkspaceRegistryError ? { code: err.code, hint: err.hint } : {}),
            error: err instanceof Error ? err.message : String(err)
          });
          process.exitCode = 1;
        }
      }
    );

  workspaceCmd
    .command("remove <idOrDir>")
    .description("Unregister a workspace from the global Hub (never deletes files on disk)")
    .action(async (idOrDir: string) => {
      try {
        const result = await removeWorkspaceEntry(idOrDir);
        const hubStatus = await getHubStatus();
        if (hubStatus.running && hubStatus.healthy && hubStatus.port) {
          // Best-effort immediate sync in case watcher hasn't fired yet
          await fetch(
            `http://127.0.0.1:${hubStatus.port}/api/workspaces/${encodeURIComponent(result.removed.id)}`,
            { method: "DELETE", signal: AbortSignal.timeout(1500) }
          ).catch(() => {});
        }
        printJson({
          ok: true,
          removed: result.removed,
          defaultWorkspaceId: result.registry.defaultWorkspaceId ?? null,
          count: result.registry.workspaces.length
        });
      } catch (err) {
        printJson({
          ok: false,
          ...(err instanceof WorkspaceRegistryError ? { code: err.code } : {}),
          error: err instanceof Error ? err.message : String(err)
        });
        process.exitCode = 1;
      }
    });

  const hubCmd = program
    .command("hub")
    .description("Inspect or stop the global tchain Local Hub");

  hubCmd
    .command("status")
    .description("Show global Hub PID, port, health, frontend buildId, and managed workspace count")
    .action(async () => {
      try {
        const status = await getHubStatus();
        printJson({ ok: true, ...status });
      } catch (err) {
        printJson({
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        });
        process.exitCode = 1;
      }
    });

  hubCmd
    .command("stop")
    .description("Gracefully stop the global Hub and clean up ~/.tchain/hub.json")
    .action(async () => {
      try {
        const result = await stopHubService();
        printJson({ ok: true, ...result });
      } catch (err) {
        printJson({
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        });
        process.exitCode = 1;
      }
    });

  // ── Phase 2: MCP stdio server (PRD §7.4 / §7.5) ──────────────────────────
  program
    .command("mcp [dir]")
    .description("Start a private stdio MCP subprocess; for shared use, connect to tchain serve's /mcp URL")
    .action(async (dir?: string) => {
      const globalOpts = program.opts<{ dir?: string }>();
      const workspace = resolveWorkspaceRoot(dir ?? globalOpts.dir);
      await runMcpStdioServer(workspace);
    });

  // ── Phase 2: Patch commands (PRD §7.4) ───────────────────────────────────
  const patchCmd = program
    .command("patch")
    .description("Propose, inspect, apply, or reject graph change patches");

  patchCmd
    .command("propose <graph>")
    .description("Validate and submit a patch proposal from a JSON file")
    .requiredOption("-f, --file <patch.json>", "Path to JSON file containing patch or ops[]")
    .option("-t, --title <title>", "Override patch title")
    .option("-r, --rationale <rationale>", "Override patch rationale")
    .option("-a, --author <author>", "Override patch author")
    .option("--supersedes <ids>", "Comma-separated pending patch IDs to replace")
    .option("--allow-overlap", "Explicitly allow overlapping pending proposals")
    .action(
      async (
        graphArg: string,
        opts: { file: string; title?: string; rationale?: string; author?: string; supersedes?: string; allowOverlap?: boolean }
      ) => {
        const globalOpts = program.opts<{ dir?: string }>();
        const workspace = resolveWorkspaceRoot(globalOpts.dir);
        const filePath = path.resolve(opts.file);
        const parsed = readJsonFile(filePath);
        if (!parsed.ok) {
          printJson({ ok: false, code: "JSON_PARSE_ERROR", error: parsed.error });
          process.exitCode = 1;
          return;
        }

        let ops: Op[];
        let title = opts.title;
        let rationale = opts.rationale;
        let author = opts.author;
        let fileSupersedes: unknown;
        let fileAllowOverlap: unknown;
        let recordPlan: unknown;

        if (Array.isArray(parsed.data)) {
          ops = parsed.data as Op[];
        } else if (parsed.data && typeof parsed.data === "object") {
          const obj = parsed.data as Record<string, unknown>;
          if (obj.recordPlan !== undefined && (hasPrivateLocator(obj) ||
              (obj.graphId !== undefined && obj.graphId !== graphArg))) {
            printJson({ ok: false, code: "INVALID_PATCH_FILE", error: "含不可共享的字段、定位或图谱不匹配" });
            process.exitCode = 1;
            return;
          }
          if (!Array.isArray(obj.ops)) {
            printJson({
              ok: false,
              code: "INVALID_PATCH_FILE",
              error: "Patch JSON must be an ops[] array or an object with an ops[] array"
            });
            process.exitCode = 1;
            return;
          }
          ops = obj.ops as Op[];
          title = title ?? (typeof obj.title === "string" ? obj.title : undefined);
          rationale =
            rationale ?? (typeof obj.rationale === "string" ? obj.rationale : undefined);
          author = author ?? (typeof obj.author === "string" ? obj.author : undefined);
          fileSupersedes = obj.supersedes;
          fileAllowOverlap = obj.allowOverlap;
          recordPlan = obj.recordPlan;
        } else {
          printJson({ ok: false, code: "INVALID_PATCH_FILE", error: "Invalid JSON root" });
          process.exitCode = 1;
          return;
        }

        const governance = z.object({
          supersedes: z.array(z.string().min(1)).optional(),
          allowOverlap: z.boolean().optional()
        }).safeParse({
          supersedes: opts.supersedes !== undefined ? opts.supersedes.split(",").map((id) => id.trim()) : fileSupersedes,
          allowOverlap: opts.allowOverlap ?? fileAllowOverlap
        });
        if (!governance.success) {
          printJson({ ok: false, code: "INVALID_PATCH_FILE", error: governance.error.message });
          process.exitCode = 1;
          return;
        }
        try {
          const result = await proposePatch({
            workspaceRoot: workspace,
            graphId: graphArg,
            title: title ?? path.basename(filePath, path.extname(filePath)),
            rationale: rationale ?? "",
            author: author ?? "cli",
            ...governance.data,
            recordPlan: recordPlan === undefined ? undefined : parseRecordPlan(recordPlan),
            ops
          });
          printJson({
            ok: true,
            patchId: result.patch.id,
            ...(result.patch.recordPlan ? {
              state: result.patch.state, deduplicated: !!result.deduplicated,
              resolved: resolveRecordPlan(result.patch.graphId, result.patch.recordPlan)
            } : {}),
            graphId: result.patch.graphId,
            baseHash: result.patch.baseHash,
            file: result.relFile,
            summary: result.summary,
            supersededPatchIds: result.supersededPatchIds,
            pendingCount: result.pendingCount,
            warnings: result.patch.diagnostics
          });
        } catch (err) {
          if (err instanceof PendingPatchOverlapError) {
            printJson({ ok: false, code: err.code, error: err.message, overlaps: err.overlaps, hint: err.hint });
          } else if (err instanceof ApplyError) {
            printJson({
              ok: false,
              code: err.diagnostics.some((d) => d.code === "INVALID_SUPERSEDES") ? "INVALID_SUPERSEDES" : "VALIDATION_ERROR",
              error: err.message,
              diagnostics: err.diagnostics
            });
          } else {
            printJson({
              ok: false,
              code: err instanceof NotFoundError ? "GRAPH_NOT_FOUND" : "PROPOSE_ERROR",
              error: err instanceof Error ? err.message : String(err)
            });
          }
          process.exitCode = 1;
        }
      }
    );

  patchCmd
    .command("list [graph]")
    .description("List pending patch proposals in the workspace")
    .action((graphArg?: string) => {
      const globalOpts = program.opts<{ dir?: string }>();
      const workspace = resolveWorkspaceRoot(globalOpts.dir);
      const pending = listPendingPatches(workspace, graphArg);
      printJson({
        ok: true,
        workspace,
        count: pending.length,
        patches: pending.map((r) => ({
          id: r.patch.id,
          graphId: r.patch.graphId,
          title: r.patch.title,
          author: r.patch.author,
          state: r.patch.state,
          createdAt: r.patch.createdAt,
          file: r.relFile,
          opCount: r.patch.ops.length,
          ...(r.patch.recordPlan ? {
            recordCount: r.patch.recordPlan.records.length,
            records: r.patch.recordPlan.records.map((record, i) => ({
              index: r.patch.ops.length + i, id: r.evaluation?.records?.[i]?.id,
              type: record.type, source: record.source, statement: record.statement, targets: record.targets,
              conflict: r.evaluation?.records?.[i]?.conflictReason
            })),
            groups: r.patch.recordPlan.groups,
            upgradeToV2: r.evaluation?.upgradeToV2
          } : {}),
          touchedNodeIds: r.touched.nodeIds,
          touchedEdgeKeys: r.touched.edgeKeys,
          overlappingPatchIds: r.overlap.overlappingPatchIds,
          overlappingNodeIds: r.overlap.overlappingNodeIds,
          isStale: r.evaluation?.isStale ?? false,
          conflictCount: r.evaluation?.conflictCount ?? 0,
          summary: r.evaluation?.summary
        }))
      });
    });

  patchCmd
    .command("show <patchId>")
    .description("Show full details and conflict evaluation of a patch")
    .action((patchId: string) => {
      const globalOpts = program.opts<{ dir?: string }>();
      const workspace = resolveWorkspaceRoot(globalOpts.dir);
      const rec = findPatchRecord(workspace, patchId);
      if (!rec) {
        printJson({ ok: false, code: "PATCH_NOT_FOUND", error: `Patch not found: ${patchId}` });
        process.exitCode = 1;
        return;
      }

      let evaluation = null;
      if (!rec.archived) {
        try {
          const loaded = readValidatedGraph(workspace, rec.patch.graphId);
          evaluation = evaluatePatchAgainstGraph(loaded.graph, rec.patch, {
            fileExists: makeFileExistsChecker(workspace),
            resolveLinkedGraph: makeLinkedGraphResolver(workspace)
          });
        } catch {
          evaluation = null;
        }
      }

      printJson({
        ok: true,
        archived: rec.archived,
        file: path.relative(workspace, rec.filePath).replace(/\\/g, "/"),
        patch: rec.patch,
        evaluation
      });
    });

  patchCmd
    .command("apply <patchId>")
    .description("Apply a patch (full selection for record plans, otherwise all non-conflicted ops)")
    .option("--only <indices>", "0-based indices, graph ops then records. Select complete groups and prerequisites.")
    .option("--records-only", "Apply all proposed records and defer graph changes. Archives the proposal.")
    .action(async (patchId: string, opts: { only?: string; recordsOnly?: boolean }) => {
      const globalOpts = program.opts<{ dir?: string }>();
      const workspace = resolveWorkspaceRoot(globalOpts.dir);

      let only: number[] | undefined;
      if (opts.only !== undefined) {
        const parts = opts.only.split(",").map((s) => s.trim());
        const nums = parts.map(Number);
        if (opts.recordsOnly || parts.some(p => !/^\d+$/.test(p)) || nums.some(n => !Number.isSafeInteger(n))) {
          printJson({
            ok: false,
            code: "INVALID_ONLY",
            error: "Use --records-only or --only with comma-separated non-negative integer indices"
          });
          process.exitCode = 1;
          return;
        }
        only = nums;
      }

      try {
        const result = await applyPatchById({
          workspaceRoot: workspace,
          patchId,
          recordsOnly: opts.recordsOnly,
          only
        });
        printJson({
          ok: true,
          patchId: result.patch.id,
          state: result.patch.state,
          graphId: result.patch.graphId,
          hash: result.hash,
          appliedIndices: result.appliedIndices,
          ...(result.patch.recordPlan ? {
            application: result.graph.applications?.find(a => a.patchId === result.patch.id)
          } : {}),
          skippedIndices: result.skippedIndices,
          savedRev: result.savedRev,
          newlyUnlockedNodes: result.newlyUnlockedNodes,
          warnings: result.warnings
        });
      } catch (err) {
        if (err instanceof ApplyError) {
          printJson({
            ok: false,
            code: "VALIDATION_ERROR",
            error: err.message,
            diagnostics: err.diagnostics
          });
        } else {
          printJson({
            ok: false,
            code: err instanceof NotFoundError ? "PATCH_NOT_FOUND" : "APPLY_ERROR",
            error: err instanceof Error ? err.message : String(err)
          });
        }
        process.exitCode = 1;
      }
    });

  patchCmd
    .command("reject <patchId>")
    .description("Reject a pending patch and move it to patches/archive/")
    .action(async (patchId: string) => {
      const globalOpts = program.opts<{ dir?: string }>();
      const workspace = resolveWorkspaceRoot(globalOpts.dir);
      try {
        const patch = await rejectPatchById(workspace, patchId);
        printJson({
          ok: true,
          patchId: patch.id,
          state: patch.state,
          graphId: patch.graphId
        });
      } catch (err) {
        printJson({
          ok: false,
          code: err instanceof NotFoundError ? "PATCH_NOT_FOUND" : "REJECT_ERROR",
          error: err instanceof Error ? err.message : String(err)
        });
        process.exitCode = 1;
      }
    });

  // ── Phase 2: History & Rollback commands (PRD §7.4) ──────────────────────
  program
    .command("history <graph>")
    .description("List saved history snapshots for a graph")
    .action((graphArg: string) => {
      const globalOpts = program.opts<{ dir?: string }>();
      const workspace = resolveWorkspaceRoot(globalOpts.dir);
      const entries = readHistoryIndex(workspace, graphArg);
      printJson({
        ok: true,
        workspace,
        graphId: graphArg,
        count: entries.length,
        entries
      });
    });

  program
    .command("rollback <graph> <rev>")
    .description("Rollback a graph to a previous snapshot revision (reversible)")
    .action(async (graphArg: string, revRaw: string) => {
      const globalOpts = program.opts<{ dir?: string }>();
      const workspace = resolveWorkspaceRoot(globalOpts.dir);
      const rev = Number.parseInt(revRaw.replace(/^rev-?/i, ""), 10);
      if (!Number.isInteger(rev) || rev <= 0) {
        printJson({
          ok: false,
          code: "INVALID_REV",
          error: `Invalid revision number: ${revRaw}`
        });
        process.exitCode = 1;
        return;
      }

      try {
        const result = await rollbackGraph({
          workspaceRoot: workspace,
          graphId: graphArg,
          rev
        });
        printJson({
          ok: true,
          graphId: graphArg,
          rolledBackToRev: result.rolledBackToRev,
          savedRev: result.savedRev,
          restoredPatchIds: result.restoredPatchIds,
          hash: result.hash,
          warnings: result.warnings
        });
      } catch (err) {
        printJson({
          ok: false,
          code: err instanceof NotFoundError ? "REV_NOT_FOUND" : "ROLLBACK_ERROR",
          error: err instanceof Error ? err.message : String(err)
        });
        process.exitCode = 1;
      }
    });

  // ── Agent Session Runtime Hooks (P1: silent observer + idempotent installer) ──
  const parseAgentsList = (raw?: string): { ok: true; agents: AgentKind[] } | { ok: false; error: string } => {
    if (!raw || !raw.trim()) {
      return { ok: true, agents: [...ALL_HOOK_AGENTS] };
    }
    const parts = raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const out: AgentKind[] = [];
    for (const part of parts) {
      const parsed = AgentKindSchema.safeParse(part);
      if (!parsed.success) {
        return {
          ok: false,
          error: `Unsupported agent "${part}". Expected one of: ${ALL_HOOK_AGENTS.join(", ")}`
        };
      }
      if (!out.includes(parsed.data)) out.push(parsed.data);
    }
    return { ok: true, agents: out.length > 0 ? out : [...ALL_HOOK_AGENTS] };
  };

  program
    .command("hook")
    .description("Silent bypass hook collector for Coding Agents (reads stdin JSON, writes zero stdout)")
    .option("--agent <agent>", "Agent kind: codex | agy | claude")
    .action(async (opts: { agent?: string }) => {
      try {
        const parsedAgent = AgentKindSchema.safeParse((opts.agent ?? "").trim().toLowerCase());
        if (!parsedAgent.success) return;
        if (process.stdin.isTTY) return;

        const chunks: Buffer[] = [];
        for await (const chunk of process.stdin) {
          chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
        }
        const rawText = Buffer.concat(chunks).toString("utf8");
        await processHookStdin(parsedAgent.data, rawText);
      } catch {
        // Pure bypass guarantee: never output to stdout/stderr or exit non-zero
      }
    });

  const hooksCmd = program
    .command("hooks")
    .description("Install, inspect, or remove tchain silent observer hooks for Codex, Antigravity, and Claude Code");

  hooksCmd
    .command("install")
    .description("Idempotently merge tchain hooks into agent hook configs without overwriting third-party hooks")
    .option("--agents <list>", "Comma-separated agents (codex,agy,claude)", "codex,agy,claude")
    .option("--cli-path <path>", "Explicit path to tchain cli.js")
    .action(async (opts: { agents?: string; cliPath?: string }) => {
      const parsed = parseAgentsList(opts.agents);
      if (!parsed.ok) {
        printJson({ ok: false, code: "INVALID_AGENTS", error: parsed.error });
        process.exitCode = 1;
        return;
      }
      try {
        const results = await installHooks({
          agents: parsed.agents,
          cliPath: opts.cliPath
        });
        printJson({ ok: true, results });
      } catch (err) {
        printJson({
          ok: false,
          code: "HOOKS_INSTALL_ERROR",
          error: err instanceof Error ? err.message : String(err)
        });
        process.exitCode = 1;
      }
    });

  hooksCmd
    .command("uninstall")
    .description("Remove only tchain hook entries while preserving all third-party hooks")
    .option("--agents <list>", "Comma-separated agents (codex,agy,claude)", "codex,agy,claude")
    .action(async (opts: { agents?: string }) => {
      const parsed = parseAgentsList(opts.agents);
      if (!parsed.ok) {
        printJson({ ok: false, code: "INVALID_AGENTS", error: parsed.error });
        process.exitCode = 1;
        return;
      }
      try {
        const results = await uninstallHooks({ agents: parsed.agents });
        printJson({ ok: true, results });
      } catch (err) {
        printJson({
          ok: false,
          code: "HOOKS_UNINSTALL_ERROR",
          error: err instanceof Error ? err.message : String(err)
        });
        process.exitCode = 1;
      }
    });

  hooksCmd
    .command("status")
    .description("Check hook configuration status and last reported session time per agent")
    .option("--agents <list>", "Comma-separated agents (codex,agy,claude)", "codex,agy,claude")
    .action((opts: { agents?: string }) => {
      const parsed = parseAgentsList(opts.agents);
      if (!parsed.ok) {
        printJson({ ok: false, code: "INVALID_AGENTS", error: parsed.error });
        process.exitCode = 1;
        return;
      }
      try {
        const status = getHooksStatus({ agents: parsed.agents });
        printJson({ ok: true, agents: status });
      } catch (err) {
        printJson({
          ok: false,
          code: "HOOKS_STATUS_ERROR",
          error: err instanceof Error ? err.message : String(err)
        });
        process.exitCode = 1;
      }
    });

  return program;
}

// Run CLI when invoked directly
const isMain =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("cli.js") || process.argv[1].endsWith("cli.ts"));

if (isMain) {
  createProgram().parse(process.argv);
}
