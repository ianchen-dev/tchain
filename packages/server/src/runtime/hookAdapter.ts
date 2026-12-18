import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readHubRecord } from "../hub.js";
import { RuntimeStore } from "./store.js";
import type {
  AgentKind,
  HookBindingHint,
  NormalizedHookEvent,
  SessionStatus
} from "./types.js";

export interface NormalizeHookOptions {
  env?: NodeJS.ProcessEnv;
  now?: Date;
  antigravityBrainDir?: string;
}

const DISPATCH_ANCHOR_RE =
  /^\s*(?:>\s*)?`?tchain-dispatch`?\s*:\s*`?([^/`\s]+)`?\s*\/\s*`?([^/`\s]+)`?\s*\/\s*`?([^/`\s]+)`?\s*$/i;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

function pickString(...values: unknown[]): string | undefined {
  for (const val of values) {
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

function pickPositiveInt(...values: unknown[]): number | undefined {
  for (const val of values) {
    if (typeof val === "number" && Number.isInteger(val) && val > 0) {
      return val;
    }
    if (typeof val === "string" && /^\d+$/.test(val.trim())) {
      const n = Number.parseInt(val.trim(), 10);
      if (Number.isInteger(n) && n > 0) return n;
    }
  }
  return undefined;
}

/**
 * Parses an explicit desktop dispatch anchor from the first non-empty line of a prompt:
 * `> `tchain-dispatch`: `<workspaceId>` / `<graphId>` / `<nodeId>``
 * or `> tchain-dispatch: <workspaceId> / <graphId> / <nodeId>`
 */
export function parseDispatchPromptAnchor(
  promptText: string | undefined
): { workspaceHint: string; graphId: string; nodeId: string } | null {
  if (!promptText) return null;
  const lines = promptText.split(/\r?\n/);
  const firstNonEmpty = lines.find((line) => line.trim().length > 0);
  if (!firstNonEmpty) return null;
  const match = firstNonEmpty.match(DISPATCH_ANCHOR_RE);
  if (!match) return null;
  const workspaceHint = match[1]?.trim();
  const graphId = match[2]?.trim();
  const nodeId = match[3]?.trim();
  if (!workspaceHint || !graphId || !nodeId) return null;
  return { workspaceHint, graphId, nodeId };
}

function extractPromptTitle(promptText: string | undefined): string | undefined {
  if (!promptText) return undefined;
  const nonEmptyLines = promptText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (nonEmptyLines.length === 0) return undefined;
  if (DISPATCH_ANCHOR_RE.test(nonEmptyLines[0]!) && nonEmptyLines.length > 1) {
    return nonEmptyLines[1]!.replace(/\*\*/g, "").trim();
  }
  return nonEmptyLines[0]!;
}

function extractCwd(agent: AgentKind, raw: Record<string, unknown>): string | undefined {
  if (agent === "agy") {
    const wsPaths = raw.workspacePaths ?? raw.workspace_paths;
    if (Array.isArray(wsPaths)) {
      const first = pickString(wsPaths[0]);
      if (first) return first;
    }
  }
  return pickString(raw.cwd, raw.workingDirectory, raw.working_directory, raw.projectDir);
}

function extractSessionId(agent: AgentKind, raw: Record<string, unknown>): string | undefined {
  if (agent === "agy") {
    return pickString(
      raw.conversationId,
      raw.conversation_id,
      raw.session_id,
      raw.sessionId
    );
  }
  return pickString(
    raw.session_id,
    raw.sessionId,
    raw.conversationId,
    raw.conversation_id
  );
}

function extractEventName(raw: Record<string, unknown>): string {
  const explicit = pickString(
    raw.hook_event_name,
    raw.hookEventName,
    raw.eventName,
    raw.event_name,
    raw.event,
    raw.type
  );
  if (explicit) return explicit;
  if (raw.toolCall || raw.tool_call || raw.tool_name || raw.toolName) {
    return "PreToolUse";
  }
  if (raw.prompt || raw.lastUserInput || raw.user_prompt) {
    return "UserPromptSubmit";
  }
  return "Unknown";
}

function extractToolInfo(
  agent: AgentKind,
  raw: Record<string, unknown>
): { toolName?: string; toolInput: Record<string, unknown> | null } {
  if (agent === "agy") {
    const tc = asRecord(raw.toolCall ?? raw.tool_call);
    if (tc) {
      const toolName = pickString(tc.name, tc.toolName, tc.tool_name);
      const toolInput = asRecord(tc.args ?? tc.arguments ?? tc.input);
      return { toolName, toolInput };
    }
  }
  const toolName = pickString(raw.tool_name, raw.toolName, asRecord(raw.toolCall)?.name);
  const toolInput = asRecord(
    raw.tool_input ?? raw.toolInput ?? asRecord(raw.toolCall)?.args ?? raw.arguments
  );
  return { toolName, toolInput };
}

function formatToolActivity(
  toolName: string | undefined,
  toolInput: Record<string, unknown> | null
): string | undefined {
  if (!toolName) return undefined;
  const lower = toolName.toLowerCase();

  if (toolName === "call_mcp_tool" && toolInput) {
    const server = pickString(toolInput.ServerName, toolInput.serverName);
    const mcpTool = pickString(toolInput.ToolName, toolInput.toolName);
    if (server && mcpTool) return `MCP: ${server}.${mcpTool}`;
  }

  if (
    lower === "bash" ||
    lower === "run_command" ||
    lower === "shell" ||
    lower === "exec_command"
  ) {
    const cmd = pickString(
      toolInput?.command,
      toolInput?.CommandLine,
      toolInput?.cmd,
      toolInput?.script
    );
    if (cmd) {
      const compact = cmd.replace(/\s+/g, " ").trim();
      const short = compact.length > 80 ? `${compact.slice(0, 79)}…` : compact;
      return `${toolName}: ${short}`;
    }
  }

  const fileTarget = pickString(
    toolInput?.file_path,
    toolInput?.path,
    toolInput?.Path,
    toolInput?.target_file
  );
  if (fileTarget) {
    return `${toolName}: ${path.basename(fileTarget)}`;
  }

  return toolName;
}

function responseObjectHasError(value: unknown, depth = 0): boolean {
  if (depth > 3 || value === null || value === undefined) return false;

  if (typeof value === "string") {
    const parsed = asRecord(value);
    if (parsed) return responseObjectHasError(parsed, depth + 1);
    return false;
  }

  if (Array.isArray(value)) {
    return value.some((item) => responseObjectHasError(item, depth + 1));
  }

  const rec = asRecord(value);
  if (!rec) return false;

  if (rec.isError === true || rec.is_error === true) return true;
  if (rec.ok === false || rec.success === false) return true;
  if (typeof rec.error === "string" && rec.error.trim().length > 0) return true;
  if (rec.error && typeof rec.error === "object") return true;

  const status = pickString(rec.status)?.toLowerCase();
  if (status === "error" || status === "failed" || status === "failure") return true;

  if (Array.isArray(rec.content)) {
    for (const part of rec.content) {
      const pRec = asRecord(part);
      if (pRec && typeof pRec.text === "string" && responseObjectHasError(pRec.text, depth + 1)) {
        return true;
      }
    }
  }

  if (rec.result !== undefined && responseObjectHasError(rec.result, depth + 1)) return true;
  if (rec.output !== undefined && responseObjectHasError(rec.output, depth + 1)) return true;
  if (rec.response !== undefined && responseObjectHasError(rec.response, depth + 1)) return true;

  return false;
}

/**
 * Checks whether a PostToolUse payload indicates tool failure (isError / ok:false / error status),
 * so failed calls like WORKSPACE_AMBIGUOUS or NOT_FOUND are never recorded as bindings.
 */
export function isPostToolUseError(raw: Record<string, unknown>): boolean {
  if (raw.isError === true || raw.is_error === true) return true;
  if (raw.ok === false || raw.success === false) return true;
  if (typeof raw.error === "string" && raw.error.trim().length > 0) return true;
  if (raw.error && typeof raw.error === "object") return true;

  const topStatus = pickString(raw.status)?.toLowerCase();
  if (topStatus === "error" || topStatus === "failed" || topStatus === "failure") return true;

  const tc = asRecord(raw.toolCall ?? raw.tool_call);
  if (tc && responseObjectHasError(tc, 1)) return true;

  const candidates = [
    raw.tool_response,
    raw.toolResponse,
    raw.tool_result,
    raw.toolResult,
    raw.result,
    raw.response,
    raw.output
  ];
  return candidates.some((c) => responseObjectHasError(c, 1));
}

function extractTchainMcpCall(
  raw: Record<string, unknown>,
  toolName: string | undefined,
  toolInput: Record<string, unknown> | null
): { mcpTool: string; args: Record<string, unknown> } | null {
  if (!toolName) return null;

  // Antigravity: call_mcp_tool(ServerName: "tchain", ToolName: "...", Arguments: {...})
  if (toolName === "call_mcp_tool" && toolInput) {
    const serverName = pickString(toolInput.ServerName, toolInput.serverName);
    const mcpTool = pickString(toolInput.ToolName, toolInput.toolName);
    const args = asRecord(toolInput.Arguments ?? toolInput.arguments) ?? {};
    if (serverName === "tchain" && mcpTool) {
      return { mcpTool, args };
    }
    return null;
  }

  // Codex / Claude: mcp__tchain__<tool> or tchain__<tool> or tchain:<tool>
  const prefixed = toolName.match(/^(?:mcp__tchain__|tchain__|tchain:)(.+)$/);
  if (prefixed && prefixed[1]) {
    return { mcpTool: prefixed[1], args: toolInput ?? {} };
  }

  const mcpServer = pickString(raw.mcp_server, raw.mcpServer, toolInput?.serverName);
  if (mcpServer === "tchain") {
    return { mcpTool: toolName, args: toolInput ?? {} };
  }

  return null;
}

/**
 * Weak MCP sniff (PostToolUse only, after confirming no error):
 * - get_node_context / get_nodes -> role: "referenced" (NEVER primary!)
 * - propose_graph_patch -> role: "patched" (NEVER primary!) + completedNodeIds if ops set status="done"
 */
function extractWeakMcpBindingHint(
  raw: Record<string, unknown>,
  toolName: string | undefined,
  toolInput: Record<string, unknown> | null
): HookBindingHint | undefined {
  const mcpCall = extractTchainMcpCall(raw, toolName, toolInput);
  if (!mcpCall) return undefined;

  const { mcpTool, args } = mcpCall;
  const graphId = pickString(args.graphId, args.graph_id);
  if (!graphId) return undefined;
  const workspaceHint = pickString(args.workspace, args.workspaceId, args.workspace_id);

  if (mcpTool === "get_node_context") {
    const nodeId = pickString(args.nodeId, args.node_id);
    if (!nodeId) return undefined;
    return {
      ...(workspaceHint ? { workspaceHint } : {}),
      graphId,
      nodeIds: [nodeId],
      role: "referenced",
      source: "mcp_sniff"
    };
  }

  if (mcpTool === "get_nodes") {
    const rawIds = Array.isArray(args.nodeIds) ? args.nodeIds : [];
    const nodeIds = rawIds
      .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      .map((id) => id.trim());
    if (nodeIds.length === 0) return undefined;
    return {
      ...(workspaceHint ? { workspaceHint } : {}),
      graphId,
      nodeIds,
      role: "referenced",
      source: "mcp_sniff"
    };
  }

  if (mcpTool === "propose_graph_patch") {
    const ops = Array.isArray(args.ops) ? args.ops : [];
    const touchedIds = new Set<string>();
    const edgeIds = new Set<string>();
    const completedIds = new Set<string>();

    for (const rawOp of ops) {
      const op = asRecord(rawOp);
      if (!op) continue;
      const opKind = pickString(op.op);
      if (opKind === "add_node") {
        const nodeObj = asRecord(op.node);
        const nid = pickString(nodeObj?.id);
        if (nid) {
          touchedIds.add(nid);
          if (pickString(nodeObj?.status) === "done") {
            completedIds.add(nid);
          }
        }
      } else if (opKind === "update_node") {
        const nid = pickString(op.id);
        if (nid) {
          touchedIds.add(nid);
          const setObj = asRecord(op.set);
          if (pickString(setObj?.status) === "done") {
            completedIds.add(nid);
          }
        }
      } else if (opKind === "remove_node") {
        const nid = pickString(op.id);
        if (nid) touchedIds.add(nid);
      } else if (opKind === "add_edge" || opKind === "remove_edge") {
        const src = pickString(op.source);
        const tgt = pickString(op.target);
        if (src) edgeIds.add(src);
        if (tgt) edgeIds.add(tgt);
      }
    }

    const targets = touchedIds.size > 0 ? [...touchedIds] : [...edgeIds];
    if (targets.length === 0) return undefined;
    return {
      ...(workspaceHint ? { workspaceHint } : {}),
      graphId,
      nodeIds: targets,
      role: "patched",
      source: "mcp_sniff",
      ...(completedIds.size > 0 ? { completedNodeIds: [...completedIds] } : {})
    };
  }

  return undefined;
}

function extractDispatchEnvBinding(env: NodeJS.ProcessEnv): HookBindingHint | undefined {
  const workspaceHint = pickString(env.TCHAIN_DISPATCH_WORKSPACE);
  const graphId = pickString(env.TCHAIN_DISPATCH_GRAPH);
  const nodeId = pickString(env.TCHAIN_DISPATCH_NODE);
  if (!workspaceHint || !graphId || !nodeId) return undefined;
  return {
    workspaceHint,
    graphId,
    nodeIds: [nodeId],
    role: "primary",
    source: "dispatch_env"
  };
}

/**
 * Checks whether an Antigravity transcript starts with a non-USER_INPUT entry,
 * which indicates a spawned subagent conversation rather than a user-initiated thread.
 */
export function isAgySubagentTranscript(transcriptPath: string): boolean {
  let fd: number | null = null;
  try {
    if (!fs.existsSync(transcriptPath)) return false;
    fd = fs.openSync(transcriptPath, "r");
    const buf = Buffer.alloc(4096);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    if (bytesRead <= 0) return false;
    const chunk = buf.toString("utf8", 0, bytesRead);
    const firstLine = chunk.split(/\r?\n/, 1)[0]?.trim();
    if (!firstLine) return false;
    const parsed = asRecord(JSON.parse(firstLine));
    if (!parsed) return false;

    const kind = pickString(parsed.type, parsed.kind, parsed.entryType, parsed.eventType);
    if (kind) {
      const upper = kind.toUpperCase();
      if (upper === "USER_INPUT" || upper === "USER_MESSAGE" || upper === "USER") {
        return false;
      }
      return true;
    }

    const role = pickString(parsed.role)?.toLowerCase();
    if (role && role !== "user") {
      return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function detectAgySubagent(
  sessionId: string,
  raw: Record<string, unknown>,
  antigravityBrainDir?: string
): { isSubagent: boolean; parentSessionId?: string } {
  const parentSessionId = pickString(
    raw.parentConversationId,
    raw.parent_conversation_id,
    raw.parentSessionId,
    raw.parent_session_id
  );
  if (
    raw.isSubagent === true ||
    raw.is_subagent === true ||
    parentSessionId !== undefined ||
    pickString(raw.agentType, raw.agent_type)?.toLowerCase() === "subagent"
  ) {
    return { isSubagent: true, ...(parentSessionId ? { parentSessionId } : {}) };
  }

  const explicitTranscript = pickString(raw.transcriptPath, raw.transcript_path);
  const brainDir =
    antigravityBrainDir ?? path.join(os.homedir(), ".gemini", "antigravity", "brain");
  const candidateTranscript =
    explicitTranscript ??
    path.join(brainDir, sessionId, ".system_generated", "logs", "transcript.jsonl");

  if (isAgySubagentTranscript(candidateTranscript)) {
    return { isSubagent: true };
  }

  return { isSubagent: false };
}

export function normalizeHookPayload(
  agent: AgentKind,
  rawPayload: unknown,
  options: NormalizeHookOptions = {}
): NormalizedHookEvent | null {
  const raw = asRecord(rawPayload);
  if (!raw) return null;

  const sessionId = extractSessionId(agent, raw);
  if (!sessionId) return null;

  const eventName = extractEventName(raw);
  const env = options.env ?? process.env;
  const cwd = extractCwd(agent, raw);
  const pid = pickPositiveInt(raw.pid, raw.process_id, raw.processId);
  const { toolName, toolInput } = extractToolInfo(agent, raw);

  let status: SessionStatus | undefined;
  let title: string | undefined;
  let activity: string | undefined;
  let waitingReason: string | null | undefined;
  let worktreePath: string | undefined;
  let isSubagent = false;
  let parentSessionId: string | undefined;
  let subagentStatus: "working" | "done" | undefined;
  let bindingHint: HookBindingHint | undefined;

  if (agent === "agy") {
    const sub = detectAgySubagent(sessionId, raw, options.antigravityBrainDir);
    isSubagent = sub.isSubagent;
    parentSessionId = sub.parentSessionId;
  } else {
    parentSessionId = pickString(raw.parent_session_id, raw.parentSessionId);
    if (raw.is_subagent === true || raw.isSubagent === true || parentSessionId) {
      isSubagent = true;
    }
  }

  switch (eventName) {
    case "SessionStart": {
      status = "idle";
      waitingReason = null;
      activity = "会话已启动";
      if (!isSubagent) {
        bindingHint = extractDispatchEnvBinding(env);
        worktreePath = pickString(env.TCHAIN_DISPATCH_WORKTREE);
      }
      break;
    }
    case "UserPromptSubmit": {
      status = "working";
      waitingReason = null;
      const promptRaw = pickString(raw.prompt, raw.user_prompt, raw.message);
      title = extractPromptTitle(promptRaw);
      activity = "处理用户指令";
      if (!isSubagent) {
        const anchor = parseDispatchPromptAnchor(promptRaw);
        if (anchor) {
          bindingHint = {
            workspaceHint: anchor.workspaceHint,
            graphId: anchor.graphId,
            nodeIds: [anchor.nodeId],
            role: "primary",
            source: "dispatch_prompt"
          };
        }
      }
      break;
    }
    case "PreInvocation": {
      status = "working";
      waitingReason = null;
      const inputRaw = pickString(raw.lastUserInput, raw.userInput, raw.prompt);
      const invNum =
        typeof raw.invocationNum === "number"
          ? raw.invocationNum
          : typeof raw.invocation_num === "number"
            ? raw.invocation_num
            : undefined;
      title = extractPromptTitle(inputRaw);
      activity = "思考与规划";
      // Only parse dispatch_prompt on fresh user turn (invocationNum === 0 or omitted),
      // so mid-turn tool loops never re-activate a binding that was just auto-completed.
      if (!isSubagent && (invNum === undefined || invNum === 0)) {
        const anchor = parseDispatchPromptAnchor(inputRaw);
        if (anchor) {
          bindingHint = {
            workspaceHint: anchor.workspaceHint,
            graphId: anchor.graphId,
            nodeIds: [anchor.nodeId],
            role: "primary",
            source: "dispatch_prompt"
          };
        }
      }
      break;
    }
    case "PreToolUse": {
      const lowerTool = toolName?.toLowerCase() ?? "";
      if (lowerTool === "ask_question" || lowerTool === "askuserquestion") {
        status = "waiting_user";
        waitingReason = "等待用户回答问题";
      } else {
        status = "working";
        waitingReason = null;
      }
      // v0.3 anti-misbinding rule: PreToolUse NEVER creates bindings; only updates activity.
      activity = formatToolActivity(toolName, toolInput) ?? "执行工具";
      break;
    }
    case "PostToolUse": {
      status = "working";
      waitingReason = null;
      activity = formatToolActivity(toolName, toolInput) ?? "工具调用完成";
      // v0.3 anti-misbinding rule: only record weak (referenced/patched) bindings
      // after confirming PostToolUse succeeded without errors.
      if (!isSubagent && !isPostToolUseError(raw)) {
        bindingHint = extractWeakMcpBindingHint(raw, toolName, toolInput);
      }
      break;
    }
    case "PermissionRequest": {
      status = "waiting_user";
      const msg = pickString(raw.message, raw.reason);
      waitingReason = msg ?? (toolName ? `等待权限确认：${toolName}` : "等待权限确认");
      activity = formatToolActivity(toolName, toolInput) ?? waitingReason;
      break;
    }
    case "Notification": {
      const nType = pickString(raw.notification_type, raw.notificationType)?.toLowerCase();
      if (nType === "permission_prompt" || nType === "elicitation_dialog") {
        status = "waiting_user";
        waitingReason = pickString(raw.message, raw.title) ?? "等待人工确认";
        activity = waitingReason;
      } else {
        activity = pickString(raw.message, raw.title);
      }
      break;
    }
    case "Stop":
    case "Interrupt": {
      status = "idle";
      waitingReason = null;
      activity = eventName === "Interrupt" ? "已中断" : "本轮已完成";
      if (isSubagent) subagentStatus = "done";
      break;
    }
    case "SessionEnd": {
      status = "ended";
      waitingReason = null;
      activity = "会话已结束";
      if (isSubagent) subagentStatus = "done";
      break;
    }
    case "SubagentStart": {
      const subId = pickString(raw.subagent_id, raw.subagentId, raw.agent_id, raw.agentId);
      if (subId && subId !== sessionId) {
        return {
          agent,
          sessionId: subId,
          eventName,
          status: "working",
          cwd,
          activity: pickString(raw.description, raw.role, raw.agent_type) ?? "子 Agent 启动",
          isSubagent: true,
          parentSessionId: sessionId,
          subagentStatus: "working",
          timestamp: (options.now ?? new Date()).toISOString()
        };
      }
      status = "working";
      activity = "子 Agent 运行中";
      break;
    }
    case "SubagentStop": {
      const subId = pickString(raw.subagent_id, raw.subagentId, raw.agent_id, raw.agentId);
      if (subId && subId !== sessionId) {
        return {
          agent,
          sessionId: subId,
          eventName,
          status: "idle",
          cwd,
          activity: "子 Agent 已完成",
          isSubagent: true,
          parentSessionId: sessionId,
          subagentStatus: "done",
          timestamp: (options.now ?? new Date()).toISOString()
        };
      }
      activity = "子 Agent 已完成";
      break;
    }
    default: {
      activity = formatToolActivity(toolName, toolInput);
      break;
    }
  }

  return {
    agent,
    sessionId,
    eventName,
    ...(status ? { status } : {}),
    ...(cwd ? { cwd } : {}),
    ...(title ? { title } : {}),
    ...(activity ? { activity } : {}),
    ...(waitingReason !== undefined ? { waitingReason } : {}),
    ...(pid ? { pid } : {}),
    ...(worktreePath ? { worktreePath } : {}),
    ...(isSubagent ? { isSubagent: true } : {}),
    ...(parentSessionId ? { parentSessionId } : {}),
    ...(subagentStatus ? { subagentStatus } : {}),
    ...(bindingHint ? { bindingHint } : {}),
    timestamp: (options.now ?? new Date()).toISOString()
  };
}

export interface DeliverHookOptions {
  tchainHome?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Sends a normalized hook event to the running local Hub (loopback, 800ms timeout).
 * If the Hub is offline or unreachable, falls back to direct atomic write into
 * `~/.tchain/runtime/sessions.json`. Never throws.
 */
export async function deliverHookEvent(
  event: NormalizedHookEvent,
  options: DeliverHookOptions = {}
): Promise<{ deliveredVia: "hub" | "file" | "ignored" }> {
  try {
    const hub = readHubRecord(options.tchainHome);
    const fetchImpl = options.fetchFn ?? fetch;
    if (hub) {
      try {
        const res = await fetchImpl(`http://127.0.0.1:${hub.port}/api/runtime/hook`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(event),
          signal: AbortSignal.timeout(options.timeoutMs ?? 800)
        });
        if (res.ok) {
          return { deliveredVia: "hub" };
        }
      } catch {
        // Fall through to direct atomic file write
      }
    }

    const store = new RuntimeStore({ tchainHome: options.tchainHome });
    await store.ingestEvent(event);
    return { deliveredVia: "file" };
  } catch {
    return { deliveredVia: "ignored" };
  }
}

export async function processHookStdin(
  agent: AgentKind,
  stdinText: string,
  options: NormalizeHookOptions & DeliverHookOptions = {}
): Promise<{ deliveredVia: "hub" | "file" | "ignored" }> {
  try {
    const trimmed = stdinText.trim();
    if (!trimmed) return { deliveredVia: "ignored" };
    const parsed = JSON.parse(trimmed);
    const normalized = normalizeHookPayload(agent, parsed, options);
    if (!normalized) return { deliveredVia: "ignored" };
    return await deliverHookEvent(normalized, options);
  } catch {
    return { deliveredVia: "ignored" };
  }
}
