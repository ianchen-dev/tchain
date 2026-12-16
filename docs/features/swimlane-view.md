# 横向泳道视图与自由拓扑布局优化（Swimlane & ELK Plan A）功能规范

> **文档状态**：已实施（42 个测试文件 295 项测试全部通过，前端构建 `a667167d2c3d` 已发布并重启工作区服务）  
> **更新日期**：2026-12-16  
> **关联主文档**：[思维链决策工作台-PRD.md](../思维链决策工作台-PRD.md)  
> **相关规范**：[任务与架构解耦诊断（Task Decoupling Brief）](./task-decoupling.md) ｜ [执行排期辅助与外挂剧本（Execution Plan Brief）](./execution-plan.md)

---

## 1. 背景需求与痛点

在进入工程实施与人力协调阶段后，用户在查看全局思维链图谱（如 30+ 叶子节点、多模块并行的 `announcement-source-replacement`）时，面向“评估总工作量、识别可并行安排的任务线、向上申请人力支持”的场景，现有自由拓扑视图暴露出三类直观痛点：

1. **自由拓扑下难以一眼识别「独立任务线」数量与边界**：
   - 虽然图谱内部存在清晰的并行支流（如核心兼容主干、云解析接入、单代理验证、爬虫封装、独立成本优化过滤器、超限长件增强），但由于多条线最终汇合至联调验收节点或尾端挂接，直接看全局连线难以快速数清共有几条可独立分工的任务线、每条线有多少进度点。
2. **ELK 默认布局以“最短边长”为目标，观感离散随机**：
   - ELK `layered` 默认采用 `NETWORK_SIMPLEX` 分层策略，会将原本属于 `L0` 零阻塞可立即开工的节点（如 `Q_FILTER`、`Q9`）拽到靠近下游汇合点的底部层级；
   - 水平顺序受 `forceNodeModelOrder` 约束按 JSON 数组顺序排列，而非按工作线聚拢，且长结论卡片与短卡片高度悬殊，导致横排不代表同一波次、纵列不代表同一条线。
3. **双视图互补（方案 B + 方案 A）**：
   - **泳道视图（方案 B）**：针对人力盘点与并行波次审视，提供严格的**「任务线泳道 × 拓扑波次层级」2D 网格排布**，配合悬浮图例总览与模块容器折叠/展开；
   - **非泳道自由拓扑视图（方案 A）**：针对日常编辑、容器嵌套上下文与汇报态阅读，保留原有嵌套容器与 ELK 全自动避障走线，同时复用 `computeTaskLanes` 任务线归属并切换至 `LONGEST_PATH_SOURCE` + 任务线排序 + 顶部/起跑边对齐，大幅改善默认 ELK 布局的离散错落观感。

---

## 2. 需求解构与产品边界

围绕上述痛点，终态功能拆解为五个正交子能力，且严格遵守主 PRD 不变红线（**零 `.tgraph.json` Schema 变更、零 LLM 调用、完全确定性前端+内核计算**）：

1. **确定性「独立任务线」切分与波次计算（`@tchain/core`）**：
   - 不能简单按原生弱连通分量切分（多路汇合图会把 95%+ 节点糊成同一条线），而应按**可并行分工的工作线/泳道**切分：隔离多路汇合收口段与跨模块接驳边，保留模块内局部菱形并发，拆开同一模块内拓扑断开的独立支流（同时合并具备相同外部前后置签名的孪生并行兄弟节点），并在无容器扁平 DAG 上自动退化为跨流汇合边切分；
   - 默认纳入已完成（`done`）节点以保留历史进度点，自动排除 `parked` / `discarded` 分支；
   - 为每个节点分配精确的左→右阶段列（历史 `已完成 1..k` 列在左，未完成拓扑波次 `L0 可开工 → L1 → … → Ln` 在右）。
2. **2D 横向泳道矩阵布局引擎（`@tchain/web`）**：
   - **行 = 任务线 / 汇合收口泳道（`#1..#N`）**：带淡色泳道底纹、彩色边框与左侧固定泳道表头（编号、状态标签、中途等待/不可并行标记、标题、进度点数）；汇合收口泳道（`join`）与已完结泳道采用虚线视觉区分；
   - **列 = 拓扑波次阶段**：带顶部阶段列头与竖向参考通道，`L0 可开工` 列高亮标注当下可立即并行的**任务项数**（如 `6 项任务可并行`），与泳道线数严格区分；
   - **紧凑等宽卡片 + 正交通道走线**：泳道内使用等宽紧凑卡片（结论 3 行截断、指标最多 2 枚 + `+N`，点击照常在右侧抽屉查看全文），同线推进走同色直线/小折线，跨线交接/汇合沿列间与行间留白通道走中性虚线，杜绝遮挡卡片正文。
3. **泳道视图专属悬浮图例卡（默认展开 · 三态诚实表达）**：
   - 进入「泳道」视图时，右上角默认展开悬浮图例卡（避免遮挡左侧 `#1..#N` 泳道表头），顶部三项指标严格区分泳道线数与叶子任务项数：**「独立线(+先跑) / 可开工任务项 / 关键链跳数」**，并附全量泳道构成明细条（如 `共 10 条泳道：4 独立并行 · 1 先跑中途汇合 · 1 汇合收口 · 4 已完结`）；
   - 图例列表按并行角色显式分组呈现：**「真独立并行线」**（有 L0 节点且全线无未完成跨泳道入边）、**「可先起跑 · 中途汇合」**（有 L0 节点可先开工，但中后段存在未完成跨泳道入边，直接标注 `中途等 #3/#4/#5`）、**「待上游 / 阻塞」**、**「等待汇合 · 不可并行」**（标注 `不可并行 · 等 #1~#5`）与**「已完结」**；
   - 支持悬浮预览、点击独显单条泳道、点击定位缩放至目标泳道，以及随时收起为右上角紧凑胶囊（同步展示 `独立并行 (+先跑) · 可开工项 · 汇合收口 · 关键链跳数`）。
4. **泳道模式下的模块容器折叠与展开（默认全部展开）**：
   - 进入「泳道」视图默认展开全部任务叶子，直观暴露完整工作量与 `L0..Ln` 波次分布；
   - 支持**单模块折叠/展开**（泳道表头右侧「折叠 / 展开」按钮，及折叠卡本身的展开/钻入按钮）与**顶栏「全部折叠 / 全部展开」**；
   - 维护独立于自由拓扑的 `swimlaneCollapsed` 状态，避免破坏用户在工作态 / 焦点态 / 汇报态下原本的容器折叠布局。
5. **非泳道视图纯 ELK 轻量布局优化（方案 A，`@tchain/web`）**：
   - 在工作态 / 焦点态 / 汇报态的非泳道视图下，保留原有容器嵌套与 ELK 正交避障走线；
   - 通过 `LONGEST_PATH_SOURCE` 拉齐并行分支起跑线、按 `computeTaskLanes` 任务线序号排序同级节点/桩节点/连线、按方向启用顶部/左侧起跑边对齐，并确保排序不反转既有正向 DAG 依赖。

---

## 3. 核心算法规格（`@tchain/core`）

核心纯函数 `computeTaskLanes(graph, options?)` 定义于 [packages/core/src/taskLanes.ts](file:///C:/aProject/tchain/packages/core/src/taskLanes.ts)，经 [packages/core/src/index.ts](file:///C:/aProject/tchain/packages/core/src/index.ts) 导出。

### 3.1 范围与合格节点集合

- **入参**：`options?: { scopeNodeId?: string | null; includeDone?: boolean }`（默认 `includeDone: true`）。
- **合格叶子 $L$**：处于作用域内、非容器、且 `effectiveStatus ∉ { "parked", "discarded" }` 的叶子节点（当 `includeDone === false` 时亦排除 `done`）。
- 复用 [unfinishedDag.ts](file:///C:/aProject/tchain/packages/core/src/unfinishedDag.ts) 的 `buildUnfinishedDag` 获取未完成诱导 DAG、就绪态（`readinessMap`）、拓扑层（`topoLevelMap`）、关键路径深度（`criticalDepthMap`）及峰值并行宽度。

### 3.2 工作线切分规则

1. **单子包装与框架容器透明解包**：
   - 从当前作用域根出发，若某层仅有 1 个含合格叶子的容器子节点（如总目标根 `Q`），自动向下解包；
   - 对 `goal / decision / option` 类型且内部包含子模块容器的框架容器（如选型包装层）透明下钻，暴露真正的 `task` 模块容器。
2. **模块容器内部切分**：
   - 对每个多叶子模块容器，按容器内部边计算弱连通分量；
   - 若同容器内多个断开分量具有**完全一致的非空外部前置集合与外部后置集合**且同属未完成（或同属已完成）分桶，视为孪生 fork-join 并行兄弟（如 `Q_CRAWL_6` 与 `Q_CRAWL_7`），合并为同一条子任务线；其余断开分量各自成线（如 `Q_CRAWL_4` 单独成线）。
3. **顶层散叶与单叶子容器归类**：
   - 先分离「已完成」与「未完成」散叶，防止历史 `done` 边把无关待办粘连在一起；
   - 在已存在 ≥2 个结构化模块容器的工程图中：多条顶层已完成基线散叶聚拢为「前置基线（已完成）」，多个孤立未完成 `decision / option` 门禁节点聚拢为「业务决策与口径门禁」；
   - 其余散叶或无容器扁平图执行 **跨流汇合边切分（Cross-Stream Join Cut）**：按各节点可达 L0 根集合签名识别多源汇合节点并切断其入边，保留同源局部菱形并发；若单根长扇出（`≥5` 节点且去根后存在 ≥2 条长度 ≥2 的独立支流），自动剥离公共根节点以显露并行支流。
4. **角色判定、并行分桶、排序与容器归属**：
   - 泳道运行态 `TaskLaneKind`：`active`（含进行中）/ `ready`（含立即可开工）/ `blocked`（含阻塞）/ `join`（未完成入口节点受 ≥2 条上游未完成线汇入，或自身无下游未完成线且全线受 ≥2 条上游未完成线阻塞，且当前 `active === 0 && ready === 0`）/ `waiting`（等待上游）/ `done`（全部完成）；
   - 五态并行角色 `TaskLaneParallelRole` 与诚实分桶统计（杜绝将汇合收口泳道或中途等待上游的泳道与真独立并行线混为一谈）：
     - `independent`（**真独立并行线**）：`kind ∈ { "active", "ready" }` 且 `blockedByLaneIndices.length === 0`（全线无未完成跨泳道入边）；
     - `head_start`（**可先起跑 · 中途汇合线**）：`kind ∈ { "active", "ready" }` 且 `blockedByLaneIndices.length > 0`（当前有 L0 节点可先起跑，但中后段需等待其他未完成泳道汇合）；
     - `waiting`（**待上游 / 阻塞**）：`kind ∈ { "waiting", "blocked" }`（当前不可开工）；
     - `join`（**等待汇合 · 不可并行**）：`kind === "join"`（多路汇合收口门禁，当前不可开工）；
     - `done`（**已完结**）：`kind === "done"`；
   - `isParallelizable`：`kind === "active" || kind === "ready"`（即 `independent` 或 `head_start`），严格排除 `join` / `waiting` / `blocked` / `done`；
   - `TaskLanesSummary` 精确分桶输出 `independentParallelLanes`、`headStartLanes`、`parallelLanes`（`= independentParallelLanes + headStartLanes`）、`waitingLanes`、`joinLanes`、`doneLanes`（严格满足五桶之和 `=== totalLanes`），并与叶子粒度的 `launchableNowCount`（当前可开工/进行中的叶子任务项数）解耦；
   - `isIndependentBranch`：未完成、非多路汇合门禁、且不阻塞任何其他未完成泳道；
   - 排序优先级：`决策/关键/可开工主线 → 等待主线 → 汇合收口线 → 独立扩展分支 → 已完结线`，确保 `#1, #2, …` 贴合推进与人力配置直觉；
   - `ownedContainerIds`：记录所有合格后代叶子 100% 独占归属于该泳道的容器 ID，供泳道视图精确执行模块折叠与高亮映射。

### 3.3 阶段列（`stages`）与叶子边（`leafEdges`）投影

- **已完成列（左侧）**：仅用已完成叶子间的依赖边计算拓扑层 `0..D`，生成 `已完成`（单列）或 `已完成 1..D+1`（多列）；
- **未完成波次列（右侧）**：沿用 `unfinishedDag.topoLevelMap` 映射至 `doneColumnCount + topoLevel`，依次生成 `L0 可开工`、`L1` … `Ln`，并统计各列 `nodeCount` 与 `launchableCount`；
- **干净叶子边**：原始叶子-叶子边直接保留；涉及容器的原始边收敛连接至源容器出口叶子 → 目标容器入口叶子，并去重标注 `isIntraLane`。

---

## 4. 2D 泳道布局与前端交互规格（`@tchain/web`）

### 4.1 关键模块清单

| 模块 | 职责 |
| :--- | :--- |
| [swimlaneLayout.ts](file:///C:/aProject/tchain/packages/web/src/layout/swimlaneLayout.ts) | 确定性 2D 横向泳道网格排版引擎：模块折叠提升、空列紧缩、紧凑卡片尺寸估算与实测高度融合、正交通道折线路由 |
| [SwimlaneNodes.tsx](file:///C:/aProject/tchain/packages/web/src/components/SwimlaneNodes.tsx) | React Flow 背景与表头节点：`SwimlaneRowNode`（左侧泳道表头、状态标签、`中途等 #3/#4/#5` 与 `不可并行` 标记、进度点数、单模块折叠/展开按钮，含 `join` 虚线样式）与 `SwimlaneStageNode`（顶部阶段列头与竖向通道参考线，`L0` 显式标注「N 项任务可并行」） |
| [TaskLaneLegend.tsx](file:///C:/aProject/tchain/packages/web/src/components/TaskLaneLegend.tsx) | 右上角悬浮图例面板（进入泳道模式默认展开，可收起为胶囊；支持「独立线(+先跑) / 可开工任务项 / 关键链跳数」三指标、全量构成条、五类角色分组、`中途等`/`不可并行` 与多可开工项数标注、悬浮高亮、点击独显与一键定位聚焦） |
| [taskLaneTheme.ts](file:///C:/aProject/tchain/packages/web/src/components/taskLaneTheme.ts) | 12 色高区分度亮色画布色板及 SVG 箭头 Marker 映射 |
| [store.ts](file:///C:/aProject/tchain/packages/web/src/store.ts) | `swimlaneMode`、`swimlaneCollapsed`、`activeTaskLaneIndex`、`hoveredTaskLaneIndex`、`taskLaneLegendCollapsed` 状态与动作；与自由拓扑 `collapsedByView` 完全隔离 |
| [TopBar.tsx](file:///C:/aProject/tchain/packages/web/src/components/TopBar.tsx) | 顶栏单一 **「泳道」** 开关按钮（工作态 / 焦点态 / 汇报态均可用）；顶栏 **「全部折叠 / 全部展开」** 在泳道模式下无缝接管全图模块容器折叠态 |
| [WorkbenchCanvas.tsx](file:///C:/aProject/tchain/packages/web/src/components/WorkbenchCanvas.tsx) | 在 `swimlaneMode` 下同步切换至 `computeSwimlaneLayout`，渲染泳道背景、阶段列头、紧凑卡片、同色/跨线虚线边与默认展开的悬浮图例；MiniMap 按泳道着色并隐藏背景辅助节点 |
| [ThoughtNode.tsx](file:///C:/aProject/tchain/packages/web/src/components/ThoughtNode.tsx) / [ElkEdge.tsx](file:///C:/aProject/tchain/packages/web/src/components/ElkEdge.tsx) | 卡片支持 `#N` 序号徽章、泳道彩色描边及 `compactSwimlane` 紧凑样式；连线支持同泳道着色加粗与跨泳道中性虚线交接样式 |

### 4.2 折叠与展开行为约定

- **默认状态**：进入「泳道」模式时 `swimlaneCollapsed = []`（全部模块容器展开为叶子任务），`taskLaneLegendCollapsed = false`（右上角悬浮图例默认展开）。
- **单模块折叠**：
  - 点击泳道表头右侧 **「折叠」** 按钮（仅对独占模块容器的泳道显示），该泳道内属于该容器的全部叶子收敛为 1 张标准折叠容器汇总卡（`isContainer: true, isCollapsed: true`，含子节点数、状态汇总与展开/钻入图标），落位于其后代叶子的最早阶段列；
  - 涉及被折叠叶子的跨线边自动提升（`lifted: true`）并去重连至该汇总卡，容器内部边自动隐藏；
  - 若某波次列因模块折叠变为零可见卡片，该空列自动紧缩隐藏，展开模块后立即恢复；
  - 点击折叠卡上的展开图标或泳道表头 **「展开」** 按钮即可恢复全部子叶子。
- **全局折叠 / 展开**：顶栏 **「全部折叠 / 全部展开」** 自动识别当前是否处于泳道模式，一键折叠或展开全部可折叠模块容器，退出泳道后自由拓扑原本的 `collapsedByView` 状态不受影响。
- **视图协同**：在泳道模式下仍支持单击卡片打开右侧 `InspectorDrawer` 详情与附件阅读、支持钻入子容器局部重算泳道、支持自适应画布（`F`）与一键定位单条泳道（折叠态自动定位至其折叠卡）。

---

## 5. 非泳道视图 ELK 轻量布局优化规格（方案 A）

在非泳道模式（`swimlaneMode === false`，覆盖工作态 / 焦点态 / 汇报态）下，保留完整容器嵌套与 ELK 自动避障路由，通过 [elkGraph.ts](file:///C:/aProject/tchain/packages/web/src/layout/elkGraph.ts)、[layoutClient.ts](file:///C:/aProject/tchain/packages/web/src/layout/layoutClient.ts) 与 [WorkbenchCanvas.tsx](file:///C:/aProject/tchain/packages/web/src/components/WorkbenchCanvas.tsx) 实施三项确定性优化：

1. **`LONGEST_PATH_SOURCE` 拉齐起跑线**：
   - 根图与各展开容器统一采用 `elk.layered.layering.strategy = "LONGEST_PATH_SOURCE"`，使无入度起点与独立并行分支统一对齐至起始层级，避免默认 `NETWORK_SIMPLEX` 为缩短边长将 L0 任务拖拽至下游汇合点附近。
2. **顶部 / 起跑边对齐（`elk.alignment`）**：
   - 纵向图（`direction = "DOWN"`）为所有叶子节点、展开容器、外部桩节点与胶囊设置 `elk.alignment = "TOP"`，横向图（`direction = "RIGHT"`）设置 `elk.alignment = "LEFT"`，使同层不同高度/宽度的卡片严格沿起跑边齐平，消除错落浮空感。
3. **按任务线顺序聚拢且不反转正向 DAG 边**：
   - 画布层在非泳道模式同样计算 `computeTaskLanes(displayGraph, { scopeNodeId: drillRoot, includeDone: true })` 并传入 `runElkLayout` / `buildElkGraph`；
   - 按 `(laneRank, colRank, modelOrder)` 在每个父容器内对同级子节点排序（叶子与单线容器直取 `nodeToLaneIndex` / `leafToColumnIndex`，多线模块容器取最小子线序号，外层展开容器自底向上继承后代最小序号，未归属的 `parked/discarded` 节点排在末尾），外部桩节点与连线同步按归属排序；
   - 在展开容器上启用 `elk.layered.crossingMinimization.forceNodeModelOrder = "true"`（不在子容器重复配置会触发 `elkjs@0.10.2` NPE 的 `considerModelOrder.strategy`）；
   - 将破环策略由强制按序号翻边的 `MODEL_ORDER` 升级为 `GREEDY_MODEL_ORDER`，并为 `flow`/`depends_on` 赋予高方向优先级（`elk.layered.priority.direction = "10"`）、`revises` 回流边赋予 `"0"`，防止高优先级活跃线排在前面时反转 `done → active` 等顺序 DAG 依赖；
   - `getLayoutCacheKey` 纳入任务线顺序签名，保证布局缓存与任务线变化严格一致。

---

## 6. 验证与测试覆盖

- **Core 单元测试（[packages/core/test/taskLanes.test.ts](file:///C:/aProject/tchain/packages/core/test/taskLanes.test.ts)）**：
  - 结构化多模块工程图的工作线切分、同模块断开子线拆分与孪生兄弟合并、汇合收口识别、独立分支识别、已完成基线分组、`parked/discarded` 排除；
  - 五态 `parallelRole`（`independent` / `head_start` / `waiting` / `join` / `done`）、`isParallelizable` 与 `Summary` 五桶计数守恒校验，以及「可开工叶子数巧等于未完成泳道数 + 含已完成前缀的汇合泳道」回归校验；
  - 无容器扁平 DAG 跨流汇合切分与局部菱形保留；
  - `includeDone: false` 与 `scopeNodeId` 钻入范围计算；
  - `stages` 已完成列与 `L0..Ln` 对齐不变量及真实样板图确定性校验。
- **Web 单元测试**：
  - [packages/web/test/layout.test.ts](file:///C:/aProject/tchain/packages/web/test/layout.test.ts)：非泳道 ELK 方案 A 回归校验——不等长并行分支在 `DOWN`/`RIGHT` 下的起跑线与顶/左对齐、按任务线排序不反转 `done → active` 顺序 DAG 边、样板图含 `revises` 回路全场景 `<300ms` 稳定布局，以及 `getLayoutCacheKey` 任务线签名隔离；
  - [packages/web/test/swimlaneLayout.test.ts](file:///C:/aProject/tchain/packages/web/test/swimlaneLayout.test.ts)：全叶子行列严格落位、零两两卡片重叠、动态实测高度行高扩展、正交边有效点集，以及模块容器折叠后的汇总卡替换、边提升去重与空列紧缩；
  - [packages/web/test/viewControls.test.ts](file:///C:/aProject/tchain/packages/web/test/viewControls.test.ts)：进入泳道默认展开悬浮图例与模块、单模块/全局折叠展开与自由拓扑折叠态隔离、聚焦折叠泳道目标解析与退出清理；
  - [packages/web/test/elkEdgeStyle.test.ts](file:///C:/aProject/tchain/packages/web/test/elkEdgeStyle.test.ts)：同泳道着色加粗与跨泳道虚线交接样式校验。
