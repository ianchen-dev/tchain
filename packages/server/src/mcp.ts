import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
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
  DecouplingBriefError,
  findPlanAttachmentNodeIds,
  getGraphOverview,
  OpSchema,
  PlanningBriefError,
  searchNodes,
  summarizeOps,
  StatusSchema
} from "@tchain/core";
import { listWorkspaceGraphs } from "./store.js";
import {
  listPendingPatches,
  loadWorkspaceValidGraphs,
  NotFoundError,
  PendingPatchOverlapError,
  proposePatch,
  readValidatedGraph
} from "./storage.js";
import { inspectPlanDoc, resolveWorkspaceRoot } from "./workspace.js";

function jsonTextResult(payload: unknown, isError = false) {
  return {
    content: [
      {
        type: "text" as const,
        text: `${JSON.stringify(payload, null, 2)}\n`
      }
    ],
    ...(isError ? { isError: true } : {})
  };
}

const TCHAIN_MCP_INSTRUCTIONS = [
  "tchain 是本地优先的思维链决策工作台。常用工作流路由：",
  "1. 询问任务优先级、执行顺序、先做什么或制定推进计划 → 先调用 get_planning_brief 获取确定性拓扑素材与标准落盘规约（不改图，剧本写入 .thoughtchain/plans/<graphId>.md，随 Git 同步，首次通过 propose_graph_patch 挂到根节点 attachments，后续重排直接覆写 .md）。",
  "2. 询问工作区或图谱还有什么任务可以解耦、如何打破串行瓶颈、拆出多人或多 Agent 并行分支 → 先调用 get_decoupling_brief（省略 graphId 时扫描全工作区拥堵度）。严格执行两阶段人机协作：第一阶段先输出结构化《任务与架构解耦提案》（含边级两问测试、三要素、每条改边提案紧邻附带改前/改后两张局部 Mermaid `flowchart LR` 对照图与保留卡点；提及节点须附带标题）供用户审阅，严禁未经确认直接调用 propose_graph_patch；用户同意后再提交 Patch。",
  "3. 调研或推进单个具体节点 → 调用 get_node_context 获取 6 段裁剪上下文。",
  "4. 整理周报、近期进展或卡点复盘 → 调用 get_graph_activity。",
  "5. 修改图谱结构、状态、结论或附件 → 必须调用 propose_graph_patch，不要直接编辑 .tgraph.json。",
  "6. 目标图谱已有待审 Patch 时，提交前先调用 list_pending_patches 检查重叠；迭代取代未审旧案时用 supersedes 原子替代。仅确需分别审查重叠提案时传 allowOverlap: true。每次提交成功后，在回复末尾简短提醒用户前往工作台审查。"
].join("\n");

/**
 * Creates the ThoughtChain MCP Server with 9 tools:
 * 8 read-only discovery/compiler tools + 1 patch-only proposal tool,
 * plus native MCP instructions and `plan_execution` / `decouple_tasks` prompts.
 * Deliberately exposes NO direct graph write tool.
 */
export function createThoughtChainMcpServer(workspaceDir?: string): McpServer {
  const workspaceRoot = resolveWorkspaceRoot(workspaceDir);
  const pendingSummary = (graphId: string) => {
    const pending = listPendingPatches(workspaceRoot, graphId);
    return pending.length ? { count: pending.length, items: pending.map(({ patch, touched }) => ({
      id: patch.id, title: patch.title, createdAt: patch.createdAt, touchedNodeIds: touched.nodeIds
    })) } : undefined;
  };

  const server = new McpServer(
    {
      name: "tchain",
      version: "0.1.0"
    },
    {
      instructions: TCHAIN_MCP_INSTRUCTIONS
    }
  );

  // 1. list_graphs
  server.tool(
    "list_graphs",
    "列出当前工作区的所有思维链图谱及其元数据、当前哈希、状态计数、焦点节点列表和待审 Patch 数量。修改图谱请调用 propose_graph_patch，不要直接编辑 .tgraph.json。",
    {},
    async () => {
      const graphs = listWorkspaceGraphs(workspaceRoot);
      const pendingPatches = listPendingPatches(workspaceRoot);
      const pendingByGraph = new Map<string, number>();
      for (const rec of pendingPatches) {
        pendingByGraph.set(
          rec.patch.graphId,
          (pendingByGraph.get(rec.patch.graphId) ?? 0) + 1
        );
      }

      return jsonTextResult({
        ok: true,
        workspaceRoot,
        graphs: graphs.map((g) => ({
          ...g,
          pendingPatchCount: pendingByGraph.get(g.id) ?? 0
        }))
      });
    }
  );

  // 2. get_graph_overview
  server.tool(
    "get_graph_overview",
    "获取指定图谱的顶层结构概览、关键决策/里程碑、当前进行中与下一步焦点分支、已搁置路线与已否决节点。修改图谱请调用 propose_graph_patch，不要直接编辑 .tgraph.json。",
    {
      graphId: z.string().min(1).describe("图谱 ID（如 announcement-pipeline）"),
      maxDepth: z
        .number()
        .int()
        .min(0)
        .max(10)
        .optional()
        .describe("结构树展开深度，默认 2")
    },
    async ({ graphId, maxDepth }) => {
      try {
        const loaded = readValidatedGraph(workspaceRoot, graphId);
        const overview = getGraphOverview(loaded.graph, maxDepth ?? 2);
        const pendingPatches = pendingSummary(loaded.graph.id);
        return jsonTextResult({ ok: true, overview, ...(pendingPatches ? { pendingPatches } : {}) });
      } catch (err) {
        return jsonTextResult(
          {
            ok: false,
            code: err instanceof NotFoundError ? "GRAPH_NOT_FOUND" : "GRAPH_ERROR",
            message: err instanceof Error ? err.message : String(err)
          },
          true
        );
      }
    }
  );

  // 3. get_node_context
  server.tool(
    "get_node_context",
    "上下文编译器：为指定节点生成固定 6 段裁剪上下文包（①全局目标 ②决策来路 ③避坑约束 ④可恢复路线 ⑤当前任务与邻接节点 ⑥关联证据路径），默认输出 Markdown。修改图谱请调用 propose_graph_patch，不要直接编辑 .tgraph.json。",
    {
      graphId: z.string().min(1).describe("图谱 ID"),
      nodeId: z.string().min(1).describe("目标节点 ID（如 K3）"),
      format: z
        .enum(["md", "json"])
        .optional()
        .describe("输出格式：md（默认，省 token）或 json"),
      maxTokens: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("最大估算 token 数；超出时按 ⑥ → ④ → ② 顺序裁剪")
    },
    async ({ graphId, nodeId, format, maxTokens }) => {
      try {
        const loaded = readValidatedGraph(workspaceRoot, graphId);
        const compiled = compileContext(loaded.graph, nodeId, {
          format: format ?? "md",
          maxTokens
        });
        const pendingPatches = pendingSummary(loaded.graph.id);
        if (compiled.format === "md") {
          const touching = pendingPatches?.items.filter((item) => item.touchedNodeIds.includes(nodeId));
          const notice = !pendingPatches ? "" : touching?.length
            ? `⚠️ 注意：当前节点 ${nodeId} 已被待审提案 ${touching.map((item) => item.id).join("、")} 涉及；修改前请调用 list_pending_patches 确认。\n\n`
            : `当前图谱共有 ${pendingPatches.count} 份待审提案，修改前可调用 list_pending_patches 确认。\n\n`;
          return {
            content: [{ type: "text" as const, text: notice + compiled.text }]
          };
        }
        return jsonTextResult({
          ok: true,
          estimatedTokens: compiled.estimatedTokens,
          data: compiled.data,
          ...(pendingPatches ? { pendingPatches } : {})
        });
      } catch (err) {
        return jsonTextResult(
          {
            ok: false,
            code: err instanceof NotFoundError ? "GRAPH_NOT_FOUND" : "CONTEXT_ERROR",
            message: err instanceof Error ? err.message : String(err)
          },
          true
        );
      }
    }
  );

  // 4. search_nodes
  server.tool(
    "search_nodes",
    "按关键词（匹配 ID/标题/说明/结论/状态备注/指标/附件）和可选状态检索图谱节点。修改图谱请调用 propose_graph_patch，不要直接编辑 .tgraph.json。",
    {
      graphId: z.string().min(1).describe("图谱 ID"),
      query: z.string().default("").describe("搜索关键词（多个词以空格分隔）"),
      status: StatusSchema.optional().describe("可选：按有效状态或显式状态过滤")
    },
    async ({ graphId, query, status }) => {
      try {
        const loaded = readValidatedGraph(workspaceRoot, graphId);
        const hits = searchNodes(loaded.graph, query, status);
        return jsonTextResult({
          ok: true,
          graphId: loaded.graph.id,
          count: hits.length,
          hits
        });
      } catch (err) {
        return jsonTextResult(
          {
            ok: false,
            code: err instanceof NotFoundError ? "GRAPH_NOT_FOUND" : "SEARCH_ERROR",
            message: err instanceof Error ? err.message : String(err)
          },
          true
        );
      }
    }
  );

  // 5. get_graph_activity
  server.tool(
    "get_graph_activity",
    "时间维度的活动简报 / 周报素材编译器。按节点 createdAt / updatedAt / statusChangedAt 提取指定时间窗内的完成、推进、阻塞/搁置/否决与新增节点，并附带当前持续阻塞、无更新进行中节点及下一步就绪前沿；省略 graphId 时自动汇总工作区全部图谱。修改图谱请调用 propose_graph_patch，不要直接编辑 .tgraph.json。",
    {
      graphId: z.string().min(1).optional().describe("可选，图谱 ID；省略时自动汇总工作区所有有效图谱"),
      since: z
        .string()
        .optional()
        .describe("起始时间表达式，默认 7d（支持 24h/7d/4w、this-week、last-week、YYYY-MM-DD、ISO-8601）"),
      until: z.string().optional().describe("结束时间表达式，默认当前时刻（支持 YYYY-MM-DD 或 ISO-8601）"),
      format: z.enum(["md", "json"]).optional().describe("输出格式：md（默认，省 token）或 json"),
      maxTokens: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("最大估算 token 数；超出时按 ⑥ → ④ → ⑤(进行中) → ② 顺序裁剪"),
      includeNext: z.boolean().optional().describe("是否包含「⑥ 下一步就绪前沿」，默认 true")
    },
    async ({ graphId, since, until, format, maxTokens, includeNext }) => {
      try {
        const opts = {
          since,
          until,
          format: format ?? ("md" as const),
          maxTokens,
          includeNext: includeNext ?? true
        };
        if (graphId) {
          const loaded = readValidatedGraph(workspaceRoot, graphId);
          const compiled = compileActivity(loaded.graph, opts);
          if (compiled.format === "md") {
            return {
              content: [{ type: "text" as const, text: compiled.text }]
            };
          }
          return jsonTextResult({
            ok: true,
            estimatedTokens: compiled.estimatedTokens,
            data: compiled.data
          });
        }

        const { graphs, skipped } = loadWorkspaceValidGraphs(workspaceRoot);
        const compiled = compileWorkspaceActivity(graphs, {
          ...opts,
          skippedGraphs: skipped
        });
        if (compiled.format === "md") {
          return {
            content: [{ type: "text" as const, text: compiled.text }]
          };
        }
        return jsonTextResult({
          ok: true,
          estimatedTokens: compiled.estimatedTokens,
          data: compiled.data
        });
      } catch (err) {
        if (err instanceof ActivityTimeRangeError) {
          return jsonTextResult(
            {
              ok: false,
              code: err.code,
              message: err.message,
              hint: err.hint
            },
            true
          );
        }
        if (err instanceof ApplyError) {
          return jsonTextResult(
            {
              ok: false,
              code: "VALIDATION_ERROR",
              message: err.message,
              diagnostics: err.diagnostics
            },
            true
          );
        }
        return jsonTextResult(
          {
            ok: false,
            code: err instanceof NotFoundError ? "GRAPH_NOT_FOUND" : "ACTIVITY_ERROR",
            message: err instanceof Error ? err.message : String(err)
          },
          true
        );
      }
    }
  );

  // 6. get_planning_brief
  server.tool(
    "get_planning_brief",
    "执行排期素材与规约编译器（只读）。当用户询问图谱的任务优先级、执行顺序、先做什么或制定推进计划时，必须优先调用本工具。确定性提取指定图谱（或子树）的未完成任务、DAG 依赖边、全图就绪前沿、阻塞项、下游解锁力与关键路径深度，默认附带标准排期与 .thoughtchain/plans/<graphId>.md 落盘/挂载规约。修改图谱请调用 propose_graph_patch，不要直接编辑 .tgraph.json。",
    {
      graphId: z.string().min(1).describe("图谱 ID（如 announcement-source-replacement）"),
      nodeId: z
        .string()
        .min(1)
        .optional()
        .describe("可选：限定某容器子树范围（省略时编译全图）"),
      format: z
        .enum(["md", "json"])
        .optional()
        .describe("输出格式：md（默认，省 token）或 json"),
      maxTokens: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("最大估算 token 数；超出时按低优先级依次裁剪"),
      includeGuide: z
        .boolean()
        .optional()
        .describe("是否附带「⑥ 排期与落盘规约」，默认 true")
    },
    async ({ graphId, nodeId, format, maxTokens, includeGuide }) => {
      try {
        const loaded = readValidatedGraph(workspaceRoot, graphId);
        const planDocMeta = inspectPlanDoc(workspaceRoot, loaded.graph.id);
        const compiled = compilePlanningBrief(loaded.graph, {
          scopeNodeId: nodeId,
          format: format ?? "md",
          maxTokens,
          includeGuide: includeGuide ?? true,
          planDoc: planDocMeta
        });
        const planDoc = {
          ...planDocMeta,
          attachedNodeIds: findPlanAttachmentNodeIds(loaded.graph)
        };
        if (compiled.format === "md") {
          return {
            content: [{ type: "text" as const, text: compiled.text }]
          };
        }
        return jsonTextResult({
          ok: true,
          estimatedTokens: compiled.estimatedTokens,
          planDoc,
          data: compiled.data
        });
      } catch (err) {
        if (err instanceof PlanningBriefError) {
          return jsonTextResult(
            {
              ok: false,
              code: err.code,
              message: err.message,
              hint: err.hint
            },
            true
          );
        }
        if (err instanceof ApplyError) {
          return jsonTextResult(
            {
              ok: false,
              code: "VALIDATION_ERROR",
              message: err.message,
              diagnostics: err.diagnostics
            },
            true
          );
        }
        return jsonTextResult(
          {
            ok: false,
            code: err instanceof NotFoundError ? "GRAPH_NOT_FOUND" : "PLAN_BRIEF_ERROR",
            message: err instanceof Error ? err.message : String(err)
          },
          true
        );
      }
    }
  );

  // 7. get_decoupling_brief
  server.tool(
    "get_decoupling_brief",
    "任务与架构解耦诊断编译器（只读）。当用户询问工作区或某图谱还有哪些任务可以解耦、如何打破串行瓶颈、拆出多人或多 Agent 并行分支、或审查过度耦合的依赖边时，必须优先调用本工具。省略 graphId 时扫描全工作区各图谱的串行拥堵度；指定 graphId 时确定性输出关键路径骨架、反事实瓶颈边增益、容器级大坝边、单点门神与独立支流画像，默认附带《解耦自审与两阶段提案规约》（先输出方案供人工审阅，确认后再调用 propose_graph_patch）。",
    {
      graphId: z
        .string()
        .min(1)
        .optional()
        .describe("可选：目标图谱 ID；省略时扫描全工作区各有效图谱的串行拥堵度"),
      nodeId: z
        .string()
        .min(1)
        .optional()
        .describe("可选：限定某容器子树范围（仅指定 graphId 时生效）"),
      format: z
        .enum(["md", "json"])
        .optional()
        .describe("输出格式：md（默认，省 token）或 json"),
      maxTokens: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("最大估算 token 数；超出时按低优先级依次裁剪"),
      topEdges: z
        .number()
        .int()
        .min(1)
        .max(30)
        .optional()
        .describe("高杠杆瓶颈边最多输出条数，默认 8（1..30）"),
      includeGuide: z
        .boolean()
        .optional()
        .describe("是否附带「⑦ 任务与架构解耦自审与两阶段提案规约」，默认 true")
    },
    async ({ graphId, nodeId, format, maxTokens, topEdges, includeGuide }) => {
      try {
        if (!graphId) {
          const { graphs, skipped } = loadWorkspaceValidGraphs(workspaceRoot);
          const pendingPatches = listPendingPatches(workspaceRoot);
          const pendingPatchCounts: Record<string, number> = {};
          for (const rec of pendingPatches) {
            pendingPatchCounts[rec.patch.graphId] =
              (pendingPatchCounts[rec.patch.graphId] ?? 0) + 1;
          }
          const compiled = compileWorkspaceDecouplingBrief(graphs, {
            format: format ?? "md",
            maxTokens,
            includeGuide: includeGuide ?? true,
            pendingPatchCounts,
            skippedGraphs: skipped
          });
          if (compiled.format === "md") {
            return {
              content: [{ type: "text" as const, text: compiled.text }]
            };
          }
          return jsonTextResult({
            ok: true,
            estimatedTokens: compiled.estimatedTokens,
            data: compiled.data
          });
        }

        const loaded = readValidatedGraph(workspaceRoot, graphId);
        const planDocMeta = inspectPlanDoc(workspaceRoot, loaded.graph.id);
        const compiled = compileDecouplingBrief(loaded.graph, {
          scopeNodeId: nodeId,
          format: format ?? "md",
          maxTokens,
          topEdges,
          includeGuide: includeGuide ?? true,
          planDoc: planDocMeta
        });
        const pendingPatches = pendingSummary(loaded.graph.id);
        if (compiled.format === "md") {
          const notice = pendingPatches
            ? `⚠️ 注意：当前图谱共有 ${pendingPatches.count} 份待审提案（${pendingPatches.items.map((item) => item.id).join("、")}）；在用户确认方案、准备提交解耦 Patch 前请先调用 list_pending_patches 确认重叠。\n\n`
            : "";
          return {
            content: [{ type: "text" as const, text: notice + compiled.text }]
          };
        }
        return jsonTextResult({
          ok: true,
          estimatedTokens: compiled.estimatedTokens,
          data: compiled.data,
          ...(pendingPatches ? { pendingPatches } : {})
        });
      } catch (err) {
        if (err instanceof DecouplingBriefError) {
          return jsonTextResult(
            {
              ok: false,
              code: err.code,
              message: err.message,
              hint: err.hint
            },
            true
          );
        }
        if (err instanceof ApplyError) {
          return jsonTextResult(
            {
              ok: false,
              code: "VALIDATION_ERROR",
              message: err.message,
              diagnostics: err.diagnostics
            },
            true
          );
        }
        return jsonTextResult(
          {
            ok: false,
            code: err instanceof NotFoundError ? "GRAPH_NOT_FOUND" : "DECOUPLING_BRIEF_ERROR",
            message: err instanceof Error ? err.message : String(err)
          },
          true
        );
      }
    }
  );

  // 8. list_pending_patches
  server.tool(
    "list_pending_patches",
    "列出工作区或指定图谱所有待审提案（最新在前），包含理由、触达节点/边、当前冲突评估、跨提案重叠关系与操作清单。修改前若已有待审提案，请先检查是否应融合并通过 supersedes 替代旧案。",
    {
      graphId: z.string().min(1).optional().describe("可选：仅列出指定图谱"),
      includeOps: z.boolean().optional().describe("默认 true；false 时省略 ops 以节省 token")
    },
    async ({ graphId, includeOps }) => {
      const patches = listPendingPatches(workspaceRoot, graphId).map(({ patch, relFile, touched, overlap, evaluation }) => ({
        id: patch.id, graphId: patch.graphId, title: patch.title, author: patch.author,
        rationale: patch.rationale, createdAt: patch.createdAt, baseHash: patch.baseHash,
        supersedes: patch.supersedes ?? [], file: relFile,
        summary: evaluation?.summary ?? summarizeOps(patch.ops),
        touchedNodeIds: touched.nodeIds, touchedEdgeKeys: touched.edgeKeys,
        isStale: evaluation?.isStale ?? false, hasConflicts: evaluation?.hasConflicts ?? false,
        conflictCount: evaluation?.conflictCount ?? 0, ...overlap,
        ...(includeOps !== false ? { ops: patch.ops } : {})
      }));
      return jsonTextResult({ ok: true, workspaceRoot, count: patches.length, patches });
    }
  );

  // 9. propose_graph_patch (ONLY mutation tool — never edits .tgraph.json directly!)
  server.tool(
    "propose_graph_patch",
    "提交思维链图谱变更提案（Patch）。修改图谱请调用 propose_graph_patch，不要直接编辑 .tgraph.json。服务端会立即执行完整语义校验，合法时写入 .thoughtchain/patches/ 待用户在工作台审查后落盘；不合法时返回带 code/path/hint 的结构化错误供自行修正。节点时间戳（createdAt / updatedAt / statusChangedAt）由系统在应用时自动维护，无需在 ops 中填写。",
    {
      graphId: z.string().min(1).describe("目标图谱 ID"),
      title: z.string().min(1).describe("本次变更提案的简短标题"),
      rationale: z.string().describe("变更原因与依据说明"),
      author: z.string().optional().describe("提交者标识（如 codex / antigravity）"),
      supersedes: z.array(z.string().min(1)).optional().describe("显式替代的同图待审提案 ID；成功后旧案归档为 superseded"),
      allowOverlap: z.boolean().optional().describe("默认 false；仅确需并存供用户分别审查时显式放行重叠"),
      ops: z
        .array(OpSchema)
        .min(1)
        .describe(
          "按顺序执行的原子操作列表（add_node / update_node / remove_node / add_edge / remove_edge）"
        )
    },
    async ({ graphId, title, rationale, author, ops, supersedes, allowOverlap }) => {
      try {
        const result = await proposePatch({
          workspaceRoot,
          graphId,
          title,
          rationale,
          author: author ?? "mcp-agent",
          supersedes,
          allowOverlap,
          ops
        });
        return jsonTextResult({
          ok: true,
          patchId: result.patch.id,
          graphId: result.patch.graphId,
          baseHash: result.patch.baseHash,
          file: result.relFile,
          summary: result.summary,
          supersededPatchIds: result.supersededPatchIds,
          pendingCount: result.pendingCount,
          pendingNotice: result.pendingCount >= 2
            ? `当前图谱已积压 ${result.pendingCount} 份待审提案，请提醒用户先在工作台审查后再继续叠加`
            : "提案已提交，请提醒用户前往工作台审查。",
          warnings: result.patch.diagnostics
        });
      } catch (err) {
        if (err instanceof PendingPatchOverlapError) {
          return jsonTextResult({ ok: false, code: err.code, message: err.message,
            overlaps: err.overlaps, hint: err.hint }, true);
        }
        if (err instanceof ApplyError) {
          return jsonTextResult(
            {
              ok: false,
              code: err.diagnostics.some((d) => d.code === "INVALID_SUPERSEDES") ? "INVALID_SUPERSEDES" : "VALIDATION_ERROR",
              message: err.message,
              diagnostics: err.diagnostics
            },
            true
          );
        }
        return jsonTextResult(
          {
            ok: false,
            code: err instanceof NotFoundError ? "GRAPH_NOT_FOUND" : "PROPOSE_ERROR",
            message: err instanceof Error ? err.message : String(err)
          },
          true
        );
      }
    }
  );

  // Native MCP Prompt for clients supporting `/` prompt invocation
  server.registerPrompt(
    "plan_execution",
    {
      title: "制定思维链执行排期剧本",
      description:
        "调用 get_planning_brief 获取确定性拓扑排期素材，输出分波次执行顺序与止损点，并将剧本写入 .thoughtchain/plans/<graphId>.md（首次通过 propose_graph_patch 挂到根节点 attachments）。",
      argsSchema: {
        graphId: z
          .string()
          .optional()
          .describe("可选：目标图谱 ID；省略时先调用 list_graphs 确认"),
        constraint: z
          .string()
          .optional()
          .describe("可选：额外现实约束（如单人推进、预算敏感、截止时间等）")
      }
    },
    ({ graphId, constraint }) => {
      const targetStep = graphId
        ? `1. 调用 MCP 工具 \`get_planning_brief\`（\`graphId: "${graphId}"\`）读取确定性拓扑素材与内置《排期与落盘规约》。`
        : "1. 先调用 `list_graphs` 定位目标图谱，再调用 `get_planning_brief` 读取确定性拓扑素材与内置《排期与落盘规约》。";
      const constraintLine = constraint
        ? `\n2. 额外约束条件：${constraint}`
        : "";
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `${targetStep}${constraintLine}\n\n请严格遵循 \`get_planning_brief\` 返回的《排期与落盘规约》：输出清晰的波次执行建议与节奏速览表，将完整剧本写入 \`.thoughtchain/plans/<graphId>.md\`（不加入 .gitignore，随 Git 同步），若尚未挂载则通过 \`propose_graph_patch\` 挂载到根节点 \`attachments\`，且不要给未开工的 \`todo\` 节点批量贴静态优先级标签。`
            }
          }
        ]
      };
    }
  );

  server.registerPrompt(
    "decouple_tasks",
    {
      title: "审查思维链任务与架构解耦机会",
      description:
        "调用 get_decoupling_brief 诊断工作区或指定图谱的串行瓶颈、容器大坝边与单点门神，严格执行两阶段协作：先输出结构化《任务与架构解耦提案》供人工审阅，确认后再通过 propose_graph_patch 改图。",
      argsSchema: {
        graphId: z
          .string()
          .optional()
          .describe("可选：目标图谱 ID；省略时先无参调用 get_decoupling_brief 扫描全工作区"),
        objective: z
          .string()
          .optional()
          .describe("可选：解耦侧重点（如拆出多 Agent 隔离分支、缩短外部等待关键路径等）")
      }
    },
    ({ graphId, objective }) => {
      const targetStep = graphId
        ? `1. 调用 MCP 工具 \`get_decoupling_brief\`（\`graphId: "${graphId}"\`）获取确定性解耦诊断素材与内置《任务与架构解耦自审与两阶段提案规约》。`
        : "1. 先无参调用 `get_decoupling_brief` 扫描全工作区串行拥堵度，再针对最拥堵的图谱调用 `get_decoupling_brief({ graphId })` 获取完整诊断素材与自审规约。";
      const objectiveLine = objective ? `\n2. 本次解耦侧重点：${objective}` : "";
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `${targetStep}${objectiveLine}\n\n请严格遵循 \`get_decoupling_brief\` 返回的《任务与架构解耦自审与两阶段提案规约》：对高杠杆瓶颈边执行边级两问测试（沉没成本测试 + 接口替换测试），先输出结构化《任务与架构解耦提案》（含每条改边提案紧邻的「改前 / 改后」两张局部 Mermaid \`flowchart LR\` 对照图、解耦三要素、多 Agent/多人写冲突评估以及「经审查决定保留串行的关键卡点」；**凡提及任意任务节点编号均须附带任务标题，正文写作 \`节点ID（任务标题）\`、Mermaid 节点写作 \`节点ID["节点ID 简短标题"]\`，禁止只写裸编号**），**严禁在用户明确同意前直接调用 \`propose_graph_patch\`**。`
            }
          }
        ]
      };
    }
  );

  return server;
}

export async function runMcpStdioServer(workspaceDir?: string): Promise<void> {
  const server = createThoughtChainMcpServer(workspaceDir);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

/** Each request has isolated protocol state; all clients share the host process. */
export async function handleMcpHttpRequest(workspaceRoot: string, request: Request): Promise<Response> {
  // These tools need neither server-initiated messages nor persistent sessions.
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }
  const server = createThoughtChainMcpServer(workspaceRoot);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true
  });
  try {
    await server.connect(transport);
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}
