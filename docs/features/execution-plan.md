# 执行排期辅助与外挂剧本（Execution Plan Brief & Playbook）功能规范

> **文档状态**：已实施（164 项自动化测试通过，待重启既有工作区服务体验）  
> **更新日期**：2026-12-01  
> **关联主文档**：[思维链决策工作台-PRD.md](../思维链决策工作台-PRD.md)（v1.6）  
> **相关规范**：[周报自动生成（Activity）](./weekly-report.md) ｜ [多图谱与跨图跳转引用（Linked Graph）](./multi-graph.md)

---

## 1. 背景与产品边界

### 1.1 真实需求来源

随着图谱进入工程实施阶段（例如 `announcement-source-replacement` 含 20+ 个跨模块待办任务），用户在日常推进中频繁产生一类高频诉求：
- 图谱已清晰表达「有哪些分支、依赖谁、哪些已拍板/否决」；
- 但面对同一时刻多条并行的就绪分支，用户需要借助外部 Agent 综合**风险前置、止损门禁、外部审批空窗并行、零费用离线验证**等现实约束，推荐具体的**执行波次与推进顺序**，并在后续数天内方便随时翻阅。

### 1.2 为什么绝不把「排程模型」焊进 `.tgraph.json`？

经过反面审视，**「思维链因果切片」**与**「项目管理排程切片」**是两种生命周期与组织维度截然不同的视角：

| 维度 | 思维链图谱（`.tgraph.json`） | 执行排期剧本（Local Playbook） |
| :--- | :--- | :--- |
| **组织逻辑** | 纵向：按问题、决策分岔、模块边界与硬依赖 DAG 组织 | 横向：按时间波次（P0–P4）、风险止损与人力带宽横切模块 |
| **生命周期** | 长寿命认知资产，沉淀进 Git 与历史快照 | 高频、瞬态、一次性/可丢弃的战术安排，随时因阻塞或变故重排 |
| **真源定位** | 唯一语义真源（Single Source of Truth） | 基于图谱推导的只读衍生视图，绝不反过来约束图谱编辑 |

若在 `.tgraph.json` 中强行引入 `priority` / `plan.waves` 字段，会引发双源漂移、排期维护税、容器折叠语义撕裂、依赖校验绑架思考、污染节点时间戳与版本历史、破坏 5 种细粒度 ops 底座等结构性麻烦。

### 1.3 核心架构定位：补齐 `tchain` 第三条确定性切片

本模块严格遵守主 PRD 的全部 5 条设计公理，确立以下**不变红线**：

1. **零 `.tgraph.json` Schema 变更**：不新增节点字段、不新增顶层 `plan` 字段、不新增 ops 类型、不干扰 ELK 布局与单源三视图。
2. **严格遵守公理 3（Deterministic Tool）**：`tchain` 不内置任何 LLM 调用。核心包、CLI、MCP 只负责**确定性地编译拓扑排期素材（Planning Brief）**，补齐 `tchain` 的三维确定性切片矩阵：
   - **空间切片（Why / Context）**：`compileContext` / `get_node_context` —— 围绕单节点提取决策来路、避坑约束与邻接关系；
   - **时间回溯切片（Past / Review）**：`compileActivity` / `get_graph_activity` —— 按时间窗提取近期产出与持续卡点；
   - **时间前瞻切片（Next / Plan Brief）**：`compilePlanningBrief` / `get_planning_brief` —— 按当前未完成 DAG 拓扑计算就绪前沿、解锁力与关键路径，供外部 Agent 制定执行排期。
3. **外挂独立剧本（选项 B：随 Git 同步 + 复用 `attachments`）**：
   - 排期剧本统一落盘于工作区 `.thoughtchain/plans/<graphId>.md`，**不加入 `.thoughtchain/.gitignore`**，随 Git 与图谱同步；
   - **首次生成时**通过常规 `propose_graph_patch` 将 `.thoughtchain/plans/<graphId>.md` 挂载到图谱根节点（优先顶层 `goal` 节点，或指定子树的根容器）的 `attachments` 上（因文件随 Git 同步，跨机器拉取不会出现 `ATTACHMENT_NOT_FOUND` 空索引）；
   - **后续重排时**直接覆写 `.thoughtchain/plans/<graphId>.md` 即可，无需重复修改 `.tgraph.json` 或重复提 Patch；
   - 同时服务端与 Web 工作台按约定路径热监听 `.thoughtchain/plans/<graphId>.md`，除在根节点 Inspector 附件区打开外，也支持从顶栏轻入口一键预览与 500ms 热刷新。
4. **流程一体化内化进 `tchain`（零外部 Skill 安装依赖）**：
   - 将《排期与落盘规约》抽取为 `@tchain/core` 的单一纯文本模板，**直接内嵌在 MCP `get_planning_brief` 的默认返回尾部（`includeGuide = true`）**，同时顺手暴露为 `McpServer` 握手 `instructions` 与原生 MCP `prompt("plan_execution")`；
   - 任何外部客户端（Antigravity / Codex / Cursor / Claude Code）只要连上 `tchain` MCP，**无需额外安装独立 Skill**，问图谱优先级时即可自动命中 `get_planning_brief` 并稳定执行同一套 SOP；
   - Web 顶栏「排期素材」一键复制复用同一份内置规约模板，哪怕粘贴给无 MCP 的网页版 AI 也能跑通相同流程。

---

## 2. 确定性排期素材模型：`compilePlanningBrief`

### 2.1 现有 `get_graph_overview` 的能力缺口

当前 `packages/core/src/query.ts` 中的 `getGraphOverview` 仅返回层级树摘要，存在三处排期盲区：
1. **缺少 `edges` 依赖边**，外部 Agent 无法仅靠概览获知任务间硬前置顺序；
2. **缺少叶子节点的 `description` 与 `metrics`**，无法识别外部供应商、付费风险、预算门禁等排期关键线索；
3. **`focus.nextIds` 仅局限在 `active` 节点的最近容器范围内**，缺少全图就绪前沿与图论阻塞影响力指标。

`compilePlanningBrief` 专为此场景设计，在单次调用内给出完整、紧凑、高信噪比的排期输入。

### 2.2 待执行集合与容器级依赖语义

为确保图论指标 100% 准确且符合直觉，做如下确定性约定（只沿 `flow` / `depends_on` 边计算拓扑，不沿 `revises` 边推进）：

1. **待执行叶子集合 $U$**：
   - 全图（或指定 `nodeId` 子树内）满足 `!isContainer(v)` 且 `effectiveStatus(v) ∈ { "active", "blocked", "todo" }` 的节点。
   - 若指定了 `scopeNodeId`（容器节点），仅取该容器的子孙未完成叶子；若指定的是叶子节点，则仅包含该节点及其未完成上下游上下文；若 `scopeNodeId` 不存在，抛出结构化错误 `NODE_NOT_FOUND`。
2. **有效前置解析（支持容器级边）**：
   - 在 `tchain` 中，依赖边可能直接连在容器上（如 `Q0 -> Q_CRAWL` 或 `Q_CRAWL -> Q_VERIFY`）。
   - 对于任意未完成叶子 $v \in U$，其**直接有效前置集合**包含：所有直接指向 $v$ 的 `dagIncoming` 源节点，以及指向 $v$ 的任意祖先容器的 `dagIncoming` 源节点（去重，且排除与 $v$ 同属该前置容器内部的自引用）。
   - **前置满足判定**：
     - 若前置 $u$ 为 `parked` 或 `discarded`：视为不阻塞当前推进（跳过，并在节点附注中提示存在已搁置/已否决前置）；
     - 若前置 $u$ 为**叶子**：`effectiveStatus(u) === "done"` 视为**已满足**；`effectiveStatus(u) === "active"` 视为**进行中前置**；其余（`todo` / `blocked`）视为**未满足**；
     - 若前置 $u$ 为**容器**：仅当 `effectiveStatus(u) === "done"`（即其内部已无任何未完成叶子）时视为**已满足**；若容器内仍有未完成叶子（即使汇总态为 `active`），视为**未满足**（避免误判下游模块提前就绪）。
3. **就绪前沿分级**（仅针对 `effectiveStatus === "todo"` 的叶子 $v \in U$）：
   - **`ready`（立即可启动）**：所有未跳过的有效前置均已满足（或无有效前置）；
   - **`followingActive`（紧随进行中）**：未命中 `ready`，但所有未满足的有效前置全部是 `active` 叶子（用于体现“等眼前进行中任务收口即可立即承接的下一棒”，如 `Q0[active] → Q6_1 / Q_CRAWL_1 / Q_PDF_1`）。
4. **纯图论优先级线索（在未完成叶子诱导 DAG 上计算）**：
   - 将所有有效依赖（含容器级边展开为“前置容器内未完成叶子 → 后置容器/叶子内未完成叶子”）投射到未完成叶子集合 $U$ 上，构成内部诱导 DAG（去掉 `revises` 后严格无环）：
     - **`topoLevel`**（整数，从 `0` 起）：无未完成前置叶子则为 `0`，否则为 $1 + \max(\text{pred.topoLevel})$，表示理论最早可推进的拓扑波次下界；
     - **`directUnblockCount`**：直接下游未完成叶子数；
     - **`transitiveUnblockCount`**：沿诱导 DAG 可达的全部下游未完成叶子总数（衡量“解开它能解锁多少后续工作”）；
     - **`unblockedKeyNodes`**：下游可达的未完成 `milestone` / `decision` 节点 ID 列表；
     - **`criticalPathDepth`**（整数，从 `0` 起）：从该节点出发到任一终极未完成叶子的最长边跳数（衡量距离终点里程碑的链条长度，越长越需尽早启动以防拖延总周期）。
5. **跨子树外部前置（仅当指定 `scopeNodeId` 时）**：
   - 若子树内节点依赖子树外部的未完成节点，单独收集为 `externalBlockers` 显式列出，防止局部排期漏掉跨分支依赖。

### 2.3 核心输出模型：固定 6 段 Markdown 结构

每份排期素材顶部输出**元信息头**（图谱标题/ID、范围、完成/进行中/阻塞/待办/搁置/否决计数、是否存在 `linkedGraph` 子图谱提示），随后按固定顺序输出 6 段：

1. **① 全局目标与已拍板前提**
   - `goal` 节点及已 `done` 的 `decision` / `milestone`（带 `conclusion`），明确哪些边界已经锁定、无需重复评估。
2. **② 避坑约束与已搁置路线**
   - `discarded` 节点（含 `statusNote` 否决原因）与 `parked` 路线（含 `statusNote` 搁置原因/恢复条件），防止排期重提废弃路线。
3. **③ 当前态焦点（进行中 / 阻塞中 / 就绪前沿）**
   - **进行中（`active`）**：附面包屑、`statusNote`、`上次更新于 YYYY-MM-DD（N 天前）`（若无时间戳则省略，绝不编造）；
   - **当前阻塞（`blocked`）**：按最久未更新正序排列，附 `statusNote` 与已阻塞天数；
   - **立即可启动前沿（`ready`）** 与 **紧随进行中前沿（`followingActive`）**：按 `(criticalPathDepth desc, transitiveUnblockCount desc, topoLevel asc, modelOrder asc)` 确定性排序，标出 `[层 L0 | 解锁 N | 关键链 M]` 线索。
   - 若指定了 `scopeNodeId` 且存在子树外未完成前置，在本段末尾附 **子树外部前置依赖**。
4. **④ 未完成任务明细（按顶层模块 / 容器分组）**
   - 按模型顺序以所属容器分组列出所有 $v \in U$；
   - 每条包含：`id`、`type`、`title`、`status`、`topoLevel`、`transitiveUnblockCount`、`criticalPathDepth`、`description`、`statusNote`、`metrics`、`linkedGraph`（如有）。
5. **⑤ 未完成依赖边表（DAG + 回流边）**
   - 仅输出两端至少一端属于未完成集合（或包含未完成子孙的容器）的原始边，按 `flow` / `depends_on` / `revises` 紧凑展示（如 `Q0 -> Q_CRAWL_1 (flow)`），避免冗余刷屏。
6. **⑥ 排期与落盘规约（默认附带，`includeGuide = true` 时输出）**
   - 内嵌约 250–300 token 的标准执行排期与落盘规约（严格遵守 DAG 硬依赖；按口径门禁 → 外部高风险止损与空窗并行 → 模块闭环 → 离线回归 → 真实验收编排波次，探索期图谱自适应为 Now/Next 最小决策验证；落盘至 `.thoughtchain/plans/<graphId>.md` 随 Git 同步；首次生成通过 `propose_graph_patch` 挂载到根节点 `attachments`，后续重排直接覆写 `.md` 不重复提 Patch；仅在用户要求开工时切 `active`）。
   - MCP 工具 `get_planning_brief` 与 Web 一键复制默认 `includeGuide = true`（零外部 Skill 安装即可获得一致流程）；CLI/脚本或纯数据场景可传 `includeGuide = false`（`--no-guide`）关闭。

### 2.4 `maxTokens` 预算裁剪策略

复用 `@tchain/core` 中的 `estimateTokens(text)`。超出预算时按以下优先级从低到高裁剪，并在文末记录 `truncatedSections`：
1. `② 已搁置路线`
2. `① 已拍板前提` 中非 `goal` 节点的 `conclusion` 精简（保留标题）
3. `④ 未完成任务明细` 中按 `topoLevel` 从高到低依次裁剪深层远端任务的 `description`（保留 ID、标题、状态与图论指标）
4. `⑤ 依赖边表` 中仅涉及高 `topoLevel` 的远端边

优先保全 **③ 当前态焦点（进行中 / 阻塞 / 就绪前沿）**、**② 避坑约束（`discarded`）** 与 **④ 全部未完成任务清单骨架**。

### 2.5 空态与终态处理

- 若图中已无任何未完成叶子（全部为 `done` / `parked` / `discarded`），仍正常返回合法简报，在元信息与 `③` 中明确标注「当前范围内无待执行任务（全部已完成或已搁置/否决）」，不报错。

---

## 3. 外挂排期剧本规范（`.thoughtchain/plans/`）

### 3.1 目录、Git 策略与 `attachments` 挂载约定

```text
<workspace>/
└── .thoughtchain/
    ├── .gitignore                    # 不忽略 plans/，确保剧本与图谱一起随 Git 同步
    ├── graphs/
    │   └── announcement-source-replacement.tgraph.json   # 唯一语义真源（入 Git）
    └── plans/                        # 外挂执行剧本目录（入 Git，可随时覆盖更新或归档清理）
        └── announcement-source-replacement.md
```

- **文件命名**：严格按图谱稳定 `id` 命名，即 `.thoughtchain/plans/<graphId>.md`（与 `GRAPH_ID_REGEX` 对齐，天然杜绝路径穿越）。
- **Git 同步与防空索引**：`plans/` **不加入** `.thoughtchain/.gitignore`（`tchain init` 可创建目录或按需懒创建），随业务仓库 Git 一起同步。因此将 `.thoughtchain/plans/<graphId>.md` 写入根节点 `attachments` 后，跨机器拉取或团队/多端切换均不会出现 `ATTACHMENT_NOT_FOUND` 空索引。
- **挂载与更新规则**：
  - **首次生成**：若目标挂载节点（优先顶层 `goal` 节点，或本次排期目标子树根容器）的 `attachments` 中尚未包含 `.thoughtchain/plans/<graphId>.md`，由 Agent 通过常规 `propose_graph_patch` 追加一条附件（如 `{ "path": ".thoughtchain/plans/<graphId>.md", "title": "当前执行排期剧本" }`）；
  - **后续重排**：附件链接已存在，直接覆写 `.thoughtchain/plans/<graphId>.md` 即可，**零 `.tgraph.json` 改动、零 Patch 噪音、不刷新节点时间戳、不消耗 `history/` 快照**；
  - **结项清理**：项目完成后若不再需要该剧本，删除 `.thoughtchain/plans/<graphId>.md` 并移除对应附件即可（若忘记移除附件，`tchain validate` 的 `ATTACHMENT_NOT_FOUND` 警告恰好起到清理提醒作用）。

### 3.2 推荐剧本 Markdown 模板（由 Skill 约定，非强校验）

为保证在 `tchain` 右侧 `MarkdownPreview` 中阅读清爽，推荐剧本采用统一轻量结构：

```markdown
# 执行排期剧本：<图谱标题>

> **关联图谱**：`<graphId>` ｜ **生成时间**：`YYYY-MM-DD HH:mm` ｜ **假设视角**：单人推进 / 小团队并行  
> **核心策略**：先定口径门禁 → 先打穿外部高风险链路（设止损点）→ 空窗期并行内部契约 → 离线回归后再跑真实验收

## 阶段速览
| 波次 | 聚焦目标 | 建议顺序 | 关键止损 / 里程碑 |
| :--- | :--- | :--- | :--- |
| **P0** | ... | `Q0` + `Q6_1` | ... |

## P0｜<波次标题>
...
```

---

## 4. 各层接口契约

### 4.1 `@tchain/core` 纯函数与类型

在 `packages/core/src/planBrief.ts` 实现并在 `packages/core/src/index.ts` 导出：

```ts
export interface CompilePlanningBriefOptions {
  scopeNodeId?: string;        // 可选：限定某容器子树范围
  format?: "md" | "json";      // 默认 "md"
  maxTokens?: number;
  now?: string | Date;         // 确定性注入（用于计算 blocked/active 持续天数）
  tzOffsetMinutes?: number;    // 确定性注入
  includeGuide?: boolean;      // 默认 true；内嵌标准排期与落盘规约，传 false 关闭
  planStatusNote?: string;     // 可选：由服务端注入 `.thoughtchain/plans/<graphId>.md` 当前存在状态
}

export interface PlanningTaskItem {
  id: string;
  type: Node["type"];
  title: string;
  parentId?: string;
  breadcrumb: string[];
  status: Status;
  effectiveStatus: Status;
  readiness: "active" | "blocked" | "ready" | "following_active" | "waiting";
  topoLevel: number;
  directUnblockCount: number;
  transitiveUnblockCount: number;
  unblockedKeyNodes: string[];
  criticalPathDepth: number;
  daysSinceLastTouch?: number;
  description?: string;
  statusNote?: string;
  metrics?: Metric[];
  linkedGraph?: LinkedGraph;
}

export interface PlanningEdgeItem {
  source: string;
  target: string;
  kind: EdgeKind;
}

export interface CompiledPlanningBriefData {
  graphId: string;
  graphTitle: string;
  scope?: { nodeId: string; title: string };
  counts: {
    totalLeaves: number;
    done: number;
    active: number;
    blocked: number;
    todo: number;
    parked: number;
    discarded: number;
    ready: number;
    followingActive: number;
  };
  goals: ContextNodeSummary[];
  completedDecisions: ContextNodeSummary[];
  avoidConstraints: ContextNodeSummary[];
  parkedRoutes: ContextNodeSummary[];
  activeTasks: PlanningTaskItem[];
  blockedTasks: PlanningTaskItem[];
  readyFrontier: PlanningTaskItem[];
  followingActiveFrontier: PlanningTaskItem[];
  externalBlockers: ContextNodeSummary[];
  unfinishedTasks: PlanningTaskItem[];
  edges: PlanningEdgeItem[];
  truncatedSections: string[];
}

export function compilePlanningBrief(
  graph: Graph,
  options?: CompilePlanningBriefOptions
): {
  format: "md" | "json";
  text: string;
  data: CompiledPlanningBriefData;
  estimatedTokens: number;
};
```

### 4.2 CLI 命令

新增 `tchain plan-brief` 子命令：

```text
tchain plan-brief <graph> [options]
```

- **参数**：`<graph>` 必填（图谱 ID 或 `.tgraph.json` 文件名/路径）。
- **选项**：
  - `--node <id>`：可选，限定某容器子树范围；
  - `-f, --format <format>`：`md`（默认）或 `json`；
  - `--max-tokens <n>`：最大估算 token 数；
  - `--no-guide`：省略文末的「⑥ 排期与落盘规约」（默认包含）。

### 4.3 MCP Server 工具、Instructions 与原生 Prompt

在 `packages/server/src/mcp.ts` 做三处一体化增强（总计 6 个只读发现工具 + 1 个写入提案工具 `propose_graph_patch`）：

1. **新增只读工具 `get_planning_brief`**：
   - **描述**：执行排期素材与规约编译器（只读）。当用户询问图谱的任务优先级、执行顺序、先做什么或制定推进计划时，必须优先调用本工具。确定性提取指定图谱（或子树）的未完成任务、DAG 依赖边、全图就绪前沿、阻塞项、下游解锁力与关键路径深度，默认附带标准排期与 `.thoughtchain/plans/<graphId>.md` 落盘/挂载规约。修改图谱请调用 `propose_graph_patch`，不要直接编辑 `.tgraph.json`。
   - **入参 Schema（Zod）**：
     - `graphId: z.string().min(1)`
     - `nodeId?: z.string().min(1)`（可选子树范围）
     - `format?: z.enum(["md", "json"])`（默认 `"md"`）
     - `maxTokens?: z.number().int().positive()`
     - `includeGuide?: z.boolean()`（默认 `true`）
   - **返回**：
     - `format === "md"` 时返回纯 Markdown 文本 content（顶部附注 `.thoughtchain/plans/<graphId>.md` 是否已存在、更新时间及是否已挂载于节点附件，便于 Agent 决定新建还是增量覆盖）；
     - `format === "json"` 时返回 `{ ok: true, estimatedTokens, planDoc, data }`。
2. **补充 `McpServer` 握手 `instructions`**：声明极简高频工作流路由（排优先级调 `get_planning_brief`，写周报调 `get_graph_activity`，改图走 `propose_graph_patch`）。
3. **注册 MCP 原生 Prompt `plan_execution`**：接受 `graphId`（可选）与 `constraint`（可选），返回调用 `get_planning_brief` 并按规约产出执行剧本的标准消息，供支持 MCP Prompts 的客户端一键唤起。

### 4.4 本地 HTTP API 与 SSE 热感知

在 `packages/server/src/server.ts` 新增/增强以下只读接口（继承现有 `127.0.0.1` + Host/Origin 安全边界）：

1. `GET /api/graphs/:id/plan-brief`
   - Query：`nodeId`、`format`（默认 `md`）、`maxTokens`、`includeGuide`（默认 `true`）；
   - 响应：`{ ok: true, format, text, estimatedTokens, data, planDoc }`。
2. `GET /api/graphs/:id`（现有接口向后兼容扩展）
   - 在响应中附带轻量字段：`planDoc: { exists: boolean, path: string, updatedAt?: string, attachedNodeIds: string[] }`（`path` 固定为 `.thoughtchain/plans/<graphId>.md`）。
3. **文件监听与 SSE**：
   - chokidar 同步监听 `.thoughtchain/plans/*.md` 的创建、修改与删除；
   - 触发后广播轻量 SSE 事件 `plan:updated`（`{ graphId, exists, path, updatedAt? }`）；
   - 若用户右侧正打开该排期剧本预览，自动刷新内容，实现“Agent 刚写完剧本、副屏 500ms 内可见”。

### 4.5 Web 工作台轻量入口（不增顶栏拥挤度）

为避免 `TopBar.tsx` 顶栏按钮无限膨胀，将现有 `ActivityReportMenu`（`周报素材`）平滑升级为一个紧凑的 **「AI 素材」统一轻菜单**（仅在「工作态」和「焦点态」显示，**「汇报态」自动隐藏**）：

- **顶栏按钮**：
  - 主按钮：`AI 素材`（弹出轻菜单，内含「周报素材」和「排期素材」两个 Tab）；
  - 当 `.thoughtchain/plans/<graphId>.md` 存在时，在顶栏旁置一个极轻量的「执行剧本」快捷按钮（汇报态自动隐藏），点击直接调用现有 `openPreviewDoc(".thoughtchain/plans/<graphId>.md", "当前执行排期剧本")`，复用右侧 `MarkdownPreview` 抽屉阅读，零新抽屉组件！
- **「AI 素材」Popover 面板（两枚 Tab）**：
  - **Tab 1 · 周报素材**：完整保留现有时间范围快选（近 7 天 / 本周 / 上周）、图谱范围（当前 / 全部）与「复制周报素材」按钮；
  - **Tab 2 · 排期素材**：
    - 范围选择（仅在当前已钻入某个容器 `drillRoot` 时显示）：`全图`（默认） / `当前子树（<drillRoot>）`；
    - 主操作按钮：**「复制排期素材」**（调用 `GET /api/graphs/:id/plan-brief?includeGuide=true`，写入剪贴板并 Toast 提示，如 `已复制排期素材（进行中 1 / 就绪 3 / 待办 21）`）；
    - 执行剧本区块：
      - 若 `.thoughtchain/plans/<graphId>.md` 存在：显示 `剧本更新于 <相对时间>` + **「预览执行剧本」** 按钮；
      - 若不存在：一行轻提示 `复制后粘贴给任意 AI，或在已连 MCP 的 Agent 中直接询问优先级即可自动生成剧本`。

---

## 5. 输出样例预览（以 `announcement-source-replacement` 为例）

```markdown
# 排期素材：任务10：公告数据源替代与流程接入（announcement-source-replacement）

- 范围：全图 ｜ 叶子总计 26（完成 3 / 进行中 1 / 阻塞 0 / 待办 21 / 搁置 0 / 否决 1）
- 本地执行剧本：暂无（建议写入 `.thoughtchain/plans/announcement-source-replacement.md`）

## ① 全局目标与已拍板前提
- **[goal] Q 10 【公告数据源】替代Gangtise并保持原流程运行** `[active]`
- **[decision] Q1 不购买Gangtise数据服务** `[done]`：Gangtise不再是项目运行所依赖的采购数据源...
- **[decision] Q2 替代数据源只保障现有按需流程，不扩展到全市场或回填** `[done]`：...
- **[decision] Q5 采用云PDF解析API，首选第三方MinerU（质量已确认）** `[done]`：...

## ② 避坑约束与已搁置路线
- **已否决（避坑，1）**
  - **Q6_2 否决：自行实现更细致分类或等同Gangtise的一二级分类体系**：自行实现更细致分类或等同Gangtise一二级标准的工作量过大，已明确否决。
- **已搁置（0）**：（无）

## ③ 当前态焦点（进行中 / 阻塞 / 就绪前沿）
- **进行中（1）**
  - **Q0 00 前置基线：冻结按需负载、预算与验收口径**（路径：`Q`）`[L0 | 解锁 20 | 关键链 8]`
    - 备注：范围与验收设计已细化；实际负载、完成时限及预算仍待冻结，尚未采购或执行测试。
- **阻塞中（0）**：（无）
- **立即可启动前沿（0）**：（无）
- **紧随当前进行中的下一步（3）**
  - **Q_CRAWL_1 代理形态调研与至少两家供应商同口径比价**（路径：`Q > Q_CRAWL`）`[L1 | 解锁 11 | 关键链 7]`
  - **Q_PDF_1 落实首选MinerU服务商、采购账号与API规格**（路径：`Q > Q_PDF`）`[L1 | 解锁 8 | 关键链 6]`
  - **Q6_1 考虑采用：巨潮资讯自带无层级公告分类**（路径：`Q > Q6`）`[L1 | 解锁 6 | 关键链 5]`

## ④ 未完成任务明细（22）
### Q > Q_CRAWL（01 【爬虫与代理采集】巨潮列表与PDF获取模块）
- **Q_CRAWL_1** `[task / todo]` 代理形态调研与至少两家供应商同口径比价 `[L1 | 解锁 11 | 关键链 7]`
  - 说明：...
...

## ⑤ 未完成依赖边表
- `Q0 -> Q_CRAWL_1` (flow)
- `Q0 -> Q_PDF_1` (flow)
- `Q6_1 -> Q_COMPAT_1` (depends_on)
...
```

---

## 6. 实施清单与验收标准

### 6.1 改动范围（预计轻量可控）

| 层级 | 文件 | 改动摘要 |
| :--- | :--- | :--- |
| **Core** | `packages/core/src/planBrief.ts`、`index.ts` | 纯函数 `compilePlanningBrief`、内置共用的《排期与落盘规约》模板、容器级依赖解析、图论指标（`topoLevel` / `unblockCount` / `criticalPathDepth`）、`maxTokens` 裁剪与单元测试 |
| **Server** | `workspace.ts`、`store.ts`、`mcp.ts`、`cli.ts`、`server.ts` | 新增 `PLANS_SUBDIR = "plans"` 常量（不加入 `.gitignore`，随 Git 同步）；新增自描述 MCP `get_planning_brief` + `instructions` + `prompt("plan_execution")`、CLI `tchain plan-brief`、HTTP `GET /api/graphs/:id/plan-brief`、`planDoc` 元数据与 `plan:updated` SSE 监听 |
| **Web** | `api.ts`、`store.ts`、`App.tsx`、`TopBar.tsx`、`ActivityReportMenu.tsx`、`MarkdownPreview.tsx` | 顶栏「AI 素材」双 Tab 轻菜单（周报素材 + 排期素材）；自动发现 `.thoughtchain/plans/<graphId>.md` 并提供一键预览与 SSE 热刷新 |
| **Docs** | `docs/思维链决策工作台-PRD.md` | 修订记录补 v1.6 链接至本规范 |

### 6.2 核心验收标准

- [ ] `.tgraph.json` Schema 零变更，全部存量测试通过且既有图谱 100% 兼容；
- [ ] `compilePlanningBrief` 对容器级依赖边、`parked`/`discarded` 继承、`revises` 回流边、`scopeNodeId` 子树、`includeGuide` 开关及全完成空态均有完备单测覆盖，结果 100% 确定性；
- [ ] 零外部 Skill 安装前提下，MCP `get_planning_brief`（及 `instructions` / `plan_execution` Prompt）与 CLI `tchain plan-brief` 在 `announcement-source-replacement` 上输出准确无遗漏；
- [ ] Agent 依据 `get_planning_brief` 返回规约首次生成 `.thoughtchain/plans/announcement-source-replacement.md`（随 Git 同步）并挂载到根节点 `attachments` 后，`tchain validate` 零错误零警告；后续重排直接覆写 `.md` 时不触发 `.tgraph.json` 变更，副屏工作台 500ms 内实时刷新预览；
- [ ] 汇报态下所有排期与素材入口自动隐藏，投屏界面零干扰。
