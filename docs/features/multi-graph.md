# 多图谱与跨图跳转引用（Linked Graph）功能规范

> **文档状态**：已实现并验收通过（详见 §12–§13 与 [测试报告](../testing/multi-graph-2026-12-01/测试报告.md)）  
> **更新日期**：2026-12-01  
> **关联主文档**：[思维链决策工作台-PRD.md](../思维链决策工作台-PRD.md)（v1.5）  
> **相关规范**：[周报自动生成（Activity）](./weekly-report.md)  
> **独立后续修复**：[FIX-CONTAINER-TITLE-01 窄容器标题被挤压为竖排](../fixes/container-title-squeezed.md)

---

## 1. 文档目的

`tchain` 从底层存储（`.thoughtchain/graphs/*.tgraph.json`）、CLI（`tchain list` / `activity`）、HTTP API（`/api/graphs` / `/api/activity`）、MCP（`list_graphs` / `get_graph_activity`）到 Web 顶栏图谱选择器，均原生按**「单工作区、多独立图谱」**架构构建。

然而，主 PRD 此前未单列章节系统说明：
1. **为什么一个工作区需要允许建立多张独立图谱**，而不是把一个项目的所有思考都堆在一张大图里；
2. **在“多图谱 + 跨图跳转引用”的基础上，可以组织出哪些图谱结构范式**，以及每种范式的适用边界与取舍；
3. **当前实现与理想体验之间的能力缺口**，为后续“跨图低摩擦跳转”与“父图进度可见性”的联合设计提供明确输入。

---

## 2. 需求设计背景：为什么单图谱不够用？

一个真实软件或研究项目在持续演进数周至数月后，往往同时包含多个大大小小的需求、调研、排障与重构任务。强行将所有内容压入同一张 `.tgraph.json`，会在以下五个维度触发结构性退化：

### 2.1 单图体量、排版性能与认知上限
- 主 PRD §8.6 将单图布局性能目标锚定在 **200 节点、嵌套深度 5 层以内**。
- 当单个项目不断追加新需求，即便有容器折叠与双击钻入，单图仍会逐渐膨胀为难以维护的“巨型脑图”：全量视图噪点升高、层级嵌套过深、跨容器边缠绕概率显著增加。

### 2.2 单图焦点纯度与汇报视角隔离
- 主 PRD §5.7 对同一图谱中出现多个 `goal` 顶层节点会给出 warning，隐含了**「一图围绕一个核心目标」**的推荐粒度。
- 在「当前焦点态（Focus View）」中，算法会汇总图内所有有效状态为 `active` 的叶子节点及其决策来路；在「汇报态（Executive View）」中，顶层核心路线会整体呈现。若多条互不干扰的业务线或需求混在同一张图，日常焦点会互相污染，向特定干系人投屏汇报某一条线时也会带出无关枝节。

### 2.3 生命周期与结项归档节奏不同
- 项目中同时存在**常青主干**（如年度产品路线图、系统架构演进）与**阶段性战役**（如专项调研、版本冲刺、线上问题复盘）。
- 拆分为独立图谱后，已结项或长期搁置的专项图谱可以自然沉淀，不再占据日常主图的视觉与结构空间；在周报汇总（`tchain activity`）中，时间窗内无变化的旧图谱会自动收敛为总览表中的一行，不展开空段落、不消耗额外 token。

### 2.4 AI 上下文信噪比与多 Agent 并行冲突隔离
- `get_graph_overview`、`get_node_context`、`search_nodes` 均以单图为边界。按主题拆图后，外部 Agent 拿到的结构上下文天然聚焦、token 开销更低。
- 多个 Agent（或同一用户在不同终端会话中）并行推进不同需求时，分别向不同 `.tgraph.json` 提交 Patch，可避免频繁碰撞同一份 `baseHash`（`409 STALE_BASE`），待审 Patch 队列也按图清晰隔离。

### 2.5 化解“唯一位置原则”下的公共知识复用
- 单图谱内遵守**唯一位置原则**（一个节点只出现在一个位置）。但在项目级视角下，某些公共技术调研或基建选型（如“模型吞吐与成本评测”“数据源合规结论”）会被多个业务需求同时引用。
- 将公共调研沉淀为独立图谱，多个业务图谱即可按需引用其结论，既不破坏单图唯一位置原则，也不必复制粘贴节点。

---

## 3. 核心架构边界（不变的底线）

在演进多图谱及跨图引用能力时，依然严格遵守 `tchain` 的极简架构公理，**明确守住以下边界**：

1. **图谱之间保持文件级独立，不引入“跨图逻辑边”**：
   - `validate`、`apply`、`diff`、`project`、`focus`、`compileContext` 与 ELK 布局始终是**单图纯函数**，不因引入跨图引用而把系统变成跨文件全局图数据库。
2. **跨图关系定义为“导航引用 / 只读视图联动”，而非“跨图写入耦合”**：
   - 引用方图谱不修改被引用图谱的数据，被引用图谱损坏或删除时只降级为告警/提示，绝不阻塞主图校验与渲染。
3. **坚持本地可移植与 Git 友好**：
   - 图谱间引用必须使用工作区内稳定标识（如 `graphId` / 相对路径），**绝不硬编码本地端口 URL**（`tchain serve` 端口在冲突时会自动递增，且跨机器协作时端口不固定）。

---

## 4. 多图谱（+ 跳转引用）可实现的四大组织范式

基于单工作区多图谱，并辅以“节点引用并跳转到目标图谱（及目标节点）”的能力，可以在项目中按需组合出四种清晰的组织范式：

```mermaid
flowchart TB
    subgraph P1["范式 1：主图总览 + 专项子图谱（总-分星型）"]
        M["主图：项目全景 / 路线图"] -.引用与进度联动.-> S1["子图：需求 A（如公告管道）"]
        M -.引用与进度联动.-> S2["子图：需求 B（如新闻分析）"]
        M -.引用与进度联动.-> S3["子图：需求 C（如回测引擎）"]
    end

    subgraph P2["范式 2：平行需求库（扁平组合）"]
        F1["需求图谱 A"]
        F2["需求图谱 B"]
        F3["需求图谱 C"]
        ACT["tchain activity 跨图周报总览"]
        F1 --> ACT
        F2 --> ACT
        F3 --> ACT
    end

    subgraph P3["范式 3：迭代接力链（时间切片）"]
        E1["Phase 1 / Q3 图谱"] -.起点引用结项结论/搁置项.-> E2["Phase 2 / Q4 图谱"]
        E2 -.起点引用结项结论/搁置项.-> E3["Phase 3 / Q1 图谱"]
    end

    subgraph P4["范式 4：业务图 + 公共调研库（网状参考）"]
        B1["业务图谱 A"] -.引用结论节点.-> R1["公共调研：模型与算力评测"]
        B2["业务图谱 B"] -.引用结论节点.-> R1
        B2 -.引用结论节点.-> R2["公共调研：外部数据源评估"]
    end
```

### 4.1 范式一：主图总览 + 专项子图谱（Hub-and-Spoke / 总-分结构）

- **结构描述**：
  - 工作区维护一张轻量**主图**（如 `project-overview.tgraph.json`），聚焦项目全貌：核心 `goal`、顶层 `decision`、`milestone` 以及各大需求的入口节点。
  - 当某个需求体量增大（例如超过 20~30 个节点，或拥有独立的调研/决策/排期闭环）时，将其拆分为独立**子图谱**（如 `announcement-pipeline.tgraph.json`），在主图对应节点上保留指向该子图谱的引用。
- **典型工作流**：
  - **日常推进**：直接进入专项子图谱展开工作态/焦点态；
  - **项目统筹与汇报投屏**：打开主图查看全貌；领导追问某个大需求细节时，点击入口节点**直接下钻跳转到对应子图谱**（体验上等同于“跨文件级的双击钻入”），汇报完一键退回主图。
- **核心挑战**：
  - 若主图节点与子图谱之间毫无状态联动，主图入口节点的状态与进度很快就会过时（需要人工双写维护）。因此该范式高度依赖**父图对子图谱进度的只读实时可见性**。

### 4.2 范式二：平行需求库（Flat Portfolio）

- **结构描述**：
  - 不强行维护统一总图，每个独立需求、专题或问题单各占一张平行的 `.tgraph.json`；
  - 顶栏图谱选择器充当工作区目录，跨图全景通过 `tchain activity`（不指定 `graphId`）自动汇总为「工作区总览表 + 有变化图谱明细」。
- **适用场景**：多需求并行推进、彼此逻辑依赖较弱的项目。这是当前 `tchain` 无需任何扩展即可零成本落地的范式。

### 4.3 范式三：迭代接力链（Epoch / 阶段切片）

- **结构描述**：
  - 按季度、大版本或大阶段切分图谱（如 `v1-mvp.tgraph.json` → `v2-scale.tgraph.json`）；
  - 新阶段图谱的起点 `goal` 或背景节点引用上一阶段的最终 `milestone` 结论或遗留 `parked` 节点。
- **适用场景**：长周期演进项目，既防止单图变成无限增长的“编年史”，又保留了可一键回溯的历史决策血缘与避坑记忆。

### 4.4 范式四：业务图谱 + 公共调研库（Reference Mesh）

- **结构描述**：
  - 将跨多个业务线复用的技术选型、成本基线、数据源评测沉淀为独立参考图谱；
  - 各业务需求图谱的节点直接引用参考图谱中的具体结论节点（`graphId#nodeId`），需要复核数据时一键跳转查阅。
- **适用场景**：多条业务线共享底层基础设施调研或公共技术约束的团队/个人项目。

---

## 5. 范式选型建议

| 项目特征 | 推荐范式 | 拆图判断参考 |
| :--- | :--- | :--- |
| 单一明确目标、总节点 < 80 | **单图谱 + 容器钻入** | 优先用单图容器，避免过早拆图割裂依赖边 |
| 多条并行需求、彼此依赖弱 | **范式二：平行需求库** | 一个独立目标（`goal`）一张图，用周报做跨图汇总 |
| 项目大而全，既要总览又要深挖大需求 | **范式一：主图总览 + 子图谱** | 某节点展开后自成闭环（>20~30 节点或独立汇报对象）时拆子图 |
| 项目跨多季度持续迭代 | **范式三：迭代接力链** | 大阶段结项后封板旧图，新图起点引用旧图里程碑 |
| 存在高频复用的跨需求技术调研 | **范式四：业务图 + 公共调研库** | 同一调研结论被 ≥2 个独立图谱依赖时抽出为独立参考图 |

---

## 6. 联合设计方案总览（子能力 A + 子能力 B）

核对本地架构现状，后端 `GET /api/graphs` 已返回工作区内全部图谱的 `GraphSummaryItem`（含 `title`、`valid`、`counts`、`focusActiveIds`、`focusNextIds`、`pendingPatchCount`、`hasExternalChange`），且 SSE 会在任意图谱变更时推送 `graph:updated`。

因此，本规范将两项互补能力合并落地，在不破坏 `@tchain/core` 单图纯函数边界的前提下，形成「**门户可见 → 一键下钻 → 保持视图 → 原路返回**」的闭环：

- **子能力 A（跳转的低摩擦性）**：在节点上引入一等可选字段 `linkedGraph`，支持卡片门户入口单击、叶子节点双击直跳、节点级锚点定位、跨图返回栈面包屑、浏览器 URL / History 路由同步以及汇报态无缝衔接。
- **子能力 B（父图对子图谱的进度可见性）**：父图节点保留自身显式 `status`，前端通过工作区实时 `GraphSummaryItem` 在卡片与 Inspector 中只读叠加子图谱进度条与状态计数，并对显著的状态背离给出温和提醒，同时支持一键显式同步状态（走标准 `ops` 管线）。

---

## 7. 数据模型、规范化与校验（`@tchain/core`）

### 7.1 Schema 扩展（保持 `schemaVersion: 1` 向后兼容）

在 `packages/core/src/schema.ts` 新增 `LinkedGraphSchema`，并作为可选字段加入 `NodeSchema` 与 `NodePatchSetSchema`：

```ts
export const LinkedGraphSchema = z
  .object({
    graphId: z.string().regex(GRAPH_ID_REGEX, "Invalid linked graphId format"),
    nodeId: z.string().regex(NODE_ID_REGEX, "Invalid linked nodeId format").optional(),
    label: z.string().min(1).optional() // 可选入口短文案；省略时优先显示目标图谱 title，兜底 graphId
  })
  .strict();

export type LinkedGraph = z.infer<typeof LinkedGraphSchema>;
```

- `NodeSchema` 新增 `linkedGraph: LinkedGraphSchema.optional()`；
- `NodePatchSetSchema` 新增 `linkedGraph: LinkedGraphSchema.nullable().optional()`，支持 `update_node` 设置、`set: { linkedGraph: null }` 或 `unset: ["linkedGraph"]` 清除；
- `NODE_CONTENT_FIELDS` 追加 `"linkedGraph"`，使修改/清除关联子图谱自动纳入 `updatedAt` 刷新、`diffGraphs`、Patch `before` 冲突比对及 Undo/Redo `inverse` 还原；
- 同步重新导出 `.thoughtchain/tgraph.schema.json`。
- **单节点引用策略**：一个节点至多绑定 1 个 `linkedGraph`（代表该节点的子图谱门户，1:1 绑定进度展示）；若未来出现单节点引用多张外部参考图谱的需求，保留通过 `attachments` 扩展的演进空间，不与 `linkedGraph` 冲突。

### 7.2 规范化序列化（`canonicalize`）

- 节点字段固定顺序更新为：  
  `id, parentId, type, title, status, statusNote, description, conclusion, metrics, attachments, linkedGraph, report, createdAt, updatedAt, statusChangedAt`
- `linkedGraph` 内部字段顺序固定为：`graphId, nodeId, label`；省略空字符串字段。

### 7.3 校验规则（`validateGraph`）

遵循**“格式错误拒绝写入，跨图存在性问题仅发 `warning` 不阻断主图保存”**原则：

- **Error（拒绝写入）**：
  - `linkedGraph` 不符合 `LinkedGraphSchema`（如 `graphId` / `nodeId` 格式非法、含未知字段）。
- **Warning（允许写入并在 UI 提示）**：
  - `ValidateOptions` 新增可选回调，由服务端 / CLI 注入（离线单图调用时可省略）：
    ```ts
    export interface LinkedGraphCheckResult {
      exists: boolean;
      valid: boolean;
      hasNode?: (nodeId: string) => boolean;
    }

    export interface ValidateOptions {
      fileExists?: (posixPath: string) => boolean;
      resolveLinkedGraph?: (graphId: string) => LinkedGraphCheckResult;
    }
    ```
  - `SELF_LINKED_GRAPH`：`linkedGraph.graphId === graph.id`（自指本图；提示同图内导航建议直接使用容器钻入或连边）；
  - `MISSING_LINKED_GRAPH`：`resolveLinkedGraph` 返回 `exists: false`（目标图谱不存在）；
  - `INVALID_LINKED_GRAPH`：`resolveLinkedGraph` 返回 `exists: true, valid: false`（目标图谱存在但当前校验失败）；
  - `MISSING_LINKED_NODE`：目标图谱有效，但指定 `linkedGraph.nodeId` 不存在。

---

## 8. 子能力 B：父图对子图谱的进度可见性

### 8.1 服务端聚合增强（`GraphSummaryItem`）

在 `packages/server/src/store.ts` 的 `GraphSummaryItem` 中补充两项纯只读派生字段，随 `GET /api/graphs` 一次性下发：

- `derivedStatus?: Status`：按 PRD §5.3.1 相同的优先级对图谱有效叶子状态做汇总（`active` → `blocked` → `todo` → 终态按 `done` / `parked` / `discarded`；空图则省略）；
- `lastUpdatedAt?: string`：图谱内所有节点 `updatedAt` / `statusChangedAt` / `createdAt` 的最大值（用于 Inspector 展示子图谱最近活跃时间）。

当工作区任意图谱发生变更、出错或被删除时，SSE 推送 `graph:updated` / `graph:error` / `graph:removed` / `patches:updated` / `external:changed`，前端刷新 `graphs` 摘要列表，父图卡片上的子图谱进度即自动实时更新。

### 8.2 进度统计口径

基于目标图谱的 `GraphSummaryItem.counts`（均为有效状态叶子计数）：

- **有效任务总数**：`effectiveLeafTotal = counts.leafTotal - counts.discarded`（已否决的避坑方案不计入分母，避免拉低完成率）；
- **完成度**：当 `effectiveLeafTotal > 0` 时展示 `done / effectiveLeafTotal` 与轻量进度条；当 `effectiveLeafTotal === 0` 时不绘制进度条，仅展示状态徽标；
- **关键活跃信号**：按需精简展示 `active`（进行中）、`blocked`（阻塞）、`done/total`（完成比），确保卡片信息密度克制。

### 8.3 父节点状态与子图谱状态的关系（只读叠加 + 冲突轻提醒）

1. **父节点 `status` 保持显式独立**：子图谱状态绝不自动覆写父图 JSON 中的 `status`，单图 `validate` / `focus` / `activity` 仍保持 100% 离线自洽。
2. **状态背离轻提醒规则**（仅当目标图谱有效且父节点有效状态**不是** `parked` / `discarded` 时触发——显式搁置/否决视为管理层有意覆盖，不报冲突）：
   - 父节点为 `done`，但子图谱仍有 `active > 0 || blocked > 0 || todo > 0` → 提示「子图谱仍有未完成事项」；
   - 父节点为 `todo`，但子图谱已有 `active > 0 || done > 0` → 提示「子图谱已启动推进」；
   - 父节点为 `active`，但子图谱 `effectiveLeafTotal > 0` 且已全部 `done`（无 `active / blocked / todo`） → 提示「子图谱已全部完成」；
   - 父节点非 `blocked`，但子图谱 `blocked > 0 && active === 0` → 提示「子图谱当前处于阻塞态」。
3. **显式同步辅助（Inspector）**：在工作态/焦点态的 Inspector 子图谱卡片中，当存在上述状态背离时，提供轻量按钮「同步状态为 `<derivedStatus>`」；点击后提交标准 `update_node` op 落盘，可正常撤销。

### 8.4 卡片与汇报态视觉分级

| 场景 | 展示内容 | 隐藏内容 |
| :--- | :--- | :--- |
| **工作态 / 焦点态** | 子图谱门户条（图标 + 目标标题/自定义 `label` + 迷你进度条 + `🔥 / 🚧 / ✅` 关键计数 + `↗`）；若有目标缺失/损坏显示灰态警示；若有待审 Patch 或状态背离显示轻角标 | — |
| **汇报态（投屏）** | 清爽的子图谱门户条：图标 + 标题 + 高信噪比进度（如 `6/10 完成`、进行中/阻塞胶囊）+ `↗` | 隐藏待审 Patch 数、外部变更提示与状态背离草稿提醒，保持大屏整洁 |
| **目标图谱缺失 / 损坏** | 灰态/警示态门户条（`目标图谱缺失` / `目标图谱存在错误`），悬浮显示 `graphId` 与原因 | 禁用无效进度条；点击时 toast 提示原因而不崩溃 |

> **布局高度估算**：`packages/web/src/layout/sizing.ts` 的 `estimateNodeSize` 需为携带 `linkedGraph` 的节点卡片预留门户条高度（工作态约 `+38px`，汇报态约 `+44px`），避免 ELK 首次布局后频繁触发二次 ResizeObserver 补高跳动。

---

## 9. 子能力 A：低摩擦跨图跳转与路由导航

### 9.1 卡片与 Inspector 跳转入口

- **叶子节点绑定 `linkedGraph`**：
  - 卡片底部渲染子图谱门户条，**单击门户条直接跳转**；
  - **双击叶子节点卡片直接跳入子图谱**（与双击容器钻入的肌肉记忆完全统一）。
- **容器节点绑定 `linkedGraph`**：
  - 展开态容器头部右侧增加紧凑的「子图谱 ↗」徽标按钮（带简短进度计数），单击跳转；
  - **双击容器仍保留“容器下钻”语义**，避免与现有容器钻入冲突；
  - 折叠态容器卡片底部同样渲染子图谱门户条，单击门户条跳转，双击仍触发容器钻入。
- **Inspector 抽屉**：
  - 详情区展示「关联子图谱」信息卡：目标图谱标题、`graphId`（及可选锚点 `nodeId`）、状态分布条、最近更新时间、背离提醒，并提供显眼的「打开子图谱 ↗」按钮；
  - 编辑态（工作态/焦点态）支持配置、修改和清除 `linkedGraph`（工作区图谱下拉选择器 + 可选目标 `nodeId` 输入 + 可选入口 `label` 输入）。

### 9.2 跨图返回栈与顶栏面包屑

在前端 Zustand store 中维护跨图导航栈 `graphNavStack`（最大深度 20，防止循环引用导致栈无限增长）：

```ts
export interface GraphNavEntry {
  graphId: string;
  graphTitle: string;
  fromNodeId: string;
  fromNodeTitle: string;
  drillRoot: string | null;
}
```

- **入栈**：通过节点卡片或 Inspector 触发跨图跳转时，将当前来源快照压入 `graphNavStack`；
- **展示**：当 `graphNavStack.length > 0` 时，顶栏面包屑最左侧显示紧凑返回胶囊：`← 返回「<graphTitle> · <fromNodeId>」`（多级跳转时悬浮 tooltip 显示完整来源链）；
- **返回**：点击返回胶囊（或按下快捷键 `Alt + Left`）弹出栈顶，切回来源图谱、恢复来源 `drillRoot`、选中 `fromNodeId` 并滚动居中；
- **清空**：用户通过顶栏**图谱选择器主动切换图谱**时清空 `graphNavStack`（视为开始独立浏览，而非下钻）；
- **视图继承**：跨图跳转与返回均**保持当前 `view` 不变**（尤其是汇报态投屏时，从主图点进子图、再退回主图，全程保持汇报态不穿帮）。

### 9.3 目标 `nodeId` 定位

当 `linkedGraph.nodeId` 存在且跳入目标图谱加载完成后：
1. 若目标 `nodeId` 在目标图中存在：
   - 若该节点被折叠祖先容器收起，自动将路径上的祖先容器从当前视图的 `collapsed` 集合中展开；
   - 若目标节点不在当前 `drillRoot` 子树内，重置 `drillRoot = null`；
   - 选中该节点并平滑平移居中画布（复用现有定位机制）。
2. 若目标 `nodeId` 在目标图中不存在：正常打开目标图谱全图，并弹出轻量 toast 提示 `目标节点 <nodeId> 不存在，已定位至图谱根视图`。

### 9.4 浏览器 URL 与 History 同步

- **URL 查询参数规范**：
  `?graph=<graphId>[&node=<nodeId>][&drill=<drillRoot>][&view=<workspace|focus|report>]`
  （默认 `view=workspace`、空 `node` 与空 `drill` 时可省略，保持地址栏简洁。）
- **历史记录策略**：
  - 跨图跳转、顶栏切换图谱、点击返回胶囊：调用 `window.history.pushState`；
  - 同图内普通点选节点、展开/折叠容器：调用 `window.history.replaceState`（避免污染浏览器后退栈）；
  - 监听 `popstate`：支持浏览器原生前进 / 后退键在图谱与节点间切换；
  - 首次加载 / 刷新页面：优先解析 URL 参数恢复 `graph`、`view`、`drill`、`node`；若 URL 中 `graph` 不存在，平滑回退到工作区首张有效图谱并给出轻提示。

---

## 10. AI 上下文（`compileContext`）与 MCP 协同

1. **`compileContext`（`packages/core/src/context.ts`）**：
   - `ContextNodeSummary` 与 `ContextNeighbor` 新增可选字段 `linkedGraph?: LinkedGraph`；
   - Markdown 输出中：
     - 在「⑤ 当前任务与邻接节点」的目标节点详情下，若存在 `linkedGraph`，增加一行明确引导：
       `- 关联子图谱：\`<graphId>\`（锚点：\`<nodeId>\`）— 可调用 \`get_graph_overview("<graphId>")\` 或 \`get_node_context("<graphId>", "<nodeId>")\` 获取子图详情`（无 `nodeId` 时省略锚点与后半句）；
     - 决策来路、邻接节点或子节点存在 `linkedGraph` 时，行内附注 `[子图谱: <graphId>]`（有 `nodeId` 时为 `[子图谱: <graphId>#<nodeId>]`）；
   - 轻量 MCP 锚点编译函数 `compileNodeAnchor` 同步保留上述 `linkedGraph` 字段与行内标注（详见 [AI 上下文复制 & MCP 变更协作优化](./ai-context-and-mcp.md)）。
2. **MCP 工具（`packages/server/src/mcp.ts`）**：
   - `get_graph_overview` 输出节点概览时保留 `linkedGraph` 字段（如有），便于 Agent 在浏览主图时发现可下钻的子图谱；
   - `get_nodes` 批量读取原始节点时完整返回 `linkedGraph` 原始字段（支持在 `fields` 中显式筛选）；
   - `propose_graph_patch` 自动支持通过 `add_node` / `update_node` 设置或清除 `linkedGraph`，并执行 §7.3 的工作区级 `resolveLinkedGraph` 校验返回对应 warning；
   - `list_graphs` 同步返回新增的 `derivedStatus` 与 `lastUpdatedAt`。

---

## 11. 测试与验收标准

### 11.1 `@tchain/core` 单元测试
- [x] **Schema 与规范化**：合法 `linkedGraph`（含/不含 `nodeId`、`label`）通过校验；非法 `graphId` / `nodeId` 或多余字段报 `SCHEMA_ERROR`；`canonicalize` 保持字段顺序稳定且幂等；
- [x] **`apply` / `diff` / 时间戳**：`update_node` 设置、修改、清除（`null` / `unset`）`linkedGraph` 正确刷新 `updatedAt`，生成可精确还原的 `inverse` ops，`diffGraphs` 能准确识别 `linkedGraph` 变化；
- [x] **跨图校验警告**：`SELF_LINKED_GRAPH`、`MISSING_LINKED_GRAPH`、`INVALID_LINKED_GRAPH`、`MISSING_LINKED_NODE` 均输出 `level: "warning"` 且不使 `validation.ok` 变 `false`；
- [x] **`compileContext`**：目标节点与邻接节点带 `linkedGraph` 时，Markdown 与 JSON 输出均包含预期子图谱引用提示。

### 11.2 `@tchain/server` 集成测试
- [x] `GET /api/graphs` 与 MCP `list_graphs` 返回 `derivedStatus` 与 `lastUpdatedAt`，且子图谱更新后立即反映；
- [x] `tchain validate`、`WorkspaceStore`、`propose_graph_patch` 正确注入 `resolveLinkedGraph`，对缺失图谱/节点给出 warning；
- [x] MCP `get_graph_overview` 透出节点 `linkedGraph`。

### 11.3 `@tchain/web` 交互与端到端验收
- [x] **卡片与进度可见性**：主图节点绑定子图谱后，卡片显示子图谱门户条、完成度进度条与状态计数；在另一标签页/CLI/Patch 更新子图谱后，父图卡片进度经 SSE 实时刷新（单次实测 ~328ms，覆盖边界见 §13）；
- [x] **状态背离提醒与一键同步**：父节点状态与子图谱实际进度背离时出现轻提醒（`parked` / `discarded` 不误报）；在 Inspector 点击一键同步可落盘并支持 `Ctrl+Z` 撤销；
- [x] **低摩擦跳转与双击语义**：单击门户条跳转；叶子节点双击直接跳入子图谱；容器节点双击仍执行容器下钻、点击头部按钮跳入子图谱；
- [x] **锚点定位与返回栈**：带 `nodeId` 跳转自动展开折叠容器并居中高亮；点击顶栏「← 返回」恢复来源图谱、钻入层级与原节点选中态；
- [x] **URL 与浏览器历史**：跳转后地址栏同步 `?graph=...&node=...`，刷新页面保持当前位置，浏览器前进/后退键正常切换；
- [x] **汇报态投屏一致性**：汇报态从主图跳入子图谱及返回全程保持汇报态，且隐藏待审 Patch 与背离草稿提示（系统级全屏由用户补充验证通过）；
- [x] **异常降级**：目标图谱不存在或损坏时，卡片显示灰态警示，点击弹出提示且不崩溃。

## 12. 实施记录（2026-12-01）

- 已实现 §7–§10：Schema / 规范化 / 四类 warning、工作区进度摘要、节点门户与 Inspector 配置、显式状态同步与撤销、跨图返回栈、URL / History、汇报态继承、AI 上下文与 MCP 输出。
- 新增 `packages/{core,server,web}/test/linkedGraph.test.ts` 的 42 项测试，覆盖引用变更与冲突、有效叶子统计、工作区校验、SSE 事件、异常降级、路由恢复、返回栈与异步加载竞态；全量 153 项测试、类型检查和生产构建已通过。
- 实际浏览器抽查通过：门户布局、状态同步与撤销、汇报态跳入任务锚点及返回、浏览器前进 / 后退与刷新恢复、刷新后的返回链、`Alt + Left` 返回、叶子双击跨图、容器双击钻入与缺失图谱点击提示；使用独立临时工作区，未改动业务图谱。
- 汇报态锚点定位通过单图投影的临时 `revealNodeIds` 展示目标，不改写节点 `report` 字段，也不切换视图。
- 工作区引用按稳定 `graphId` 解析，支持文件改名；目标变更后重新计算引用 warning，循环引用不递归加载。
- §11.3 保留为用户实测验收清单，尤其是多窗口实时刷新、500ms 时延和完整投屏流程。

## 13. 内部浏览器补充验收（2026-12-01）

- 使用独立临时工作区和内部浏览器双标签页完成端到端补测：12 组内部浏览器验证通过，系统级全屏经用户补充验证正常；1 项既有布局问题移交独立 fix，不计入本 feature 失败；详见 [测试报告与复现夹具](../testing/multi-graph-2026-12-01/测试报告.md)。本轮没有修改产品代码或业务图谱。
- 跨图门户、叶子/容器双击、锚点展开、来源钻入恢复、URL/刷新/浏览器历史、汇报态往返、状态同步与撤销、异常降级及 AI/MCP 链路通过。双标签页进度刷新单次观测约 328ms，不代表负载下的时延保证。
- 用户确认标题挤压为早先已存在的布局问题，非本 feature 引起，不由本 feature 负责。原 MG-E2E-01 移交 [独立 fix：窄容器标题被挤压为竖排](../fixes/container-title-squeezed.md)。
- 系统级全屏由用户于 2026-12-01 补充验证正常 ✅，该待验证项已闭环；内部浏览器验证来源与用户验证来源分别记录。§11.3 其余项目保留原有覆盖边界，不扩大用户本次确认范围。

