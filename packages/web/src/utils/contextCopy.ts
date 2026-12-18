import {
  compileContext,
  compileDispatchPrompt,
  compileNodeAnchor,
  type CompiledDispatchPromptResult,
  type Graph
} from "@tchain/core";

export type NodeContextCopyMode = "full-collapsed" | "full-expanded" | "anchor";

export interface NodeContextCopyOption {
  id: NodeContextCopyMode;
  buttonLabel: string;
  buttonTitle: string;
  menuLabel: string;
  menuDescription: string;
  toastLabel: string;
}

export const DEFAULT_NODE_CONTEXT_COPY_MODE: NodeContextCopyMode = "full-collapsed";
export const NODE_CONTEXT_COPY_MODE_STORAGE_KEY = "tchain:inspector-context-copy-mode";

export const NODE_CONTEXT_COPY_OPTIONS: readonly NodeContextCopyOption[] = [
  {
    id: "full-collapsed",
    buttonLabel: "复制 AI 上下文",
    buttonTitle: "复制 6 段式完整 AI 上下文（默认折叠远端附件备注，适合无 MCP 对话）",
    menuLabel: "复制完整 AI 上下文（6 段简报）",
    menuDescription: "适合无 MCP 的外部对话；默认折叠远端附件备注",
    toastLabel: "完整 AI 上下文"
  },
  {
    id: "full-expanded",
    buttonLabel: "复制完整上下文",
    buttonTitle: "复制 6 段式完整 AI 上下文（展开全部附件备注）",
    menuLabel: "复制完整 AI 上下文（展开全部附件）",
    menuDescription: "不折叠远端附件，输出全量证据明细",
    toastLabel: "完整 AI 上下文（全量附件）"
  },
  {
    id: "anchor",
    buttonLabel: "复制 MCP 锚点",
    buttonTitle: "复制轻量 MCP 锚点（极省 Token，适合已接 tchain-mcp 的本地 Agent）",
    menuLabel: "复制轻量 MCP 锚点",
    menuDescription: "适合已接 tchain-mcp 的本地 Agent；仅含定位标识、当前节点与跨边界边",
    toastLabel: "轻量 MCP 锚点"
  }
] as const;

export function isNodeContextCopyMode(value: unknown): value is NodeContextCopyMode {
  return value === "full-collapsed" || value === "full-expanded" || value === "anchor";
}

export function getNodeContextCopyOption(mode: NodeContextCopyMode): NodeContextCopyOption {
  return (
    NODE_CONTEXT_COPY_OPTIONS.find((opt) => opt.id === mode) ??
    NODE_CONTEXT_COPY_OPTIONS[0]!
  );
}

export function loadNodeContextCopyMode(
  storage?: Pick<Storage, "getItem"> | null
): NodeContextCopyMode {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    const raw = target?.getItem(NODE_CONTEXT_COPY_MODE_STORAGE_KEY);
    return isNodeContextCopyMode(raw) ? raw : DEFAULT_NODE_CONTEXT_COPY_MODE;
  } catch {
    return DEFAULT_NODE_CONTEXT_COPY_MODE;
  }
}

export function saveNodeContextCopyMode(
  mode: NodeContextCopyMode,
  storage?: Pick<Storage, "setItem"> | null
): void {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    target?.setItem(NODE_CONTEXT_COPY_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota or privacy mode errors
  }
}

export function compileNodeCopyPayload(
  graph: Graph,
  nodeId: string,
  mode: NodeContextCopyMode,
  workspaceId?: string | null
): { mode: NodeContextCopyMode; text: string; estimatedTokens: number } {
  const wsId = workspaceId?.trim() || undefined;
  if (mode === "anchor") {
    const compiled = compileNodeAnchor(graph, nodeId, {
      format: "md",
      workspaceId: wsId
    });
    return {
      mode,
      text: compiled.text,
      estimatedTokens: compiled.estimatedTokens
    };
  }
  const compiled = compileContext(graph, nodeId, {
    format: "md",
    workspaceId: wsId,
    collapseRemoteEvidence: mode === "full-collapsed"
  });
  return {
    mode,
    text: compiled.text,
    estimatedTokens: compiled.estimatedTokens
  };
}

export function formatNodeContextCopyToast(
  nodeId: string,
  mode: NodeContextCopyMode,
  estimatedTokens: number
): string {
  const option = getNodeContextCopyOption(mode);
  return `已复制 ${nodeId} 的${option.toastLabel}（约 ${estimatedTokens} tokens）`;
}

export interface DispatchAgentOption {
  id: "codex" | "claude" | "agy";
  label: string;
  shortLabel: string;
  description: string;
}

export const DISPATCH_AGENT_OPTIONS: readonly DispatchAgentOption[] = [
  {
    id: "codex",
    label: "在 Windows Terminal 启动 Codex CLI",
    shortLabel: "Codex CLI",
    description: "新标签页启动 codex 并注入 TCHAIN_DISPATCH_* 实现 0 秒绑定"
  },
  {
    id: "claude",
    label: "在 Windows Terminal 启动 Claude Code CLI",
    shortLabel: "Claude Code CLI",
    description: "新标签页启动 claude 并注入 TCHAIN_DISPATCH_* 实现 0 秒绑定"
  },
  {
    id: "agy",
    label: "在 Windows Terminal 启动 Antigravity CLI",
    shortLabel: "Antigravity CLI (agy)",
    description: "新标签页启动 agy 并注入 TCHAIN_DISPATCH_* 实现 0 秒绑定"
  }
] as const;

export function compileNodeDispatchPayload(
  graph: Graph,
  nodeId: string,
  workspaceId?: string | null,
  customNote?: string
): CompiledDispatchPromptResult {
  const wsId = workspaceId?.trim() || undefined;
  return compileDispatchPrompt(graph, nodeId, {
    workspaceId: wsId,
    customNote
  });
}

export function formatNodeDispatchCopyToast(nodeId: string, estimatedTokens: number): string {
  return `已复制 ${nodeId} 的开工指令（约 ${estimatedTokens} tokens），粘贴到 Codex / Antigravity 即可自动绑定`;
}
