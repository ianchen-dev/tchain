import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  decisionContextOptions,
  decisionHistoryOptions,
  workspaceDecisionHistoryOptions
} from "./decisionContext.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import {
  ActivityTimeRangeError,
  ApplyError,
  compileActivity,
  compileContext,
  getNodeDecisions,
  compileGraphTopology,
  compilePlanningBrief,
  compileWorkspaceActivity,
  computeSubtreeExternalEdges,
  GraphTopologyError,
  deriveGraph,
  findPlanAttachmentNodeIds,
  getGraphOverview,
  MutableNodeFieldSchema,
  OpSchema,
  RecordPlanSchema,
  resolveRecordPlan,
  PlanningBriefError,
  searchNodes,
  simulateGraphDiff,
  summarizeOps,
  StatusSchema,
  type MutableNodeField,
  type Node
} from "@tchain/core";
import {
  findThoughtchainWorkspaceRoot,
  generateWorkspaceSlug,
  hasThoughtchainDir,
  normalizePathBestEffort,
  sameWorkspacePath
} from "./registry.js";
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
import type { WorkspaceManager, WorkspaceSummaryItem } from "./workspaceManager.js";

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

export const TCHAIN_MCP_INSTRUCTIONS = [
  "tchain 是本地优先的思维链决策工作台。常用工作流路由：",
  "0. 多工作区路由：使用统一全局 tchain MCP 时，调用工具可直接在 workspace 参数传入当前项目根目录本地路径（如 C:/aProject/my-repo）或先调用 list_workspaces 获取工作区 id；提交 propose_graph_patch 成功后，回复末尾附带对应工作台链接（如 http://127.0.0.1:4377/?workspace=<wsId>）提醒用户审查。",
  "1. 询问任务优先级、执行顺序、先做什么或制定推进计划 → 先调用 get_planning_brief 获取确定性拓扑素材与标准落盘规约（不改图，剧本写入 .thoughtchain/plans/<graphId>.md，随 Git 同步，首次通过 propose_graph_patch 挂到根节点 attachments，后续重排直接覆写 .md）。",
  "2. 审查图谱并行性、依赖是否匹配工程现实（排查伪并行/漏边/隐性耦合，或真正卡住工期的伪串行）→ 先调用 get_graph_topology({ graphId }) 获取中立波次、跨泳道边与关联文件路径，结合团队真实产能/工程偏好与工作区真实代码、Schema 交叉核验；若涉及加/删边或拆节点，先用 simulate_graph_diff 试算检环与防悬空，向用户展示带标题的局部改前/改后 Mermaid 对照，未经明确同意严禁调用 propose_graph_patch。",
  "3. 调研或推进单个具体节点 → 调用 get_node_context 获取 6 段裁剪上下文；批量核对多节点原始字段与跨容器边（尤其是构造 propose_graph_patch 前）→ 优先调用 get_nodes（单次最多 50 个节点，避免重复调用 get_node_context 造成 Token 浪费）；不确定所属图谱时可省略 graphId 调用 search_nodes 跨工作区全图检索。",
  "4. 整理周报、近期进展或卡点复盘 → 调用 get_graph_activity。",
  "5. 修改图谱结构、状态、结论或附件 → 必须调用 propose_graph_patch，不要直接编辑 .tgraph.json。",
  "6. 目标图谱已有待审 Patch 时，提交前先调用 list_pending_patches 检查重叠；迭代取代未审旧案时用 supersedes 原子替代。仅确需分别审查重叠提案时传 allowOverlap: true。每次提交成功后，在回复末尾简短提醒用户前往工作台审查。",
  "7. 开工区分已审决定、待审分歧、图上落实和匹配证据。明确影响后续取舍的表态随同一次提案用 recordPlan 记录，不要求重复确认或填表。普通进度略过。只提炼可共享摘要，排除私聊、凭据、会话 ID、恢复命令和绝对路径。估算、转述、Agent 建议不能当作负责人表态，任务完成不能当作实测。",
  "8. 决策影响复查（L0 约定，反例可充分发散，进入 Patch 须充分收敛）：遇到新决定、交付门槛或范围变更时按四步核对——① 查关联（直接受影响节点、执行依赖、当前计划、必要附件及实际就绪结果）；② 想反例（假设相关任务全完成，决定仍可能因何落空）；③ 查事实（先查代码、文档与已有证据，主动撤回不成立猜测）；④ 做减法（已覆盖保持安静，缺条件在现有节点补一句，确有独立交付责任才建议新建任务；勿为提醒复查添加 depends_on，减少在父节点重复手写实时进度）。未发现值得改变行动的问题时不汇报整套排查过程；多个未知优先自查，只问最影响当前决策的一个问题。"
].join("\n");

const WORKSPACE_ARG_SCHEMA = z
  .string()
  .min(1)
  .optional()
  .describe(
    "可选：目标工作区 ID（来自 list_workspaces）或当前项目目录本地路径（如 C:/aProject/my-repo）；省略时在固定路由/单工作区/支持 roots 的客户端下自动识别"
  );

export interface PinnedWorkspaceInfo {
  id: string;
  root: string;
  name: string;
}

export interface CreateMcpServerOptions {
  mode: "hub" | "pinned" | "isolated";
  manager?: WorkspaceManager;
  pinnedWorkspace?: PinnedWorkspaceInfo;
  requestWorkspace?: string;
  hubUrl?: string;
}

interface ResolvedWorkspace {
  id: string;
  root: string;
  name: string;
}

type WorkspaceResolution =
  | { ok: true; workspace: ResolvedWorkspace }
  | { ok: false; error: Record<string, unknown> };

function workspaceMarkdownBanner(ws: ResolvedWorkspace): string {
  return `> Workspace: ${ws.name} (${ws.id}) · \`${ws.root}\`\n\n`;
}

function summarizePinnedWorkspace(pinned: PinnedWorkspaceInfo): WorkspaceSummaryItem {
  const exists = fs.existsSync(pinned.root) && hasThoughtchainDir(pinned.root);
  const graphs = exists ? listWorkspaceGraphs(pinned.root) : [];
  const pendingPatches = exists ? listPendingPatches(pinned.root) : [];
  return {
    id: pinned.id,
    name: pinned.name,
    root: pinned.root,
    exists,
    graphCount: graphs.length,
    errorGraphCount: graphs.filter((g) => !g.valid).length,
    pendingPatchCount: pendingPatches.length,
    hasExternalChange: false,
    watched: false,
    pinned: true,
    addedAt: new Date(0).toISOString()
  };
}

function normalizeServerOptions(
  workspaceDirOrOptions?: string | CreateMcpServerOptions
): CreateMcpServerOptions {
  if (workspaceDirOrOptions && typeof workspaceDirOrOptions === "object") {
    return workspaceDirOrOptions;
  }
  const root = normalizePathBestEffort(resolveWorkspaceRoot(workspaceDirOrOptions));
  const id = generateWorkspaceSlug(root, new Set());
  return {
    mode: "pinned",
    pinnedWorkspace: {
      id,
      root,
      name: path.basename(root) || id
    }
  };
}

/**
 * Creates the ThoughtChain MCP Server with 12 tools:
 * 1 workspace discovery tool (`list_workspaces`) +
 * 10 read-only graph discovery/compiler/simulation tools +
 * 1 patch-only proposal tool (`propose_graph_patch`),
 * plus native MCP instructions and `plan_execution` / `audit_execution_flow` prompts.
 * Deliberately exposes NO direct graph write tool.
 */
export function createThoughtChainMcpServer(
  workspaceDirOrOptions?: string | CreateMcpServerOptions
): McpServer {
  const options = normalizeServerOptions(workspaceDirOrOptions);
  const { mode, manager, pinnedWorkspace, requestWorkspace, hubUrl } = options;

  const listAllWorkspaces = (): WorkspaceSummaryItem[] => {
    if (manager) {
      if (pinnedWorkspace && mode === "pinned") {
        const entry = manager.getEntry(pinnedWorkspace.id);
        return entry ? [manager.summarizeEntry(entry)] : [summarizePinnedWorkspace(pinnedWorkspace)];
      }
      return manager.listWorkspaces();
    }
    if (pinnedWorkspace) {
      return [summarizePinnedWorkspace(pinnedWorkspace)];
    }
    return [];
  };

  const resolveWorkspace = async (toolArgWorkspace?: string): Promise<WorkspaceResolution> => {
    const explicit = toolArgWorkspace?.trim() || requestWorkspace?.trim() || undefined;

    // 1. Pinned / Isolated routing (e.g. /w/:wsId/mcp, --isolated, tchain mcp <dir>)
    if (pinnedWorkspace) {
      if (explicit) {
        const matchesId = explicit === pinnedWorkspace.id;
        const matchesDirectPath = sameWorkspacePath(
          normalizePathBestEffort(explicit),
          pinnedWorkspace.root
        );
        const foundAncestor = findThoughtchainWorkspaceRoot(explicit);
        const matchesAncestor = Boolean(
          foundAncestor && sameWorkspacePath(foundAncestor, pinnedWorkspace.root)
        );
        if (!matchesId && !matchesDirectPath && !matchesAncestor) {
          return {
            ok: false,
            error: {
              ok: false,
              code: "WORKSPACE_PINNED_MISMATCH",
              message: `当前 MCP 连接已固定绑定工作区 "${pinnedWorkspace.id}"，禁止跨区访问 "${explicit}"。`,
              pinnedWorkspace: {
                id: pinnedWorkspace.id,
                name: pinnedWorkspace.name,
                root: pinnedWorkspace.root
              },
              requestedWorkspace: explicit
            }
          };
        }
      }
      return {
        ok: true,
        workspace: {
          id: pinnedWorkspace.id,
          root: pinnedWorkspace.root,
          name: pinnedWorkspace.name
        }
      };
    }

    if (!manager) {
      return {
        ok: false,
        error: {
          ok: false,
          code: "WORKSPACE_NOT_RESOLVED",
          message: "未配置工作区管理器，无法定位目标工作区。",
          registeredWorkspaces: [],
          hint: "请通过 tchain serve 启动全局 Hub 或显式指定工作区目录。"
        }
      };
    }

    // 2. Hub dynamic routing with explicit workspace specifier (ID or local path)
    if (explicit) {
      const byId = manager.getEntry(explicit);
      if (byId) {
        if (!fs.existsSync(byId.root) || !hasThoughtchainDir(byId.root)) {
          return {
            ok: false,
            error: {
              ok: false,
              code: "WORKSPACE_NOT_FOUND",
              message: `已注册工作区 "${byId.id}" 对应的目录不存在或缺少 .thoughtchain/：${byId.root}`,
              workspaceId: byId.id,
              workspaceRoot: byId.root
            }
          };
        }
        return {
          ok: true,
          workspace: { id: byId.id, root: byId.root, name: byId.name }
        };
      }

      const byRegisteredPath = manager.findEntryByPath(explicit);
      if (byRegisteredPath) {
        if (!fs.existsSync(byRegisteredPath.root) || !hasThoughtchainDir(byRegisteredPath.root)) {
          return {
            ok: false,
            error: {
              ok: false,
              code: "WORKSPACE_NOT_FOUND",
              message: `工作区 "${byRegisteredPath.id}" 对应的目录不存在或缺少 .thoughtchain/：${byRegisteredPath.root}`,
              workspaceId: byRegisteredPath.id,
              workspaceRoot: byRegisteredPath.root
            }
          };
        }
        return {
          ok: true,
          workspace: {
            id: byRegisteredPath.id,
            root: byRegisteredPath.root,
            name: byRegisteredPath.name
          }
        };
      }

      // Auto-discover & idempotently register valid local directory path
      const foundRoot = findThoughtchainWorkspaceRoot(explicit);
      if (foundRoot) {
        const registered = await manager.ensureRegisteredByPath(foundRoot);
        if (registered) {
          return {
            ok: true,
            workspace: { id: registered.id, root: registered.root, name: registered.name }
          };
        }
      }

      const looksLikeExistingDir = (() => {
        try {
          return fs.existsSync(path.resolve(explicit));
        } catch {
          return false;
        }
      })();

      return {
        ok: false,
        error: {
          ok: false,
          code: "WORKSPACE_NOT_FOUND",
          message: looksLikeExistingDir
            ? `目录 "${explicit}" 及其父目录中未找到 .thoughtchain/（未执行 tchain init）。`
            : `未找到工作区 "${explicit}"。`,
          registeredWorkspaces: manager.listWorkspaces().map((w) => ({
            id: w.id,
            name: w.name,
            root: w.root
          })),
          hint: looksLikeExistingDir
            ? "请先在该项目根目录执行 `tchain init` 初始化 .thoughtchain/。"
            : "请先调用 list_workspaces 查看已注册工作区 ID，或在 workspace 参数中传入已初始化项目的本地绝对路径。"
        }
      };
    }

    // 3. No explicit workspace specifier -> Fail-Closed when ambiguous or empty
    const registered = manager.listWorkspaces();
    if (registered.length === 0) {
      return {
        ok: false,
        error: {
          ok: false,
          code: "WORKSPACE_NOT_RESOLVED",
          message: "当前 Hub 尚未注册任何工作区，无法定位目标工作区。",
          registeredWorkspaces: [],
          hint: "请在 workspace 参数传入当前项目本地路径（含 .thoughtchain/），或先运行 `tchain workspace add <dir>`。"
        }
      };
    }

    if (registered.length === 1) {
      const sole = registered[0]!;
      if (!sole.exists) {
        return {
          ok: false,
          error: {
            ok: false,
            code: "WORKSPACE_NOT_FOUND",
            message: `唯一注册的工作区 "${sole.id}" 目录已失效：${sole.root}`,
            workspaceId: sole.id,
            workspaceRoot: sole.root
          }
        };
      }
      return {
        ok: true,
        workspace: { id: sole.id, root: sole.root, name: sole.name }
      };
    }

    return {
      ok: false,
      error: {
        ok: false,
        code: "WORKSPACE_AMBIGUOUS",
        message: `当前 Hub 共注册了 ${registered.length} 个工作区，未指定目标工作区，拒绝猜测执行。`,
        candidates: registered.map((w) => ({
          id: w.id,
          name: w.name,
          root: w.root,
          exists: w.exists,
          graphCount: w.graphCount,
          pendingPatchCount: w.pendingPatchCount
        })),
        hint: "请在工具参数 workspace 中显式传入目标工作区 ID（来自 list_workspaces）或当前项目根目录绝对路径。"
      }
    };
  };

  const pendingSummary = (workspaceRoot: string, graphId: string, pending = listPendingPatches(workspaceRoot, graphId)) => {
    return pending.length
      ? {
          count: pending.length,
          items: pending.map(({ patch, touched }) => ({
            id: patch.id,
            title: patch.title,
            createdAt: patch.createdAt,
            touchedNodeIds: touched.nodeIds
          }))
        }
      : undefined;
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

  // 0. list_workspaces (always available, read-only discovery)
  server.tool(
    "list_workspaces",
    "列出当前 tchain Hub 注册的全部项目工作区（含 ID、展示名、本地绝对路径、图谱数与待审 Patch 数）及统一工作台地址。使用全局唯一 HTTP MCP 时，可先调用本工具确认目标工作区 ID，或直接将当前项目绝对路径传入各工具的 workspace 参数。",
    {},
    async () => {
      const workspaces = listAllWorkspaces();
      const activeWorkspace = pinnedWorkspace
        ? pinnedWorkspace.id
        : workspaces.length === 1
          ? workspaces[0]!.id
          : null;

      return jsonTextResult({
        ok: true,
        mode,
        activeWorkspace,
        rootsDetected: [] as string[],
        hubUrl: hubUrl ?? null,
        workspaces: workspaces.map((w) => ({
          id: w.id,
          name: w.name,
          root: w.root,
          exists: w.exists,
          graphCount: w.graphCount,
          pendingPatchCount: w.pendingPatchCount,
          inCurrentRoots: false,
          pinned: w.pinned,
          ...(w.lastOpenedAt ? { lastOpenedAt: w.lastOpenedAt } : {})
        }))
      });
    }
  );

  // 1. list_graphs
  server.tool(
    "list_graphs",
    "列出目标工作区的所有思维链图谱及其元数据、当前哈希、状态计数、焦点节点列表和待审 Patch 数量。修改图谱请调用 propose_graph_patch，不要直接编辑 .tgraph.json。",
    {
      workspace: WORKSPACE_ARG_SCHEMA
    },
    async ({ workspace }) => {
      const resolved = await resolveWorkspace(workspace);
      if (!resolved.ok) return jsonTextResult(resolved.error, true);
      const ws = resolved.workspace;

      const graphs = listWorkspaceGraphs(ws.root);
      const pendingPatches = listPendingPatches(ws.root);
      const pendingByGraph = new Map<string, number>();
      for (const rec of pendingPatches) {
        pendingByGraph.set(
          rec.patch.graphId,
          (pendingByGraph.get(rec.patch.graphId) ?? 0) + 1
        );
      }

      return jsonTextResult({
        ok: true,
        workspaceId: ws.id,
        workspaceRoot: ws.root,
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
      workspace: WORKSPACE_ARG_SCHEMA,
      graphId: z.string().min(1).describe("图谱 ID（如 announcement-pipeline）"),
      maxDepth: z
        .number()
        .int()
        .min(0)
        .max(10)
        .optional()
        .describe("结构树展开深度，默认 2")
    },
    async ({ workspace, graphId, maxDepth }) => {
      const resolved = await resolveWorkspace(workspace);
      if (!resolved.ok) return jsonTextResult(resolved.error, true);
      const ws = resolved.workspace;

      try {
        const loaded = readValidatedGraph(ws.root, graphId);
        const overview = getGraphOverview(loaded.graph, maxDepth ?? 2);
        const pendingPatches = pendingSummary(ws.root, loaded.graph.id);
        return jsonTextResult({
          ok: true,
          workspaceId: ws.id,
          workspaceRoot: ws.root,
          overview,
          ...(pendingPatches ? { pendingPatches } : {})
        });
      } catch (err) {
        return jsonTextResult(
          {
            ok: false,
            workspaceId: ws.id,
            workspaceRoot: ws.root,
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
      workspace: WORKSPACE_ARG_SCHEMA,
      graphId: z.string().min(1).describe("图谱 ID"),
      nodeId: z.string().min(1).describe("目标节点 ID（如 K3）"),
      recordId: z.string().min(1).optional().describe("展开本节点关联的记录 ID，核对前版、依据、实施与验证范围。待审不等于生效。"),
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
    async ({ workspace, graphId, nodeId, format, maxTokens, recordId }) => {
      const resolved = await resolveWorkspace(workspace);
      if (!resolved.ok) return jsonTextResult(resolved.error, true);
      const ws = resolved.workspace;

      try {
        const loaded = readValidatedGraph(ws.root, graphId);
        const pending = listPendingPatches(ws.root, loaded.graph.id);
        const compiled = compileContext(loaded.graph, nodeId, {
          ...decisionContextOptions(ws.root, loaded.graph.id, pending),
          recordId,
          format: format ?? "md",
          maxTokens,
          workspaceId: ws.id
        });
        const pendingPatches = pendingSummary(ws.root, loaded.graph.id, pending);
        if (compiled.format === "md") {
          const touching = pendingPatches?.items.filter((item) => item.touchedNodeIds.includes(nodeId));
          const notice = !pendingPatches
            ? ""
            : touching?.length
              ? `⚠️ 注意：当前节点 ${nodeId} 已被待审提案 ${touching.map((item) => item.id).join("、")} 涉及；修改前请调用 list_pending_patches 确认。\n\n`
              : `当前图谱共有 ${pendingPatches.count} 份待审提案，修改前可调用 list_pending_patches 确认。\n\n`;
          return {
            content: [{ type: "text" as const, text: workspaceMarkdownBanner(ws) + notice + compiled.text }]
          };
        }
        return jsonTextResult({
          ok: true,
          workspaceId: ws.id,
          workspaceRoot: ws.root,
          estimatedTokens: compiled.estimatedTokens,
          data: compiled.data,
          ...(pendingPatches ? { pendingPatches } : {})
        });
      } catch (err) {
        return jsonTextResult(
          {
            ok: false,
            workspaceId: ws.id,
            workspaceRoot: ws.root,
            code: err instanceof NotFoundError ? "GRAPH_NOT_FOUND" : "CONTEXT_ERROR",
            message: err instanceof Error ? err.message : String(err)
          },
          true
        );
      }
    }
  );

  // 3b. get_nodes (batch raw node reader for patch authoring)
  server.tool(
    "get_nodes",
    "批量读取指定图谱中多个节点的精确原始字段、派生状态、直接出入边及容器子树对外边（纯 JSON，无全局目标/历史背景冗余）。适用于构造 propose_graph_patch 前批量核对目标节点与受影响下游节点的原始值，最多单次 50 个节点。修改图谱请调用 propose_graph_patch，不要直接编辑 .tgraph.json。",
    {
      workspace: WORKSPACE_ARG_SCHEMA,
      graphId: z.string().min(1).describe("图谱 ID"),
      nodeIds: z
        .array(z.string().min(1))
        .min(1)
        .max(50)
        .describe("要读取的节点 ID 列表（最多 50 个）"),
      fields: z
        .array(MutableNodeFieldSchema)
        .optional()
        .describe("可选：仅返回指定的原始字段子集；省略时返回节点全部原始字段"),
      includeEdges: z
        .boolean()
        .default(true)
        .describe("是否附带每个节点的直接出入边及容器子树对外边（默认 true）")
    },
    async ({ workspace, graphId, nodeIds, fields, includeEdges }) => {
      const resolved = await resolveWorkspace(workspace);
      if (!resolved.ok) return jsonTextResult(resolved.error, true);
      const ws = resolved.workspace;

      try {
        const loaded = readValidatedGraph(ws.root, graphId);
        const derived = deriveGraph(loaded.graph);
        const uniqueIds = [...new Set(nodeIds)];
        const pendingAll = listPendingPatches(ws.root, loaded.graph.id);
        const decisionOptions = decisionContextOptions(ws.root, loaded.graph.id, pendingAll);
        const foundIds = new Set<string>();
        const notFoundIds: string[] = [];

        const pickRawFields = (node: Node, fieldList?: MutableNodeField[]): Record<string, unknown> => {
          if (!fieldList) {
            return { ...node };
          }
          const picked: Record<string, unknown> = {};
          for (const field of fieldList) {
            const val = node[field];
            if (val !== undefined) {
              picked[field] = val;
            }
          }
          return picked;
        };

        const nodes: Array<Record<string, unknown>> = [];
        for (const id of uniqueIds) {
          const node = derived.nodeMap.get(id);
          if (!node) {
            notFoundIds.push(id);
            continue;
          }
          foundIds.add(id);
          const decisions = getNodeDecisions(loaded.graph, id, decisionOptions);

          const entry: Record<string, unknown> = {
            id: node.id,
            ...(decisions ? { decisions } : {}),
            raw: pickRawFields(node, fields),
            derived: {
              effectiveStatus: derived.effectiveStatus.get(id) ?? "todo",
              inheritedStatusFrom: derived.inheritedStatusFrom.get(id) ?? null,
              isContainer: derived.isContainer.has(id),
              childrenIds: derived.childrenMap.get(id) ?? []
            }
          };

          if (includeEdges !== false) {
            const subtreeExternal = computeSubtreeExternalEdges(derived, id);
            entry.edges = {
              incoming: (derived.incomingEdges.get(id) ?? []).map((e) => ({
                source: e.source,
                kind: e.kind ?? "flow"
              })),
              outgoing: (derived.outgoingEdges.get(id) ?? []).map((e) => ({
                target: e.target,
                kind: e.kind ?? "flow"
              })),
              subtreeExternalIncoming: subtreeExternal.incoming.map((e) => ({
                innerNodeId: e.innerNodeId,
                source: e.externalNodeId,
                kind: e.edgeKind
              })),
              subtreeExternalOutgoing: subtreeExternal.outgoing.map((e) => ({
                innerNodeId: e.innerNodeId,
                target: e.externalNodeId,
                kind: e.edgeKind
              }))
            };
          }

          nodes.push(entry);
        }

        const matchedPending = pendingAll
          .map(({ patch, touched }) => {
            const matchedNodeIds = touched.nodeIds.filter((nid) => foundIds.has(nid));
            return matchedNodeIds.length > 0
              ? {
                  id: patch.id,
                  title: patch.title,
                  createdAt: patch.createdAt,
                  touchedNodeIds: touched.nodeIds,
                  matchedNodeIds
                }
              : null;
          })
          .filter((item): item is NonNullable<typeof item> => item !== null);

        const pendingPatches =
          matchedPending.length > 0
            ? {
                count: matchedPending.length,
                items: matchedPending
              }
            : undefined;

        return jsonTextResult({
          ok: true,
          workspaceId: ws.id,
          workspaceRoot: ws.root,
          graphId: loaded.graph.id,
          graphHash: loaded.hash,
          nodes,
          notFoundIds,
          ...(pendingPatches ? { pendingPatches } : {})
        });
      } catch (err) {
        if (err instanceof ApplyError) {
          return jsonTextResult(
            {
              ok: false,
              workspaceId: ws.id,
              workspaceRoot: ws.root,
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
            workspaceId: ws.id,
            workspaceRoot: ws.root,
            code: err instanceof NotFoundError ? "GRAPH_NOT_FOUND" : "GET_NODES_ERROR",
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
    "按关键词（匹配 ID/标题/说明/结论/状态备注/指标/附件）和可选状态检索图谱节点；省略 graphId 时自动扫描工作区所有有效图谱并将精确匹配 ID 的节点排在最前。修改图谱请调用 propose_graph_patch，不要直接编辑 .tgraph.json。",
    {
      workspace: WORKSPACE_ARG_SCHEMA,
      graphId: z
        .string()
        .min(1)
        .optional()
        .describe("可选，图谱 ID；省略时扫描工作区所有有效图谱"),
      query: z.string().default("").describe("搜索关键词（多个词以空格分隔）"),
      status: StatusSchema.optional().describe("可选：按有效状态或显式状态过滤")
    },
    async ({ workspace, graphId, query, status }) => {
      const resolved = await resolveWorkspace(workspace);
      if (!resolved.ok) return jsonTextResult(resolved.error, true);
      const ws = resolved.workspace;

      try {
        if (graphId) {
          const loaded = readValidatedGraph(ws.root, graphId);
          const hits = searchNodes(loaded.graph, query, status);
          return jsonTextResult({
            ok: true,
            workspaceId: ws.id,
            workspaceRoot: ws.root,
            graphId: loaded.graph.id,
            count: hits.length,
            hits
          });
        }

        const { graphs, skipped } = loadWorkspaceValidGraphs(ws.root);
        const exactQuery = query.trim().toLowerCase();
        const combinedHits = graphs.flatMap((graph) =>
          searchNodes(graph, query, status).map((hit) => ({
            graphId: graph.id,
            graphTitle: graph.title,
            ...hit
          }))
        );

        const hits =
          exactQuery.length > 0
            ? [
                ...combinedHits.filter((h) => h.id.toLowerCase() === exactQuery),
                ...combinedHits.filter((h) => h.id.toLowerCase() !== exactQuery)
              ]
            : combinedHits;

        return jsonTextResult({
          ok: true,
          workspaceId: ws.id,
          workspaceRoot: ws.root,
          scope: "workspace",
          scannedGraphs: graphs.length,
          skippedInvalidGraphs: skipped,
          count: hits.length,
          hits
        });
      } catch (err) {
        return jsonTextResult(
          {
            ok: false,
            workspaceId: ws.id,
            workspaceRoot: ws.root,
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
    "时间维度的活动简报 / 周报素材编译器。按节点 createdAt / updatedAt / statusChangedAt 提取指定时间窗内的完成、推进、阻塞/搁置/否决与新增节点，并附带当前持续阻塞、无更新进行中节点、下一步就绪前沿以及 v2 决策图的「关键取舍」（三栏：本周拍板 / 本周补录 / 本周落实）；省略 graphId 时自动汇总工作区全部图谱。修改图谱请调用 propose_graph_patch，不要直接编辑 .tgraph.json。",
    {
      workspace: WORKSPACE_ARG_SCHEMA,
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
        .describe("最大估算 token 数；超出时按 ⑥ → ④ → ⑤(进行中) → ② → 关键取舍低优先级顺序裁剪"),
      includeNext: z.boolean().optional().describe("是否包含「⑥ 下一步就绪前沿」，默认 true"),
      audience: z
        .enum(["leader", "agent"])
        .optional()
        .describe("可选：关键取舍措辞视角；leader（默认，面向领导、不含归因术语）或 agent（附四档归因标签）")
    },
    async ({ workspace, graphId, since, until, format, maxTokens, includeNext, audience }) => {
      const resolved = await resolveWorkspace(workspace);
      if (!resolved.ok) return jsonTextResult(resolved.error, true);
      const ws = resolved.workspace;

      try {
        const opts = {
          since,
          until,
          format: format ?? ("md" as const),
          maxTokens,
          includeNext: includeNext ?? true,
          ...(audience ? { audience } : {})
        };
        if (graphId) {
          const loaded = readValidatedGraph(ws.root, graphId);
          const compiled = compileActivity(loaded.graph, {
            ...opts,
            ...decisionHistoryOptions(ws.root, loaded.graph)
          });
          if (compiled.format === "md") {
            return {
              content: [{ type: "text" as const, text: workspaceMarkdownBanner(ws) + compiled.text }]
            };
          }
          return jsonTextResult({
            ok: true,
            workspaceId: ws.id,
            workspaceRoot: ws.root,
            estimatedTokens: compiled.estimatedTokens,
            data: compiled.data
          });
        }

        const { graphs, skipped } = loadWorkspaceValidGraphs(ws.root);
        const compiled = compileWorkspaceActivity(graphs, {
          ...opts,
          ...workspaceDecisionHistoryOptions(ws.root, graphs),
          skippedGraphs: skipped
        });
        if (compiled.format === "md") {
          return {
            content: [{ type: "text" as const, text: workspaceMarkdownBanner(ws) + compiled.text }]
          };
        }
        return jsonTextResult({
          ok: true,
          workspaceId: ws.id,
          workspaceRoot: ws.root,
          estimatedTokens: compiled.estimatedTokens,
          data: compiled.data
        });
      } catch (err) {
        if (err instanceof ActivityTimeRangeError) {
          return jsonTextResult(
            {
              ok: false,
              workspaceId: ws.id,
              workspaceRoot: ws.root,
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
              workspaceId: ws.id,
              workspaceRoot: ws.root,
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
            workspaceId: ws.id,
            workspaceRoot: ws.root,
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
      workspace: WORKSPACE_ARG_SCHEMA,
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
    async ({ workspace, graphId, nodeId, format, maxTokens, includeGuide }) => {
      const resolved = await resolveWorkspace(workspace);
      if (!resolved.ok) return jsonTextResult(resolved.error, true);
      const ws = resolved.workspace;

      try {
        const loaded = readValidatedGraph(ws.root, graphId);
        const planDocMeta = inspectPlanDoc(ws.root, loaded.graph.id);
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
            content: [{ type: "text" as const, text: workspaceMarkdownBanner(ws) + compiled.text }]
          };
        }
        return jsonTextResult({
          ok: true,
          workspaceId: ws.id,
          workspaceRoot: ws.root,
          estimatedTokens: compiled.estimatedTokens,
          planDoc,
          data: compiled.data
        });
      } catch (err) {
        if (err instanceof PlanningBriefError) {
          return jsonTextResult(
            {
              ok: false,
              workspaceId: ws.id,
              workspaceRoot: ws.root,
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
              workspaceId: ws.id,
              workspaceRoot: ws.root,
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
            workspaceId: ws.id,
            workspaceRoot: ws.root,
            code: err instanceof NotFoundError ? "GRAPH_NOT_FOUND" : "PLAN_BRIEF_ERROR",
            message: err instanceof Error ? err.message : String(err)
          },
          true
        );
      }
    }
  );

  // 7. get_graph_topology
  server.tool(
    "get_graph_topology",
    "获取指定图谱（或容器子树）的中立拓扑快照（只读）：按波次分组的未完成节点、五态泳道角色与跨泳道依赖边、最长链、原始未完成边表以及未完成节点关联文件清单。不含拥堵评级或删边榜单，用于结合真实代码与团队产能双向审查伪并行与伪串行。",
    {
      workspace: WORKSPACE_ARG_SCHEMA,
      graphId: z
        .string()
        .min(1)
        .describe("必填：目标图谱 ID（可先调用 list_graphs 确认）"),
      nodeId: z
        .string()
        .min(1)
        .optional()
        .describe("可选：限定某容器子树范围"),
      format: z
        .enum(["md", "json"])
        .optional()
        .describe("输出格式：md（默认，省 token）或 json"),
      maxTokens: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("最大估算 token 数；超出时依次裁剪附件备注、次要最长链、已完结泳道"),
      maxChains: z
        .number()
        .int()
        .min(1)
        .max(10)
        .optional()
        .describe("Top-K 最长未完成链数量，默认 3（1..10）")
    },
    async ({ workspace, graphId, nodeId, format, maxTokens, maxChains }) => {
      const resolved = await resolveWorkspace(workspace);
      if (!resolved.ok) return jsonTextResult(resolved.error, true);
      const ws = resolved.workspace;

      try {
        const loaded = readValidatedGraph(ws.root, graphId);
        const compiled = compileGraphTopology(loaded.graph, {
          scopeNodeId: nodeId,
          format: format ?? "md",
          maxTokens,
          maxChains
        });
        const pendingPatches = pendingSummary(ws.root, loaded.graph.id);
        if (compiled.format === "md") {
          const notice = pendingPatches
            ? `⚠️ 注意：当前图谱共有 ${pendingPatches.count} 份待审提案（${pendingPatches.items.map((item) => item.id).join("、")}）；如需提交新 Patch，请先调用 list_pending_patches 确认重叠。\n\n`
            : "";
          return {
            content: [
              { type: "text" as const, text: workspaceMarkdownBanner(ws) + notice + compiled.text }
            ]
          };
        }
        return jsonTextResult({
          ok: true,
          workspaceId: ws.id,
          workspaceRoot: ws.root,
          estimatedTokens: compiled.estimatedTokens,
          data: compiled.data,
          ...(pendingPatches ? { pendingPatches } : {})
        });
      } catch (err) {
        if (err instanceof GraphTopologyError) {
          return jsonTextResult(
            {
              ok: false,
              workspaceId: ws.id,
              workspaceRoot: ws.root,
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
              workspaceId: ws.id,
              workspaceRoot: ws.root,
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
            workspaceId: ws.id,
            workspaceRoot: ws.root,
            code: err instanceof NotFoundError ? "GRAPH_NOT_FOUND" : "TOPOLOGY_ERROR",
            message: err instanceof Error ? err.message : String(err)
          },
          true
        );
      }
    }
  );

  // 8. simulate_graph_diff
  server.tool(
    "simulate_graph_diff",
    "纯内存反事实试算器（只读，不修改图谱也不创建 Patch）。传入与 propose_graph_patch 相同的标准 ops（加/删边、新增/更新/搁置节点等），确定性校验 DAG 是否成环、是否产生断链悬空节点，并返回改前/改后波次、五态泳道与最长链变化对照。",
    {
      workspace: WORKSPACE_ARG_SCHEMA,
      graphId: z.string().min(1).describe("必填：目标图谱 ID"),
      ops: z
        .array(OpSchema)
        .describe("必填：按顺序试算的标准原子操作列表（与 propose_graph_patch 同源，仅纯内存试算不落盘）"),
      nodeId: z
        .string()
        .min(1)
        .optional()
        .describe("可选：限定某容器子树范围对比波次与泳道变化"),
      maxChains: z
        .number()
        .int()
        .min(1)
        .max(10)
        .optional()
        .describe("Top-K 最长未完成链数量，默认 3（1..10）")
    },
    async ({ workspace, graphId, ops, nodeId, maxChains }) => {
      const resolved = await resolveWorkspace(workspace);
      if (!resolved.ok) return jsonTextResult(resolved.error, true);
      const ws = resolved.workspace;

      try {
        const loaded = readValidatedGraph(ws.root, graphId);
        const result = simulateGraphDiff(loaded.graph, ops, {
          scopeNodeId: nodeId,
          maxChains
        });
        return jsonTextResult({
          workspaceId: ws.id,
          workspaceRoot: ws.root,
          graphId: loaded.graph.id,
          ...result
        });
      } catch (err) {
        if (err instanceof GraphTopologyError) {
          return jsonTextResult(
            {
              ok: false,
              workspaceId: ws.id,
              workspaceRoot: ws.root,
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
              workspaceId: ws.id,
              workspaceRoot: ws.root,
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
            workspaceId: ws.id,
            workspaceRoot: ws.root,
            code: err instanceof NotFoundError ? "GRAPH_NOT_FOUND" : "SIMULATE_DIFF_ERROR",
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
      workspace: WORKSPACE_ARG_SCHEMA,
      graphId: z.string().min(1).optional().describe("可选：仅列出指定图谱"),
      includeOps: z.boolean().optional().describe("默认 true；false 时省略 ops 以节省 token")
    },
    async ({ workspace, graphId, includeOps }) => {
      const resolved = await resolveWorkspace(workspace);
      if (!resolved.ok) return jsonTextResult(resolved.error, true);
      const ws = resolved.workspace;

      const patches = listPendingPatches(ws.root, graphId).map(
        ({ patch, relFile, touched, overlap, evaluation }) => ({
          id: patch.id,
          graphId: patch.graphId,
          title: patch.title,
          author: patch.author,
          rationale: patch.rationale,
          createdAt: patch.createdAt,
          baseHash: patch.baseHash,
          supersedes: patch.supersedes ?? [],
          file: relFile,
          summary: evaluation?.summary ?? summarizeOps(patch.ops),
          touchedNodeIds: touched.nodeIds,
          touchedEdgeKeys: touched.edgeKeys,
          isStale: evaluation?.isStale ?? false,
          hasConflicts: evaluation?.hasConflicts ?? false,
          conflictCount: evaluation?.conflictCount ?? 0,
          ...overlap,
          ...(patch.recordPlan ? { recordPlan: patch.recordPlan, records: evaluation?.records } : {}),
          ...(includeOps !== false ? { ops: patch.ops } : {})
        })
      );
      return jsonTextResult({
        ok: true,
        workspaceId: ws.id,
        workspaceRoot: ws.root,
        count: patches.length,
        patches
      });
    }
  );

  // 9. propose_graph_patch (ONLY mutation tool — never edits .tgraph.json directly!)
  server.registerTool(
    "propose_graph_patch",
    {
      description: "提交思维链图谱变更提案（Patch）。修改图谱请调用 propose_graph_patch，不要直接编辑 .tgraph.json。服务端会立即执行完整语义校验，合法时写入 .thoughtchain/patches/ 待用户在工作台审查后落盘；不合法时返回带 code/path/hint 的结构化错误供自行修正。节点时间戳（createdAt / updatedAt / statusChangedAt）由系统在应用时自动维护，无需在 ops 中填写。多行文本字段（conclusion / description / statusNote / rationale）请直接传真实换行符，不要二次转义为字面量 \\n。",
      inputSchema: z.strictObject({
        workspace: WORKSPACE_ARG_SCHEMA,
        graphId: z.string().min(1).describe("目标图谱 ID"),
        title: z.string().min(1).describe("本次变更提案的简短标题"),
        rationale: z.string().describe("变更原因与依据说明（支持直接换行，无需二次转义）"),
        author: z.string().optional().describe("提交者标识（如 codex / antigravity）"),
        supersedes: z.array(z.string().min(1)).optional().describe("显式替代的同图待审提案 ID；成功后旧案归档为 superseded"),
        allowOverlap: z.boolean().optional().describe("默认 false；仅确需并存供用户分别审查时显式放行重叠"),
        recordPlan: RecordPlanSchema.optional().describe("同图依据、决定、验证。重试沿用 requestId，纠偏换请求 ID 并保留未变记录 key。同案用 key、跨案用已有 ID。修订用 replaces，事后补录用 explains。必要修改归 required 组，可暂缓建议单列 optional，opIndices 从 0 开始。补齐时沿用原组 ID、目标和记录 ID。纯记录传空 ops。"),
        ops: z
          .array(OpSchema)
          .describe(
            "按顺序执行的原子操作列表（add_node / update_node / remove_node / add_edge / remove_edge）；conclusion / description / statusNote 需换行时请传真实换行符，不要写成字面量 \\n"
          )
      })
    },
    async ({ workspace, graphId, title, rationale, author, ops, supersedes, allowOverlap, recordPlan }) => {
      const resolved = await resolveWorkspace(workspace);
      if (!resolved.ok) return jsonTextResult(resolved.error, true);
      const ws = resolved.workspace;

      try {
        const result = await proposePatch({
          workspaceRoot: ws.root,
          graphId,
          title,
          rationale,
          author: author ?? "mcp-agent",
          supersedes,
          allowOverlap,
          recordPlan,
          ops
        });
        if (!result.deduplicated) manager?.notifyPatchesUpdated(ws.id, result.patch.graphId, path.basename(result.filePath));
        const workbenchUrl = hubUrl
          ? `${hubUrl.replace(/\/+$/, "")}/?workspace=${encodeURIComponent(ws.id)}&graph=${encodeURIComponent(result.patch.graphId)}`
          : undefined;

        return jsonTextResult({
          ok: true,
          workspaceId: ws.id,
          workspaceRoot: ws.root,
          ...(workbenchUrl ? { workbenchUrl } : {}),
          patchId: result.patch.id,
          ...(recordPlan ? {
            state: result.patch.state, deduplicated: !!result.deduplicated,
            resolved: resolveRecordPlan(graphId, recordPlan)
          } : {}),
          graphId: result.patch.graphId,
          baseHash: result.patch.baseHash,
          file: result.relFile,
          summary: result.summary,
          supersededPatchIds: result.supersededPatchIds,
          pendingCount: result.pendingCount,
          pendingNotice: result.patch.state !== "pending"
            ? `该请求已处理（${result.patch.state}），未新增待审提案。`
            : result.pendingCount >= 2
              ? `当前图谱已积压 ${result.pendingCount} 份待审提案，请提醒用户先在工作台审查后再继续叠加${workbenchUrl ? `（${workbenchUrl}）` : ""}`
              : `提案已提交，请提醒用户前往工作台审查${workbenchUrl ? `（${workbenchUrl}）` : ""}。`,
          warnings: result.patch.diagnostics
        });
      } catch (err) {
        if (err instanceof PendingPatchOverlapError) {
          return jsonTextResult(
            {
              ok: false,
              workspaceId: ws.id,
              workspaceRoot: ws.root,
              code: err.code,
              message: err.message,
              overlaps: err.overlaps,
              hint: err.hint
            },
            true
          );
        }
        if (err instanceof ApplyError) {
          return jsonTextResult(
            {
              ok: false,
              workspaceId: ws.id,
              workspaceRoot: ws.root,
              code: err.diagnostics.some((d) => d.code === "INVALID_SUPERSEDES")
                ? "INVALID_SUPERSEDES"
                : "VALIDATION_ERROR",
              message: err.message,
              diagnostics: err.diagnostics
            },
            true
          );
        }
        return jsonTextResult(
          {
            ok: false,
            workspaceId: ws.id,
            workspaceRoot: ws.root,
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
    "audit_execution_flow",
    {
      title: "审查思维链执行流与依赖真实性",
      description:
        "结合真实代码、Schema 与团队产能，调用 get_graph_topology 与 simulate_graph_diff 双向审查图谱中的伪并行（漏边/隐性耦合）与真伪串行；未经用户明确同意严禁调用 propose_graph_patch。",
      argsSchema: {
        graphId: z
          .string()
          .optional()
          .describe("可选：目标图谱 ID；省略时先调用 list_graphs 确认"),
        context: z
          .string()
          .optional()
          .describe("可选：执行背景（如几人 / 几个并发 Agent、工程偏好、外部阻塞耗时量级等）")
      }
    },
    ({ graphId, context }) => {
      const targetLine = graphId
        ? `目标图谱：\`${graphId}\`（直接调用 \`get_graph_topology({ graphId: "${graphId}" })\`）。`
        : "目标图谱：未指定（请先调用 `list_graphs` 确认目标 `graphId`，再调用 `get_graph_topology({ graphId })`）。";
      const contextLine = context ? `\n补充执行背景：${context}` : "";
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                targetLine + contextLine,
                "",
                "目标：结合项目真实工程状态与团队产能，审查图谱依赖是否匹配现实——既要找出**伪并行（隐性接口/库表/文件耦合、外部数据结构未明却提前开发导致的返工）**，也要识别**真正卡住当前人手/工期的伪串行**，给出最小返工的推进波次。",
                "",
                "原则：",
                "1. **先确认执行背景（若未知，先简短问用户 2–3 个关键问题，不要臆测）**：实际并行产能（几人 / 几个并发 Agent）？偏好“先冻契约再并行”还是“薄代码先落盘当契约”？哪些阻塞是长等待（跨团队排期），哪些只需半小时沟通？",
                "2. **必须核验真实代码与文档**：调用 `get_graph_topology` 获取波次、跨泳道边与关联文件路径后，结合工作区真实代码、Schema、接口定义与已拍板决策逐项交叉验证；严禁仅凭图谱文字纸上谈兵。",
                "3. **务实克制，不刷指标**：只提“能避免真实返工”或“在当前产能下能实质缩短总耗时”的改边/划界建议；平等支持加边、删边、划清职责边界或无需改图，若当前结构已合理直接说明，绝不为提高 L0 宽度制造多余抽象层。",
                "4. **先试算再确认**：若涉及加/删边或节点调整，先用 `simulate_graph_diff` 校验无环、无悬空节点；向用户展示简洁的局部改前/改后 Mermaid 对照与理由（所有节点均须附带标题），**未经用户明确同意，严禁调用 `propose_graph_patch`**（也不改动 `done` / `discarded` 节点）。"
              ].join("\n")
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

/** Handles stateless Streamable HTTP MCP requests against a Hub or isolated WorkspaceManager. */
export async function handleHubMcpHttpRequest(
  manager: WorkspaceManager,
  request: Request,
  options?: { pinnedWorkspaceId?: string; hubUrl?: string }
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }

  let queryWorkspace: string | undefined;
  try {
    const url = new URL(request.url);
    queryWorkspace = url.searchParams.get("workspace") ?? undefined;
  } catch {
    queryWorkspace = undefined;
  }
  const headerWorkspace = request.headers.get("x-tchain-workspace") ?? undefined;
  const requestWorkspace = headerWorkspace?.trim() || queryWorkspace?.trim() || undefined;

  let serverOptions: CreateMcpServerOptions;
  if (options?.pinnedWorkspaceId) {
    const entry = manager.getEntry(options.pinnedWorkspaceId);
    if (!entry) {
      return new Response(
        JSON.stringify({
          ok: false,
          code: "WORKSPACE_NOT_FOUND",
          message: `Workspace not found: ${options.pinnedWorkspaceId}`
        }),
        { status: 404, headers: { "Content-Type": "application/json; charset=utf-8" } }
      );
    }
    serverOptions = {
      mode: manager.mode === "isolated" ? "isolated" : "pinned",
      manager,
      pinnedWorkspace: { id: entry.id, root: entry.root, name: entry.name },
      requestWorkspace,
      hubUrl: options.hubUrl
    };
  } else if (manager.mode === "isolated") {
    const sole = manager.getRegistry().workspaces[0]!;
    serverOptions = {
      mode: "isolated",
      manager,
      pinnedWorkspace: { id: sole.id, root: sole.root, name: sole.name },
      requestWorkspace,
      hubUrl: options?.hubUrl
    };
  } else {
    serverOptions = {
      mode: "hub",
      manager,
      requestWorkspace,
      hubUrl: options?.hubUrl
    };
  }

  const server = createThoughtChainMcpServer(serverOptions);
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

/** Legacy single-workspace HTTP MCP handler (kept for compatibility). */
export async function handleMcpHttpRequest(workspaceRoot: string, request: Request): Promise<Response> {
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
