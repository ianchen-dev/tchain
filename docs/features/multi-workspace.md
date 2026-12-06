# 多工作区统一枢纽与单 MCP 自动路由（Multi-Workspace Hub & Auto-Routed MCP）功能规范

> **文档状态**：设计定稿 / 待实施（Spec Ready）  
> **更新日期**：2026-12-06  
> **关联主文档**：[思维链决策工作台-PRD.md](../思维链决策工作台-PRD.md)（v1.9）  
> **相关规范**：[多图谱与跨图跳转引用（Linked Graph）](./multi-graph.md) ｜ [变更提案（Patch）审查与生命周期管理](./patch.md) ｜ [周报自动生成（Activity）](./weekly-report.md)

---

## 1. 背景、历史演化复盘与设计目标

### 1.1 为什么会出现「1 工作区 = 1 进程 = 1 端口 = 1 MCP URL」？

回溯 `tchain` 的架构演进，旧版多端口模式并非原 PRD 的顶层目标，而是两阶段演进的副产品：
1. **原 PRD v1.0–v1.2（commit `70b0669`）**：默认按单项目目录建模，`tchain serve [dir]` 只承担本地 Web 工作台（默认 `4377`，冲突递增），`tchain mcp [dir]` 为独立 stdio 子进程。
2. **引入共享 HTTP MCP（commit `213319f`）**：为解决同一工作区下 Codex / Cursor / Antigravity 各自拉起多个 stdio 子进程、无法共享生命周期的问题，将无状态 HTTP `/mcp` 挂载到了 `tchain serve` 同进程下，并引入 `.thoughtchain/server.json` 与 `.server-start.lock/` 做工作区幂等复用。

当单机活跃项目扩展到 3~5+ 个时，这一模型同时暴露出**必须保留的隐含优势**与**亟待拆除的历史包袱**：

| 维度 | 必须保留的“真初衷” | 必须拆除的“历史包袱” |
| :--- | :--- | :--- |
| **进程与生命周期** | 分离服务生命周期与客户端连接，避免 Windows 多客户端频繁拉起/残留孤儿 stdio 子进程（`213319f` 初心） | 每个项目常驻独立进程与端口，升级构建后需逐个排查 PID 并重启多个工作区 |
| **AI 工具上下文** | 严格防误写、禁止在上下文模糊时静默把 Patch 落盘到错误项目 | `N` 个项目重复配置 `N` 段 MCP Server、重复暴露 `N × 9` 个重名工具，白白浪费上下文 token 并增加选错噪声 |
| **Web 工作台体验** | 每工作区文件沙箱与状态清晰隔离；汇报态界面干净 | 人脑记忆端口号（4377/4378/4379…），无法在一个 Web 上像切图谱一样切工作区，且看不见其他项目的待审 Patch |
| **开发自举与洁癖** | 业务数据完全自包含在各项目 `.thoughtchain/`；开发自举重启不应把日常业务看板一起踢下线 | 缺少统一全局索引与显式隔离开关（`--isolated`） |

### 1.2 核心设计目标

1. **一个固定 Web 入口切换全部工作区**：常驻唯一本地端口（默认 `http://127.0.0.1:4377/`），顶栏提供「工作区 / 图谱」双级选择器，像切换图谱一样一键切换工作区，并实时感知其他工作区的待审 Patch。
2. **一个全局 MCP 服务承载全部工作区（双轨并行，承接 `213319f` 初心并吸收 Backlog.md `roots` 优势）**：
   - **主推默认（共享 HTTP MCP）**：所有客户端全局只配 **1 条** `http://127.0.0.1:4377/mcp`（零孤儿进程、只暴露 1 套 10 个工具），通过 `workspace` 参数（支持工作区 ID 或当前项目目录绝对路径）+ `list_workspaces` 发现实现精确路由；需要物理级防误写的项目仍可指向同端口的 `/w/<workspaceId>/mcp`。
   - **并行支持（Stdio `roots` 自动路由）**：无参 `tchain mcp` 完整实现 MCP `roots/list` + `notifications/roots/list_changed` 自动跟随当前仓库，满足偏好 Stdio 且客户端原生支持 `roots` 的工作流。
3. **零图谱 Schema 变更、强隔离与开发自举安全**：`.tgraph.json` 规范与 `@tchain/core` 零改动；全局 `~/.tchain/` 仅存可随时重建的轻量索引与 Hub PID；保留 `--isolated` 专门服务源码开发调试与自动化测试。

---

## 2. 核心架构边界（不变的底线）

1. **`@tchain/core` 与 `.tgraph.json` 零变更**：
   - 图谱 Schema、校验、投影、焦点、上下文编译、周报、排期、解耦诊断继续以单图/单工作区为纯函数边界，不引入跨工作区图数据库。
2. **业务数据与安全沙箱按工作区物理隔离**：
   - 每个项目的 `.thoughtchain/`（`graphs/`、`patches/`、`history/`、`plans/`、`.lock`）完整保留在各自仓库内，保证 Git 友好与独立可移植。
   - **不引入跨工作区 `linkedGraph`**：`linkedGraph` 继续限定在同一工作区内，防止本机别名或绝对路径污染仓库。
   - **严格每工作区文件沙箱**：`/api/workspaces/:wsId/files?path=...` 严格基于 `:wsId` 对应的 `workspaceRoot` 做 `realpath` 越界检查，工作区 A 绝不能读取工作区 B 的任何文件。
3. **全局目录纯索引原则（可删除、可重建）**：
   - `~/.tchain/` 只存工作区路径注册表与 Hub 运行态记录，**绝不存放任何图谱、提案、历史快照或业务附件**；删除 `~/.tchain/` 零业务数据损失。
4. **写入宁拒勿猜（Fail-Closed Mutation）**：
   - 只读发现工具 `list_workspaces` 在任何状态下都可用；但当目标工作区无法唯一确定时，`propose_graph_patch` 必须拒绝执行并返回结构化错误（`WORKSPACE_NOT_RESOLVED` 或 `WORKSPACE_AMBIGUOUS`），绝不静默落盘到默认工作区。
5. **隔离逃生舱常驻可用**：
   - 通过 `--isolated` 参数或 `TCHAIN_HOME` 环境变量可随时启动独立端口、独立注册表的单工作区服务，用于源码 `pnpm dev` 自举调试与 CI/集成测试，绝不干扰日常生产 Hub。

---

## 3. 全局 Local Hub 架构与工作区注册表

### 3.1 系统拓扑

```mermaid
flowchart TB
    subgraph Clients["AI 客户端（全局仅配 1 个 tchain MCP）"]
        C1["主推默认：Codex / Cursor / Antigravity / Claude Code<br/>共享 HTTP: http://127.0.0.1:4377/mcp（零子进程）<br/>或同端口硬绑定 /w/:wsId/mcp"]
        C2["并行支持：支持 MCP roots 的 Stdio 客户端<br/>Stdio: tchain mcp（无参，roots/list 自动跟随）"]
    end

    subgraph GlobalState["用户级轻量索引 ~/.tchain/（纯索引，不存业务数据）"]
        REG["workspaces.json<br/>已注册工作区路径与别名"]
        HUBREC["hub.json + .hub-start.lock/<br/>唯一 Hub 实例记录与启动锁"]
    end

    subgraph Hub["唯一本地服务进程：tchain serve（默认 127.0.0.1:4377）"]
        WM["WorkspaceManager<br/>按需挂载 + LRU Watcher 池（上限 10）"]
        API["Hono API & Unified SSE<br/>/api/workspaces/:wsId/* & /api/events"]
        HMCP["HTTP MCP 路由器<br/>/mcp & /w/:wsId/mcp"]
        WEB["单入口 Web 工作台<br/>顶栏：工作区选择器 / 图谱选择器"]
    end

    subgraph Workspaces["各项目独立仓库（数据与 .lock 物理隔离）"]
        W1["Project A/.thoughtchain/"]
        W2["Project B/.thoughtchain/"]
        W3["Project C/.thoughtchain/"]
    end

    C1 -->|"workspace ID 或项目目录路径"| HMCP
    HMCP --> WM
    C2 -->|"1. roots/list 自动定位当前目录<br/>2. 自动登记新发现工作区"| REG
    C2 -->|"3. 加工作区 .lock 读写 graphs/patches"| W1
    WEB <-->|"REST + Unified SSE（含跨工作区待审徽章）"| API
    API --> WM
    WM <-->|"监听注册表变更"| REG
    WM <-->|"chokidar 监听 + 独立 WorkspaceStore"| W1
    WM <-->|"chokidar 监听 + 独立 WorkspaceStore"| W2
    WM -.->|"冷工作区按需挂载"| W3
    Hub --- HUBREC
```

### 3.2 全局状态目录规范（`~/.tchain/`）

默认位置：`path.join(os.homedir(), ".tchain")`（Windows 为 `%USERPROFILE%\.tchain\`）；支持通过环境变量 `TCHAIN_HOME` 重定向（供自动化测试与沙箱环境使用）。

```text
~/.tchain/
├── workspaces.json        # 已注册工作区清单（write-file-atomic + .workspaces.lock/）
├── hub.json               # 当前全局 Hub 进程记录（version, pid, instanceId, host, port, webAssets）
└── .hub-start.lock/       # Hub 并发启动锁（proper-lockfile）
```

> 说明：单个工作区目录下的旧版 `.thoughtchain/server.json` 与 `.thoughtchain/.server-start.lock/` 仅在 `--isolated` 单工作区隔离模式下继续使用（依然保持在 `.thoughtchain/.gitignore` 中）。

#### `workspaces.json` Schema（Zod 校验）

```ts
export const WorkspaceEntrySchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/), // URL 友好的稳定标识（如 tchain、announcement-pipeline）
  root: z.string().min(1),                            // fs.realpathSync.native 规范化后的绝对路径
  name: z.string().min(1),                            // 展示名（默认取目录 basename，支持自定义别名）
  pinned: z.boolean().optional(),                     // 置顶显示且优先常驻 watcher
  addedAt: z.string().datetime(),                     // 首次登记时间（ISO 8601 UTC）
  lastOpenedAt: z.string().datetime().optional()      // 最近在 Web 或 MCP 活跃的时间
});

export const WorkspaceRegistrySchema = z.object({
  version: z.literal(1),
  defaultWorkspaceId: z.string().optional(),          // 仅用于 Web 根路径首次打开与旧版 /api/* 兼容，绝不用于模糊 MCP 写入
  workspaces: z.array(WorkspaceEntrySchema)
});
```

#### Workspace ID 生成与路径规范化
- **规范化去重**：统一通过 `fs.realpathSync.native(path.resolve(dir))` 规范化，Windows 下忽略盘符与路径大小写比对去重（沿用现有 `sameWorkspace()` 逻辑），避免同一目录重复注册。
- **人类可读 Slug**：从目录 basename 生成小写 ASCII `a-z0-9-`（纯中文或非 ASCII 目录名回退为 `ws-<6位路径sha256前导>`，`name` 保留原始中文目录名）；若 slug 冲突，依次追加 `-2`、`-3` 或 4 位短哈希。
- **元数据与磁盘解耦**：注销工作区仅删除 `workspaces.json` 条目，**绝不触碰磁盘 `.thoughtchain/`**；若目录已在磁盘移动/删除，摘要返回 `exists: false` 并在 UI 提示失效与一键移除。

### 3.3 `WorkspaceManager` 与 LRU 监听池

单一 Hub 进程通过 `WorkspaceManager` 统一托管所有工作区：
- **注册表热同步**：监听 `~/.tchain/workspaces.json`。终端执行 `tchain serve <新项目>`、`tchain workspace add` 或 MCP 首次命中新仓库写入注册表后，Hub 自动热载并广播 `workspaces:updated`。
- **LRU Watcher 池（防文件句柄泄漏）**：
  - 上限默认 `MAX_WATCHED_WORKSPACES = 10`（支持 `TCHAIN_MAX_WATCHED_WORKSPACES` 覆盖）。
  - 常驻 `WorkspaceStore`（带 `chokidar` 监听）优先级：① 当前浏览器 SSE 订阅聚焦的工作区 → ② `pinned: true` 工作区 → ③ 按 `lastOpenedAt` 倒序的最近活跃工作区。
  - 超出上限的冷工作区释放其 `chokidar` 监听，列表中按需冷扫元数据；一旦用户点击切换或收到请求即毫秒级懒加载挂载。

### 3.4 Hub 幂等启停与身份校验（继承并升级 `service.ts`）

- 沿用 `service.ts` 经实战验证的并发启动锁 + 存活 PID 检查 + `/api/health` 身份比对（校验 `mode === "hub"`、`pid`、`instanceId`、`mcpUrl`）机制；
- 若请求了显式 `--web-dist` 与正在运行的 Hub 前端资源目录不一致，明确报错提示先停止旧 Hub（`tchain hub stop`），绝不静默复用错误前端；
- 死进程残留的 `hub.json` 自动回收并覆盖；存活但健康检查失败的异常进程拒绝重复启动并明确报错。

---

## 4. 单 MCP 服务多工作区路由设计

### 4.1 双轨并行策略：主推全局共享 HTTP MCP + 并行支持 Stdio `roots`

| 接入方式 | 客户端配置 | 路由机制 | 适用场景与定位 |
| :--- | :--- | :--- | :--- |
| **① 全局共享 HTTP MCP（主推默认）** | 全局 1 条：`url = "http://127.0.0.1:4377/mcp"` | 工具入参 `workspace`（支持 **ID 或项目本地目录路径**）+ `X-Tchain-Workspace` 头 / `?workspace=` + `list_workspaces` 发现；可选 P2 有状态 Session `roots/list` | **首选方案**：完整保留 `213319f` 零孤儿进程、多客户端共享服务优势；Agent 天然知晓当前项目路径，直接传路径即可零配置路由，只暴露 1 套工具 |
| **② 同端口固定 HTTP MCP（强隔离备选）** | 项目级：`url = "http://127.0.0.1:4377/w/<wsId>/mcp"` | URL 路径硬绑定单个工作区，无视其他项目 | 适合希望某核心项目在物理入口层绝对防误写、且不想另占端口的场景 |
| **③ 无参 Stdio MCP（`roots` 自动跟随）** | 全局 1 条：`command: "tchain", args: ["mcp"]` | MCP 协议 `roots/list` + `notifications/roots/list_changed` 自动探测当前仓库（吸收 Backlog.md 优势） | 适合偏好 Stdio 且客户端原生稳定支持 `roots/list` 的环境；有参 `tchain mcp <dir>` 100% 兼容旧行为 |

### 4.2 工作区解析优先级与自动识别规则

#### A. 全局共享 HTTP MCP（`POST /mcp`）解析顺序
1. **显式 URL 硬绑定**：若请求命中 `/w/:wsId/mcp`，直接锁定 `:wsId`（如工具入参同时传了其他 `workspace` 则报错 `WORKSPACE_PINNED_MISMATCH`，严禁跨区越权）。
2. **显式请求上下文**：优先取工具入参 `workspace` → 次取请求头 `X-Tchain-Workspace` → 再取查询参数 `?workspace=`。
   - **同时接受「工作区 ID」与「本地目录路径」**：若传入的是本地路径（例如 Agent 将自己当前的项目根目录 `c:\aProject\tchain` 或其子目录直接传入 `workspace`），服务端向上查找最近的 `.thoughtchain/`、规范化路径并匹配注册表；若该目录是合法的 `.thoughtchain/` 工作区但尚未登记，自动将其幂等登记到 `~/.tchain/workspaces.json`（使单 Web 工作台立即可见）！
3. **无显式参数时的安全降级**：
   - 调用 `list_workspaces`：始终成功，返回全部已注册工作区与 Hub 地址；
   - 仅注册了 **1 个**工作区的 Hub：只读工具可自动回退到该唯一工作区（返回中明确标出 `workspaceId`）；
   - 注册了 **≥ 2 个**工作区或 **0 个**工作区：
     - 所有读写工具（尤其是 `propose_graph_patch`）及单工作区读工具一律拒绝猜测，返回 `WORKSPACE_AMBIGUOUS`（附全部候选 `id / name / root`）或 `WORKSPACE_NOT_RESOLVED`（附引导提示）。

#### B. 无参 Stdio MCP（`tchain mcp`）解析顺序（吸收 Backlog.md `roots` 机制）
1. **启动固定**（`tchain mcp <dir>` / `--dir <dir>` / `TCHAIN_WORKSPACE`）：锁定启动目录，不查 `roots`（100% 兼容旧版）。
2. **工具显式参数**：若本次调用显式传入 `workspace`（ID 或本地路径），按同上规则精确解析。
3. **MCP `roots/list` 自动探测**：
   - 会话初始化后首次调用工具时请求 `server.server.listRoots()` 并缓存；收到客户端 `notifications/roots/list_changed` 通知时立即置脏重解析（支持切换仓库或 Git worktree）。
   - 仅接受 `file:` scheme，经 `fileURLToPath` 正确解码 Windows 盘符（`file:///C:/...` / `file:///c%3A/...`）与中文/空格路径；对每个 root 向上探测 `.thoughtchain/` 并按规范化路径去重。
   - 命中 **1 个**合法工作区 → 自动路由并幂等登记到 `~/.tchain/workspaces.json`；
   - 命中 **≥ 2 个**合法工作区（多根 IDE Workspace）→ 返回 `WORKSPACE_AMBIGUOUS` 并列出命中的候选 ID 引导显式传入 `workspace`。
4. **`process.cwd()` 回退与存活降级**：未命中 `roots` 时检查 `process.cwd()` 向上是否存在 `.thoughtchain/`；仍不存在时不崩溃退出，保持服务存活供 `list_workspaces` 发现，其余工具返回 `WORKSPACE_NOT_RESOLVED`。

### 4.3 MCP 工具面变更（9 → 10 工具）

1. **新增只读发现工具 `list_workspaces()`**：
   - 返回：`{ ok: true, mode, activeWorkspace, rootsDetected, hubUrl, workspaces: [{ id, name, root, exists, graphCount, pendingPatchCount, inCurrentRoots, pinned, lastOpenedAt }] }`。
2. **现有 9 工具统一增加可选参数 `workspace?: string`**：
   - 覆盖：`list_graphs`、`get_graph_overview`、`get_node_context`、`search_nodes`、`get_graph_activity`、`get_planning_brief`、`get_decoupling_brief`、`list_pending_patches`、`propose_graph_patch`；
   - 参数描述：`可选：目标工作区 ID（来自 list_workspaces）或当前项目目录本地路径（如 C:/aProject/my-repo）；省略时在固定路由/单工作区/支持 roots 的客户端下自动识别`。
   - **返回显式回显工作区身份**：所有 JSON 返回顶层均包含 `workspaceId` 与 `workspaceRoot`；Markdown 文本输出首行元信息注明当前工作区，防止人机双方误判目标仓库。
3. **结构化错误码**（供 Agent 自修正）：
   - `WORKSPACE_NOT_RESOLVED`：无法定位工作区，附 `registeredWorkspaces` 与 `hint`；
   - `WORKSPACE_AMBIGUOUS`：存在多个候选工作区，附 `candidates[]`，拒绝猜测执行；
   - `WORKSPACE_NOT_FOUND`：传入的 ID 或路径不存在或未执行 `tchain init`；
   - `WORKSPACE_PINNED_MISMATCH`：在固定绑定路由（`/w/:wsId/mcp` 或 `tchain mcp <dir>`）下试图传入不匹配的 `workspace`。
4. **更新 `TCHAIN_MCP_INSTRUCTIONS`**：
   - 追加路由指引：“使用统一全局 `tchain` MCP 时，调用工具可直接在 `workspace` 参数传入当前项目根目录路径（或先调用 `list_workspaces` 获取 `id`）；提交 `propose_graph_patch` 成功后，回复末尾附带对应工作台链接（如 `http://127.0.0.1:4377/?workspace=<wsId>`）提醒用户审查。”

### 4.4 客户端配置对比

**迁移前（N 个项目 = N 个端口 + N 套重复工具）**：
```toml
[mcp_servers.tchain]
url = "http://127.0.0.1:4377/mcp"

[mcp_servers.tchain_announcement_project]
url = "http://127.0.0.1:4378/mcp"

[mcp_servers.tchain_news_library]
url = "http://127.0.0.1:4379/mcp"
```

**迁移后（推荐 · 全局唯一共享 HTTP MCP，永远只需 1 段）**：
```toml
[mcp_servers.tchain]
url = "http://127.0.0.1:4377/mcp"
```

**迁移后（并行可选 · Stdio `roots` 自动跟随）**：
```json
{
  "mcpServers": {
    "tchain": {
      "command": "tchain",
      "args": ["mcp"]
    }
  }
}
```

---

## 5. 单 Web 工作台多工作区切换体验

### 5.1 顶栏「工作区 / 图谱」双级选择器

将 [TopBar.tsx](file:///c:/aProject/tchain/packages/web/src/components/TopBar.tsx) 左侧导航区升级为直观的双级面包屑，保持紧凑不挤压视图切换器与操作区：

```text
[tchain]  [ 📁 tchain  ●2 ▾ ]  /  [ 🗺️ tchain 演进图谱 ▾ ]    [工作态 | 焦点态 | 汇报态] ...
```

- **工作区下拉面板**：
  - 当已注册工作区 ≥ 5 个时，顶部展示轻量模糊过滤输入框；
  - 列表排序：置顶工作区优先，其余按 `lastOpenedAt` 倒序；每行展示：
    - 展示名（别名或目录名）+ 截断路径（hover 完整路径）；
    - 图谱计数（如 `3 图`）；
    - **跨工作区待审 Patch 实时徽章**（若 `pendingPatchCount > 0` 或 `hasExternalChange`，显示醒目琥珀色角标，如 `2 待审`）；
    - 异常状态（路径不存在显示红色 `路径失效`，图谱校验异常显示错误计数）；
  - 底部操作：
    - **`+ 添加工作区`**：输入本地目录路径一键登记；若目录尚未初始化 `.thoughtchain/`，提示并提供显式勾选框「同时初始化 `.thoughtchain/`」（默认不勾选）；
    - **`管理工作区`**：修改别名、置顶/取消置顶、移出工作台（文案明确提示“仅移出列表，不删除磁盘文件”）。
- **汇报态净化**：切换至「汇报态（Executive View）」时，工作区选择器收敛为简洁项目名称（隐藏待审红点、其他工作区提示与管理入口），保持投屏纯净，同时仍允许现场点击切换到另一项目继续汇报。

### 5.2 统一 Hub SSE 与跨工作区待审 Patch 实时感知

- `GET /api/events` 升级为统一 Hub SSE 流：
  - 所有既有事件（`graph:updated`、`graph:error`、`patches:updated`、`external:detected`、`plan:updated` 等）统一携带 `workspaceId`；
  - 新增 `workspaces:updated`（注册表增删改）与 `workspace:summary`（跨工作区待审数与健康计数变化）事件。
- 前端消费规则：
  - `event.workspaceId === activeWorkspaceId`：驱动当前画布、Inspector、审阅抽屉实时刷新；
  - `event.workspaceId !== activeWorkspaceId`：实时刷新顶栏工作区选择器上的**非当前工作区待审计数与下拉角标**；
  - 浏览器标签页标题同步感知当前工作区与待审提醒，副屏常驻浏览 A 项目时，B 项目收到新 Patch 500ms 内即可在顶栏察觉并一键切换审阅。

### 5.3 URL 路由、多标签页与切换状态清洗

扩展 [graphNavigation.ts](file:///c:/aProject/tchain/packages/web/src/graphNavigation.ts) 查询参数：

```text
http://127.0.0.1:4377/?workspace=<workspaceId>&graph=<graphId>[&node=<nodeId>][&drill=<drillRoot>][&view=workspace|focus|report]
```

- **向后兼容**：
  - 打开 `/`（无 `workspace`）：自动恢复 `localStorage` 记录的上次工作区，否则回退到 Hub `defaultWorkspaceId`，并用 `replaceState` 规范化 URL；
  - 打开旧链接 `/?graph=<id>`（有 `graph` 无 `workspace`）：优先查默认工作区，未命中且全局唯一工作区包含该图谱时自动定位。
- **多标签页独立浏览**：工作区编码在 URL 中，支持同时开多个标签页分别锁定 `?workspace=A` 与 `?workspace=B`，互不覆盖。
- **切换工作区状态清洗（`store.ts`）**：
  - 原子重置 `activeGraphId`、`graph`、`graphNavStack`（防止跨图返回栈串到上一工作区）、`undoStack` / `redoStack`、`reviewTarget`、`selectedNodeId`、`drillRoot`、`pendingPatches`、`pendingExternalChange`、`historyEntries`；
  - 保留当前 `view`（工作态 / 焦点态 / 汇报态）；
  - 各工作区的容器折叠记忆按 `${workspaceId}:${graphId}` 隔离。

### 5.4 命令面板（`Ctrl/Cmd + K`）支持工作区快切

在 `CommandPalette.tsx` 增加「切换工作区」分组，支持关键词模糊匹配任意已注册工作区名称/路径并展示待审 Patch 数，回车直接切换。

---

## 6. HTTP API 与 CLI 命令规范

### 6.1 HTTP API 路由

后端将原有单工作区路由抽为可复用的 Hono 子应用 `createWorkspaceRoutes(resolveStore)`，同时挂载于规范路径与兼容路径，零逻辑重复：

#### A. Hub 与工作区管理接口
| 方法与路径 | 说明 |
| :--- | :--- |
| `GET /api/health` | 返回 `mode: "hub" \| "isolated"`、`pid`、`instanceId`、`port`、`hubUrl`、`mcpUrl`、`webAssets`、`workspaceCount`、`defaultWorkspaceId`（兼容保留 `workspaceRoot`） |
| `GET /api/workspaces` | 返回全部注册工作区实时摘要（`id`、`name`、`root`、`exists`、`graphCount`、`pendingPatchCount`、`hasExternalChange`、`watched`、`pinned`、`lastOpenedAt`） |
| `POST /api/workspaces` | 注册本地目录：`{ path, name?, initIfMissing?: boolean }` |
| `PATCH /api/workspaces/:wsId` | 修改别名（`name`）、置顶（`pinned`）或设为默认（`setDefault`） |
| `DELETE /api/workspaces/:wsId` | 从注册表移除（仅删索引，不删磁盘文件） |
| `GET /api/events` | 统一 Hub SSE 流（支持可选 `?workspace=<wsId>` 过滤明细，默认推送当前工作区明细 + 全局工作区轻量摘要） |

#### B. 工作区作用域规范接口（`/api/workspaces/:wsId/*`）
挂载现有全部业务端点：
- `GET /api/workspaces/:wsId/graphs`
- `GET /api/workspaces/:wsId/graphs/:id`（及 `/context`、`/activity`、`/plan-brief`、`/decoupling-brief`）
- `POST /api/workspaces/:wsId/graphs/:id/ops`
- `GET|POST /api/workspaces/:wsId/graphs/:id/patches`（及 `/reject-batch`、`/:patchId/apply`、`/:patchId/reject`）
- `GET|POST /api/workspaces/:wsId/graphs/:id/external`（及 `/accept`、`/revert`）
- `GET|POST /api/workspaces/:wsId/graphs/:id/history`（及 `/:rev/diff`、`/checkpoint`）
- `POST /api/workspaces/:wsId/graphs/:id/rollback`
- `GET /api/workspaces/:wsId/activity`、`GET /api/workspaces/:wsId/decoupling-brief`
- `GET /api/workspaces/:wsId/files?path=...`（严格限制在 `:wsId` 对应 `workspaceRoot` 沙箱内）

#### C. 向后兼容别名（`/api/*`）
- 保留 `/api/graphs*`、`/api/activity`、`/api/decoupling-brief`、`/api/files`：按 `?workspace=<wsId>` → Hub `defaultWorkspaceId` 解析，确保现有脚本、测试与外部调用零破坏。

#### D. Hub HTTP MCP 接口
- `POST /mcp`：统一多工作区 HTTP MCP 入口（主推默认）；
- `POST /w/:wsId/mcp`：同端口硬绑定单工作区 HTTP MCP 入口（强隔离备选）。

### 6.2 CLI 命令规范

| 命令 | 行为与说明 |
| :--- | :--- |
| `tchain serve [dir] [--port 4377] [--web-dist <dir>] [--isolated]` | **默认全局 Hub 模式**：复用或启动唯一全局 Hub（`~/.tchain/hub.json`）；若传入 `[dir]`（或当前目录已含 `.thoughtchain/`），自动登记到注册表，输出 `hubUrl`、`workspaceUrl`（`http://127.0.0.1:4377/?workspace=<id>`）、`mcpUrl`、`reused` 与 `registeredWorkspaces`。<br/>传入 `--isolated` 时启动独立单工作区进程（不读写 `~/.tchain/`，写入 `<dir>/.thoughtchain/server.json`），兼容源码开发与测试隔离。 |
| `tchain mcp [dir]` | **无 `[dir]` 且无 `--dir` / `TCHAIN_WORKSPACE`**：全局多工作区 Stdio MCP，启用 `roots/list` 自动路由 + `list_workspaces` + `workspace` 参数。<br/>**带 `[dir]` / `--dir`**：完全兼容旧行为，固定绑定该目录。 |
| `tchain workspace list` | 列出 `~/.tchain/workspaces.json` 全部工作区、路径有效性、图谱数与待审 Patch 数。 |
| `tchain workspace add [dir] [--name <alias>] [--pin]` | 登记工作区到全局 Hub。 |
| `tchain workspace remove <id-or-dir>` | 从全局注册表移除工作区（不删磁盘文件）。 |
| `tchain hub status` | 查看全局 Hub 的 PID、端口、健康状态、前端 `buildId` 与托管工作区数。 |
| `tchain hub stop` | 优雅关闭全局 Hub 并清理 `hub.json`（便于 `pnpm build` 后单条命令重启所有工作区）。 |

---

## 7. 安全边界、开发自举隔离与平滑迁移

### 7.1 安全不变量
1. **本地环回与请求头防护不变**：仅监听 `127.0.0.1`，所有 HTTP / SSE / MCP 请求沿用严格的 `Host`、`Origin`、`Sec-Fetch-Site` 校验。
2. **工作区注册接口防护**：`POST /api/workspaces` 受同源校验保护，验证路径必须为真实存在的目录，未显式传 `initIfMissing: true` 时拒绝未初始化目录，禁止注册无效路径。
3. **跨工作区零越界**：每个 `WorkspaceStore` 持有各自不可变的 `workspaceRoot`；`resolveSafeWorkspaceFile` 与 `makeFileExistsChecker` 严格在目标工作区根目录内生效。
4. **Windows 专项健壮性**：全链路使用 `fs.realpathSync.native` 规避 8.3 短路径与大小写差异；`file://` URI 解码兼容盘符大小写与中文路径；全局注册表与 Hub 启动锁统一采用 `proper-lockfile` + `write-file-atomic`。

### 7.2 开发自举与生产日常隔离约定
- **生产日常**：所有业务项目与 `tchain` 本体日常使用共同挂载在唯一全局 Hub（默认 `4377`），升级构建后只需 `tchain hub stop` + `tchain serve` 一次重启即可全量生效。
- **源码调试与自动化测试**：`pnpm dev`、`pnpm preview` 及 Vitest / Playwright 测试套件默认传入 `--isolated`（或指定临时 `TCHAIN_HOME`），避免开发中的报错或频繁重启影响日常在用的多项目工作台。

### 7.3 从旧版多端口配置平滑迁移（3 步）
1. 停止历史分散在不同端口上的旧 `tchain serve` 进程；
2. 对已有活跃工作区依次执行一次 `tchain workspace add <dir>`（或 `tchain serve <dir>`），自动汇入同一个 `4377` Hub；
3. 将客户端配置中的多段 `[mcp_servers.tchain_*]` 合并为唯一一段 `url = "http://127.0.0.1:4377/mcp"`（或全局 Stdio `tchain mcp`），浏览器固定书签 `http://127.0.0.1:4377/`。

---

## 8. 分阶段实施路线图与验收标准

### P0：全局 Local Hub + 单 Web 多工作区切换 + 统一共享 HTTP MCP（一步到位解决核心双痛点）
- **Server**：
  - 新增 `registry.ts`（`~/.tchain/workspaces.json` 原子读写、文件锁、slug 生成、Windows 路径去重、`TCHAIN_HOME` 支持）；
  - 新增 `hub.ts`（`~/.tchain/hub.json` 单实例锁、健康检查复用、优雅关闭）与 `workspaceManager.ts`（LRU `WorkspaceStore` 池 + 注册表热监听）；
  - 重构 `server.ts`：抽离工作区子路由挂载于 `/api/workspaces/:wsId/*`，新增 `/api/workspaces` CRUD、统一 Hub SSE，保留 `/api/*` 向后兼容；
  - 升级 `mcp.ts`：新增 `list_workspaces` 工具、现有 9 工具增加可选 `workspace` 参数（支持 ID 与本地目录路径，命中未登记有效目录自动注册）、落地 `WORKSPACE_NOT_RESOLVED` / `WORKSPACE_AMBIGUOUS` / `WORKSPACE_PINNED_MISMATCH` 写前门禁；在 Hub 同时暴露 `POST /mcp` 与 `POST /w/:wsId/mcp`；
  - 更新 `cli.ts`：`tchain serve` 默认全局 Hub 模式并自动注册目录，新增 `--isolated`、`tchain workspace list/add/remove`、`tchain hub status/stop`。
- **Web**：
  - `api.ts`、`graphNavigation.ts`、`store.ts` 全面支持工作区路由 `?workspace=`、切换状态清洗与统一 SSE 跨工作区摘要；
  - `TopBar.tsx` 实现「工作区 / 图谱」双级选择器、跨工作区待审 Patch 实时角标、汇报态净化及「+ 添加工作区 / 管理工作区」弹窗。
- **P0 验收标准**：
  - 连续执行 `tchain serve <wsA>` 与 `tchain serve <wsB>`，复用同一 PID 与端口 `4377`，两者均出现在 `GET /api/workspaces`；
  - 单一浏览器地址 `http://127.0.0.1:4377/` 可像切图谱一样切换 A/B，刷新、前进/后退、双标签页分别看 A/B 均准确无串态；
  - 浏览 A 时向 B 提交 Patch，500ms 内顶栏工作区选择器亮起 B 的待审计数，点击切换即可审阅并应用；
  - 单个客户端仅配置 `http://127.0.0.1:4377/mcp`：调用 `list_workspaces` 返回全部项目；传 `workspace: "<项目A绝对路径>"` 或 `workspace: "<wsId>"` 可精准读取与提交 Patch；多工作区下不传 `workspace` 调用 `propose_graph_patch` 返回 `WORKSPACE_AMBIGUOUS` 且磁盘零改动；
  - 跨工作区安全测试：在 A 的 `/api/workspaces/A/files` 中越界请求 B 的文件返回 `403`；
  - `--isolated` 模式下启动独立端口服务，零读写 `~/.tchain/`。

### P1：无参 Stdio MCP `roots/list` 自动路由
- **MCP**：
  - 无参 `tchain mcp` 实现 `server.server.listRoots()` 懒解析与 `notifications/roots/list_changed` 缓存失效；
  - 完善 Windows `file:///C:/...` 与中文路径 URI 解码、向上探测 `.thoughtchain/`、多 root 去重与歧义拦截、自动登记到 `~/.tchain/workspaces.json` 与 Hub 热联动。
- **P1 验收标准**：
  - 模拟 Stdio MCP 客户端上报 root A → 发出 `roots/list_changed` 切到 root B：无需重启进程，工具自动跟随切换；
  - 上报未登记但已初始化的目录 C：自动登记到 `workspaces.json`，运行中的 Hub Web 顶栏实时出现 C；
  - 多根 IDE 同时上报 A 和 B 且未传 `workspace` 时，`propose_graph_patch` 返回 `WORKSPACE_AMBIGUOUS`；
  - 有参 `tchain mcp <dir>` 与旧版行为 100% 一致。

### P2：高频多工作区体验精修
- `CommandPalette.tsx`（`Ctrl/Cmd + K`）支持跨工作区模糊搜索快切；
- 工作区管理弹窗增强（别名编辑、置顶排序、失效路径批量清理）；
- （可选探索）跨工作区周报汇总（`tchain activity --all-workspaces`）；
- （可选探索）Hub HTTP `/mcp` 支持有状态 Streamable HTTP Session 下的反向 `roots/list`。
