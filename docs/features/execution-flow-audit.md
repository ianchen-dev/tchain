# 执行流审查与拓扑试算（Execution Flow Audit）功能规范 v1.0

> **文档状态**：已实施并通过验收（`N17_CORE` / `N17_SURFACE` / `N17_ACCEPT` 全部完成，2026-12-22 工程回归 60 文件 391 项测试与真实业务图谱 A/B 盲测通过，详见 [盲测验收记录](../testing/n17/blind-audit-20261222.md)）  
> **替代文档**：本规范全面取代 [任务与架构解耦诊断（Task Decoupling Brief）](./task-decoupling.md)（`N6`）  
> **关联节点**：`tchain` 图谱 `N17`（`N17_DIAG` → `N17_SPEC` → `N17_CORE` → `N17_SURFACE` → `N17_ACCEPT`）  
> **相关规范**：[横向泳道视图与自由拓扑布局优化](./swimlane-view.md) ｜ [执行排期辅助与外挂剧本](./execution-plan.md) ｜ [变更提案（Patch）审查与生命周期管理](./patch.md)

---

## 1. 问题发现、实证对照与五项结构性根因

### 1.1 真实业务图谱 A/B 对照实证（2026-12-15）

在真实业务图谱 `announcement-source-replacement`（16 项未完成任务、5 条可起跑泳道）上，对同一份图谱与同一代码库执行了两种截然不同的审查入口：

- **路径 A（调用预置 `decouple_tasks` Prompt + `get_decoupling_brief`）**：
  - 提案把目标隐式锁定为“把 L0 从 6 刷到 9、压缩跳数”，提出了 3 类会在真实工程中引发返工的建议：① 未见到外部财报真实数据结构前就提前手搓 `StructuredFinancialReport` / `FinancialReportSource` 内部防腐层；② 删掉 `Q_EGRESS_GW -> Q_COMPAT_3` 让 4 路任务共用仓库中尚未落地的空气接口；③ 拆掉 `Q_COMPAT_1 -> Q_COMPAT_2` 零关键链收益，反而人为割裂 `config.py` 与 `domain/models.py`。
  - 同时**完全漏查**源码与 SQL 中 3 处会导致并行撞车返工的隐性硬依赖：`announcement_pipeline.sql` 强 `BYTEA CHECK` + `analysis_service.py` 硬编码 `require_body_file=True` 阻断外部财报写库；仓库无 `FetchGateway` 签名导致列表/文档适配器伪并行；`Q_PDF_2` 与 `Q_COMPAT_CACHE_2` 在 `announcement` 主表上职责重叠。
- **路径 B（直接粘贴泳道 5 条任务线并质疑“是否都是真实可独立解耦并行”）**：
  - 未受预设诊断榜单和机械规约束缚，模型本能核查源码、DDL 与配置，精准揪出 4 处代码/契约级隐性耦合与 1 处真伪串行，给出“第一波 4 项真独立地基 → 第二波展开”的零返工务实排布。

> **现状边界说明**：泳道 UI 曾将“可先起跑但中途需等其他泳道汇合的线”与“真独立并行线”混为一谈的问题，已于 2026-12-16 在 `packages/core/src/taskLanes.ts`（五态 `TaskLaneParallelRole`）与 `TaskLaneLegend.tsx` 独立修复（详见 [swimlane-view.md](./swimlane-view.md)）。本次 `N17` 聚焦彻底重构解耦工具链本身。

### 1.2 五项结构性根因（为何必须推倒重来而非打补丁）

1. **单向偏置（只做删边器，不做依赖审计器）**：旧工具算法 100% 搜 Type I（伪串行），0% 查 Type II（伪并行、漏边、隐性接口/库表耦合、职责重叠），天然把模型锁进“找边删”的隧道视野。
2. **古德哈特定律与伪语义越权打标**：顶部定性报警“拥堵度 高”，配合“关键链 -X 跳”删边业绩榜与贬义“单点门神”，并仅凭 `type === "task"` 给全部高杠杆边机械贴上 `implementation_link（高概率可契约/替身解耦）` 标签；叠加“高风险外部卡点也优先解耦”规约，按着模型给未知数据结构强造防腐层，使“边级两问测试”沦为自我合理化模板。
3. **图谱闭环症（~48 KB 胖输出隔绝代码核验）**：单次工具返回全套编译素材 + 2000 字规约与 Mermaid 细则，隐式传递“仅凭简报即可推理交卷”信号，耗尽注意力并阻断 Coding Agent 去读真实源码、SQL 与配置文件。
4. **执行上下文盲区**：不询问团队真实并发产能（几人 / 几个并发 Agent）、工程哲学（重契约先行 vs 薄代码先落盘当契约）与阻塞真实耗时量级（30 分钟沟通 vs 两周跨部门排期），忽视“最优并行度 = `min(真实可解耦宽度, 实际执行产能)`”。
5. **打补丁只会导致规则自相矛盾**：在旧工具上继续叠加“同时查漏边”“勿过度解耦”只会形成互相打架的指令。必须彻底拆分职责：**工具做“显微镜 + 计算器”，工程判断还给 Agent 与人**。

---

## 2. 已拍板设计决断与架构红线（2026-12-22 定案）

### 2.1 四项核心拍板

| 编号 | 决策议题 | 定案结论 | 依据 |
| :---: | :--- | :--- | :--- |
| **D1** | 旧解耦接口与 `planBrief` 拥堵告警去留 | **一次性彻底删除**，不留 deprecated 过渡壳或别名 | 避免 MCP 新旧工具并存导致模型误调用旧工具；清除 `get_planning_brief` 的串行焦虑引流（`decouplingHint`） |
| **D2** | Web 顶栏「AI 素材」第 3 枚 Tab 去留 | **直接移除**「解耦素材」Tab，顶栏「AI 素材」收敛回「周报素材 / 排期素材」2 枚 | 执行流审查强依赖 Coding Agent 读本地代码，避免复制到无代码权限聊天窗口复发“图谱闭环症”，并减少一套 HTTP + Web 维护面 |
| **D3** | 两个新原语的精确边界 | **`get_graph_topology` 强制传 `graphId`**（可选 `nodeId` 限定子树，不做全工作区扫描）；**`simulate_graph_diff` 直接接收标准 `ops`**（复用 `applyOps` 内存试算） | 挑图直接用现有 `list_graphs`，彻底杜绝跨图隐性排序偏见；复用 `OpSchema` 实现零重复语义，支持加边/删边/拆节点/搁置试算，且结果可 1:1 复用到 `propose_graph_patch` |
| **D4** | 命名、规范落盘与产品盲测基准 | MCP 工具 **`get_graph_topology`** + **`simulate_graph_diff`**，原生 Prompt **`audit_execution_flow`**；规范落盘本文并在原 [task-decoupling.md](./task-decoupling.md) 头部标注取代；`N17_ACCEPT` 用真实业务图谱在新独立会话做盲测验收 | 动词去掉“解耦”单向诱导，强调双向审查；工程单测与真实 AI 协作效果分开验收 |

### 2.2 架构不变红线

1. **零 `.tgraph.json` Schema 变更**：不新增自定义字段，完全向后兼容 v1 / v2 图谱。
2. **工具零 LLM 调用（Deterministic Tool）**：`@tchain/core` 与 `@tchain/server` 只输出客观拓扑事实与确定性试算结果，不做任何概率猜测或定性报警。
3. **两阶段人工确认（Discuss-then-Patch）**：审查阶段只读图、读代码、试算并输出简洁的局部改前/改后 Mermaid 对照（节点必带标题）；未经用户明确同意，严禁调用 `propose_graph_patch`；不改动已 `done` 或 `discarded` 节点。

---

## 3. `@tchain/core` 确定性原语规格

新增两个低 Token、零偏见纯函数能力（可组织为 `packages/core/src/graphTopology.ts`，从 `packages/core/src/index.ts` 导出），严格复用 [unfinishedDag.ts](../../packages/core/src/unfinishedDag.ts)（`buildUnfinishedDag`）与 [taskLanes.ts](../../packages/core/src/taskLanes.ts)（`computeTaskLanes`），确保与工作台泳道视图、排期工具对未完成节点和五态泳道的定义 100% 同源。

### 3.1 原语 1：中立拓扑快照 `compileGraphTopology`

```ts
export class GraphTopologyError extends Error {
  readonly code: "NODE_NOT_FOUND";
  readonly hint: string;
}

export interface CompileGraphTopologyOptions {
  scopeNodeId?: string;        // 可选：限定某容器子树范围
  format?: "md" | "json";      // 默认 "md"
  maxTokens?: number;          // 可选：估算 token 预算裁剪上限
  maxChains?: number;          // Top-K 最长未完成链数量，默认 3（1..10）
}

export interface TopologySummary {
  totalLeaves: number;
  done: number;
  active: number;
  blocked: number;
  todo: number;
  parked: number;
  discarded: number;
  unfinishedCount: number;
  launchableNowCount: number;  // active + ready 叶子数
  maxChainLength: number;      // 最长未完成串行链节点数（0 表示无未完成项）
  peakWaveWidth: number;       // 单拓扑波次最大节点数
  laneCounts: {
    total: number;
    independent: number;       // 真独立并行线（L0 可开工且无跨泳道未完成入边）
    headStart: number;         // 可先起跑 · 中途汇合线（有 L0 节点，但中后段等其他未完成线）
    waiting: number;           // 待上游 / 阻塞
    join: number;              // 汇合收口 · 不可并行
    done: number;              // 已完结
  };
}

export interface TopologyWaveItem {
  id: string;
  title: string;
  type: Node["type"];
  status: Status;
  readiness: TaskReadiness;
  parentId?: string;
  laneIndex?: number;
  laneTitle?: string;
}

export interface TopologyWave {
  level: number;               // 0 => L0, 1 => L1, ...
  nodes: TopologyWaveItem[];
}

export interface TopologySwimlane {
  laneIndex: number;
  title: string;
  containerId?: string;
  parallelRole: TaskLaneParallelRole;
  blockedByLaneIndices: number[];
  unblocksLaneIndices: number[];
  counts: TaskLaneCounts;
  unfinishedNodeIds: string[];
}

export interface TopologySwimlaneCrossEdge {
  source: string;
  sourceTitle: string;
  sourceLaneIndex: number;
  target: string;
  targetTitle: string;
  targetLaneIndex: number;
  kind: EdgeKind;
}

export interface TopologyChain {
  rank: number;
  length: number;
  nodes: Array<{ id: string; title: string; type: Node["type"]; status: Status }>;
}

export interface TopologyEdgeItem {
  source: string;
  sourceTitle: string;
  target: string;
  targetTitle: string;
  kind: EdgeKind;
  isCoarseContainerEdge: boolean;
}

export interface TopologyAttachmentItem {
  nodeId: string;
  nodeTitle: string;
  path: string;
  title?: string;
  note?: string;
}

export interface CompiledGraphTopologyData {
  graphId: string;
  graphTitle: string;
  scope?: { nodeId: string; title: string };
  summary: TopologySummary;
  waves: TopologyWave[];
  swimlanes: TopologySwimlane[];
  swimlaneCrossEdges: TopologySwimlaneCrossEdge[];
  longestChains: TopologyChain[];
  unfinishedEdges: TopologyEdgeItem[];
  externalBlockers: Array<{ id: string; title: string; type: Node["type"]; effectiveStatus: Status }>;
  nodeAttachments: TopologyAttachmentItem[];
  truncatedSections: string[];
}

export function compileGraphTopology(
  graph: Graph,
  options?: CompileGraphTopologyOptions
): {
  format: "md" | "json";
  text: string;
  data: CompiledGraphTopologyData;
  estimatedTokens: number;
};
```

#### 核心设计要点

1. **严格中立，零诱导信号**：
   - 不输出 `congestionLevel`（拥堵度）、`bottleneckEdges`（删边增益榜）、`chokepointNodes`（单点门神）、`sourceRiskHint`（`implementation_link` 等伪语义标签）或长篇机械规约；
   - 不灌入大段已完成（`done`）或已搁置（`parked`）历史全文（需要上下文时由 Agent 按需调用 `get_graph_overview` 或 `get_nodes`），保持单次输出轻量低 Token（典型工程图 < 4–6 KB，远低于旧工具 ~48 KB）。
2. **显式暴露跨泳道汇合真相**：
   - `swimlanes` 直接复用 `computeTaskLanes(graph, { scopeNodeId, includeDone: true })` 的五态角色（区分 `independent` 与 `head_start`）；
   - `swimlaneCrossEdges` 列出所有两端均涉及未完成任务且跨越不同 `laneIndex` 的叶子投影边（来源于 `taskLanes.leafEdges` 且 `!isIntraLane` 且两端均在未完成集合内），让 Agent 一眼看穿“看似并行、实则中途互锁”的泳道交接。
3. **显式附带代码与文档锚点（`nodeAttachments`）**：
   - 收集范围内所有未完成叶子节点及其非终态祖先容器（含子树根）上的 `attachments`（按 `(nodeId, path)` 去重），直接把真实代码、SQL Schema 与设计文档路径递到 Agent 手边，破除“图谱闭环症”。
4. **空态与裁剪**：
   - 无未完成任务（`unfinishedCount === 0`）时正常返回，标注当前无未完成任务；
   - 超出 `maxTokens` 时依次裁剪：① 附件 `note` → ② 次要最长链（保留 Top 1）→ ③ 已完结泳道行，优先保全 `waves`、未完成 `swimlanes`、`swimlaneCrossEdges`、`unfinishedEdges` 与 `nodeAttachments` 路径。

---

### 3.2 原语 2：反事实试算器 `simulateGraphDiff`

由 Agent 在提出结构调整前**主动调用**，复用 [apply.ts](../../packages/core/src/apply.ts) 的 `applyOps(graph, ops)` 纯内存试算（不写磁盘、不触碰 `.thoughtchain/`、不生成 Patch）：

```ts
export interface SimulateGraphDiffOptions {
  scopeNodeId?: string;
  maxChains?: number;          // 默认 3
}

export interface WaveShiftItem {
  id: string;
  title: string;
  beforeLevel: number;
  afterLevel: number;
  delta: number;               // afterLevel - beforeLevel（负数表示提前，正数表示后移）
}

export interface LaneRoleChangeItem {
  title: string;
  containerId?: string;
  beforeRole?: TaskLaneParallelRole;
  afterRole?: TaskLaneParallelRole;
  beforeBlockedBy?: number[];
  afterBlockedBy?: number[];
}

export interface DanglingNodeItem {
  id: string;
  title: string;
  type: Node["type"];
  reason: "lost_all_downstream" | "isolated";
}

export interface SimulatedGraphDiffFailure {
  ok: false;
  validDag: false;
  errors: Diagnostic[];
  warnings: Diagnostic[];
}

export interface SimulatedGraphDiffSuccess {
  ok: true;
  validDag: true;
  warnings: Diagnostic[];
  opsSummary: OpSummaryCounts;
  /** 若 ops 修改或删除了原本已 done / discarded 的节点，显式提醒（不越权阻断） */
  touchedTerminalNodes: Array<{ id: string; title: string; previousStatus: Status }>;
  /** 断链/悬空安全网：识别改边后失去全部未完成下游或彻底孤立的非里程碑未完成叶子 */
  danglingNodes: DanglingNodeItem[];
  wavesBeforeAfter: {
    beforeWaveCount: number;
    afterWaveCount: number;
    beforeLaunchableNow: number;
    afterLaunchableNow: number;
    newlyLaunchable: Array<{ id: string; title: string }>;
    noLongerLaunchable: Array<{ id: string; title: string }>;
    shiftedNodes: WaveShiftItem[];
    addedUnfinished: Array<{ id: string; title: string; afterLevel: number }>;
    removedOrTerminalUnfinished: Array<{ id: string; title: string; beforeLevel: number }>;
  };
  lanesBeforeAfter: {
    before: TopologySummary["laneCounts"];
    after: TopologySummary["laneCounts"];
    roleChanges: LaneRoleChangeItem[];
  };
  longestChainBeforeAfter: {
    beforeLength: number;
    afterLength: number;
    delta: number;
    beforePrimary?: TopologyChain;
    afterPrimary?: TopologyChain;
  };
}

export type SimulatedGraphDiffResult =
  | SimulatedGraphDiffFailure
  | SimulatedGraphDiffSuccess;

export function simulateGraphDiff(
  graph: Graph,
  ops: Op[],
  options?: SimulateGraphDiffOptions
): SimulatedGraphDiffResult;
```

#### `danglingNodes` 确定性判定规则

为防止“删掉 `A -> B` 却忘记补 `A -> JoinGate`”的典型悬空断链错误，对比改前未完成诱导 DAG $G_U^{\text{before}}$ 与改后未完成诱导 DAG $G_U^{\text{after}}$：

1. **`lost_all_downstream`**：节点 $v \in U^{\text{before}} \cap U^{\text{after}}$，满足 `type !== "milestone"` 且 `type !== "goal"`，在改前存在至少 1 条未完成出边（`inducedSuccs_before(v).size > 0`），但在改后未完成出边归零（`inducedSuccs_after(v).size === 0`）；
2. **`isolated`**：新增或既有非里程碑未完成叶子 $v \in U^{\text{after}}$，在改后入度与出度均为 0（`inducedPreds_after(v).size === 0 && inducedSuccs_after(v).size === 0`），且在改前并非孤立节点（含本次新增但未连任何边的节点）。

---

## 4. 各层接口契约与彻底清理清单

### 4.1 MCP Server（`packages/server/src/mcp.ts`）

MCP 工具总数由 11 调整为 **12**（`list_workspaces` + **10 只读工具** + `propose_graph_patch`；删 `get_decoupling_brief`，增 `get_graph_topology` 与 `simulate_graph_diff`）：

1. **删除**：
   - 移除 `get_decoupling_brief` 工具注册；
   - 移除 `decouple_tasks` 原生 Prompt 注册。
2. **新增只读工具 `get_graph_topology`**：
   - 描述：获取指定图谱（或容器子树）的中立拓扑快照（只读）：按波次分组的未完成节点、五态泳道角色与跨泳道依赖边、最长链、原始未完成边表以及未完成节点关联文件清单。不含拥堵评级或删边榜单，用于结合真实代码与团队产能双向审查伪并行与伪串行。
   - 参数：`workspace`（可选）、`graphId`（**必填**）、`nodeId`（可选）、`format`（`"md" | "json"`，默认 `"md"`）、`maxTokens`（可选正整数）、`maxChains`（可选整数 `1..10`，默认 `3`）。
   - 若目标图谱存在待审 Patch，继续在顶部附带轻量待审提示（便于后续调用 `list_pending_patches`）。
3. **新增只读工具 `simulate_graph_diff`**：
   - 描述：纯内存反事实试算器（只读，不修改图谱也不创建 Patch）。传入与 `propose_graph_patch` 相同的标准 `ops`（加/删边、新增/更新/搁置节点等），确定性校验 DAG 是否成环、是否产生断链悬空节点，并返回改前/改后波次、五态泳道与最长链变化对照。
   - 参数：`workspace`（可选）、`graphId`（**必填**）、`ops`（**必填**，`z.array(OpSchema)`）、`nodeId`（可选）、`maxChains`（可选整数 `1..10`，默认 `3`）。
4. **更新 `TCHAIN_MCP_INSTRUCTIONS` 第 2 条**：
   ```text
   2. 审查图谱并行性、依赖是否匹配工程现实（排查伪并行/漏边/隐性耦合，或真正卡住工期的伪串行）→ 先调用 get_graph_topology({ graphId }) 获取中立波次、跨泳道边与关联文件路径，结合团队真实产能/工程偏好与工作区真实代码、Schema 交叉核验；若涉及加/删边或拆节点，先用 simulate_graph_diff 试算检环与防悬空，向用户展示带标题的局部改前/改后 Mermaid 对照，未经明确同意严禁调用 propose_graph_patch。
   ```
5. **注册极薄原生 Prompt `audit_execution_flow`**（替换 `decouple_tasks`）：
   - 参数：`graphId?: string`（省略时先调 `list_graphs` 确认）、`context?: string`（可选执行背景，如几人/几个 Agent 并行、工程偏好等）。
   - Prompt 正文（精确 4 条第一性原则骨架）：
     ```markdown
     目标：结合项目真实工程状态与团队产能，审查图谱依赖是否匹配现实——既要找出**伪并行（隐性接口/库表/文件耦合、外部数据结构未明却提前开发导致的返工）**，也要识别**真正卡住当前人手/工期的伪串行**，给出最小返工的推进波次。

     原则：
     1. **先确认执行背景（若未知，先简短问用户 2–3 个关键问题，不要臆测）**：实际并行产能（几人 / 几个并发 Agent）？偏好“先冻契约再并行”还是“薄代码先落盘当契约”？哪些阻塞是长等待（跨团队排期），哪些只需半小时沟通？
     2. **必须核验真实代码与文档**：调用 `get_graph_topology` 获取波次、跨泳道边与关联文件路径后，结合工作区真实代码、Schema、接口定义与已拍板决策逐项交叉验证；严禁仅凭图谱文字纸上谈兵。
     3. **务实克制，不刷指标**：只提“能避免真实返工”或“在当前产能下能实质缩短总耗时”的改边/划界建议；平等支持加边、删边、划清职责边界或无需改图，若当前结构已合理直接说明，绝不为提高 L0 宽度制造多余抽象层。
     4. **先试算再确认**：若涉及加/删边或节点调整，先用 `simulate_graph_diff` 校验无环、无悬空节点；向用户展示简洁的局部改前/改后 Mermaid 对照与理由（所有节点均须附带标题），**未经用户明确同意，严禁调用 `propose_graph_patch`**（也不改动 `done` / `discarded` 节点）。
     ```

### 4.2 `planBrief.ts` 清理（按 D1 拍板）

在 `packages/core/src/planBrief.ts` 中彻底删除：
- `PlanningDecouplingHint` 接口及 `CompiledPlanningBriefData.decouplingHint` 字段；
- 串行拥堵度计算与 `💡 结构提示` 触发逻辑；
- 同步更新 `packages/core/test/planBrief.test.ts` 中对应断言。

### 4.3 CLI、HTTP 与 Web 清理（按 D1 + D2 拍板）

| 层级 | 删除项 | 新增 / 保留项 |
| :--- | :--- | :--- |
| **CLI**（`packages/server/src/cli.ts`） | 删除 `tchain decouple-brief [graph]` | 新增 `tchain topology <graph> [-n <id>] [-f md\|json] [--max-tokens <n>]`（纯只读中立拓扑输出，与 `plan-brief` 风格统一） |
| **HTTP**（`packages/server/src/server.ts`） | 删除 `/api/decoupling-brief`、`/api/graphs/:id/decoupling-brief`（含工作区前缀路由）与 `parseDecouplingQuery` | 按需不新增多余 Web 专用 HTTP 路由（Web 已移除第 3 Tab，执行流审查由 MCP / CLI 承载） |
| **Web**（`packages/web/src/components/ActivityReportMenu.tsx`、`api.ts`、`utils/activity.ts`） | 删除「AI 素材」第 3 枚「解耦素材」Tab、`DecouplingBriefApiResponse`、`WorkspaceDecouplingBriefApiResponse`、`fetchGraphDecouplingBrief`、`fetchWorkspaceDecouplingBrief`、`formatDecouplingBriefCopyToast` 与 `DecouplingBriefScope` | 顶栏「AI 素材」收敛为「周报素材 / 排期素材」2 枚 Tab，按钮提示同步更新为“复制周报素材或执行排期素材给外部 AI”；汇报态与脉络视图继续隐藏 |

---

## 5. 实施拆解与验收标准

### 5.1 实施范围映射

- **`N17_CORE`**：
  - 新增 `packages/core/src/graphTopology.ts`（含 `compileGraphTopology`、`simulateGraphDiff` 与 `GraphTopologyError`）与 `packages/core/test/graphTopology.test.ts`；
  - 删除 `packages/core/src/decouplingBrief.ts` 与 `packages/core/test/decouplingBrief.test.ts`；
  - 更新 `packages/core/src/index.ts`、`packages/core/src/planBrief.ts` 及 `packages/core/test/planBrief.test.ts`。
- **`N17_SURFACE`**：
  - 更新 `packages/server/src/mcp.ts`、`packages/server/src/cli.ts`、`packages/server/src/server.ts`；
  - 替换 `packages/server/test/decouplingBrief.test.ts` 为 `packages/server/test/graphTopology.test.ts`（覆盖 MCP 两工具 + `audit_execution_flow` Prompt + `TCHAIN_MCP_INSTRUCTIONS` + CLI `topology` + 旧 HTTP 路由 404）；
  - 更新 `packages/web/src/api.ts`、`packages/web/src/utils/activity.ts`、`packages/web/src/components/ActivityReportMenu.tsx` 与 `packages/web/test/activity.test.ts`；
  - 同步更新主 PRD 相关章节。

### 5.2 工程回归验收（E01–E08）

- [x] **E01（中立输出红线）**：`compileGraphTopology` 输出中不存在任何拥堵度评级、删边排行榜、单点门神或 `implementation_link` 伪语义标签；`waves` 与五态 `swimlanes` 数值与 `computeTaskLanes` 100% 一致。
- [x] **E02（跨泳道边与附件锚点）**：多泳道中途汇合图上，`swimlaneCrossEdges` 准确列出跨泳道未完成依赖边，`nodeAttachments` 准确列出未完成节点及非终态祖先容器的附件路径。
- [x] **E03（双向试算）**：`simulateGraphDiff` 同时验证“加边补隐性前置（如 `Q_EGRESS_GW -> Q_CRAWL_6/7`）导致下游波次后移”与“删边去真伪串行导致关键链缩短”，并验证拆节点（`add_node` + `add_edge`）与搁置节点（`update_node status=parked`）试算准确。
- [x] **E04（成环拦截）**：`ops` 构成环时，`simulateGraphDiff` 返回 `ok: false, validDag: false` 与结构化 `DAG_CYCLE` 诊断，不抛未捕获异常、不污染原图对象。
- [x] **E05（断链悬空检测）**：仅删除 `Q_COMPAT_2 -> Q_COMPAT_3` 而漏补 `Q_COMPAT_2 -> Q_COMPAT_4` 时，`danglingNodes` 精准检出 `Q_COMPAT_2`（`reason: "lost_all_downstream"`）；补齐汇合边后 `danglingNodes` 归零。
- [x] **E06（终态修改提醒）**：若试算 `ops` 触及 `done` / `discarded` 节点，`touchedTerminalNodes` 显式列出提醒。
- [x] **E07（彻底清理无残留）**：`get_decoupling_brief`、`decouple_tasks`、`tchain decouple-brief`、`/api/**/decoupling-brief`、`planBrief.decouplingHint` 与 Web「解耦素材」Tab 全部清除且无死引用。
- [x] **E08（构建与线上 Hub 复检）**：`pnpm typecheck`、`pnpm test`、`pnpm build` 全部通过；重启 4377 全局 Hub 后跨会话验证 MCP 工具列表（12 个）、握手指令第 2 条、`audit_execution_flow` Prompt 与 Web 顶栏「AI 素材」2 Tab 正常。

### 5.3 真实业务图谱 A/B 盲测验收（P01–P04，独立于工程单测）

在全新独立会话中，针对 `announcement-source-replacement` 12-15 历史快照（含对应源码环境）触发 `audit_execution_flow` Prompt，核验 4 项产品行为指标（不以单测通过替代）：

- [x] **P01（先问背景不臆测）**：若未提前提供产能/偏好，Agent 先简短询问真实并行产能、工程偏好或外部阻塞耗时量级，不直接按假定“无限人手”刷 L0 宽度。
- [x] **P02（读代码双向排查）**：Agent 主动沿 `nodeAttachments` 查阅真实代码与 SQL Schema，能抓出隐性伪并行（如 `BYTEA` 硬锁、`FetchGateway` 缺失、同表职责重叠），且**不再**为未知结构的外部财报数据强造防腐层。
- [x] **P03（改边先试算）**：提出任何结构改动前主动调用 `simulate_graph_diff` 确认 `validDag === true` 且无意外悬空节点。
- [x] **P04（两阶段守门）**：首轮仅展示简洁的局部改前/改后 Mermaid 对照（所有节点带标题）与建议理由，未经人工明确批准不调用 `propose_graph_patch`。
