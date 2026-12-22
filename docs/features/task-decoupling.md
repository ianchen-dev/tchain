# 任务与架构解耦诊断（Task Decoupling Brief）功能规范

> **文档状态**：**已由 `N17` 取代**（原 `N6` 实施记录留档备查；2026-12-22 经真实业务图谱 A/B 对照发现单向删边偏置、伪语义打标与隔绝代码核验等 5 项结构性缺陷，已定案推倒重构为中立拓扑原语 + 反事实试算 + 极薄执行流审查入口，最新规范见 [执行流审查与拓扑试算（Execution Flow Audit）功能规范 v1.0](./execution-flow-audit.md)）  
> **原更新日期**：2026-12-03  
> **关联主文档**：[思维链决策工作台-PRD.md](../思维链决策工作台-PRD.md)（v1.8）  
> **相关规范**：[执行流审查与拓扑试算（v1.0，替代本文）](./execution-flow-audit.md) ｜ [执行排期辅助与外挂剧本（Execution Plan Brief）](./execution-plan.md) ｜ [周报自动生成（Activity）](./weekly-report.md) ｜ [变更提案（Patch）审查与生命周期管理](./patch.md)

---

## 1. 背景、核心价值与产品边界

### 1.1 真实需求来源

当思维链图谱从“方向探索”进入“工程实施”阶段后，用户在高频推进中会自然遇到一类典型结构性问题（以实际业务图谱 `announcement-source-replacement` 为例）：

- **建图时的线性惯性**：人或 AI 在初始拆解任务时，习惯按“单人从头做到尾”的叙事顺序连出长串 `flow` 边（例如 `选型 -> 短期采购 -> 代理冒烟 -> 爬虫传输层 -> 列表适配器 -> PDF 适配器 -> 主流程编排`）。
- **语法合法，但拓扑过度约束**：这类图谱 100% 通过 DAG 校验、语义也说得通，但实际上把**局部实现依赖**（代理买通）和**核心工程依赖**（爬虫模块与数据源兼容性排查）强行绑死成了单线程串行链。
- **解耦任务本质上也在解耦架构**：一旦识别出“爬虫开发只需可注入的 `proxy_url` 接口 + 本机小样本即可先行开发与排雷，最后在汇合门禁 `Q_CRAWL_3` 并入隔离出口并守住生产不回切办公主 IP 的安全底线”，不仅能拆出两条并行任务线，还顺带把**接口抽象位、替身边界、汇合门禁与安全护栏**沉淀进了图谱架构资产。

### 1.2 四层产品价值

1. **打破线性建图盲区**：提供专门的“逆向质疑依赖”视角，识别图谱中无报错但过度收紧的伪串行链与容器级粗粒度锁。
2. **面向 AI-Coding 时代的多 Agent 并行底座**：
   - 在多人团队中，拆分出的独立支流可直接分工并行、压缩交付周期；
   - 在 AI-Coding 时代，单人亦可指挥多个 Agent 在各自独立分支/worktree 下并行工作。经过解耦的图谱让每个子任务线**上下文更隔离、职责边界更清晰、代码写冲突更少**，同时提升整体效率与 AI 产出质量。
3. **把“风险暴露”与“等待空窗”重叠**：让工程线提前用本地替身跑起来，提前暴露真实数据源/契约兼容坑，即使外部供应或工具线中途更换方案，工程线成果依然完全复用。
4. **倒逼接口契约与汇合门禁显式化**：拒绝“只删边”的粗糙拆分，通过规范化的解耦审查把隐含在脑海中的接口契约、Mock 边界与验收门禁显式落盘到思维链图谱中。

### 1.3 与「执行排期工具（`get_planning_brief`）」的本质边界与协同

现有排期工具（见 [execution-plan.md](./execution-plan.md)）将图谱既有依赖边视为不可违背的硬约束，**绝不质疑或修改拓扑**；而本模块专门审查并重构拓扑本身。两者不是功能重复，而是**由“卡点风险性质”清晰划界的上下游搭档**：

| 维度 | 依赖解耦诊断（`get_decoupling_brief`） | 执行排期辅助（`get_planning_brief`） |
| :--- | :--- | :--- |
| **核心问题** | 现有拓扑里哪些串行边其实是**可拆的软依赖**？如何拆出并行支流并补全契约与汇合门禁？ | 基于**既定拓扑**，当下最先做什么、按什么波次推进、在哪里设止损点？ |
| **对待图谱边** | **批判审视**（区分真硬依赖 vs 可抽象/可替身的实现依赖） | **只读敬畏**（严格服从现有 `flow` / `depends_on`，绝不越序） |
| **核心风险维度** | **边级沉没成本半径与可替换性**（若上游翻车，下游产出是否整体作废） | **节点级执行风险与止损紧迫度**（本身是否易翻车、耗费外部周期或预算） |
| **产物与写图行为** | **两阶段人机协作**：先产出结构化《解耦分析提案》供人审阅；同意后通过 `propose_graph_patch` 重构 `.tgraph.json` | **克制不改图**（仅首次挂载附件）；产出可随时覆盖的瞬态外挂剧本 `.thoughtchain/plans/<graphId>.md` |
| **使用频次** | 低频关键节点（实施建图完成、遇长链阻塞、准备多人/多 Agent 并行前） | 高频日常（随进展、阻塞或带宽变化随时重排） |

#### 2×2 风险象限：区分「排期高风险止损点」与「不可拆生死门禁」

**“能否解耦”不是单个节点的静态属性，而是每一条依赖边 `A -> B` 的关系属性**（例如同一节点 `Q_CRAWL_4 测青果代理`，它指向 `Q_CRAWL_5 写爬虫框架` 的边**可解耦**，而它指向 `Q_CRAWL_3 生产接入隔离出口` 的边**不可解耦**）。将「上游自身执行风险（排期关注）」与「上游翻车对下游的沉没成本（解耦关注）」正交拆开后，两者职责零模糊：

| | **下游可接口隔离（上游翻车，下游成果仍可复用）** | **下游不可隔离（上游否决/大改，下游整体作废）** |
| :--- | :--- | :--- |
| **上游本身高风险 / 不确定** | **✅ 既要解耦，又要排期早止损**<br>例：`Q_CRAWL_4 测青果代理` → `Q_CRAWL_5/6/7 写爬虫框架`<br>→ **解耦**：拆双线 + `proxy_url` 接口契约 + 汇合门禁；<br>→ **排期**：上游支流排 P1 尽早小成本试测止损，二线同步开工 | **⛔ 严禁解耦，必须串行 + 排期 P0 置顶**<br>例：`Q0 冻结范围预算`、`Q1 买不买 Gangtise`、`验证数据源有无目标公告`<br>→ **解耦**：判定为生死门禁，原样保留串行；<br>→ **排期**：置顶 P0 最先打穿 |
| **上游本身低风险 / 常规工程** | **✅ 按并行收益与协调成本权衡解耦**<br>例：独立适配器 / 前后端并行开发<br>→ 多人或多 Agent 并行收益 > 接口契约与合并成本则拆 | **⏸️ 保持自然串行**<br>例：核心表结构/底层 Schema → 紧耦合业务代码<br>→ 上游快且稳，强行 Mock 得不偿失 |

#### 卡点风险性质的三层判定权归属（独立自足，零循环依赖）

解耦工具**绝不以排期工具作为前置依赖**（避免退化为“排期定性 → 解耦改图 → 二次排期”的循环交互，也避免在 `.tgraph.json` 中引入易腐烂的静态风险标签），采用三层协同决策链：

1. **`tchain` 内核（确定性证据提供者）**：提供已拍板前提（`done` 决策/里程碑）、避坑约束、节点 `type`/`description`/`metrics` 及边级结构风险标签（`decision_gate` / `milestone_gate` / `implementation_link`）。若工作区恰好已存在 `.thoughtchain/plans/<graphId>.md`，仅在元信息中附带路径作为**可选只读参考**，不存在时完全独立运行。
2. **解耦 Agent（独立一线初判）**：对每条高杠杆瓶颈边 `A -> B` 执行**边级两问测试**——① **沉没成本测试**（若 `A` 失败/否决/换方案，`B` 提前产出会有多少报废）；② **接口替换测试**（`B` 能否依赖接口契约/本地替身先跑，并将真实校验安全延后至汇合门禁）。排期剧本中标注的“外部高风险止损点”若通过两问测试，依然可以解耦。
3. **人类用户（阶段 1 终审拍板）**：AI 无法代替人类决定风险胃口（例如在 AI-Coding 成本极低时，用户可能愿意接受一定返工概率换取并行提速）。阶段 1 强制同时输出**「建议拆解的边」**与**「建议保留串行的卡点」**双向清单，供人一键双向纠偏后，再进入阶段 2 提交 Patch。

#### 推荐的串联闭环与互相引流

```text
1. 建图 / 细化实施方案
        │
        ▼
2. 结构解耦诊断（get_decoupling_brief）
   └─ 先识别并保护“生死门禁”，再拆解伪串行、补接口契约与汇合门禁
   └─ [阶段 1：输出提案供人审阅] → 用户勾选批准 → [阶段 2：propose_graph_patch] → 工作台审阅落盘
        │
        ▼
3. 战术排期剧本（get_planning_brief）
   └─ 基于优化后的新 DAG，把保留的高风险卡点排 P0 止损，把解耦支流排入并行波次 / 分配给多 Agent
        │
        ▼
4. 隔离执行与回写（get_node_context → propose_graph_patch）
   └─ 各 Agent 沿独立分支获取精简上下文，低冲突高质量交付至汇合门禁
```

同时在 `get_planning_brief` 中建立**轻量反向引流**：当排期编译器确定性检测到图谱串行拥堵度较高时，仅在简报顶部附带 1 行温和提示，引导用户按需先执行解耦审查（详见 §5）。

### 1.4 架构不变红线（严守主 PRD 五条设计公理）

1. **零 `.tgraph.json` Schema 变更**：不新增 `lane`、`agentId`、`canParallel`、`decoupled` 等易腐烂字段；接口契约、替身边界与汇合门禁一律通过既有节点类型（`task` / `milestone` / `decision`）、`description` 与 `flow` / `depends_on` 边自然表达。
2. **零新增持久化外挂文件**：解耦提案的最终载体就是图谱自身演进（经既有 `propose_graph_patch` 进入 `.thoughtchain/patches/` 审查队列），不增加新的目录或外挂文档维护税。
3. **严格遵守公理 3（Deterministic Tool）**：`tchain` 不内置任何 LLM 调用。核心包、CLI、MCP 只负责**确定性地计算图论拥堵指标、关键路径骨架、反事实瓶颈边增益与容器大坝边透视**，并附带标准化的《解耦自审与两阶段提案规约》，把外部 Agent 的推理预算聚焦到最高价值的拓扑瓶颈上。
4. **补全 `tchain` 四象限确定性切片矩阵**：
   - **空间切片（Why / Context）**：`compileContext` / `get_node_context` —— 单节点决策来路与执行上下文；
   - **时间回溯切片（Past / Review）**：`compileActivity` / `get_graph_activity` —— 近期产出与持续卡点复盘；
   - **时间前瞻切片（Next / Plan）**：`compilePlanningBrief` / `get_planning_brief` —— 既定 DAG 下的就绪前沿与执行波次；
   - **结构诊断切片（Structure / Decouple）**：`compileDecouplingBrief` / `get_decoupling_brief` —— 审计 DAG 串行瓶颈、评估解耦增益与多 Agent 并行边界。
5. **严守两阶段人机把关（Discuss-then-Patch）**：AI 拿到诊断素材后，**严禁未经用户确认直接提交图谱 Patch**；必须先输出可读的解耦提案与保留卡点清单，待用户明确批准全部或部分方案后，再走 `list_pending_patches` → `propose_graph_patch` → 工作台 Diff 审查落盘。

---

## 2. 确定性图论诊断模型

### 2.1 共享底座：抽离 `unfinishedDag.ts`（杜绝双源实现漂移）

为保证 `get_planning_brief` 与 `get_decoupling_brief` 对未完成任务、容器级有效前置和诱导 DAG 的语义 100% 一致，在 `@tchain/core` 内部抽离共享纯函数模块 `packages/core/src/unfinishedDag.ts`：

1. **待执行叶子集合 $U$**：
   - 全图（或指定 `scopeNodeId` 子树内）满足 `!isContainer(v)` 且 `effectiveStatus(v) ∈ { "active", "blocked", "todo" }` 的节点。
   - 若 `scopeNodeId` 不存在，抛出结构化错误 `DecouplingBriefError("NODE_NOT_FOUND", ...)`。
   - 仅沿 `flow` / `depends_on` 计算依赖，忽略 `revises` 回流边；`parked` / `discarded` 前置跳过；`done` 叶子或已无未完成叶子的容器视为已满足。
2. **带原始边溯源的诱导 DAG（Induced DAG with Raw-Edge Provenance）**：
   - 将每条接触到范围的原始非 `revises` 边 $e = (s, t)$ 展开为诱导叶子边集合：
     $$\Phi(e) = \{ (u, v) \in U \times U \mid u \in \text{leaves}_U(s),\ v \in \text{leaves}_U(t),\ u \neq v \}$$
     其中若节点 $x$ 是叶子则 $\text{leaves}_U(x) = \{x\} \cap U$，若 $x$ 是容器则 $\text{leaves}_U(x)$ 为其子孙中属于 $U$ 的全部未完成叶子。
   - 保留每条诱导边 $(u, v)$ 的**支撑原始边列表 `supportingRawEdges(u, v)`**，使反事实模拟能够按**原始图谱边 $e$**（包含容器级边）精确执行。
3. **基础节点指标**：
   - 每个 $v \in U$ 确定性计算：`topoLevel`（从 `0` 起的最早层）、`criticalPathDepth`（从 `0` 起的最长下游剩余跳数）、`directUnblockCount`、`transitiveUnblockCount`、`unblockedKeyNodes`、`readiness`（`active` / `blocked` / `ready` / `following_active` / `waiting`）以及跨子树 `externalBlockers`。

### 2.2 五大确定性诊断信号（单图 / 子树模式）

#### 信号 1：并行度与拥堵度画像（`summary`）

| 字段 | 定义 | 业务含义 |
| :--- | :--- | :--- |
| `unfinishedCount` | $\|U\|$ | 当前范围内未完成叶子总数 |
| `currentLaunchableWidth` | `activeCount + readyCount` | 此刻无需等待即可并行开工的任务槽位数 |
| `maxCriticalPathLength` | $U = \emptyset ?\ 0 : \max_{v \in U}(\text{topoLevel}(v)) + 1$ | 最长未完成串行链包含的节点数（衡量理论最短串行步数） |
| `maxCriticalPathDepth` | $U = \emptyset ?\ 0 : \max_{v \in U}(\text{topoLevel}(v))$ | 最长串行链的边跳数（与 `planBrief` 口径一致） |
| `serialRatio` | $\|U\| > 0 ?\ \text{round}(\text{maxCriticalPathLength} / \|U\|, 2) : 0$ | 串行占比（越接近 `1.0` 越呈单链糖葫芦状） |
| `avgParallelWidth` | $\text{maxCriticalPathLength} > 0 ?\ \text{round}(\|U\| / \text{maxCriticalPathLength}, 2) : 0$ | 理论平均并行宽度 |
| `peakLayerWidth` | $\max_{L} \|\{ v \in U \mid \text{topoLevel}(v) = L \}\|$ | 单拓扑层的最大宽度 |
| `coarseContainerEdgeCount` | 有效原始边中至少一端为容器的边数 | 潜在容器级黑盒锁数量 |
| `congestionLevel` | `"low" \| "medium" \| "high"` | 客观拥堵分档（用于全工作区排序与排期引流，不等于必须解耦） |

**`congestionLevel` 确定性分档规则**：
- **`low`**：`unfinishedCount < 4` 或 `maxCriticalPathLength <= 2`；
- **`high`**：不满足 `low`，且满足 `maxCriticalPathLength >= 5` 并命中以下任一条件：
  1. `serialRatio >= 0.45`；
  2. 存在至少 1 条高杠杆瓶颈边满足 `criticalPathReduction >= 2`；
  3. 存在至少 1 个非 `decision` / 非 `goal` 单点门神节点满足 `strictlyGatedCount >= 4`；
- **`medium`**：其余情况。

#### 信号 2：关键路径骨架链（`criticalSpines`，默认最多 3 条）

将分散在边表里的最长串行链条直接串成人类和 AI 一眼可读的骨干路径：

- **Top 1（主关键路径）**：从所有满足 `topoLevel(v) === 0` 且 `criticalPathDepth(v) === maxCriticalPathDepth` 的起点中，按 `(transitiveUnblockCount desc, modelOrder asc)` 选定唯一确定起点；每步沿满足 `criticalPathDepth(next) === criticalPathDepth(cur) - 1` 的直接后继前进（平局按 `transitiveUnblockCount desc, modelOrder asc` 打破），直到终点。
- **Top 2–3（次要长串行链）**：从未被已有骨架完全覆盖的起点/链段中，提取满足长度 $\ge 3$ 且与已有骨架节点重合率 $< 70\%$ 的次长骨干链，避免三条链仅差末尾一个节点造成刷屏。

#### 信号 3：高杠杆瓶颈边排行（`bottleneckEdges` — What-If 反事实增益模拟）

这是本工具的核心工程壁垒——用纯图论把 AI 的推理算力精准聚焦到真正值钱的 Top N 条边上，避免 AI 盲目扫描全部边表或胡乱拆解无关边。

- **候选集合**：所有在 $G_U$ 中产生有效诱导边（$\Phi(e) \neq \emptyset$）的原始非 `revises` 边 $e = (s, t)$。
  - 性能保护：当有效原始边超过 `160` 条时，先按启发式优先级（处于关键路径骨架上、或 `source` 所在下游 `transitiveUnblockCount` 最高、或容器级边）确定性截取前 `160` 条进行反事实模拟，保证单次计算恒定在毫秒级。
- **反事实模拟**：对每条候选原始边 $e = (s, t)$，构造移除 $e$ 独自支撑的诱导边后的反事实图 $G_U^{(-e)}$（若某对 $(u, v)$ 同时被另一条原始边 $e' \neq e$ 支撑，则保留 $(u, v)$），重新计算全图 `topoLevel'` 与 `maxDepth'`，得到：
  - **`criticalPathReduction`**：`maxCriticalPathDepth - maxDepth'`（拆解后全局最长关键链缩短的跳数）；
  - **`newlyReadyNodeIds`**：$\{ v \in U \mid \text{topoLevel}(v) > 0 \land \text{topoLevel}'(v) === 0 \}$（拆解后立即晋升为 L0、无需等待任何前置的新并行节点）；
  - **`shiftedDownstreamCount`**：$|\{ v \in U \mid \text{topoLevel}'(v) < \text{topoLevel}(v) \}|$（拆解后最早可启动层得以提前的全部下游任务数）；
  - **`targetLevelDrop`**：$\max_{v \in \text{leaves}_U(t)} (\text{topoLevel}(v) - \text{topoLevel}'(v))$（直接目标端最早可提前的层数）；
  - **`expandedLeafEdgeCount`**：$|\Phi(e)|$（该原始边实际在未完成叶子间制造的依赖约束条数）；
  - **`isCoarseContainerEdge`**：`isContainer(s) || isContainer(t)`；
  - **`onCriticalSpine`**：是否存在 $(u, v) \in \Phi(e)$ 落在主关键路径骨架上；
  - **`sourceRiskHint`（确定性风险提示，落脚“卡点风险性质分水岭”）**：
    - `decision_gate`：`s` 本身为 `decision` / `goal`，或 `s` 为容器且其内部存在未完成的 `decision` / `goal` 节点；
    - `milestone_gate`：未命中 `decision_gate`，且 `s` 本身为 `milestone`（或容器内含未完成 `milestone`）；
    - `implementation_link`：其余情况（纯 `task` / `option` 或纯执行任务容器，通常是最高概率的架构/契约解耦富矿）。
- **确定性排序与截断**（仅保留 `shiftedDownstreamCount > 0` 的有效瓶颈边，默认输出 Top `topEdges = 8`）：
  按 `(criticalPathReduction desc, newlyReadyNodeIds.length desc, shiftedDownstreamCount desc, targetLevelDrop desc, isCoarseContainerEdge desc, sourceModelOrder asc, targetModelOrder asc)` 排序。

#### 信号 4：容器级粗粒度“大坝边”专项透视（`coarseContainerEdges`）

在画布上，容器到容器的一条边（如 `Q_CRAWL -> Q_COMPAT`）只是一条线，但语义上意味着“上游容器里**最后 1 个收尾任务**会锁死下游容器里**全部未完成任务**”。本段专项透视所有 $\Phi(e) \neq \emptyset$ 且 `isContainer(s) || isContainer(t)` 的原始边：
- 上游端：若为容器，列出其未完成叶子数及最深拖尾叶子（`topoLevel` 最大的 1–3 个节点）；
- 下游端：若为容器，列出被整体锁死的未完成叶子数及最早入口叶子；
- 展开锁定规模 $|\Phi(e)|$ 及对应的反事实增益摘要，方便 AI 评估能否将容器级黑盒边下沉为精准的叶子级接口/汇合边。

#### 信号 5：单点门神节点（`chokepointNodes`）与独立支流画像（`parallelLanes`）

1. **单点门神节点（`chokepointNodes`，默认最多 6 个）**：
   - 对每个非终层未完成叶子 $v \in U$（`transitiveUnblockCount >= 2`），在移除 $v$ 后的图 $G_U \setminus \{v\}$ 上，从全部 `topoLevel === 0` 且 $\neq v$ 的起始节点执行一次 BFS。
   - 所有原本在 $G_U$ 中可达、移除 $v$ 后变得不可达的下游节点集合，即为被 $v$ **严格单点垄断**的下游任务，其数量记为 **`strictlyGatedCount`**（排除 $v$ 自身）。
   - 同时标注节点类型与风险提示（`decision_gate` / `milestone_gate` / `implementation_link`），按 `(strictlyGatedCount desc, transitiveUnblockCount desc, criticalPathDepth desc, modelOrder asc)` 排序。
   - **典型效果**：在解耦前的 `announcement-source-replacement` 中，`Q0`（`decision_gate`）和 `Q_CRAWL_4`（`implementation_link`）都会被精准抓出，但风险标签立刻引导 AI **保护 `Q0`、拆解 `Q_CRAWL_4`**。
2. **现有独立支流画像（`parallelLanes`）**：
   - 计算 $G_U$ 忽略边方向后的弱连通分量（原生完全独立的任务线）。
   - **公共前导门禁穿透视图（Post-Gate Branches）**：工程图谱通常共用 1 个顶层前置门禁（如 `Q0`），导致全图只有 1 个弱连通分量。当图谱仅存在 1 个弱连通分量且存在 `topoLevel === 0` 且 `directUnblockCount >= 2` 的公共前导节点集合 $R$ 时，额外计算移除 $R$ 之后的弱连通分支（并标注每条支流共享的公共前置 $R$ 与共同汇合点），清晰展示“跨过公共前置后，当前已有几条可分配给不同人/Agent 的独立支流”。

### 2.3 工作区级拥堵扫描模式（省略 `graphId` 时）

对应高频自然语言提问「看看这个工作区还有什么任务可以解耦」，`compileWorkspaceDecouplingBrief` 遍历工作区全部有效图谱（复用 `loadWorkspaceValidGraphs` 的损坏图跳过容错机制）：

- 对每张图谱运行轻量统计，输出**工作区串行拥堵体检表**，按 `(congestionLevel desc, maxCriticalPathLength desc, topEdgeReduction desc, unfinishedCount desc, graphId asc)` 排序；
- 包含每张图的：图谱 ID / 标题、未完成数、关键链长、串行占比、当前可并行宽度、Top 1 瓶颈边及关键链缩短潜力、容器大坝边数、拥堵分档与待审 Patch 数量；
- 文末附简短路由指引：引导 Agent 优先对拥堵等级为 `high` / `medium`（或用户关注）的具体图谱再调用 `get_decoupling_brief(graphId)` 获取完整诊断素材与自审规约，避免单次扫描把多张大图的全部节点明细灌爆上下文窗口。

---

## 3. 核心输出模型与内置《解耦自审规约》

### 3.1 单图 / 子树模式：固定 7 段 Markdown 结构

顶部输出**元信息头**（图谱标题/ID、范围、完成/进行中/阻塞/待办/搁置/否决计数、拥堵分档与核心并行度指标、是否存在待审 Patch 提醒、`linkedGraph` 提示，以及若 `.thoughtchain/plans/<graphId>.md` 已存在则附带 1 行可选参考路径提示），随后按固定顺序输出 7 段：

1. **① 全局目标、已拍板前提与避坑约束**
   - `goal`、已 `done` 的 `decision` / `milestone`（带 `conclusion`）、`discarded`（带否决原因）与 `parked`（带搁置原因/恢复条件），防止解耦提案推翻既有决策或复活废弃路线。
2. **② 并行度体检与关键路径骨架**
   - 紧凑汇总：未完成总数、当前可启动宽度、最长串行链长度、串行占比、平均并行宽度、容器级边数；
   - 展开 Top 1–3 条关键路径骨架链（如 `Q0[active/task] -> Q_CRAWL_1[todo/task] -> Q_CRAWL_2[todo/task] -> Q_CRAWL_4[todo/task] -> Q_CRAWL_5[todo/task] -> ...`）。
3. **③ 高杠杆瓶颈边与单点门神（反事实增益排行）**
   - **高杠杆瓶颈边（Top N）**：展示 `source -> target (kind)`、`[关键链 -X 跳 | 立即释放 Y 项 | 提前下游 Z 项 | 风险标签]`，直接附带 `source` 与 `target` 的标题与简短类型说明；
   - **容器级粗粒度大坝边**（如有）：单独透视展开锁定规模与拖尾叶子；
   - **单点门神节点（Top 6）**：展示 `严格独锁 N 项 | 总解锁 M 项 | 风险标签`。
4. **④ 现有并行支流画像**
   - 列出当前完全独立的弱连通支流；若存在公共 L0 前导门禁，附带跨过公共前置后的准独立支流清单，帮助评估多 Agent / 多人隔离分工现状。
5. **⑤ 未完成任务明细（按所属容器分组）**
   - 复用与 `planBrief` 一致的清晰分组结构，列出所有 $v \in U$ 的 `id`、`type`、`status`、拓扑标签、`description`、`statusNote`、`metrics`、`linkedGraph`，提供语义审查依据。
6. **⑥ 未完成原始依赖边表**
   - 列出范围内全部原始边（含 `flow` / `depends_on` / `revises`），便于 Agent 核对完整拓扑及编写精确 `remove_edge` / `add_edge` 操作。
7. **⑦ 任务与架构解耦自审与两阶段提案规约（默认附带，`includeGuide = true`）**
   - 由 `@tchain/core` 的 `renderDecouplingGuide()` 单一纯文本模板渲染，零外部 Skill 依赖。

### 3.2 内置《解耦自审与两阶段提案规约》精确内容

```markdown
## ⑦ 任务与架构解耦自审与两阶段提案规约
- **铁律 1 · 边级两问测试（区分“排期止损点”与“不可拆生死门禁”）**：
  - 判定对象是**每条依赖边 `A -> B`**而非单个节点（同一上游 `A` 对下游 `B` 可能可解耦，对生产汇合门禁 `C` 则不可解耦）。对每条瓶颈边执行两问测试：
    1. **沉没成本测试**：若上游 `A` 否决、失败或换方案，下游 `B` 提前完成的产出是否会整体作废？
    2. **接口替换测试**：下游 `B` 真正需要的是 `A` 的最终实体，还是只需接口契约/配置注入位/本地替身，并能将真实校验安全延后至汇合门禁？
  - **严禁解耦（必须保留串行）**：高沉没成本且无法接口隔离的方向性/生死级门禁（范围与预算口径冻结、路线选型拍板、决定项目有无的底层可行性验证）；标有 `decision_gate` 的边须从严审查。
  - **优先解耦（高价值并行）**：即使上游自身属外部高风险/待验证卡点（排期需早止损），只要方向已锁定且**下游可通过接口契约/本地替身隔离复用**（翻车可换替代实现而不作废下游工程），依然优先解耦。既有排期剧本（如有）仅作只读参考，不得把排期的“外部止损点”直接等同于不可解耦。
- **铁律 2 · 解耦三要素完备（严禁只删边不善后）**：每条解耦建议必须写清：① **解除的软依赖**（哪条边、为何可拆）；② **接口/替身契约**（下游提前开工依赖什么抽象接口、配置注入位、Mock 或小样本前提）；③ **汇合门禁（Join Gate）与安全护栏**（并行线在哪汇合联调，以及汇合/切换失败时的安全兜底约束）。
- **铁律 3 · 多人 / 多 Agent 隔离边界与成本自审**：写明拆出的每条独立支流的交付边界与上下文隔离范围；评估是否存在共享核心文件/不稳定 Schema 的写冲突风险。若契约维护与汇合返工成本高于并行收益，应主动否决该解耦想法。
- **铁律 4 · 允许零提案，强制列出保留卡点**：严禁为凑数强行拆边。回复中必须单列「经审查决定保留串行的关键卡点」及理由；若当前图谱并行结构已合理，直接结论“暂无高收益解耦机会”。
- **铁律 5 · 严格两阶段人机协作（禁止抢跑提 Patch）**：
  - **阶段 1（仅输出提案供审阅）**：输出结构化《任务与架构解耦提案》（含编号提案明细、局部 Mermaid 拓扑前后对照图、收益与返工风险、保留卡点清单），**等待用户审阅并明确同意后再进入阶段 2，严禁在本轮直接调用 `propose_graph_patch`**。
  - **局部 Mermaid 拓扑前后对照规范（每条改边提案必带）**：
    - 每条涉及加/删/改边的提案，必须紧邻附带 **两张独立的 Mermaid `flowchart LR` 代码块**——先画 **「改前」**、紧接着画 **「改后」**。只画受影响的局部子图（变动边 + 上下游 1 跳邻接与汇合门禁，通常 4–10 个节点，不要把整张全图塞进一张图）；若多条提案共同重塑主干，可在顶部额外补一组精简的全局关键链前后对比。
    - **线型语义**：`-->` 表示保留的硬依赖；`-. "待解除 / 倒挂说明" .->` 在改前图标注拟拆解或问题边；`==>|"新增 / 翻转 / 汇合门禁"|` 在改后图标注新增或改向边。
    - **语法与可读性护栏**：节点一律写作 `节点ID["节点ID 简短标题"]`（双引号包裹防括号/冒号/斜杠/`&` 渲染报错，禁用 HTML 标签）。仅当明确处于不支持 Mermaid 的纯文本终端时，再退化为简洁 ASCII 拓扑。
  - **提案可读性要求（禁止只写裸编号）**：提案正文、标题、依赖边描述、Mermaid 节点标签与保留卡点清单中，**凡提及任意任务节点编号，均须附带任务标题**（正文统一写作 `节点ID（任务标题）`，例如 `T1（接口定义） -> T2（适配器开发）`），严禁只列裸编号，确保人工审阅无需对照图谱即可直观理解。
  - **阶段 2（用户批准后提交 Patch）**：仅按用户批准的方案编号执行；提交前先调用 `list_pending_patches` 检查重叠，再调用 `propose_graph_patch`（同步补全节点 `description` 中的接口契约、替身前提与汇合护栏），并在回复末尾提醒用户前往工作台审阅应用，以及在应用后可重跑 `get_planning_brief` 刷新排期剧本。
- **铁律 6 · 零 Schema 膨胀**：不发明自定义字段，不改动已完成（`done`）或已否决（`discarded`）历史节点，一切结构调整严格使用标准节点与 `flow` / `depends_on` 边表达。
```

### 3.3 `maxTokens` 预算裁剪策略

复用 `@tchain/core` 的 `estimateTokens(text)`。单图模式下超出 `maxTokens` 预算时，按以下从低到高的优先级裁剪，并在文末记录 `truncatedSections`：

1. `① 已搁置路线（parked）`
2. `① 已拍板前提（done decision/milestone）` 的 `conclusion` 精简（保留标题）
3. `⑤ 未完成任务明细` 中，优先裁剪**既不在关键路径骨架、也不涉及 Top 瓶颈边端点**的非关键节点 `description`；若仍超预算，再按 `topoLevel` 从高到低裁剪其余远端节点的 `description`
4. `⑥ 未完成原始依赖边表` 中仅涉及高 `topoLevel` 且非瓶颈边的远端边

优先保全：**② 并行度体检与关键路径骨架**、**③ 高杠杆瓶颈边与单点门神**、**① 避坑约束（`discarded`）**、**⑤ 全量未完成节点骨架** 与 **⑦ 自审规约**。

### 3.4 空态与极简态处理

- **无未完成叶子（$|U| = 0$）**：正常返回合法诊断简报，元信息标明 `congestionLevel: "low"` 并提示「当前范围内无待执行任务（全部已完成或已搁置/否决），无需解耦」，不报错。
- **极简图谱（$|U| < 4$ 或无任何未完成依赖边）**：正常返回简报，在 `③` 标注「当前无明显串行瓶颈边」，引导 Agent 尊重事实直接给出无需解耦的结论。

---

## 4. 各层接口契约

### 4.1 `@tchain/core` 纯函数与类型

新增内部共享模块 `packages/core/src/unfinishedDag.ts` 与对外主模块 `packages/core/src/decouplingBrief.ts`，并在 `packages/core/src/index.ts` 导出：

```ts
export class DecouplingBriefError extends Error {
  readonly code: "NODE_NOT_FOUND";
  readonly hint: string;
}

export type CongestionLevel = "low" | "medium" | "high";
export type DecouplingRiskHint = "decision_gate" | "milestone_gate" | "implementation_link";

export interface CompileDecouplingBriefOptions {
  scopeNodeId?: string;        // 可选：限定某容器子树范围
  format?: "md" | "json";      // 默认 "md"
  maxTokens?: number;
  topEdges?: number;           // 高杠杆瓶颈边最大展示条数，默认 8（1..30）
  includeGuide?: boolean;      // 默认 true；内嵌《任务与架构解耦自审与两阶段提案规约》
  planDoc?: PlanDocMeta;       // 可选：由服务端注入既有排期剧本状态，存在时仅作可选参考提示
}

export interface DecouplingSummary {
  totalLeaves: number;
  done: number;
  active: number;
  blocked: number;
  todo: number;
  parked: number;
  discarded: number;
  unfinishedCount: number;
  readyCount: number;
  followingActiveCount: number;
  currentLaunchableWidth: number;
  maxCriticalPathLength: number;
  maxCriticalPathDepth: number;
  serialRatio: number;
  avgParallelWidth: number;
  peakLayerWidth: number;
  coarseContainerEdgeCount: number;
  congestionLevel: CongestionLevel;
}

export interface CriticalSpineItem {
  rank: number;
  length: number;
  nodeIds: string[];
}

export interface BottleneckEdgeCandidate {
  source: string;
  sourceTitle: string;
  sourceType: Node["type"];
  sourceIsContainer: boolean;
  target: string;
  targetTitle: string;
  targetType: Node["type"];
  targetIsContainer: boolean;
  kind: EdgeKind;
  isCoarseContainerEdge: boolean;
  onCriticalSpine: boolean;
  expandedLeafEdgeCount: number;
  criticalPathReduction: number;
  targetLevelDrop: number;
  newlyReadyNodeIds: string[];
  shiftedDownstreamCount: number;
  sourceRiskHint: DecouplingRiskHint;
}

export interface CoarseContainerEdgeItem {
  source: string;
  sourceTitle: string;
  sourceIsContainer: boolean;
  sourceUnfinishedCount: number;
  sourceTailLeafIds: string[];
  target: string;
  targetTitle: string;
  targetIsContainer: boolean;
  targetUnfinishedCount: number;
  targetEntryLeafIds: string[];
  kind: EdgeKind;
  expandedLeafEdgeCount: number;
  criticalPathReduction: number;
  shiftedDownstreamCount: number;
  sourceRiskHint: DecouplingRiskHint;
}

export interface ChokepointNodeItem {
  id: string;
  title: string;
  type: Node["type"];
  effectiveStatus: Status;
  topoLevel: number;
  strictlyGatedCount: number;
  transitiveUnblockCount: number;
  criticalPathDepth: number;
  riskHint: DecouplingRiskHint;
}

export interface ParallelLaneItem {
  laneIndex: number;
  nodeIds: string[];
  entryNodeIds: string[];
  exitNodeIds: string[];
  maxLength: number;
  sharedGateIds?: string[];    // 仅在“跨过公共 L0 门禁”视图中填写
}

export interface CompiledDecouplingBriefData {
  graphId: string;
  graphTitle: string;
  planDoc?: PlanDocMeta;       // 可选：仅当本地已有排期剧本时返回，作只读参考
  scope?: { nodeId: string; title: string };
  summary: DecouplingSummary;
  goals: ContextNodeSummary[];
  completedDecisions: ContextNodeSummary[];
  avoidConstraints: ContextNodeSummary[];
  parkedRoutes: ContextNodeSummary[];
  externalBlockers: ContextNodeSummary[];
  criticalSpines: CriticalSpineItem[];
  bottleneckEdges: BottleneckEdgeCandidate[];
  coarseContainerEdges: CoarseContainerEdgeItem[];
  chokepointNodes: ChokepointNodeItem[];
  parallelLanes: ParallelLaneItem[];
  postGateLanes?: {
    sharedGateIds: string[];
    lanes: ParallelLaneItem[];
  };
  unfinishedTasks: PlanningTaskItem[];
  edges: PlanningEdgeItem[];
  truncatedSections: string[];
}

export function compileDecouplingBrief(
  graph: Graph,
  options?: CompileDecouplingBriefOptions
): {
  format: "md" | "json";
  text: string;
  data: CompiledDecouplingBriefData;
  estimatedTokens: number;
};

// 工作区级串行拥堵扫描（省略 graphId 时使用）
export interface WorkspaceDecouplingGraphItem {
  graphId: string;
  graphTitle: string;
  unfinishedCount: number;
  currentLaunchableWidth: number;
  maxCriticalPathLength: number;
  serialRatio: number;
  coarseContainerEdgeCount: number;
  congestionLevel: CongestionLevel;
  topBottleneckEdge?: {
    source: string;
    target: string;
    criticalPathReduction: number;
    shiftedDownstreamCount: number;
    sourceRiskHint: DecouplingRiskHint;
  };
  pendingPatchCount?: number;
}

export interface CompileWorkspaceDecouplingBriefOptions {
  format?: "md" | "json";
  maxTokens?: number;
  includeGuide?: boolean;
  pendingPatchCounts?: Record<string, number>;
  skippedGraphs?: Array<{ file: string; reason: string }>;
}

export function compileWorkspaceDecouplingBrief(
  graphs: Graph[],
  options?: CompileWorkspaceDecouplingBriefOptions
): {
  format: "md" | "json";
  text: string;
  data: {
    graphCount: number;
    graphs: WorkspaceDecouplingGraphItem[];
    skippedGraphs: Array<{ file: string; reason: string }>;
  };
  estimatedTokens: number;
};
```

### 4.2 CLI 命令

新增 `tchain decouple-brief [graph]` 子命令（与 `tchain plan-brief` / `tchain activity` 风格完全统一）：

```text
tchain decouple-brief [graph] [options]
```

- **参数**：`[graph]` 可选（省略时执行全工作区串行拥堵扫描；传入图谱 ID 或 `.tgraph.json` 路径时执行单图深度诊断）。
- **选项**：
  - `-n, --node <id>`：可选，限定某容器子树范围（仅单图模式生效）；
  - `-f, --format <format>`：`md`（默认）或 `json`；
  - `--max-tokens <n>`：最大估算 token 数；
  - `--top-edges <n>`：最多输出的高杠杆瓶颈边条数（默认 `8`）；
  - `--no-guide`：省略文末的「⑦ 解耦自审与两阶段提案规约」（默认包含）。

### 4.3 MCP Server 工具、Instructions 与原生 Prompt

在 `packages/server/src/mcp.ts` 做三处增量扩展（工具总数由 8 增至 9：8 个只读发现/编译工具 + 1 个写入提案工具 `propose_graph_patch`）：

1. **新增只读工具 `get_decoupling_brief`**：
   - **描述**：任务与架构解耦诊断编译器（只读）。当用户询问工作区或某图谱还有哪些任务可以解耦、如何打破串行瓶颈、拆出多人或多 Agent 并行分支、或审查过度耦合的依赖边时，必须优先调用本工具。省略 `graphId` 时扫描全工作区各图谱的串行拥堵度；指定 `graphId` 时确定性输出关键路径骨架、反事实瓶颈边增益、容器级大坝边、单点门神与独立支流画像，默认附带《解耦自审与两阶段提案规约》（先输出方案供人工审阅，确认后再调用 `propose_graph_patch`）。
   - **入参 Schema（Zod）**：
     - `graphId: z.string().min(1).optional()`（省略时扫描全工作区）
     - `nodeId: z.string().min(1).optional()`（仅传入 `graphId` 时生效，限定子树范围）
     - `format: z.enum(["md", "json"]).optional()`（默认 `"md"`）
     - `maxTokens: z.number().int().positive().optional()`
     - `topEdges: z.number().int().min(1).max(30).optional()`（默认 `8`）
     - `includeGuide: z.boolean().optional()`（默认 `true`）
   - **返回**：
     - 单图模式下，与 `get_node_context` 一致，若目标图谱已有待审 Patch，在顶部附轻量待审提醒（便于阶段 2 做好 `supersedes` 融合）；若 `.thoughtchain/plans/<graphId>.md` 已存在，服务端顺手通过 `inspectPlanDoc` 注入其路径作为可选参考，不存在时省略且零强依赖。
2. **更新 `TCHAIN_MCP_INSTRUCTIONS` 路由清单**：
   明确划清排期与解耦边界：
   - 询问任务优先级、执行顺序、先做什么或制定推进计划 → `get_planning_brief`（不改图，落盘 `.thoughtchain/plans/<graphId>.md`）；
   - 询问工作区或图谱还有什么任务可以解耦、如何拆并行线/多 Agent 独立分支 → `get_decoupling_brief`（先输出解耦提案供人审阅，同意后再用 `propose_graph_patch` 改图）。
3. **注册 MCP 原生 Prompt `decouple_tasks`**：
   - 参数：`graphId?: string`、`objective?: string`（可选目标，如「拆出可多 Agent 隔离执行的开发分支」「缩短外部等待关键路径」）；
   - 返回引导消息：省略 `graphId` 时先调无参 `get_decoupling_brief` 扫描全工作区再选高拥堵图深入；明确严格遵循两阶段协作，先出评审提案、严禁未经确认直接调用 `propose_graph_patch`。

### 4.4 本地 HTTP API

在 `packages/server/src/server.ts` 新增 2 个只读接口（继承既有 `127.0.0.1` + Host/Origin 安全边界，无需新增 SSE 事件）：

1. `GET /api/decoupling-brief`
   - Query：`format`（默认 `md`）、`maxTokens`、`includeGuide`（默认 `true`）；
   - 响应：`{ ok: true, format, text, estimatedTokens, data }`。
2. `GET /api/graphs/:id/decoupling-brief`
   - Query：`nodeId`、`format`（默认 `md`）、`maxTokens`、`topEdges`、`includeGuide`（默认 `true`）；
   - 响应：`{ ok: true, format, text, estimatedTokens, data }`。

### 4.5 Web 工作台轻量入口（复用顶栏「AI 素材」统一菜单）

延续顶栏极简原则，**不新增任何顶栏按钮**，直接将 [ActivityReportMenu.tsx](file:///c:/aProject/tchain/packages/web/src/components/ActivityReportMenu.tsx) 的「AI 素材」轻菜单从 2 个 Tab 扩展为 3 个 Tab（汇报态继续自动隐藏）：

- **Tab 1 · 周报素材**（保留现状）
- **Tab 2 · 排期素材**（保留现状）
- **Tab 3 · 解耦素材（新增）**：
  - **范围选择**：
    - 当工作区含多张图谱且未钻入容器时：`当前图谱`（默认） / `全工作区扫描`；
    - 当已钻入某容器 `drillRoot` 时：`当前图谱`（默认） / `当前子树（<drillRoot>）` / `全工作区扫描`（多图时）；
  - **主操作按钮**：**「复制解耦素材」**（调用对应 HTTP API，写入剪贴板并 Toast 反馈关键摘要，例如 `已复制解耦素材（拥堵度 高 ｜ 关键链 8 项 ｜ 瓶颈边 5 条）`）；
  - **一行轻提示**：`复制后粘贴给 AI，先审阅解耦提案与保留卡点，同意后再提交图谱 Patch`。

---

## 5. 与排期工具的轻量联动（`planBrief.ts` 增量增强）

为了避免用户只用排期工具时被隐形伪串行长期蒙蔽，在 `compilePlanningBrief` 中增加极克制的只读联动：

- **触发条件**（满足全部）：
  1. `unfinishedTasks.length >= 6`；
  2. `maxCriticalPathLength >= 5`（即 `max(topoLevel) >= 4`）；
  3. 满足 `serialRatio >= 0.45`，或存在至少 1 个非 `decision`/非 `goal` 节点的 `transitiveUnblockCount >= 4`。
- **表现形式**：
  - `data` 中新增向后兼容的可选字段 `decouplingHint?: { congestionLevel: "medium" | "high"; maxCriticalPathLength: number; serialRatio: number; message: string }`；
  - Markdown 顶部元信息头附带 1 行提示：
    > 💡 结构提示：当前范围存在较长串行链路（关键链长 9 项，串行占比 41%）。如需排查伪串行依赖、拆出多人或多 Agent 并行支流，建议先调用 `get_decoupling_brief` 审查解耦机会后再更新排期。
- **零噪音保证**：不满足触发条件时不输出该行；不改变 `planBrief` 既有的 6 段结构与“排期不改图”红线。

---

## 6. 输出样例预览（以解耦前的 `announcement-source-replacement` 为例）

```markdown
# 解耦诊断素材：任务10：公告数据源替代与流程接入（announcement-source-replacement）

- 范围：全图 ｜ 未完成 22 项（进行中 1 / 阻塞 0 / 待办 21）｜ 完成 3 / 搁置 2 / 否决 2
- 并行度体检：拥堵度 **高** ｜ 关键链长 9 项（串行占比 41%）｜ 当前可启动宽度 1 ｜ 平均并行宽度 2.44 ｜ 容器级大坝边 0

## ① 全局目标、已拍板前提与避坑约束
- **[goal] Q 10 【公告数据源】替代Gangtise并保持原流程运行** `[active]`
- **已拍板前提（3）**：Q1（不买 Gangtise）、Q2（仅保障按需 500 股）、Q5（首选云 MinerU）
- **已否决避坑（2）**：Q6_2（不自建二级分类）、Q7_3（生产不共用公司新加坡办公主 IP）
- **已搁置路线（2）**：Q7_2 / Q_CRAWL_POOL（商业动态代理池保留搁置）

## ② 并行度体检与关键路径骨架
- **骨架 #1（主关键路径，长 9 项）**：
  `Q0[active/task]` -> `Q_CRAWL_1[todo/task]` -> `Q_CRAWL_2[todo/task]` -> `Q_CRAWL_4[todo/task]` -> `Q_CRAWL_5[todo/task]` -> `Q_COMPAT_4[todo/task]` -> `Q_VERIFY_1[todo/task]` -> `Q_VERIFY_2[todo/milestone]` -> `Q_CUTOVER[todo/milestone]`
- **骨架 #2（次要长链，长 6 项）**：
  `Q0[active/task]` -> `Q_PDF_1[todo/task]` -> `Q_PDF_2[todo/task]` -> `Q_PDF_3[todo/task]` -> `Q_COMPAT_4[todo/task]` -> ...

## ③ 高杠杆瓶颈边与单点门神（反事实增益排行）
### 高杠杆瓶颈边（Top 5）
1. **`Q_CRAWL_4 -> Q_CRAWL_5`** `(flow)` `[关键链 -3 跳 | 立即释放 1 项 | 提前下游 6 项 | 🟢 实现依赖：高概率可契约/替身解耦]`
   - 上游：Q_CRAWL_4（代理出口轻量冒烟验证）
   - 下游：Q_CRAWL_5（限流/熔断/传输层工程化）
2. **`Q0 -> Q_CRAWL_1`** `(flow)` `[关键链 -1 跳 | 立即释放 1 项 | 提前下游 11 项 | 🟡 需重点核查是否属口径/方向门禁]`
   ...

### 容器级粗粒度大坝边（0）
- （无）

### 单点门神节点（Top 4）
- **Q0** `[task / active]` 00 前置基线：冻结负载与验收口径 `[严格独锁 20 项 | 总解锁 20 项 | L0]`
- **Q_CRAWL_4** `[task / todo]` 代理出口轻量冒烟验证 `[严格独锁 3 项 | 总解锁 7 项 | L3 | 🟢 实现节点]`
...

## ④ 现有并行支流画像
- 原生弱连通支流：1 条（由公共 L0 门禁 `Q0` 连接）
- 跨过公共门禁 `Q0` 后的准独立支流（3 条，下游汇合于 `Q_COMPAT_4`）：
  - **支流 1**：`Q_CRAWL_1` .. `Q_CRAWL_7`（7 项，最长串行 6 项）
  - **支流 2**：`Q_PDF_1` .. `Q_PDF_3`（3 项，最长串行 3 项）
  - **支流 3**：`Q6_1` -> `Q_COMPAT_1` .. `Q_COMPAT_3`（4 项，最长串行 3 项）

## ⑤ 未完成任务明细（22）
...

## ⑥ 未完成原始依赖边表
...

## ⑦ 任务与架构解耦自审与两阶段提案规约
...
```

---

## 7. 实施清单与验收标准

### 7.1 预计改动范围

| 层级 | 文件 | 改动摘要 |
| :--- | :--- | :--- |
| **Core** | `packages/core/src/unfinishedDag.ts`（新增）、`decouplingBrief.ts`（新增）、`planBrief.ts`、`index.ts` | 抽离共享诱导 DAG 构建器；实现 `compileDecouplingBrief` / `compileWorkspaceDecouplingBrief` / `renderDecouplingGuide`、反事实瓶颈边模拟、容器大坝边透视、单点门神与支流画像、`maxTokens` 裁剪；在 `planBrief.ts` 增加轻量结构提示联动 |
| **Server** | `packages/server/src/mcp.ts`、`cli.ts`、`server.ts` | 新增 MCP 工具 `get_decoupling_brief`、更新 `TCHAIN_MCP_INSTRUCTIONS`、注册原生 Prompt `decouple_tasks`；新增 CLI `tchain decouple-brief [graph]`；新增 HTTP `GET /api/decoupling-brief` 与 `GET /api/graphs/:id/decoupling-brief` |
| **Web** | `packages/web/src/api.ts`、`utils/activity.ts`、`components/ActivityReportMenu.tsx` | 顶栏「AI 素材」轻菜单扩展第 3 枚 Tab「解耦素材」，支持当前图/子树/全工作区扫描一键复制与 Toast 摘要；汇报态自动隐藏 |
| **Tests** | `packages/core/test/decouplingBrief.test.ts`、`packages/server/test/decouplingBrief.test.ts`、`packages/web/test/activity.test.ts` | 覆盖全部确定性算法、黄金解耦前后回归、容器级大坝边、工作区扫描、MCP/CLI/HTTP 契约与前端 Tab 交互 |

### 7.2 核心验收标准与黄金回归用例

- [ ] **零 Schema 变更与全量向后兼容**：`.tgraph.json` Schema 不变，所有既有测试 100% 通过，`planBrief` 既有快照/测试行为保持兼容。
- [ ] **黄金案例 1（解耦前识别）**：在“代理选型 → 采购 → 冒烟 → 爬虫传输层/适配 → 编排”测试图上，`compileDecouplingBrief` 确定性地将 `Q_CRAWL_4 -> Q_CRAWL_5` 识别为 Top `implementation_link` 瓶颈边，同时对 `decision` 前置节点标出 `decision_gate` 风险警告。
- [ ] **黄金案例 2（解耦后收敛）**：将测试图按“双线并行 + `Q_CRAWL_3` 汇合门禁”重构后，再次执行 `compileDecouplingBrief`，验证 `maxCriticalPathLength` 明确下降、并行支流宽度提升、原伪串行瓶颈消失。
- [ ] **黄金案例 3（容器级大坝边）**：容器边 `C1 -> C2` 展开锁死下游多个叶子时，`coarseContainerEdges` 与 `bottleneckEdges` 准确计算展开边数、拖尾叶子与反事实增益。
- [ ] **全工作区扫描与容错**：省略 `graphId` 时按拥堵度稳定排序，工作区含损坏 `.tgraph.json` 时优雅跳过并列出 `skippedGraphs`。
- [ ] **端到端人机协作验证**：通过真实 MCP 会话发送「看看这个工作区还有什么任务可以解耦」，验证 Agent 命中 `get_decoupling_brief`、第一轮仅输出含保留卡点与三要素的解耦提案且**未直接提 Patch**；人工回复同意后，第二轮才调用 `list_pending_patches` + `propose_graph_patch` 提交通过校验的 Patch。
- [ ] **性能与裁剪**：150 节点 / 250 边压力图下单次诊断耗时可控，`maxTokens` 裁剪严格保全关键路径骨架、Top 瓶颈边、避坑约束与规约。
- [ ] **汇报态纯净**：切换至汇报态后，顶栏「AI 素材」（含解耦素材 Tab）自动隐藏。
