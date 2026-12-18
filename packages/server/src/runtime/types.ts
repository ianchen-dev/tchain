import { z } from "zod";

export const AgentKindSchema = z.enum(["codex", "agy", "claude"]);
export type AgentKind = z.infer<typeof AgentKindSchema>;

export const SessionStatusSchema = z.enum(["working", "waiting_user", "idle", "ended"]);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const BindingSourceSchema = z.enum([
  "dispatch_prompt",
  "dispatch_env",
  "manual",
  "mcp_sniff"
]);
export type BindingSource = z.infer<typeof BindingSourceSchema>;

export const BindingRoleSchema = z.enum(["primary", "referenced", "patched"]);
export type BindingRole = z.infer<typeof BindingRoleSchema>;

export const BindingStateSchema = z.enum(["active", "completed", "unbound"]);
export type BindingState = z.infer<typeof BindingStateSchema>;

export const NodeSessionBindingSchema = z.object({
  workspaceId: z.string().min(1),
  graphId: z.string().min(1),
  nodeId: z.string().min(1),
  role: BindingRoleSchema,
  state: BindingStateSchema.default("active"),
  source: BindingSourceSchema,
  boundAt: z.string().datetime(),
  lastTouchedAt: z.string().datetime()
});
export type NodeSessionBinding = z.infer<typeof NodeSessionBindingSchema>;

export const SubagentSummarySchema = z.object({
  id: z.string().min(1),
  status: z.enum(["working", "done"]),
  lastActivity: z.string().optional(),
  updatedAt: z.string().datetime()
});
export type SubagentSummary = z.infer<typeof SubagentSummarySchema>;

export const AgentSessionRecordSchema = z.object({
  version: z.literal(1),
  sessionId: z.string().min(1),
  agent: AgentKindSchema,
  status: SessionStatusSchema,
  cwd: z.string(),
  workspaceId: z.string().nullable(),
  title: z.string(),
  activity: z.string(),
  waitingReason: z.string().optional(),
  resumeCommand: z.string(),
  pid: z.number().int().positive().optional(),
  worktreePath: z.string().optional(),
  startedAt: z.string().datetime(),
  lastSeenAt: z.string().datetime(),
  endedAt: z.string().datetime().optional(),
  bindings: z.array(NodeSessionBindingSchema),
  subagents: z.array(SubagentSummarySchema)
});
export type AgentSessionRecord = z.infer<typeof AgentSessionRecordSchema>;

export const RuntimeSessionsFileSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string().datetime(),
  sessions: z.array(AgentSessionRecordSchema),
  /** Maps subagent conversationId/sessionId -> parent sessionId so subsequent events fold cleanly. */
  subagentParents: z.record(z.string(), z.string()).optional()
});
export type RuntimeSessionsFile = z.infer<typeof RuntimeSessionsFileSchema>;

export const HookBindingHintSchema = z.object({
  workspaceHint: z.string().min(1).optional(),
  graphId: z.string().min(1),
  nodeIds: z.array(z.string().min(1)).min(1),
  /**
   * "primary" ONLY for explicit dispatch signals (dispatch_prompt / dispatch_env / manual).
   * "referenced" for read-only MCP sniff (get_node_context / get_nodes).
   * "patched" for successful propose_graph_patch MCP sniff.
   */
  role: BindingRoleSchema,
  source: BindingSourceSchema,
  /** Node IDs marked status="done" by a successful propose_graph_patch, triggering auto-extinguish. */
  completedNodeIds: z.array(z.string().min(1)).optional()
});
export type HookBindingHint = z.infer<typeof HookBindingHintSchema>;

export const NormalizedHookEventSchema = z.object({
  agent: AgentKindSchema,
  sessionId: z.string().min(1),
  eventName: z.string().min(1),
  status: SessionStatusSchema.optional(),
  cwd: z.string().optional(),
  workspaceId: z.string().min(1).nullable().optional(),
  title: z.string().optional(),
  activity: z.string().optional(),
  waitingReason: z.string().nullable().optional(),
  pid: z.number().int().positive().optional(),
  worktreePath: z.string().min(1).optional(),
  timestamp: z.string().datetime().optional(),
  isSubagent: z.boolean().optional(),
  parentSessionId: z.string().min(1).optional(),
  subagentStatus: z.enum(["working", "done"]).optional(),
  bindingHint: HookBindingHintSchema.optional()
});
export type NormalizedHookEvent = z.infer<typeof NormalizedHookEventSchema>;

export const DispatchModeSchema = z.enum(["terminal", "copy_only"]);
export type DispatchMode = z.infer<typeof DispatchModeSchema>;

export const DispatchNodeBodySchema = z.object({
  agent: AgentKindSchema,
  mode: DispatchModeSchema.default("terminal"),
  useWorktree: z.boolean().default(false),
  customNote: z.string().max(1000).optional()
});
export type DispatchNodeBody = z.infer<typeof DispatchNodeBodySchema>;

export const ManualBindBodySchema = z.object({
  action: z.enum(["set_primary", "unbind", "remove"]),
  workspaceId: z.string().min(1),
  graphId: z.string().min(1),
  nodeId: z.string().min(1)
});
export type ManualBindBody = z.infer<typeof ManualBindBodySchema>;

export interface RuntimeSessionSummaryCounts {
  total: number;
  working: number;
  waitingUser: number;
  idle: number;
}

export interface GraphSessionsProjection {
  workspaceId: string;
  graphId: string;
  sessions: AgentSessionRecord[];
  byNodeId: Record<string, AgentSessionRecord[]>;
  summary: RuntimeSessionSummaryCounts;
}

export interface GlobalSessionsProjection {
  activeSessions: AgentSessionRecord[];
  counts: RuntimeSessionSummaryCounts;
  byWorkspace: Record<string, RuntimeSessionSummaryCounts>;
}

export const ACTIVE_STATUSES: ReadonlySet<SessionStatus> = new Set([
  "working",
  "waiting_user",
  "idle"
]);

export const LIVE_STATUSES: ReadonlySet<SessionStatus> = new Set([
  "working",
  "waiting_user"
]);

export function buildResumeCommand(agent: AgentKind, sessionId: string): string {
  switch (agent) {
    case "codex":
      return `codex resume ${sessionId}`;
    case "agy":
      return `agy --conversation ${sessionId}`;
    case "claude":
      return `claude --resume ${sessionId}`;
  }
}
