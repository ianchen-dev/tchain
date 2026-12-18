# Agent 会话现场感知与节点一键派发（Agent Session Runtime & Dispatch）功能设计文档

> **文档状态**：方案已拍板（v0.3 · 已加固防误绑机制，待进入 P1 实施）  
> **创建日期**：2026-12-18  
> **更新日期**：2026-12-18  
> **涉及仓库**：`tchain`（`@tchain/core` / `@tchain/server` / `@tchain/web`）  
> **关联主文档**：[思维链决策工作台-PRD.md](../思维链决策工作台-PRD.md)  
> **相关规范**：[AI 上下文复制 & MCP 变更协作](./ai-context-and-mcp.md) ｜ [横向泳道视图（Swimlane）](./swimlane-view.md) ｜ [Patch 审查治理](./patch.md) ｜ [多工作区 Hub](./multi-workspace.md)

---

## 1. 背景需求与定位边界

### 1.1 问题背景

当前 `tchain` 已经完整覆盖了**静态工程蓝图**侧的能力：DAG 依赖建模、横向泳道并行分析、解耦诊断、6 段式上下文编译（`get_node_context`）与人审 Patch 闭环（`propose_graph_patch`）。但在真实多线并行开工阶段（如 `finance-news-flash` 同时推进 `#2 代理爬虫 · Q_EGRESS_GW` 与 `#4 文档解析 · Q_PDF_2`），工作台与实际执行的 Coding Agent（Codex、Antigravity、Claude Code）之间仍存在两段断点：

1. **执行现场不可见**：工作台不知道当前有几个 Codex / Antigravity 会话正在运行、哪个会话正在处理哪个节点、哪个会话停在权限确认等你拍板；也无法在节点详情中回溯历史关联会话并一键拿到 `codex resume <id>` / `agy --conversation <id>`。
2. **从“看图排期”到“实际开工”仍有手工摩擦**：识别出 L0 就绪节点或审批完前置节点解锁下游后，用户仍需手工切窗口、组织开工提示词（指定 `workspace / graphId / nodeId`、要求查上下文与提 Patch）、再粘贴启动。

此前对外部工具（如 Trace Canvas）的调研验证表明：若在 `tchain` 之外另起一套多 Agent 看板工具，会导致**任务拆解与待办双写**、上下文被额外注入 Hook 提示词污染，且其依赖 macOS / Linux tmux 的调度机制在 Windows 桌面环境下不可用。因此最佳方案是将其中真正有价值的**「Hooks 静默采集会话现场」**与**「节点轻量一键派发」**削薄内化进 `tchain`。

### 1.2 核心设计红线与非目标（Non-Goals）

| 原则 / 非目标 | 明确约束 |
| :--- | :--- |
| **零 `.tgraph.json` Schema 变更** | 会话运行态、心跳、绑定与恢复命令属于高变动本地运行态数据，**严禁写入 `.tgraph.json` 或任何进 Git 的文件**；全部沉淀在 `~/.tchain/runtime/`，由 Hub 在展示层叠加渲染。 |
| **Hooks 纯旁路，零上下文注入** | `tchain hook` 仅做状态观测与上报，**绝不向 Agent 的 `stdout` 注入任何系统提示词**，不消耗模型上下文窗口，不干扰 Agent 思考。 |
| **零原生 C++ 依赖** | 保持 `@tchain/server` 纯 Node/TS 依赖栈（沿用 `write-file-atomic` + `proper-lockfile` + JSON/JSONL），**不引入 `better-sqlite3` 等原生编译模块**，避免 Windows 安装与打包痛点。 |
| **不做无人值守 Autopilot** | 不照搬跨多节点全自动推进的 Autopilot；保留 `tchain`「人审 Patch 把关」核心定位，通过「**审批 `done` → 自动提示新解锁节点 → 人点一下派发**」实现可控半自动闭环。 |
| **不耦合单会话对话画布** | 不在 `tchain` 内做逐轮问答卡片展开、划词追问或对话树 fork；`tchain` 聚焦**节点级工程图谱 + 会话现场状态灯 + 历史溯源入口**。 |

---

## 2. 总体架构

整体采用 **「冷热分离 + 显式开工锚点强绑定 / PostToolUse 弱溯源 + 复用现有 Hub SSE 推送」** 的四层结构：

```mermaid
flowchart LR
    subgraph AGENTS["本地 Coding Agents"]
        A1["Codex<br/>(~/.codex/hooks.json)"]
        A2["Antigravity (agy)<br/>(~/.gemini/config/hooks.json)"]
        A3["Claude Code<br/>(~/.claude/settings.json)"]
    end

    subgraph HOOK["旁路采集 CLI (@tchain/server)"]
        H1["tchain hook --agent &lt;kind&gt;<br/>1. 标准化事件与状态<br/>2. 解析开工锚点强绑定 / PostToolUse 弱溯源<br/>3. 过滤子 Agent 防污染<br/>4. stdout 零输出 / 异常静默退出"]
    end

    subgraph RUNTIME["本地热态存储 (~/.tchain/runtime/)"]
        R1["sessions.json<br/>(活跃与近期会话 + 节点绑定)"]
        R2["archive/YYYY-MM.jsonl<br/>(历史会话按月归档)"]
    end

    subgraph HUB["tchain Hub (@tchain/server)"]
        S1["RuntimeStore<br/>POST /api/runtime/hook<br/>GET .../sessions<br/>POST .../dispatch"]
        S2["HubEvent SSE<br/>sessions:updated"]
        S3["applyPatchById<br/>计算 newlyUnlockedNodes"]
    end

    subgraph WEB["工作台 UI (@tchain/web)"]
        W1["节点卡片 & 泳道表头<br/>🟢 工作中 / 🟡 等确认"]
        W2["InspectorDrawer<br/>实时现场 + 历史 resume + 一键派发"]
        W3["PatchReviewDrawer<br/>审批 done 后解锁联动提示条"]
    end

    A1 & A2 & A3 -->|"stdin JSON"| H1
    H1 -->|"HTTP 回环优先 / 离线直写降级"| S1
    H1 -.->|"Hub 未启动时降级"| R1
    S1 <--> R1
    S1 --> R2
    S1 --> S2 --> W1 & W2
    S3 --> W3
    W2 & W3 -->|"复制开工指令 / wt.exe 启动 CLI"| AGENTS
```

---

## 3. 分阶段功能规格（P1 ~ P3）

### 3.1 P1：活体会话感知与历史溯源（MVP 核心）

#### 3.1.1 本地热态存储设计（`~/.tchain/runtime/`）

沿用 [packages/server/src/registry.ts](../../packages/server/src/registry.ts) 的 `getTchainHome()`（默认 `~/.tchain`，支持 `TCHAIN_HOME` 覆写），新增隔离目录 `~/.tchain/runtime/`：

- **`~/.tchain/runtime/sessions.json`**：存放所有 `working / waiting_user / idle` 会话以及最近 30 天内 `ended` 的会话索引；使用 `write-file-atomic` + `proper-lockfile`（`.sessions.lock`）原子读写，与 `workspaces.json` 一致。
- **`~/.tchain/runtime/archive/YYYY-MM.jsonl`**：超过保留窗口（默认 30 天）或条目数超阈值（如 > 500 条）的已结束会话自动滚动归档为 JSONL，确保热文件恒定小巧、毫秒级读写。

核心数据结构（`@tchain/server` Zod Schema）：

```ts
export type AgentKind = "codex" | "agy" | "claude";
export type SessionStatus = "working" | "waiting_user" | "idle" | "ended";
export type BindingSource = "dispatch_prompt" | "dispatch_env" | "manual" | "mcp_sniff";
export type BindingRole = "primary" | "referenced" | "patched";
export type BindingState = "active" | "completed" | "unbound";

export interface NodeSessionBinding {
  workspaceId: string;
  graphId: string;
  nodeId: string;
  role: BindingRole;              // primary=显式开工主节点 | referenced=只读查阅 | patched=曾提交提案
  state: BindingState;            // 仅 primary + active 才会在画布点亮“工作中/等确认”状态灯
  source: BindingSource;
  boundAt: string;                // ISO-8601
  lastTouchedAt: string;          // ISO-8601
}

export interface SubagentSummary {
  id: string;
  status: "working" | "done";
  lastActivity?: string;
  updatedAt: string;
}

export interface AgentSessionRecord {
  version: 1;
  sessionId: string;
  agent: AgentKind;
  status: SessionStatus;
  cwd: string;
  workspaceId: string | null;     // 由 cwd 向上匹配 .thoughtchain/ 映射至已注册工作区
  title: string;                  // 首条用户指令摘要（截断 ≤ 120 字符）
  activity: string;               // 最近一次工具名或等待原因（如 "Bash: uv run pytest"）
  waitingReason?: string;         // status === "waiting_user" 时的提示（如权限请求工具名）
  resumeCommand: string;          // 如 "codex resume <id>" / "agy --conversation <id>"
  pid?: number;                   // 可选：用于僵死检测
  startedAt: string;
  lastSeenAt: string;
  endedAt?: string;
  bindings: NodeSessionBinding[];
  subagents: SubagentSummary[];
}
```

#### 3.1.2 「会话 ↔ DAG 节点」绑定与防误绑规则

为避免日常「顺手查节点、盘点排期、开工中途查参考节点、多节点图谱治理、失败调用或终端复用」造成画布乱亮假绿灯，本方案将 **「点亮开工状态灯（强绑定 `primary`）」** 与 **「记录历史溯源（弱关联 `referenced` / `patched`）」** 严格分离，坚持 **“宁可漏亮、绝不乱亮”**：

| 触发信号 | 绑定角色 & 来源 | 是否点亮卡片/泳道状态灯 | 触发机制与防误绑约束 |
| :--- | :--- | :---: | :--- |
| **1. 复制开工指令的首轮锚点**（桌面端主力） | `primary` (`dispatch_prompt`) | **是**（`state: "active"`） | 点击「复制开工指令」生成的提示词首行自带机读头：`> tchain-dispatch: <workspaceId> / <graphId> / <nodeId>`。Hook 在 `UserPromptSubmit` / `PreInvocation(invocationNum === 0)` 精准解析并 0 秒绑定。若同一会话后续粘贴了另一条 `tchain-dispatch:` 指令，旧 `primary` 自动降级为 `completed` 并切换至新节点。 |
| **2. CLI 派发一次性进程环境** | `primary` (`dispatch_env`) | **是**（`state: "active"`） | 由 P2 启动器仅注入给被拉起的 `codex/claude/agy` **子进程自身**，绝不污染外层 PowerShell 会话环境，防止 `-NoExit` 标签页复用时环境变量泄漏到后续无关会话。 |
| **3. 工作台手工绑定 / 转正 / 解绑** | `primary` (`manual`) | **是** | 在 `InspectorDrawer` 的会话列表中支持一键 **「设为正在执行」**（将 `referenced` 活跃会话手动转正）或 **「解除绑定」**（`state: "unbound"`）。 |
| **4. 嗅探 `get_node_context` / `get_nodes`** | `referenced` (`mcp_sniff`) | **否（绝不自动亮开工灯）** | 仅在 **`PostToolUse` 确认执行成功**（无 `isError: true` / `ok: false`）后记录为只读查阅溯源，单会话上限保留最近 10 条。彻底消除“顺手查上下文 / 排期盘点 / 中途查上下游”劫持或误亮绿灯。 |
| **5. 嗅探 `propose_graph_patch`** | `patched` (`mcp_sniff`) | **否** | 仅在 **`PostToolUse` 确认提交成功**后，为 Patch 涉及的节点记录「曾提交提案」历史溯源（方便日后一键 `resume` 找回提交该 Patch 的会话），不将多节点治理会话误挂为单一叶子的施工会话。 |

**额外 3 条防粘滞与防错配铁律**：

1. **完工自动熄灯**：当某会话的 `primary` 节点被该会话提交的 `propose_graph_patch` 置为 `done`（或在工作台审批通过置为 `done`）时，自动将该绑定的 `state` 置为 `completed`——画布绿灯立即熄灭，避免同一窗口后续闲聊持续假亮，同时完整保留历史溯源记录。
2. **严格工作区校验（拒绝盲猜）**：`PostToolUse` 嗅探时，若工具入参显式携带 `workspace` 则以入参为准；若省略 `workspace`，仅当 `findThoughtchainWorkspaceRoot(cwd)` 命中的工作区中**确实存在对应 `graphId`** 时才落盘，杜绝人在 A 项目目录聊 B 项目图谱时的跨库错配。
3. **只读会话一键转正兜底**：当用户未点「复制开工指令」、直接手动开窗口推进某节点时，节点卡片保持不乱亮，但在 `InspectorDrawer` 的「执行现场与会话溯源」里可看到该活跃会话（标记为 `查阅中`），旁边提供 **「设为正在执行」** 按钮，点一下即可转为 `primary` 点亮状态灯。

#### 3.1.3 双端 Hook 适配与防坑规格（Codex + Antigravity + Claude Code）

基于实测的本地客户端 Hook 协议（参考 `~/.codex/hooks.json` 与 `~/.gemini/config/hooks.json`），`tchain hook --agent <codex|agy|claude>` 负责从 `stdin` 读取 JSON 并归一化：

| 原始 Hook 事件 | Codex 字段 | Antigravity (`agy`) 字段 | 归一化 `SessionStatus` | 关键提取逻辑 |
| :--- | :--- | :--- | :--- | :--- |
| 会话启动 | `SessionStart` (`session_id`, `cwd`) | `SessionStart` (`conversationId`, `workspacePaths[0]`) | `idle` | 注册会话、检查 `TCHAIN_DISPATCH_*`、生成 `resumeCommand` |
| 用户发消息 | `UserPromptSubmit` (`prompt`) | `PreInvocation` (`invocationNum === 0`, `lastUserInput`) | `working` | 首次写入 `title`；清除 `waitingReason`；**解析 `tchain-dispatch:` 首行锚点触发 `primary` 强绑定** |
| 工具调用前/后 | `PreToolUse` / `PostToolUse` (`tool_name`, `tool_input`, `tool_response`) | `PreToolUse` / `PostToolUse` (`toolCall.name`, `toolCall.args`, 结果态) | `working` | `PreToolUse` 仅更新 `activity`；**仅在 `PostToolUse` 确认无报错后**嗅探 `tchain` MCP 调用写入 `referenced` / `patched` 弱溯源（Codex 匹配 `mcp__tchain__*` / `tchain__*`，AGY 匹配 `toolCall.name === "call_mcp_tool" && args.ServerName === "tchain"`） |
| 等待人工确认 | `PermissionRequest` (`tool_name`, `message`) | （预留；若后续支持权限/提问钩子同样映射） | `waiting_user` | 记录 `waitingReason`，触发工作台醒目提醒 |
| 本轮结束 / 中断 | `Stop` / `Interrupt` | `Stop` | `idle` | 清除 `waitingReason`，保持绑定关系 |
| 会话退出 | `SessionEnd` | `SessionEnd`（如有） | `ended` | 写入 `endedAt` |

**三项必须落地的防坑机制**：

1. **Antigravity 子 Agent 折叠**：`agy` 调起 `invoke_subagent` 时会以独立 `conversationId` 触发 Hook。`tchain hook` 需参照「同进程最新活跃主会话 + transcript 首条记录非 `USER_INPUT`」判定其为子 Agent，仅写入父会话的 `subagents[]`，不独立创建顶层会话也不抢占节点主绑定。
2. **僵死状态自动回收**：客户端异常强退可能遗漏 `SessionEnd`。Hub 定期（每 60s）及查询时惰性检查：
   - 若 `status === "working"` 或 `"waiting_user"` 且超过 **15 分钟**无新事件且记录的 `pid` 不存活 → 自动降级为 `ended`；
   - 若 `status === "idle"` 超过 **2 小时**无新事件 → 自动标记为 `ended`（仍保留历史溯源记录）。
3. **绝对无侵入与静默容错**：
   - `tchain hook` 严禁向 `stdout` 打印任何内容；
   - 通过 `hub.json` 读取当前本地 Hub 端口，使用 `fetch("http://127.0.0.1:<port>/api/runtime/hook", { signal: AbortSignal.timeout(800) })` 上报；若 Hub 未运行或超时，降级直接原子写入 `~/.tchain/runtime/sessions.json`；
   - 任何解析或 I/O 异常捕获后以 `exit 0` 静默退出，绝不拖慢或打断 Agent 正常调用。

#### 3.1.4 Hook 安装管理 CLI

新增幂等 CLI 命令，方便一键启停且绝不破坏用户已有其他 Hook（如 `Clawd on Desk`）：

```bash
tchain hooks install --agents codex,agy      # 合并写入对应 hooks.json（按独立标识块管理）
tchain hooks status                          # 检查各 Agent 的 hook 配置与最近上报时间
tchain hooks uninstall --agents codex,agy    # 仅移除 tchain 自身条目，完整保留用户其他 hook
```

- **Windows 命令安全**：写入 `hooks.json` 时，对带空格路径（如 `C:\Program Files\nodejs\node.exe`）按各客户端 shell 规则正确转义，避免出现 `'C:\Program' is not recognized` 问题。

#### 3.1.5 Hub HTTP API 与 SSE 事件扩展

在 [packages/server/src/server.ts](../../packages/server/src/server.ts) 与 [packages/server/src/workspaceManager.ts](../../packages/server/src/workspaceManager.ts) 扩展：

- **`POST /api/runtime/hook`**：仅允许回环地址（`127.0.0.1` / `::1`）调用；接收归一化后的 Hook 事件，更新 `RuntimeStore` 并通过现有 `HubEvent` 广播：
  ```ts
  {
    type: "sessions:updated",
    payload: {
      workspaceId: string | null,
      graphIds: string[],
      sessionId: string,
      status: SessionStatus,
      at: string
    }
  }
  ```
- **`GET /api/workspaces/:wsId/graphs/:graphId/sessions`**：返回该图谱的会话投影（默认包含所有活跃会话 + 每个节点最近 10 条历史会话），支持 `?includeEnded=true&nodeId=<id>`。
- **`GET /api/runtime/sessions`**：跨工作区活跃会话汇总（供顶栏全局状态指示器使用，突出显示 `waiting_user` 数量）。
- **`POST /api/runtime/sessions/:sessionId/bind`**：手动修改/解除会话与节点的绑定关系。

#### 3.1.6 前端 UI 呈现规格（`@tchain/web`）

坚持**无活跃会话时不增加任何视觉噪音**的原则：

1. **节点卡片（[ThoughtNode.tsx](../../packages/web/src/components/ThoughtNode.tsx)）**：
   - 仅当某节点存在 `role === "primary" && state === "active"` 且 `status ∈ { "working", "waiting_user" }` 的活跃会话时，在卡片头部右侧渲染一枚紧凑状态胶囊：
     - `working`：绿点脉冲 + Agent 缩写（如 `🟢 Codex` / `🟢 AGY`），悬浮 Tooltip 显示当前 `activity` 与持续时长；
     - `waiting_user`：琥珀黄呼吸灯 + `🟡 等确认`，悬浮显示 `waitingReason`；
   - 仅存在 `referenced` / `patched` 弱关联或 `completed` / `ended` 历史会话时，卡片表面保持完全干净，不乱亮灯。
2. **泳道视图联动（[SwimlaneNodes.tsx](../../packages/web/src/components/SwimlaneNodes.tsx) & [TaskLaneLegend.tsx](../../packages/web/src/components/TaskLaneLegend.tsx)）**：
   - 若某泳道内有任意叶子存在活跃 `primary` 会话，泳道左侧表头与右上角悬浮图例对应条目同步显示汇总徽章（如 `1 运行中` / `1 等确认`），方便一眼扫视并行泳道开工情况。
3. **顶栏全局提醒（[TopBar.tsx](../../packages/web/src/components/TopBar.tsx)）**：
   - 仅当工作区存在活跃会话时显示紧凑状态胶囊（如 `2 运行中 · 1 等确认`），点击可展开活跃会话列表并直接定位到对应节点。
4. **节点详情抽屉（[InspectorDrawer.tsx](../../packages/web/src/components/InspectorDrawer.tsx)）**：
   - 新增「**执行现场与会话溯源**」区域：
     - **正在执行（`primary + active`）**：展示 Agent 类型、实时状态、最近工具活动、更新时间，并提供一键 **「解除绑定」**；
     - **正在查阅（`referenced` 活跃会话）**：轻量折叠展示，旁边提供 **「设为正在执行」** 按钮供手动转正；
     - **历史会话记录**：按时间倒序展示曾关联该节点的会话（区分 `主执行` / `提交提案` / `曾查阅` 标签），每条提供 **一键复制恢复命令**（`codex resume <id>` / `agy --conversation <id>`）与「移除记录」按钮。

---

### 3.2 P2：节点一键派发（Windows 原生友好）

#### 3.2.1 双模式派发设计

在 `InspectorDrawer` 的非终态节点（`todo` / `in_progress`）操作区，以 **Split Button（主操作 + 下拉菜单）** 形态提供开工派发能力：**默认主操作定案为「复制开工指令」**（优先适配 Codex 桌面端与 Antigravity IDE），下拉菜单提供「在 Windows Terminal 启动 CLI」及高级 `git worktree` 隔离开关：

| 派发模式 | 入口位置 | 适用客户端 | 交互与能力 |
| :--- | :--- | :--- | :--- |
| **模式 A：一键复制开工指令（默认主操作）** | 主按钮点击即复制 | Codex 桌面端、Antigravity IDE、Claude Code 任意窗口 | 复用 [contextCopy.ts](../../packages/web/src/utils/contextCopy.ts) 扩展标准开工模板：自动填入 `workspace / graphId / nodeId / 节点标题`，明确要求 Agent 先调 `get_node_context` 核对约束、再按阶段实现并自测、完成后通过 `propose_graph_patch` 提交审查。 |
| **模式 B：一键启动终端会话（下拉次选）** | 下拉菜单项（含可选 `git worktree` 勾选） | Codex CLI、Claude Code CLI、Antigravity CLI (`agy`) | 调用 Hub 本地派发接口，在 Windows 上直接通过 **Windows Terminal (`wt.exe`)** 打开新标签页执行对应 CLI，并自动注入 `TCHAIN_DISPATCH_*` 环境变量实现 0 秒自动绑定。 |

**模式 A 标准开工指令模板示例**（首行自带机读锚点，粘贴发送即自动完成桌面端 `primary` 强绑定）：

```markdown
> `tchain-dispatch`: `finance-news-flash` / `announcement-source-replacement` / `Q_PDF_2`

请推进 tchain 节点任务：**Q_PDF_2**（【工程】实现 302.ai MinerU 单账号纯解析客户端与按需轻清洗（零 DB 依赖））

执行约定：
1. 先调用 `tchain` MCP 工具 `get_node_context(workspace="finance-news-flash", graphId="announcement-source-replacement", nodeId="Q_PDF_2")` 读取全局目标、上游决策与避坑红线。
2. 先给出简短的接口/改动计划并按约束实现，补齐必要单元测试并运行验证。
3. 完成后不要直接编辑 `.tgraph.json`，请调用 `propose_graph_patch` 提交节点状态与结论更新提案，并在回复末尾附工作台审查链接。
```

#### 3.2.2 本地终端启动 API 与可选 `git worktree` 隔离

- **接口**：`POST /api/workspaces/:wsId/graphs/:graphId/nodes/:nodeId/dispatch`
- **请求体（Zod 校验）**：
  ```ts
  {
    agent: z.enum(["codex", "claude", "agy"]),
    mode: z.enum(["terminal", "copy_only"]).default("terminal"),
    useWorktree: z.boolean().default(false),     // 高级选项：默认关闭，勾选时自动切独立分支目录
    customNote: z.string().max(1000).optional()  // 用户临时补充的一两句指令
  }
  ```
- **Windows 原生拉起策略**：
  1. 优先检测 `wt.exe`（Windows Terminal），启动参数为：`wt.exe -w 0 new-tab --title "[tchain] <nodeId>" -d "<targetCwd>" pwsh/powershell -NoExit -File "<tempLauncher.ps1>"`；
  2. 为避免命令行长度超限及引号转义灾难，将启动命令与 Prompt 写入临时一次性 `.ps1` 脚本（`os.tmpdir()/tchain-dispatch-<uuid>.ps1`，UTF-8 BOM，启动后自删）；
  3. 仅在启动 `codex/claude/agy` 子进程的作用域内注入 `TCHAIN_DISPATCH_WORKSPACE` / `TCHAIN_DISPATCH_GRAPH` / `TCHAIN_DISPATCH_NODE`，并在 `.ps1` 脚本的 `finally` 块中立即清理这些环境变量（绝不残留到 `-NoExit` 外层交互终端），同时剥离父进程可能残留的 `CLAUDECODE` / `TMUX` 等会话环境变量；
  4. 无 `wt.exe` 时降级返回错误提示与完整可复制命令，绝不假报启动成功。
- **可选 `git worktree` 物理隔离**：
  - 当 `useWorktree: true` 且目标工作区是干净的 Git 仓库时：
    - 在 `<workspaceParent>/.tchain-worktrees/<workspaceId>/<nodeId>` 创建或复用分支 `tchain/<nodeId>`（基于当前 HEAD）；
    - 以该 worktree 目录作为 `targetCwd` 启动终端，并在 `AgentSessionRecord` 中记录 `worktreePath`，供两条并行泳道（如 `Q_PDF_2` 与 `Q_EGRESS_GW`）物理文件隔离，防止并发改同一工作区冲突。
  - 若路径已存在直接复用并提示；不自动执行合并或删分支，交由用户评审后自行决定。
- **安全红线**：
  - 接口严格限制仅 `127.0.0.1` / `::1` 回环请求可调；
  - 严禁接受客户端传入的任意命令字符串，所有可执行文件名均来自服务端白名单映射；
  - `nodeId` 经由图谱校验存在且非容器/非终态，工作目录经由 `WorkspaceManager` 注册表白名单校验。

---

### 3.3 P3：Patch 审批解锁联动

把「审完一个前置节点 → 自动推进下一波并行节点」串成顺滑的人机闭环：

1. **后端增量解锁计算（[packages/server/src/storage.ts](../../packages/server/src/storage.ts) & `@tchain/core`）**：
   - 在 `applyPatchById` 提交前（`beforeGraph`）与提交后（`afterGraph`），复用 `@tchain/core` 既有 [unfinishedDag.ts](../../packages/core/src/unfinishedDag.ts) 的 `buildUnfinishedDag`：
     - `readyBefore = { id | readinessBefore(id) === "ready" }`
     - `readyAfter = { id | readinessAfter(id) === "ready" }`
     - `newlyUnlockedIds = [...readyAfter].filter(id => !readyBefore.has(id) && !newlyAddedIdsOnlyIfBlocked)`（严格代表因本次 Patch 将前置置 `done` 或解除阻塞边而新就绪的节点）。
   - `POST /api/workspaces/:wsId/graphs/:graphId/patches/:patchId/apply` 返回体中增量附带：
     ```json
     {
       "newlyUnlockedNodes": [
         { "id": "Q_CRAWL_6", "title": "【二线】基于实测代码封装巨潮列表适配器与完整性校验" },
         { "id": "Q_CRAWL_7", "title": "【二线】基于实测代码封装巨潮文档获取适配器与完整性校验" }
       ]
     }
     ```
2. **前端解锁提示条（[PatchReviewDrawer.tsx](../../packages/web/src/components/PatchReviewDrawer.tsx) / [App.tsx](../../packages/web/src/App.tsx)）**：
   - 当审批通过且 `newlyUnlockedNodes.length > 0` 时，在画布底部或抽屉顶部展示可关闭的联动提示条：
     > 已批准 Patch，新解锁 **2** 项下游任务：`Q_CRAWL_6`、`Q_CRAWL_7`
   - 每项提供两个快捷按钮：**「定位节点」**（画布聚焦 + 打开详情）与 **「复制开工指令 / 派发」**（直接复用 P2 能力）。

---

## 4. 涉及模块与改动边界清单

| 包 | 文件（新增 / 修改） | 职责边界 |
| :--- | :--- | :--- |
| **`@tchain/core`** | `packages/core/src/unfinishedDag.ts`（小幅复用/导出辅助） | 提供 `computeNewlyUnlockedNodes(beforeGraph, afterGraph)` 纯函数，供 P3 复用。 |
| **`@tchain/core`** | `packages/core/src/context.ts`（扩展） | 导出 `compileDispatchPrompt(graph, nodeId, options)`，生成 P2 标准开工指令（与 `compileNodeAnchor` 共享机读元信息头）。 |
| **`@tchain/server`** | `packages/server/src/runtime/types.ts`（新增） | `AgentSessionRecord`、`NodeSessionBinding` 等 Zod Schema 与类型定义。 |
| **`@tchain/server`** | `packages/server/src/runtime/store.ts`（新增） | `~/.tchain/runtime/sessions.json` 原子读写、归档滚动、僵死检测与按图谱/节点投影查询。 |
| **`@tchain/server`** | `packages/server/src/runtime/hookAdapter.ts`（新增） | Codex / Antigravity / Claude Code 事件归一化、MCP 工具嗅探自动绑节点、AGY 子 Agent 识别与折叠。 |
| **`@tchain/server`** | `packages/server/src/runtime/hooksInstaller.ts`（新增） | `tchain hooks install/uninstall/status` 幂等读写各客户端 `hooks.json`。 |
| **`@tchain/server`** | `packages/server/src/runtime/dispatcher.ts`（新增） | P2 Windows Terminal (`wt.exe`) 启动器、一次性 `.ps1` 生成、可选 `git worktree` 创建与安全校验。 |
| **`@tchain/server`** | `packages/server/src/cli.ts` / `server.ts` / `workspaceManager.ts` / `storage.ts`（修改） | 注册 `tchain hook` / `tchain hooks` 子命令；挂载 `/api/runtime/*` 与 `/dispatch` 路由；SSE 广播 `sessions:updated`；`applyPatchById` 返回 `newlyUnlockedNodes`。 |
| **`@tchain/web`** | `packages/web/src/store.ts` / `api.ts`（修改） | 拉取并订阅 `sessions:updated` SSE，维护 `sessionsByNodeId` 与 `activeSessions` 状态。 |
| **`@tchain/web`** | `ThoughtNode.tsx` / `SwimlaneNodes.tsx` / `TaskLaneLegend.tsx` / `TopBar.tsx`（修改） | 叠加轻量活体状态灯与等待确认角标。 |
| **`@tchain/web`** | `InspectorDrawer.tsx` / `PatchReviewDrawer.tsx`（修改） | 新增「执行现场与历史溯源」区块、「派发给 Agent」操作、以及 Patch 审批解锁提示条。 |

---

## 5. 分阶段实施路线与验收标准

### 阶段 P1（优先落地：活体监工 + 历史溯源）

- **交付物**：`runtime/store.ts` + `runtime/hookAdapter.ts` + `tchain hook / hooks` CLI + Hub API/SSE + 前端状态灯与 `InspectorDrawer` 历史会话列表。
- **验收标准**：
  1. 单元测试（Vitest）：覆盖 Codex / AGY 全部核心事件归一化、`tchain-dispatch:` 首轮锚点强绑定、仅 `PostToolUse` 成功调用记录 `referenced` / `patched`（验证只读 `get_node_context` 与报错 `WORKSPACE_AMBIGUOUS` 绝不误亮 `primary`）、完工置 `done` 自动熄灯、AGY 子 Agent 折叠、僵死会话超时回收、以及 `hooks install/uninstall` 不破坏既有第三方 Hook；
  2. 真实联调验收：
     - 反向防误绑验证：在普通会话中调用 `get_node_context(Q_PDF_2)`，画布节点**不亮绿灯**，但在 `InspectorDrawer` 溯源区可见 `查阅中` 记录并支持一键「设为正在执行」；
     - 正向开工验证：在 `finance-news-flash` 新开 Codex / Antigravity 会话粘贴含 `tchain-dispatch:` 锚点的开工指令，1 秒内在泳道与节点卡片亮起对应绿灯，Codex 弹权限审批时变黄灯，审批置 `done` 后自动熄灯，且在详情抽屉可一键复制 `codex resume` / `agy --conversation`；
  3. 静态防污染验证：`git status` 确认 `.thoughtchain/` 与 `.tgraph.json` 零改动；Agent 对话上下文无任何额外注入消息。

### 阶段 P2（节点一键派发）

- **交付物**：`compileDispatchPrompt` + `InspectorDrawer` 派发操作（复制开工指令 + Windows `wt.exe` 终端启动 + 可选 `git worktree`）。
- **验收标准**：
  1. 单元测试：覆盖开工指令四元组与约束完整性、命令注入拦截、非回环请求拒绝、`worktree` 分支名合法化；
  2. 实测验收：在 `tchain` 泳道点击 `Q_PDF_2`「在终端启动（Codex）」，自动弹出 Windows Terminal 新标签页进入项目目录并启动 Codex，且未调任何工具前节点即通过 `TCHAIN_DISPATCH_NODE` 亮起绑定状态。

### 阶段 P3（Patch 审批解锁联动）

- **交付物**：`computeNewlyUnlockedNodes` + `applyPatchById` 响应增量 + 前端审批解锁提示条。
- **验收标准**：
  1. 单元测试：覆盖单前置解锁、多前置未齐不误报、删阻塞边解锁、`parked/discarded` 节点不触发；
  2. 实测验收：模拟批准将 `Q_EGRESS_GW` 置 `done` 的 Patch，前端立即弹出提示条列出新解锁的 `Q_CRAWL_6` 与 `Q_CRAWL_7`，点击「派发」可直接进入 P2 开工流程。

---

## 6. 已拍板的设计取舍（2026-12-18 确认）

以下 4 项决策已确认落盘，直接作为 P1~P3 实现依据：

1. **历史会话保留周期**：热文件 `~/.tchain/runtime/sessions.json` 固定保留 **30 天**，超期已结束会话自动滚动归档至 `~/.tchain/runtime/archive/YYYY-MM.jsonl`。
2. **P2 主按钮默认动作（桌面端为主）**：鉴于日常以 **Codex 桌面端 + Antigravity IDE** 为主力，P2 派发控件采用 Split Button——**主按钮默认一键「复制开工指令」**，下拉菜单提供 **「在 Windows Terminal 启动 CLI」**（并将 `git worktree` 隔离作为下拉内高级可选项，默认关闭）。
3. **旧 Trace Canvas Hook 处理**：暂不卸载现有 Trace Canvas Hooks，后续视 P1~P2 跑稳情况再决定清理；因此 `tchain hooks install` 必须严格保证**幂等合并写入**，与既有 Trace Canvas / Clawd on Desk 等第三方 Hook 和平共存、互不覆盖。
4. **防误绑分级策略（宁可漏亮、绝不乱亮）**：仅显式开工信号（桌面端 `tchain-dispatch:` 首行锚点 / CLI 进程级一次性 `TCHAIN_DISPATCH_*` / 人工转正）建立 `primary + active` 强绑定并点亮画布状态灯；`PostToolUse` 成功的 `get_node_context` / `get_nodes` / `propose_graph_patch` 仅记录 `referenced` / `patched` 弱溯源，不自动亮灯；节点置 `done` 或同会话切换新开工锚点时自动熄灯。
