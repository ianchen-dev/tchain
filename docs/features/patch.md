# 变更提案（Patch）审查与生命周期管理功能规范

含 `recordPlan` 的提案另见 [N12 联合审阅](decision-records-review.md)。记录与图操作共用一份提案和一次审阅，允许纯记录，按实施组校验选择。

> **文档状态**：§1–§10 已实现并验收通过（含审阅焦点模式与【变更详情】分栏全量 Diff 升级，39 文件 280 项测试、类型检查、生产构建及浏览器实测通过）。验收记录见 [多待审提案治理验收](../testing/patch-governance-2026-12-02/README.md)。  
> **更新日期**：2026-12-14  
> **关联主文档**：[思维链决策工作台-PRD.md](../思维链决策工作台-PRD.md)（v1.7）  
> **相关规范**：[周报自动生成（Activity）](./weekly-report.md) ｜ [多图谱与跨图跳转引用（Linked Graph）](./multi-graph.md) ｜ [执行排期辅助与外挂剧本（Execution Plan Brief）](./execution-plan.md)

---

## 1. 背景与架构定位

### 1.1 为什么采用「提案审查（Patch-Only Mutation）」而非直接写图？

`tchain` 的核心价值在于将思维链图谱（`.tgraph.json`）沉淀为可信的“外置大脑”。在人机协作中，如果允许外部 AI Agent 直接覆写图谱文件，会带来三类不可控风险：
1. **静默覆盖**：Agent 基于过时上下文提交修改，意外抹掉用户刚刚在工作台微调的状态、结论或连线；
2. **整批绑架**：AI 一次提出 10 条改动，其中 8 条合理、2 条偏离意图，用户无法局部采纳；
3. **语义损坏**：非法 `parentId` 成环、悬空边、非 `revises` 环或越界附件路径直接污染真源。

因此，Patch 机制作为主 PRD **公理 4（一切写入皆为 ops）** 与 **公理 5（AI 协作三道信任防线）** 的核心承载，确立了以下不变原则：

- **MCP 只提供提案写入**：MCP Server 仅暴露 `propose_graph_patch` 作为唯一写入类工具，**绝不提供直接修改 `.tgraph.json` 的工具**；
- **前置完整校验**：提案入库前即执行全量 Schema 与图语义校验，错误返回带 `code / path / opIndex / hint` 的结构化诊断供 Agent 自修正；
- **人机解耦的审阅落盘**：提案落盘于 `.thoughtchain/patches/`，通过文件监听与 SSE 实时推送到 Web 工作台，由用户在画布预览 Diff、按依赖联动勾选后确认应用或驳回；
- **版本回退双向联动**：版本历史回退与 Patch 队列保持状态同步——回退到某提案应用之前的版本时，被撤销的提案会**自动恢复至 Patch 区待审**（保留原 ID 与完整内容），支持调整勾选后再次应用或驳回；反向回退时亦可准确还原其历史应用态。

### 1.2 端到端协作流

```mermaid
flowchart LR
    A["外部 Agent / CLI / HTTP<br/>propose_graph_patch"] -->|"1. 全量校验 + 推导 before / deps"| P[".thoughtchain/patches/<br/><id>.patch.json (pending)"]
    P -->|"2. chokidar + SSE<br/>patches:updated"| W["Web 工作台<br/>顶栏徽章 & 横幅提示"]
    W -->|"3. 进入审阅抽屉<br/>画布高亮 + 依赖联动勾选"| U["用户审查决策"]
    U -->|"4a. 应用全部/部分勾选"| AP["统一写入管线<br/>写锁 → 重校验 → 留快照 → 落盘"]
    U -->|"4b. 驳回提案"| RJ["状态置为 rejected<br/>归档至 patches/archive/"]
    AP -->|"5. 记录 application.beforeRev<br/>状态置为 applied / partially_applied"| AR[".thoughtchain/patches/archive/"]
    H["版本历史回退<br/>rollback(rev)"] -.->|"6a. 回退至应用前版本<br/>同步恢复至 Patch 区待审"| P
    H -.->|"6b. 反向回退至应用后版本<br/>还原历史应用态"| AR
```

---

## 2. 数据模型、文件存储与状态机

### 2.1 本地存储目录与 Git 边界

```text
<workspace>/
└── .thoughtchain/
    ├── .gitignore                                         # 忽略 patches/archive/、history/、.lock 等运行态文件
    ├── .lock                                              # 工作区写锁（proper-lockfile，过期回收 15s）
    ├── graphs/
    │   └── <graphId>.tgraph.json                          # 唯一语义真源（入 Git）
    ├── patches/
    │   ├── 20261201-182030-codex-patch-b72a.patch.json    # 待审 Patch（state: "pending"）
    │   └── archive/                                       # 已应用 / 部分应用 / 已驳回归档（默认保留最近 100 份）
    └── history/
        └── <graphId>/
            ├── index.json                                 # 历史版本索引（含 appliedPatches 快照；默认保留最近 50 份）
            └── rev-0001.json                              # 完整图谱快照
```

- **常量上限**（定义于 `packages/server/src/storage.ts`）：
  - `MAX_ARCHIVED_PATCHES = 100`：归档目录超出上限时按文件名时间序滚动清理最旧归档；
  - `MAX_HISTORY_REVS = 50`：单图历史快照超出上限时滚动淘汰最旧快照。
- **Git 策略**：`.thoughtchain/.gitignore` 忽略 `patches/archive/` 与 `history/`，但**不忽略待审目录 `patches/`**，便于跨终端或暂存未审阅提案。

### 2.2 Patch ID 与文件 Schema（`@tchain/core`）

#### 提案 ID 生成规则
`generatePatchId(author, title)` 生成全局可读且按时间有序的文件标识：

```text
YYYYMMDD-HHmmss-<authorSlug>-<titleSlug>-<4位随机十六进制>
```
示例：`20261201-182030-codex-cost-est-b72a`，对应文件名 `<id>.patch.json`（`authorSlug` / `titleSlug` 清洗为小写 ASCII 字母数字短横线，最长 24 字符，空时回退为 `agent` / `patch`）。

#### Patch 文件结构（`PatchFileSchema`）

```ts
export const PatchStateSchema = z.enum([
  "pending",
  "applied",
  "partially_applied",
  "rejected",
  "superseded"
]);

export const PatchFileSchema = z.object({
  id: z.string().min(1),
  graphId: z.string().regex(GRAPH_ID_REGEX),
  baseHash: z.string().min(1),            // propose 时目标图谱的规范化 sha256 哈希
  author: z.string().min(1),              // 提交者标识（MCP 默认 "mcp-agent"，CLI 默认 "cli"）
  title: z.string().min(1),
  rationale: z.string(),
  createdAt: z.string().optional(),       // ISO 8601 UTC
  state: PatchStateSchema,
  supersedes: z.array(z.string().min(1)).optional(),
  supersededBy: z.string().min(1).optional(),
  supersededAt: z.string().optional(),
  // 提案首次/最近一次应用时记录应用前快照版本与终态；
  // 回退使其恢复为 pending 时保留该字段，用于反向回退准确还原历史应用态。
  application: z.object({
    beforeRev: z.number().int().positive(),
    state: z.enum(["applied", "partially_applied"])
  }).optional(),
  ops: z.array(PatchOpSchema),            // 5 种原子操作 + 服务端自动生成的 before 与 deps
  diagnostics: z.array(DiagnosticSchema)  // 校验警告及归档清理告警（如 PATCH_CLEANUP_FAILED）
});
```

- **支持的 5 种原子操作**（与主 PRD §7.2 完全同源）：
  `add_node`、`update_node`、`remove_node`、`add_edge`、`remove_edge`；
- **每条 `PatchOp` 的扩展元数据**：
  - `before?: Record<string, unknown>`：propose 时由服务端按当前模拟图自动写入，用于 Diff 前后对比与过时基线冲突检测；
  - `deps?: number[]`：propose 时由服务端自动推导的同提案内前置操作索引（0-based），用于 UI 依赖联动勾选与冲突级联传播。

### 2.3 历史索引扩展（`HistoryEntry`）

为支撑精确的版本回退与反向回退状态还原，`HistoryEntry` 记录该快照时刻图谱已生效的提案清单：

```ts
export interface HistoryEntry {
  rev: number;
  at: string;
  source: "patch" | "external" | "manual" | "rollback" | "cascade_delete" | "manual_checkpoint";
  title: string;
  counts: OpSummaryCounts;
  hash: string;
  /** 该历史快照对应的已应用提案状态列表；旧版历史索引中可缺省。 */
  appliedPatches?: { id: string; state: "applied" | "partially_applied" }[];
}
```

### 2.4 Patch 生命周期状态机

```mermaid
stateDiagram-v2
    [*] --> pending : propose_graph_patch / CLI / HTTP
    pending --> applied : 应用全部 ops
    pending --> partially_applied : 仅应用部分 ops（UI 取消部分勾选 / CLI --only）
    pending --> rejected : 驳回提案
    pending --> superseded : 新提案通过 supersedes 显式替代并归档

    applied --> pending : 版本回退至应用前快照（保留原 ID、内容与 application）
    partially_applied --> pending : 版本回退至应用前快照（保留完整原始 ops）

    pending --> applied : 再次全量应用 / 反向回退至全量应用后快照
    pending --> partially_applied : 再次部分应用 / 反向回退至部分应用后快照

    applied --> partially_applied : 回退至历史部分应用快照
    partially_applied --> applied : 回退至历史全量应用快照

    rejected --> rejected : 版本回退不影响已驳回提案
    superseded --> superseded : 版本回退不复活已替代旧案
```

> 注：`superseded` 为已实现的终态，替代元数据与回退不变式见 §10.2。

---

## 3. 提案预处理、依赖联动与轻量 Rebase（`@tchain/core`）

核心纯函数均位于 `packages/core/src/patch.ts`，前端、CLI、HTTP 与 MCP 共享同一实现。

### 3.1 提案预处理（`preparePatchOps`）

提交提案时（`ops` 不能为空，否则返回 `EMPTY_OPS`），在工作区写锁内针对当前已校验图谱执行 `preparePatchOps(baseGraph, rawOps, options)`：

1. **前置全量校验**：直接调用统一变更管线 `applyOps(baseGraph, rawOps, { fileExists, resolveLinkedGraph })`，校验失败即抛出 `ApplyError` 并拒绝写入，返回完整 `diagnostics`；
2. **逐条模拟与 `before` 采集**（按顺序模拟，后续操作可引用前面新增节点）：
   - `update_node`：记录 `set` 与 `unset` 涉及的所有字段原值（未设置记为 `null`）；含 `after` 时记录原前驱兄弟 ID；
   - `remove_node`：记录被删节点的 `{ title, type, status, parentId }` 摘要；
   - `add_edge` / `remove_edge`：记录原边是否存在及其 `kind`（`{ exists: true, kind }` 或 `{ exists: false }`）；
3. **自动推导提案内操作依赖 `deps`**（0-based 排序数组）：
   - `add_node`：依赖创建其 `parentId` 的操作、创建其 `after` 兄弟节点的操作，以及同节点此前操作；
   - `update_node`：依赖同节点此前操作，以及创建新 `parentId` 或新 `after` 锚点的操作；
   - `remove_node`：依赖同节点此前操作；
   - `add_edge`：依赖创建 `source` / `target` 端点的操作，以及同边此前操作；
   - `remove_edge`：依赖同边此前操作；
4. **统计摘要 `summarizeOps`**：计算 `totalOps`、`addedNodes`、`updatedNodes`、`removedNodes`、`statusChanges`、`addedAttachments`、`addedEdges`、`removedEdges`。

> **节点时间戳约定**：Agent 提交提案时无需在 `ops` 中填写 `createdAt` / `updatedAt` / `statusChangedAt`；`diff` 与 `before` 冲突比对均仅比对语义字段，节点时间戳在用户最终确认应用时由统一管线自动注入 UTC `now` 维护。

### 3.2 依赖联动勾选与部分应用

为防止局部勾选导致悬空边或孤儿子节点，提供确定性联动函数：

- **`getTransitiveDeps(ops, index)`**：向上收集全部传递依赖；
- **`getTransitiveDependents(ops, index)`**：向下收集全部传递依赖者；
- **`toggleOpSelection(ops, currentSelected, index, nextChecked)`**：
  - **勾选操作 `#i`**：自动勾选 `#i` 及其全部传递上游 `deps`；
  - **取消勾选 `#i`**：自动取消 `#i` 及其全部传递下游依赖者。
- **`applySelectedPatchOps(currentGraph, patch, selectedIndices, options)`**：
  - 将选中序号去重并按原序排列，剥离 `before` / `deps` 元数据（`stripPatchOpMeta`），重新通过 `applyOps` 执行完整语义校验与时间戳维护；
  - 选中数等于 `patch.ops.length` 时状态记为 `applied`；小于总数时记为 `partially_applied`，但归档文件中始终保留**完整原始 `ops`**。

### 3.3 轻量 Rebase 与冲突评估（`evaluatePatchAgainstGraph`）

当提案处于 `pending` 状态时，无论通过列表接口、详情接口还是应用前检查，都会实时与当前图谱计算 `PatchEvaluation`：

1. **基线一致（`currentHash === patch.baseHash`，`isStale: false`）**：所有操作均无冲突，`defaultSelected: true`。
2. **基线已推进（`currentHash !== patch.baseHash`，`isStale: true`）**：执行三阶段轻量 rebase 检测：
   - **阶段一 · 依赖传播**：若任一上游依赖操作已冲突，当前操作直接标为冲突（`依赖的操作 #N 存在冲突`）；
   - **阶段二 · 结构前置与 `before` 快照比对**：
     - `add_node`：节点 ID 已存在、目标父容器消失或 `after` 兄弟锚点消失 → 冲突；
     - `update_node`：目标节点不存在、任一 `before` 字段当前值与提案基线不相等（精确指出字段名、提案基线值与当前值），或新 `parentId` / `after` 锚点消失 → 冲突；
     - `remove_node`：目标节点已不存在，或 `before` 摘要字段在删除前已被修改 → 冲突；
     - `add_edge`：端点不存在、边存在性与 `before.exists` 不一致，或原边 `kind` 已被修改 → 冲突；
     - `remove_edge`：边已不存在，或原边 `kind` 已被修改 → 冲突；
   - **阶段三 · 全局语义兜底隔离**：
     - 对所有未冲突的默认勾选项整体试运行 `applyOps`（捕获如“外部新增了一条边，导致本提案的边引入 DAG 环”等跨操作语义冲突）；
     - 若整体试运行失败，按序号逐条增量试运行精准定位冲突操作，标注 `与当前图谱语义冲突：<原因>` 并级联标红其全部传递下游依赖者。
3. **默认行为**：
   - 冲突项标记 `conflicted: true`、`defaultSelected: false`；
   - 未传 `only` 参数直接应用时，仅自动选中 `defaultSelectedIndices`（全部无冲突项）；若全部操作均冲突则拒绝应用并抛出 `NO_OPS_SELECTED`。

---

## 4. 归档可靠性与 Windows 路径兼容性

在 `packages/server/src/storage.ts` 的 `applyPatchById`、`rejectPatchById` 与 `archivePatchUnlocked` 中，落实了多层持久化防线：

1. **写锁串行化与幂等拒绝**：
   - 所有提案写入、应用、驳回与回退均在 `withWorkspaceLock`（`.thoughtchain/.lock`）内执行；
   - `applyPatchById` 与 `rejectPatchById` 均严格检查 `!rec.archived && rec.patch.state === "pending"`，对已处理提案返回 `PATCH_NOT_PENDING`，杜绝重复应用与重复快照。
2. **应用落盘顺序**：
   1. 校验提案待审状态并读取当前合法图谱；
   2. 执行 `evaluatePatchAgainstGraph` 与 `applySelectedPatchOps`（注入当前 UTC `now`）；
   3. 留存应用前历史快照（`source: "patch"`，标题 `应用提案前：${patch.title}`，同时快照当前已应用提案集合）；
   4. 注册自写哈希（防止 watcher 误判为外部编辑）并原子写入 `.tgraph.json`；
   5. 写入 `application: { beforeRev: savedRev.rev, state: nextState }` 并归档。
3. **先持久化终态再清理待审文件（Windows 中文路径加固）**：
   - 归档前先原子覆写原待审文件为新终态（`applied` / `partially_applied` / `rejected`），再原子写入 `patches/archive/<file>`；
   - 删除原待审文件时采用 `fs.unlinkSync` + `fs.existsSync` 存在性校验 + 对 `EPERM / EBUSY / EACCES` 最多 5 次递增退避重试（规避 Windows 下 Node v24.13.0 `fs.rmSync` 对含中文工作区路径静默残留文件的问题）；
   - **极端删除失败兜底**：若因外部进程占用导致待审文件仍未能移除，由于文件内 `state` 已更新为终态，`listPendingPatches` 会自动过滤非 `pending` 文件，`applyPatchById` 也会拒绝再次应用，同时向归档诊断追加 `PATCH_CLEANUP_FAILED` warning 提示人工清理。

---

## 5. 版本回退与 Patch 状态同步

### 5.1 背景与预期行为

在原实现中，提案 A 应用后会被移入 `patches/archive/`；当用户点击「版本历史 → 回退到此版本」将图谱回退到 A 应用之前的状态时，系统仅恢复了 `.tgraph.json`，A 仍留在归档目录中，既不会回到 Patch 待审区，也无法再次调整勾选或重新应用。

现行规范明确确立**「图谱版本与提案状态严格同步」**原则：
- 对提案 A 应用成功后，若回退到 A 应用之前的历史版本，**A 会自动返回 Patch 区（`state: "pending"`）待审**，完整保留原 ID、标题、理由、`baseHash` 与全部原始 `ops`，可重新调整勾选并再次应用或驳回；
- 回退范围之外的其他已应用提案、无关待审提案以及已驳回提案均保持原状，绝不误伤；
- 支持部分应用、多提案跨版本回退以及反向回退（回退到「回退前快照」）。

### 5.2 同步算法与核心机制（`rollbackGraph`）

回退操作在 `withWorkspaceLock` 内按以下步骤执行：

1. **前置快照校验与索引预读**：
   - 校验目标快照 `rev-NNNN.json` 存在且合法；不存在则直接抛出 `NotFoundError`，**图谱与所有提案状态零改动**；
   - 在留存「回退前快照」之前先读取 `history/index.json`（避免 50 份滚动淘汰导致当前选中的旧快照索引丢失）。
2. **全量扫描当前图谱提案（待审优先于归档）**：
   - `listStoredPatches(workspaceRoot, graphId)` 先扫描 `patches/archive/`，再扫描 `patches/` 并以同 `patch.id` 覆盖前者，确保已恢复到待审区的副本优先于归档备份；
   - 仅处理 `patch.graphId === graphId` 的提案（跨图严格隔离）；
   - 跳过 `state === "rejected" || state === "superseded"` 的提案（已驳回与已替代提案均不随回退复活）。
3. **确定性目标状态判定**：
   - 获取提案的 `application` 锚点：优先使用 `patch.application`；若为旧版归档缺失该字段，则调用 `inferLegacyApplication(patch, history)` 按以下规则保守推断：
     - 匹配 `entry.source === "patch"` 且 `entry.title === "应用提案前：" + patch.title` 且 `entry.at >= patch.createdAt`（若有）；
     - 优先按 `entry.hash === patch.baseHash` 精确过滤；仅当唯一命中 1 条历史记录时建立关联，存在同名歧义时保守跳过不猜测。
   - 计算目标快照下的提案状态：
     - **标准路径（目标快照含 `appliedPatches`）**：`nextState = targetApplied.get(patch.id) ?? "pending"`；
     - **旧版历史兼容路径（目标快照无 `appliedPatches`）**：若 `application.beforeRev < rev` 保持 `application.state`，否则恢复为 `"pending"`。
4. **先留存回退前快照并落盘图谱**：
   - 留存当前图谱及当前已应用提案快照为新 `rev`（`source: "rollback"`，标题 `回退前快照（→ rev-NNNN）`），保证回退本身完全可逆；
   - 注册自写哈希并原子覆写 `.tgraph.json`。
5. **落盘提案状态变更与推送刷新**：
   - 目标状态变为 `pending`：原子写入 `.thoughtchain/patches/<file>`，保留原 `id / ops / baseHash / application` 等字段，并将 `patch.id` 记录到 `restoredPatchIds`；
   - 目标状态变为 `applied` 或 `partially_applied`（如反向回退）：若原文件在 `patches/` 中则走 `archivePatchUnlocked` 归档，若已在 `patches/archive/` 中则原地原子更新其 `state`（例如从 `applied` 还原为历史 `partially_applied`）；
   - HTTP 路由同步广播 SSE 事件 `patches:updated` 与 `graph:updated`，并在响应中返回 `restoredPatchIds`。

### 5.3 场景行为矩阵

| 场景 | 操作序列 | 预期结果 |
| :--- | :--- | :--- |
| **单提案回退再应用** | 提案 A 应用（生成 `rev-1`）→ 回退至 `rev-1` | 图谱恢复原哈希；A 返回 Patch 区 `pending`（无冲突，保留原 ID 与内容），可再次勾选应用或驳回 |
| **局部范围回退** | 应用 A → 保存还原点 `cp` → 应用 B；并存待审 P 与已驳回 R → 回退至 `cp` | 仅 B 返回 Patch 区；待审 P 继续保留；A 保持 `applied`；R 保持 `rejected` |
| **跨多提案回退与反向回退** | 存还原点 `cp` → 应用 A → 应用 B → 回退至 `cp`（存 `rev-r1`）→ 反向回退至 `rev-r1`（存 `rev-r2`）→ 再回退至 `rev-r2` | 首次回退：A、B 均返 Patch 区；反向回退：Patch 区清空，A、B 还原为 `applied`；再次回退：A、B 再次返回 Patch 区 |
| **部分应用回退与反向回退** | 含 2 条 op 的提案 A 仅应用 `[0]`（`partially_applied`）→ 回退至应用前 → 反向回退 | 回退后返回 Patch 区的 A 保留**完整 2 条原始 `ops`**；反向回退后清空 Patch 区并还原为 `partially_applied` |
| **部分应用 → 重审全量应用 → 回退至历史部分态** | A 部分应用 `[0]` → 回退（存 `rev-partial`）→ A 全量重新应用 → 回退至 `rev-partial` | 图谱恢复至部分应用态，Patch 区为空，归档中 A 状态精准还原为 `partially_applied` |
| **旧版归档兼容** | 缺失 `application` 与 `appliedPatches` 的旧历史/旧归档 → 回退至应用前快照 | 可唯一匹配时自动恢复该提案至 Patch 区；同名歧义时保守不误改 |
| **多图谱与同名提案隔离** | 图谱 1 与图谱 2 各有已应用提案；或同图有同名提案 A、B → 回退图谱 1 撤销 B | 图谱 2 提案不受影响；同名提案通过 `patch.id` 与 `application` 精确区分，仅 B 返回待审，A 保持 `applied` |
| **非法版本号** | `rollback(rev = 999)` | 返回 `REV_NOT_FOUND` 错误，图谱与所有提案状态均不改变 |

### 5.4 版本回退（Rollback）与会话撤销（Ctrl+Z）的职责边界

| 能力 | 触发方式 | 作用范围 | 对 Patch 提案的影响 |
| :--- | :--- | :--- | :--- |
| **版本历史回退** | 历史抽屉「回退到此版本」 / `POST /api/graphs/:id/rollback` / `tchain rollback` | 回到任意历史快照 `rev-NNNN`，回退前自动留存快照（可逆），清空会话撤销栈 | **同步恢复**该版本之后应用的提案至 Patch 区待审（反向回退则还原其历史应用态） |
| **会话内撤销（Ctrl+Z）** | 快捷键 `Ctrl+Z` / 顶栏撤销按钮 | 通过 `POST /api/graphs/:id/ops` 提交上一步的 `inverse` ops，保留当前会话重做栈 | 仅撤回图谱内容变更，**不改动**已归档的提案文件；若希望撤回并重新审阅修改提案，请使用「版本历史回退」 |

---

## 6. 外部文件直接修改审查（对照协同机制）

除标准 Patch 提案外，当外部工具（Agent 绕过 MCP 直接写 JSON、`git pull` / `checkout`、IDE 手改）改动 `.thoughtchain/graphs/*.tgraph.json` 时，`WorkspaceStore` 的文件监听器会自动识别非自写哈希：

- **文件不合法**：发出 `graph:error` SSE，画布保留上一份合法版本并弹出顶部红色诊断横幅，不覆写用户磁盘文件；
- **文件合法**：通过 `diffGraphs(lastValidGraph, nextGraph)` 计算差异 ops，生成 `PendingExternalChange` 并推送 `external:changed`，复用同一右侧 `PatchReviewDrawer` 与画布高亮预览：
  - **接受外部变更**：先留存旧版快照（`source: "external"`），调用 `reconcileExternalTimestamps` 自动补齐/刷新变更节点时间戳（不触碰未修改的历史节点），更新基线并按需规范化回写；
  - **一键还原文件**：将磁盘原子还原为上一份受控基线。
- **与 Patch 提案的区别**：外部变更不生成 `.patch.json` 文件，也不支持部分勾选，仅提供整体「接受」或「一键还原」两种决策。

---

## 7. 各层接口契约

### 7.1 `@tchain/core` 导出函数与类型

位于 `packages/core/src/patch.ts`（经 `packages/core/src/index.ts` 统一导出）：

| 符号 | 职责 |
| :--- | :--- |
| `PatchStateSchema` / `PatchOpSchema` / `PatchFileSchema` | Zod 唯一真源 Schema 与 TypeScript 类型 |
| `HistorySourceSchema` / `HistoryEntry` | 历史快照索引结构（含可选 `appliedPatches`） |
| `preparePatchOps(baseGraph, rawOps, options?)` | 全量语义校验 + 生成每条 op 的 `before` 与 `deps` + 返回 `previewGraph` 与 `summary` |
| `evaluatePatchAgainstGraph(currentGraph, patch, options?)` | 过时基线检测、三阶段轻量 rebase 冲突评估与默认勾选集合计算 |
| `toggleOpSelection(ops, currentSelected, index, nextChecked)` | 依赖联动勾选切换（上游全选 / 下游全消） |
| `getTransitiveDeps` / `getTransitiveDependents` | 计算操作传递上游依赖 / 下游依赖者 |
| `applySelectedPatchOps(currentGraph, patch, selectedIndices, options?)` | 剥离元数据并对勾选子集重新执行 `applyOps` 校验与应用 |
| `computePatchPreviewHighlights(baseGraph, previewGraph, selectedOps)` | 计算审阅预览态画布高亮元数据（新增节点、修改节点、删除节点、新增边、状态跃迁、字段对比） |
| `summarizeOps(ops)` / `stripPatchOpMeta(op)` | 统计操作摘要 / 剥离 Patch 扩展字段还原标准 `Op` |

### 7.2 存储层函数（`packages/server/src/storage.ts`）

| 函数 | 关键返回 / 行为 |
| :--- | :--- |
| `proposePatch({ workspaceRoot, graphId, title, rationale, author?, ops, supersedes?, allowOverlap? })` | 加锁校验、重叠门禁与显式替代，返回 `{ patch, filePath, relFile, summary, supersededPatchIds, pendingCount }`，详见 §10.3 |
| `listPendingPatches(workspaceRoot, graphId?)` | 按提交时间倒序（同时间按 ID 倒序）返回全部 `state === "pending"` 提案，并附实时 `evaluation`、`touched` 与同图 `overlap` |
| `findPatchRecord(workspaceRoot, patchId)` | 查找单份提案（防路径穿越；`patches/` 优先于 `patches/archive/`） |
| `applyPatchById({ workspaceRoot, patchId, only?, onBeforeWriteHash? })` | 校验并应用全部无冲突项或 `only` 子集，留存 `source: "patch"` 快照，记录 `application.beforeRev`，归档并返回 `{ graph, hash, inverse, warnings, patch, appliedIndices, skippedIndices, savedRev }` |
| `rejectPatchById(workspaceRoot, patchId)` | 将待审提案状态置为 `rejected` 并归档 |
| `rejectPatchesBatch(workspaceRoot, graphId, patchIds)` | 单锁批量驳回同图待审提案，返回 `{ rejectedIds, skippedIds }` |
| `rollbackGraph({ workspaceRoot, graphId, rev, onBeforeWriteHash? })` | 留存回退前快照、恢复目标图谱并同步 Patch 队列状态，返回含 `restoredPatchIds: string[]` 的 `RollbackResult` |

### 7.3 MCP Server 工具（`packages/server/src/mcp.ts`）

MCP Server 共暴露 7 个只读发现工具（含 `list_pending_patches`）+ **1 个写入提案工具 `propose_graph_patch`**（支持共享 HTTP `/mcp` 与兼容 stdio 模式；多提案新增入参、成功字段与结构化错误详见 §10.3.2）：

- **入参 Schema（Zod）**：
  - `graphId: z.string().min(1)`
  - `title: z.string().min(1)`
  - `rationale: z.string()`
  - `author?: z.string()`（默认 `"mcp-agent"`）
  - `ops: z.array(OpSchema).min(1)`
- **成功返回**：
  ```json
  {
    "ok": true,
    "patchId": "20261202-103000-codex-update-k3-a1b2",
    "graphId": "announcement-pipeline",
    "baseHash": "sha256:...",
    "file": ".thoughtchain/patches/20261202-103000-codex-update-k3-a1b2.patch.json",
    "summary": { "totalOps": 2, "addedNodes": 1, "updatedNodes": 1, "...": 0 },
    "warnings": []
  }
  ```
- **错误返回**（`isError: true`）：`VALIDATION_ERROR`（附 `diagnostics[]`）、`GRAPH_NOT_FOUND`、`PROPOSE_ERROR`。

### 7.4 CLI 命令（`packages/server/src/cli.ts`）

所有 CLI 均输出 2 空格缩进 JSON，失败时退出码为 `1`：

```text
tchain patch propose <graph> -f <patch.json> [-t <title>] [-r <rationale>] [-a <author>] [--supersedes <ids>] [--allow-overlap]
tchain patch list [graph]
tchain patch show <patchId>
tchain patch apply <patchId> [--only 0,2]
tchain patch reject <patchId>

tchain history <graph>
tchain rollback <graph> <rev>
```

- `tchain patch propose` 支持输入纯 `ops[]` 数组文件或 `{ title, rationale, author, ops }` 对象文件；
- `tchain patch apply` 支持 `--only 0,2`（0-based 逗号分隔序号）执行部分应用；省略时自动应用 `evaluation.defaultSelectedIndices`；
- `tchain rollback <graph> <rev>` 兼容 `rev-0003` 或 `3` 格式，返回 JSON 包含 `restoredPatchIds` 字段，列出本次回退恢复回 Patch 区的提案 ID。

### 7.5 本地 HTTP API 与 SSE 事件（`packages/server/src/server.ts`）

全部接口继承 `127.0.0.1` 监听、`Host / Origin / Sec-Fetch-Site` 校验与安全边界：

| 方法与路径 | 请求体 / 参数 | 响应与副作用 |
| :--- | :--- | :--- |
| `GET /api/graphs/:id/patches` | — | `{ ok, graphId, count, patches: [{ patch, file, evaluation, touched, overlap }] }` |
| `POST /api/graphs/:id/patches` | `{ title, rationale?, author?, ops, supersedes?, allowOverlap? }` | 校验、重叠门禁与显式替代；重叠返回 `409 PENDING_PATCH_OVERLAP`，详见 §10.3.3 |
| `POST /api/graphs/:id/patches/reject-batch` | `{ patchIds: string[] }` | 单锁批量归档，返回 `{ ok, graphId, rejectedIds, skippedIds }`；合并为一次队列变更通知 |
| `POST /api/graphs/:id/patches/:patchId/apply` | `{ only?: number[] }`（可空） | 应用勾选 ops、留存快照并归档；推送 `graph:updated` 与 `patches:updated` SSE |
| `POST /api/graphs/:id/patches/:patchId/reject` | — | 驳回并归档；推送 `patches:updated` SSE |
| `POST /api/graphs/:id/rollback` | `{ rev: number }` | 回退图谱并同步 Patch 状态；返回 `{ ..., restoredPatchIds }`，推送 `graph:updated` 与 `patches:updated` SSE |
| `GET /api/graphs/:id/external` | — | 查询当前待审外部文件变更 |
| `POST /api/graphs/:id/external/accept` | — | 接受外部变更（留存快照 + 补齐时间戳）；推送 `external:resolved` 与 `graph:updated` |
| `POST /api/graphs/:id/external/revert` | — | 还原文件至受控基线；推送 `external:resolved` 与 `graph:updated` |

**实时感知机制**：`WorkspaceStore` 使用 chokidar 监听 `.thoughtchain/patches/`（`depth: 0`，`awaitWriteFinish` 80ms 防抖），文件事件等待工作区写锁释放后合并；按待审队列内容指纹对监听与 HTTP 显式通知去重。工作台收到 `patches:updated` SSE 后自动刷新活跃图谱与待审队列。

---

## 8. Web 工作台审阅体验与交互规范

### 8.1 顶栏徽章与横幅提示（`TopBar.tsx`）

- **可见性**：仅在「工作态（workspace）」与「焦点态（focus）」显示，**「汇报态（report）」自动隐藏**（包括待审徽章、提案横幅与外部变更横幅），确保投屏整洁；
- **顶栏待审徽章**：当 `pendingPatches.length > 0` 时展示 `待审 N`，点击直接打开右侧审阅抽屉；
- **顶部通知横幅**：未处于审阅态时展示最新待审提案标题、操作摘要徽章（如 `+2 节点 / 1 状态变更`）、冲突计数与「审查变更」主按钮；存在多份待审提案时附带 `共 N 份待审` 胶囊。

### 8.2 右侧审阅抽屉与【变更详情】分栏（`PatchReviewDrawer.tsx` + `PatchOpDetailPane.tsx`）

- **多提案切换**：存在多份待审提案时顶部展示 Tab 栏，一键切换不同提案并重新触发画布定位（同时复位已展开的变更详情面板）；
- **状态与风险横幅**：
  - 基线已推进但无冲突：温和提示可安全应用；
  - 存在冲突：警示框标明冲突数量，冲突项标红「冲突」徽章并展示详细 `conflictReason`，默认取消勾选；
  - 当前手动调整后的勾选子集若在客户端实时 `applySelectedPatchOps` 预校验失败，立即显示红色错误框并**禁用「应用勾选变更」按钮**；
- **操作清单、聚焦摘要与快捷勾选**：
  - 支持「全选（有冲突时文案明确提示 `全选（含冲突项）`）」与「取消全选」；
  - 每条操作展示复选框、序号 `#N`、类型徽章（`+ 节点 / ~ 修改 / - 级联删 / - 拆散删 / + 连线 / - 删边`）、独立画布定位按钮（`LocateFixed`）、前置依赖标签（`依赖：#1、#2`）与智能差异预览：
    - 标量/枚举字段保留紧凑的 `原值 → 新值` 胶囊；
    - 长文本字段（`description`、`conclusion`、`statusNote` 及长 `title`）基于行对齐 Diff 自动聚焦首个实际变更片段（保留前后省略号与红删绿增高亮，并显示与详情面板严格一致的 `+新增 / -删除` 字符统计），避免相同前缀导致的盲截断；
    - 结构化数组字段（`metrics`、`attachments`）展示语义化变更摘要（如 `+2 / ~2 / -2 项变更` 与具体变更项高亮），`linkedGraph` 以可读格式展示；
  - **交互解耦**：勾选框仅负责调用 `toggleOpSelection` 联动上下游依赖；点击 `#N`、标题、摘要或卡片空白处直接打开左侧**【变更详情】分栏**（同时高亮当前审阅卡片并选中对应画布节点）；点击卡片或详情顶栏的「定位节点」按钮调用 `jumpToNode` 缩放居中画布节点；
- **【变更详情】左侧分栏面板（`PatchOpDetailPane.tsx`，AI 提案与外部修改审查共用）**：
  - 紧贴审阅抽屉左侧停靠展示（支持一键切换**全屏**阅读），保持操作列表常驻以便连续点击逐条核对；
  - **头部与工具栏**：展示 `#N`、操作类型与目标节点 `ID · 标题`，内置 `上一项 / 下一项` 翻页器、画布定位按钮、全屏切换、关闭按钮、与列表联动的勾选开关，以及可点击跳转的上游 `依赖` / 下游依赖者芯片；
  - **全量无截断 Diff 展示**：
    - 文本字段支持**「行内对比」**（修订流式红删绿增，单段中文长文本阅读连贯）与**「左右对照」**（双栏逐行对齐 + 词/字符级高亮）一键切换，附字数统计与「复制新值」按钮；
    - `metrics` 按标签逐项展示 `+ 新增 / ~ 修改（含色调变化）/ - 删除 / = 未变`；`attachments` 按路径/URL 逐项展示标题、路径与备注行内差异；
    - `add_node` 展示新节点完整字段、说明、结论、指标与文档快照；`remove_node` 展示被删节点完整快照及级联删除波及的子节点与关联边清单；`add_edge` / `remove_edge` 展示起终点标题及连线类型变化；
  - **键盘分层退出**：按 `Esc` 优先退出详情全屏 → 关闭【变更详情】分栏 → 退出 Patch 审查；切换提案、关闭审查、应用/驳回或切回汇报态时自动复位详情态；
- **底部操作**：`应用勾选变更 (已选/总数)` 与 `驳回提案`，完成后刷新待审列表与历史抽屉并弹出明确 Toast（含应用条数与自动留存的 `rev-NNNN` 快照编号）。

### 8.3 画布实时 Diff 预览与智能定位（`WorkbenchCanvas.tsx` + `reviewNavigation.ts`）

- **实时预览图**：审阅态下画布实时渲染 `applySelectedPatchOps(graph, patch, reviewSelectedIndices)` 生成的预览图（**绝不修改内存基线图谱**），并叠加视觉高亮：
  - 新增节点：绿色虚线框；
  - 修改节点：琥珀色光晕，支持查看状态跃迁（`todo → done`）与字段变更对比；
  - 新增边：高亮连线；
  - 审阅期间画布自动锁定为只读（`canEdit = false`），防止预览态误编辑。
- **审阅焦点（Review Focus，复用「焦点态」降噪效果）**：仅靠绿色 / 琥珀色标记在繁杂图谱中不够醒目，因此审阅 / 外部变更预览期间默认只突出本次变更，并可在画布顶部提示条右侧即时切换：
  - **焦点集合**：由 `reviewNodeIds(base, preview, selectedOps)` 得出——新增 / 修改 / 删除节点（被删节点回退为最近存活祖先或邻接节点）与新增 / 删除连线的两端；其祖先容器同样保持高亮，避免变更节点被淡化的容器包裹。随勾选 / 取消勾选实时重算；
  - **仅变更（`hide`，默认）**：除焦点集合及其祖先容器外的节点全部隐匿；仅保留至少一端属于焦点集合的连线；**不再合成跨越被隐匿节点的旁路（bypass）连线**，同时不展示搁置 / 排除胶囊；因隐匿而失去连线的外部桩节点一并清理；
  - **降噪（`dim`）**：保留全图，无关节点与相关连线以焦点态同款 `opacity: 0.2` 淡化；
  - **全图（`off`）**：不做焦点处理，恢复仅有绿 / 琥珀标记的旧表现；
  - **泳道模式**：泳道布局独立于投影可见性，`hide` 退化为 `dim`（无关卡片淡化，不隐藏）；
  - **与既有开关的关系**：审阅焦点优先于焦点态自身的降噪 / 完全隐藏开关，且适用于工作态 / 焦点态（汇报态在审阅时会自动切回工作态）；模式在会话内保持，切换时画布自动重新定位到变更区域；关闭审阅后焦点处理随之解除（审阅期间由智能揭示导致的钻入 / 折叠调整沿用 §8.3 既有规则）；
  - **Core 支持**：`projectGraph` 的 `ViewState.previewFocus?: { nodeIds; hideOthers }`（不存在的 id 被忽略；未提供时行为与此前完全一致），`RenderNode.dimmed` 在该模式下表示「不在焦点集合（含祖先）」。
- **智能揭示与视口定位（`revealReviewNodes` + `reviewNodeIds`）**：
  - 打开审阅、切换提案或勾选/取消某条操作时，自动计算涉及的变更节点集合：
    - 若当前处于汇报态，自动切回工作态；
    - 自动展开遮挡目标节点的折叠祖先容器；
    - 若目标节点超出当前 `drillRoot` 子树，自动退回全图；
    - 若目标节点有效状态为 `parked` / `discarded`，自动打开对应显示开关；在焦点态自动关闭“完全隐藏非焦点节点”；
    - 对 `remove_node` 删除的节点，自动定位到**最近存活的祖先容器**（顶层节点删除时退化定位到相连的存活邻接节点），避免视野迷失；
    - 布局完成后基于 ELK 绝对坐标平滑缩放居中到目标变更区域。

### 8.4 版本回退联动反馈（`HistoryDrawer.tsx` + `store.ts`）

- 在版本历史抽屉点击任意历史快照的「回退到此版本」时，调用 `rollbackToRev(rev)`：
  - 同步刷新历史索引与待审 Patch 队列（`Promise.all([refreshHistory(), refreshPatches()])`）；
  - 当 `res.restoredPatchIds.length > 0` 时，Toast 明确提示：
    `已回退至 rev-XXXX（回退前状态已留存为 rev-YYYY，可随时反向回退）；N 个提案已返回 Patch 区待审`；
  - 顶栏待审徽章与横幅随即亮起，用户可直接点击「审查变更」重新调整并应用或驳回。

---

## 9. 关键文件索引与测试验收

### 9.1 模块与代码映射

| 层级 | 文件 | 核心职责 |
| :--- | :--- | :--- |
| **Core** | `packages/core/src/patch.ts` | `PatchFileSchema`、`HistoryEntry`、`preparePatchOps`、`evaluatePatchAgainstGraph`、`toggleOpSelection`、`applySelectedPatchOps`、`computePatchPreviewHighlights` |
| **Server** | `packages/server/src/storage.ts` | 写锁/原子写、`proposePatch`、`listPendingPatches`、`findPatchRecord`、`applyPatchById`、`rejectPatchById`、`archivePatchUnlocked`、`rollbackGraph`（含回退提案同步与旧归档兼容） |
| **Server** | `packages/server/src/store.ts` | `.thoughtchain/patches/` 文件监听、`patches:updated` SSE、外部文件直接修改检测与接受/还原 |
| **Server** | `packages/server/src/mcp.ts` | 唯一写入提案工具 `propose_graph_patch` |
| **Server** | `packages/server/src/server.ts` | Patch / Rollback / External HTTP 路由与 SSE 广播 |
| **Server** | `packages/server/src/cli.ts` | `tchain patch *`、`tchain history`、`tchain rollback` 子命令 |
| **Web** | `packages/web/src/components/PatchReviewDrawer.tsx` | AI 提案审查抽屉与外部变更审查抽屉（含聚焦摘要卡片、勾选/详情/定位交互解耦） |
| **Web** | `packages/web/src/components/PatchOpDetailPane.tsx` | 左侧停靠式【变更详情】分栏（行内/左右全量 Diff、结构化字段对比、翻页、依赖跳转与全屏） |
| **Web** | `packages/web/src/utils/patchDiff.ts` | 行级 + 词/字符级文本 Diff、聚焦摘要生成与 `metrics` / `attachments` 结构化差异纯函数 |
| **Web** | `packages/web/src/components/HistoryDrawer.tsx` | 版本历史快照、对比当前与一键回退入口 |
| **Web** | `packages/web/src/components/TopBar.tsx` | 顶栏待审徽章、提案横幅与外部变更横幅（汇报态隐藏） |
| **Core** | `packages/core/src/project.ts` | `ViewState.previewFocus`：审阅焦点（仅变更 / 降噪）的投影实现 |
| **Web** | `packages/web/src/components/WorkbenchCanvas.tsx` | 审阅预览图计算、Diff 高亮、审阅焦点模式切换条与视口自动居中 |
| **Web** | `packages/web/src/reviewNavigation.ts` | `patchPreviewGraph`、`resolveReviewNodeIds`、`reviewNodeIds`、`revealReviewNodes` |
| **Web** | `packages/web/src/store.ts` / `api.ts` | 审阅状态管理、依赖勾选、应用/驳回、回退联动刷新与 Toast 反馈 |

### 9.2 测试覆盖与验收记录

- **核心纯函数单测**（`packages/core/test/core.test.ts`、`property.test.ts`）：覆盖 `preparePatchOps` 依赖推导、`before` 生成、`toggleOpSelection` 传递联动、`evaluatePatchAgainstGraph` 冲突检测与语义兜底、时间戳维护与 `applyOps` 逆操作可逆性；
- **归档与 Windows 中文路径回归测试**（`packages/server/test/patchArchive.test.ts`）：验证中文工作区路径下应用后待审文件正确清理、无法重复应用、回退后可恢复再应用，以及模拟 `unlinkSync` `EBUSY` 失败时仍能阻止重复应用并记录 `PATCH_CLEANUP_FAILED`；
- **版本回退与 Patch 同步专项测试**（`packages/server/test/patchRollback.test.ts`）：完整覆盖 9 组边界场景——单提案回退重审再应用、局部范围回退与无关待审/已驳回保护、跨多提案回退与多次反向回退、部分应用完整恢复与反向保持 `partially_applied`、旧版无关联元数据归档兼容、部分应用→回退→全量重应用→再回退至历史部分态、多图谱隔离、同名提案区分、无效 `rev` 失败零副作用；
- **Phase 2 端到端集成测试**（`packages/server/test/phase2.test.ts`）：覆盖 HTTP/CLI/MCP 提案全链路、`409 STALE_BASE`、冲突轻量 rebase、外部修改接受/还原，以及通过 HTTP API 完成「提案 → 应用 → 回退返回 Patch API → 再次应用」闭环；
- **审阅焦点投影测试**（`packages/core/test/project.test.ts`）：覆盖 `previewFocus` 降噪（变更节点与祖先不淡化、其余淡化）、隐匿（无关节点 / 胶囊消失、仅保留触及变更节点的连线、无旁路连线）与未知 id 回退；
- **审阅画布导航测试**（`packages/web/test/reviewNavigation.test.ts`）：覆盖钻入/折叠/搁置/焦点隐藏场景下的目标自动揭示、新增预览节点定位不污染基线、边两端定位、删除节点回退定位至祖先/邻接节点、多提案切换重定位及全图 Fit 优先级；
- **审阅差异算法与详情面板状态测试**（`packages/web/test/patchDiff.test.ts`）：覆盖共享长前缀聚焦摘要、多行统一/左右 Diff、长文本摘要与详情字数统计一致性、转义换行与大文本防退化、`metrics`/`attachments` 结构化对比，以及 `reviewDetailOpIndex` 与全屏态生命周期复位；
- **最近验收记录（2026-12-14）**：全量 **39 个测试文件 280 项自动化测试**、TypeScript 类型检查与生产构建（`9ec836584864`）通过；已在真实多操作待审提案中完成卡片聚焦预览、点击弹出【变更详情】、`行内对比 / 左右对照` 切换、结构化指标对比、翻页与 `Esc` 分层退出浏览器实测。

---

## 10. 多待审提案治理与防堆积规范（Multi-Patch Governance，已实现）

### 10.1 问题背景与设计原则

#### 真实痛点复盘
在实际推进中（如 `announcement-source-replacement` 真实案例），常出现以下链式退化：
1. Agent 提交提案 v1 后，用户未及时切到工作台审阅，而是继续在对话中推进调研、迭代方案甚至合并/删除过程文档；
2. Agent 随后再次调用 `propose_graph_patch`，由于当前只支持“只增不改（append-only）”且 MCP 不暴露待审队列内容，Agent 只能对着**未变化的同一个 `baseHash`** 反复提交 v2、v3、v4 全量覆盖稿，并在自然语言 `title`/`rationale` 中写“替代前案，请勿叠加应用”；
3. 工作台按文件名**时间倒序**展示 `#1 ~ #4`（`#1` 最新、`#4` 最旧）却未标明时间与重叠关系；同时因为图谱真源尚未推进，4 份高度重叠的提案在应用前竟然全部显示 **0 冲突（静默假绿）**——一旦误点旧版不仅会写回已删除文档路径，还会导致真正最新版瞬间全冲突；即便正确应用最新版，旧案仍残留在 Patch 区变成全红僵尸项，需要逐个手动驳回。

#### 设计红线与反面审视
本治理规范严格遵守主 PRD 全部 5 条公理，确立以下边界：
1. **零 `.tgraph.json` Schema 变更**：所有扩展仅位于 Patch 元数据、服务端存储/MCP/HTTP/CLI 与 Web 审阅层，不改动业务图谱格式。
2. **不做「整图全局硬锁」**：存在 1 份待审提案时不粗暴禁止提交任何新提案，避免卡死正当的“同线修订替代”与“修改不同分支的合法并行”。
3. **不做「服务端自动合并 Patch ops」**：文本字段（`description` / `conclusion` / `attachments`）的融合属于语义决策，遵循公理 3（工具确定性、不内置 LLM），**语义融合交由外部 Agent 完成**，`tchain` 用确定性协议提供**待审可见性 + 写时重叠门禁 + 原子替代（`supersedes`）**锁死闭环。
4. **不绕过人工把关（Human-in-the-Loop）**：
   - `supersedes` 仅允许替换同一图谱中仍为 `pending` 状态的未审提案，绝不修改已落盘图谱；
   - 失效旧提案的批量清理须由用户显式点击确认，绝不静默自动删除。

#### 四层治理闭环总览

```mermaid
flowchart TB
    L1["第 1 层（P0 · 模型与可见性）<br/>MCP list_pending_patches + propose_graph_patch(supersedes)<br/>旧提案原子归档为 superseded，队列保持唯一干净"]
    L2["第 2 层（P0 · 写时软冲突门禁）<br/>节点/边级重叠检测：无重叠放行；<br/>重叠且未声明 supersedes / allowOverlap → 409 PENDING_PATCH_OVERLAP 拦截"]
    L3["第 3 层（P1 · 审阅端防呆）<br/>显示提交时间与「最新」标识 + 跨待审重叠警示条<br/>应用后一键批量驳回完全失效旧提案"]
    L4["第 4 层（P1 · 防遗忘提醒）<br/>非汇报态浏览器标签页 (N待审) 动态标题<br/>MCP 读/写返回附带轻量化待审提醒"]

    L1 --> L2 --> L3 --> L4
```

---

### 10.2 数据模型、状态机与重叠检测算法（`@tchain/core`）

#### 10.2.1 `PatchStateSchema` 与 `PatchFileSchema` 向后兼容扩展

在 `packages/core/src/patch.ts` 中扩展如下（全部新增字段均为可选，既有 `.patch.json` 100% 兼容）：

```ts
export const PatchStateSchema = z.enum([
  "pending",
  "applied",
  "partially_applied",
  "rejected",
  "superseded"
]);

export const PatchFileSchema = z.object({
  // ...既有字段不变...
  state: PatchStateSchema,
  application: z.object({
    beforeRev: z.number().int().positive(),
    state: z.enum(["applied", "partially_applied"])
  }).optional(),
  /** 本提案提交时显式替代的同图待审提案 ID 列表（仅新提案携带）。 */
  supersedes: z.array(z.string().min(1)).optional(),
  /** 若本提案被更新提案替代，记录替代者的新提案 ID（仅 superseded 归档携带）。 */
  supersededBy: z.string().min(1).optional(),
  /** 被替代归档的 ISO 8601 UTC 时间戳。 */
  supersededAt: z.string().optional(),
  ops: z.array(PatchOpSchema),
  diagnostics: z.array(DiagnosticSchema)
});
```

#### 10.2.2 状态流转与版本回退不变式
- **新增流转**：`pending → superseded`（仅当同一图谱的新提案通过 `supersedes` 显式替代它时发生，同时移入 `patches/archive/`）。
- **版本回退不变式（重要）**：`rollbackGraph` 在计算提案同步变更时，跳过 `rec.patch.state === "rejected" || rec.patch.state === "superseded"`。
  - 已被替代的旧提案视为终态历史草稿，**绝不因版本回退而复活回 Patch 待审区**（即使某提案曾经历「应用 → 回退返待审 → 被新提案 `supersedes` 替代」，后续反向回退也不应将已替代旧案与新案同时复活造成冲突）。

#### 10.2.3 触达目标提取与确定性重叠检测纯函数

在 `packages/core/src/patch.ts` 新增并经 `packages/core/src/index.ts` 导出：

```ts
export interface PatchTouchedTargets {
  /** 直接增/改/删（含级联删除子树）涉及的节点 ID，去重并字典序排序。 */
  nodeIds: string[];
  /** 直接增/删或因删节点牵连的边主键 `${source}->${target}`，去重并字典序排序。 */
  edgeKeys: string[];
  /** 被删除的节点 ID 集合（含级联子树），用于判定与另一提案结构引用的冲突。 */
  removedNodeIds: string[];
  /** 操作中结构引用到的节点 ID（parentId / after / 边 source / target）。 */
  referencedNodeIds: string[];
}

export interface PeerPatchOverlap {
  overlappingPatchIds: string[];
  overlappingNodeIds: string[];
  overlappingEdgeKeys: string[];
}

export interface PendingOverlapDetail {
  patchId: string;
  title: string;
  author: string;
  createdAt?: string;
  overlappingNodeIds: string[];
  overlappingEdgeKeys: string[];
}

export function extractPatchTouchedTargets(
  ops: ReadonlyArray<Op | PatchOp>,
  baseGraph?: Graph
): PatchTouchedTargets;

export function findPendingPatchOverlaps(
  candidateOps: ReadonlyArray<Op | PatchOp>,
  pendingPatches: ReadonlyArray<Pick<PatchFile, "id" | "title" | "author" | "createdAt" | "ops">>,
  currentGraph?: Graph
): PendingOverlapDetail[];

export function computePendingPatchOverlaps(
  pendingPatches: ReadonlyArray<Pick<PatchFile, "id" | "title" | "author" | "createdAt" | "ops">>,
  currentGraph?: Graph
): Map<string, PeerPatchOverlap>;
```

**确定性触达与重叠判定规则**：
1. **逐条 `op` 收集规则**（若提供 `baseGraph`，基于其查询级联子树与关联边）：
   - `add_node`：
     - `nodeIds += op.node.id`；
     - `referencedNodeIds += [op.node.parentId?, op.after?]`（注意：**不把 `parentId` 计入 `nodeIds`**，确保在同一容器下分别新增不同兄弟节点 `Q_CRAWL_9` 与 `Q_CRAWL_10` 属于合法并行、**不误报重叠**）。
   - `update_node`：
     - `nodeIds += op.id`；
     - `referencedNodeIds += [op.set?.parentId (非 null)?, op.set?.after (非 null)?]`。
   - `remove_node`：
     - `removed = (op.cascade && baseGraph) ? collectSubtreeIds(baseGraph.nodes, op.id) : [op.id]`；
     - `nodeIds += removed`，`removedNodeIds += removed`；
     - 若提供 `baseGraph`：`edgeKeys +=` 所有至少一端属于 `removed` 的既有边主键。
   - `add_edge` / `remove_edge`：
     - `edgeKeys += edgeKey(op.source, op.target)`；
     - `referencedNodeIds += [op.source, op.target]`。
2. **两份提案 A 与 B 构成重叠的充要条件**（满足任一即重叠）：
   - **节点写-写重叠**：`A.nodeIds ∩ B.nodeIds ≠ ∅`；
   - **边写-写重叠**：`A.edgeKeys ∩ B.edgeKeys ≠ ∅`；
   - **删除-引用结构冲突**：`(A.removedNodeIds ∩ B.referencedNodeIds) ∪ (B.removedNodeIds ∩ A.referencedNodeIds) ≠ ∅`（例如提案 A 级联删除容器 `Q_CRAWL`，提案 B 在 `Q_CRAWL` 下新增节点或连线，必然命中此规则并被归入 `overlappingNodeIds`）。

---

### 10.3 第 1 层 & 第 2 层（P0）：协议层治理规范

#### 10.3.1 存储层扩展（`packages/server/src/storage.ts`）

1. **新增结构化错误类 `PendingPatchOverlapError`**：
   ```ts
   export class PendingPatchOverlapError extends Error {
     readonly code = "PENDING_PATCH_OVERLAP";
     readonly overlaps: PendingOverlapDetail[];
     readonly hint: string;
   }
   ```
2. **扩展 `proposePatch` 入参与返回**：
   ```ts
   export interface ProposePatchParams {
     workspaceRoot: string;
     graphId: string;
     title: string;
     rationale: string;
     author?: string;
     ops: Op[];
     /** 可选：显式替代的同图待审提案 ID 列表；成功提交后旧案自动置为 superseded 归档。 */
     supersedes?: string[];
     /** 可选：默认 false；设为 true 时显式放行与未替代待审提案的重叠。 */
     allowOverlap?: boolean;
   }

   export interface ProposePatchResult {
     patch: PatchFile;
     filePath: string;
     relFile: string;
     summary: OpSummaryCounts;
     supersededPatchIds: string[];
     pendingCount: number;
   }
   ```
3. **写锁内确定性事务执行顺序（`withWorkspaceLock`）**：
   1. 校验 `ops.length > 0`（`EMPTY_OPS`）并 `readValidatedGraph(workspaceRoot, graphId)`；
   2. 若传入 `supersedes`（去重后非空），逐项校验：
      - 防路径穿越（禁止 `/`、`\`、`..`）；
      - 通过 `findPatchRecord` 查找：必须存在、`!rec.archived`、`rec.patch.state === "pending"` 且 `rec.patch.graphId === loaded.graph.id`；
      - 任一项不满足立即抛出 `ApplyError`（诊断码 `INVALID_SUPERSEDES`），**零文件写入**；
   3. 执行 `preparePatchOps(loaded.graph, ops, { fileExists, resolveLinkedGraph })` 完成全量语义校验并生成 `before` / `deps`；
   4. 读取当前图谱所有待审提案，**排除本次 `supersedes` 集合**后得到 `remainingPending`；
   5. 调用 `findPendingPatchOverlaps(prepared.ops, remainingPending, loaded.graph)`：
      - 若命中重叠且 `params.allowOverlap !== true`，抛出 `PendingPatchOverlapError`（`code: "PENDING_PATCH_OVERLAP"`），附完整 `overlaps` 与三选一行动 `hint`（① 调 `list_pending_patches` 融合后带 `supersedes` 重提；② 先提醒用户审阅旧提案；③ 确需并存时传 `allowOverlap: true`）；**零新文件写入、零旧案状态变更**；
   6. 生成新 `PatchFile`（若 `supersedes` 非空写入 `supersedes` 字段），原子写入 `.thoughtchain/patches/<newId>.patch.json`；
   7. 遍历每个待替代旧提案：设置 `state: "superseded"`、`supersededBy: newId`、`supersededAt: nowIso`，调用既有 `archivePatchUnlocked`（继承 Windows 中文路径 `unlinkSync` 重试与先写终态防呆）；
   8. 计算当前该图谱剩余待审数 `pendingCount`，返回 `ProposePatchResult`。
4. **增强 `listPendingPatches(workspaceRoot, graphId?)`**：
   - `PendingPatchRecord` 新增字段：
     - `touched: PatchTouchedTargets`；
     - `overlap: PeerPatchOverlap`（按同一 `graphId` 分组调用 `computePendingPatchOverlaps` 计算，跨图谱不互相干扰）。
5. **新增批量驳回函数 `rejectPatchesBatch`**：
   ```ts
   export async function rejectPatchesBatch(
     workspaceRoot: string,
     graphId: string,
     patchIds: string[]
   ): Promise<{ rejectedIds: string[]; skippedIds: string[] }>;
   ```
   - 在单次 `withWorkspaceLock` 内逐个检查（仅处理属于 `graphId` 且未归档 `pending` 的提案），调用 `archivePatchUnlocked` 置为 `rejected`；不存在/非同图/非待审的 ID 记入 `skippedIds` 而不中断其余项。

#### 10.3.2 MCP Server 契约升级（`packages/server/src/mcp.ts`）

MCP 工具总数升级为 **8 个**（7 个只读工具 + 1 个提案写入工具）：

1. **新增只读工具 `list_pending_patches`**
   - **描述**：列出工作区（或指定图谱）当前所有待审变更提案（按最新到最旧排序），返回 ID、标题、提交时间、理由、触达节点/边集合、与当前图谱的冲突评估、与其他待审提案的重叠关系以及操作清单。修改图谱前若存在待审提案，请先调用本工具确认是否应融合并替代旧提案。
   - **入参 Schema（Zod）**：
     - `graphId?: z.string().min(1)`（可选；省略时列出工作区全部图谱的待审提案）
     - `includeOps?: z.boolean()`（可选，默认 `true`；传 `false` 时省略 `ops` 数组以节省 token）
   - **返回**：
     ```json
     {
       "ok": true,
       "workspaceRoot": "...",
       "count": 2,
       "patches": [
         {
           "id": "20261202-094323-codex-patch-2636",
           "graphId": "announcement-source-replacement",
           "title": "...",
           "author": "codex",
           "rationale": "...",
           "createdAt": "2026-12-02T01:43:23.998Z",
           "baseHash": "sha256:...",
           "supersedes": [],
           "file": ".thoughtchain/patches/...",
           "summary": { "totalOps": 10, "...": 0 },
           "touchedNodeIds": ["Q0", "Q0_LARGE", "..."],
           "touchedEdgeKeys": ["Q0_LARGE->Q0_FREEZE"],
           "isStale": false,
           "hasConflicts": false,
           "conflictCount": 0,
           "overlappingPatchIds": ["..."],
           "overlappingNodeIds": ["Q0", "..."],
           "overlappingEdgeKeys": [],
           "ops": [ ... ]
         }
       ]
     }
     ```
2. **只读发现工具附带轻量化待审提醒**（仅在服务端 MCP 层组装，不修改 `@tchain/core` 纯函数签名）：
   - `get_graph_overview(graphId, maxDepth?)`：当目标图谱存在待审提案时，在返回 JSON 中附带 `pendingPatches: { count, items: [{ id, title, createdAt, touchedNodeIds }] }`；
   - `get_node_context(graphId, nodeId, format, maxTokens?)`：当目标图谱存在待审提案时：
     - `format === "md"`：在 Markdown 顶部附加 1–2 行提醒（若该 `nodeId` 本身位于某待审提案的 `touchedNodeIds` 中，明确标出 `⚠️ 注意：当前节点 <nodeId> 已被待审提案 <id> 涉及`；否则简要提示 `当前图谱共有 N 份待审提案，修改前可调用 list_pending_patches 确认`）；
     - `format === "json"`：在返回对象中附带 `pendingPatches` 摘要。
3. **升级写入提案工具 `propose_graph_patch`**
   - **新增可选入参（Zod）**：
     - `supersedes?: z.array(z.string().min(1))`：显式替代的同图待审提案 ID 列表；提交成功后旧提案自动归档为 `superseded`，保持待审队列唯一干净；
     - `allowOverlap?: z.boolean()`（默认 `false`）：仅当明确需要与现有重叠待审提案并存供用户分别审查时传 `true`。
   - **成功返回新增字段**：
     - `supersededPatchIds: string[]`；
     - `pendingCount: number`（该图谱当前待审总数）；
     - `pendingNotice?: string`（始终给出简短审阅提醒；当 `pendingCount >= 2` 时显式提示“当前图谱已积压 N 份待审提案，请提醒用户先在工作台审查后再继续叠加”）。
   - **错误返回新增错误码（`isError: true`）**：
     - `PENDING_PATCH_OVERLAP`：`{ ok: false, code: "PENDING_PATCH_OVERLAP", message, overlaps, hint }`；
     - `INVALID_SUPERSEDES`：`{ ok: false, code: "INVALID_SUPERSEDES", message, diagnostics }`。
4. **更新 `TCHAIN_MCP_INSTRUCTIONS`**：
   - 追加多提案协作规则：若目标图谱已有待审 Patch，提交新提案前先调用 `list_pending_patches` 检查重叠；若新提案迭代并取代了未审旧提案，使用 `supersedes` 原子替代；每次成功提交后在回复末尾简短提醒用户前往工作台审查。

#### 10.3.3 CLI 与本地 HTTP API 扩展

- **CLI（`packages/server/src/cli.ts`）**：
  - `tchain patch propose <graph> -f <file>` 新增选项：
    - `--supersedes <ids>`（逗号分隔的待审提案 ID；同时兼容输入 JSON 文件中的 `supersedes: string[]` 字段，CLI 参数覆盖文件字段）；
    - `--allow-overlap`（显式放行重叠）；
    - 成功输出补充 `supersededPatchIds` 与 `pendingCount`；失败时正确输出 `PENDING_PATCH_OVERLAP`（含 `overlaps` 与 `hint`）或 `INVALID_SUPERSEDES` 并设退出码为 `1`。
  - `tchain patch list [graph]`：每项输出补充 `touchedNodeIds`、`touchedEdgeKeys`、`overlappingPatchIds`、`overlappingNodeIds`。
- **HTTP API（`packages/server/src/server.ts`）**：
  - `GET /api/graphs/:id/patches`：每项返回补充 `touched: PatchTouchedTargets` 与 `overlap: PeerPatchOverlap`；
  - `POST /api/graphs/:id/patches`：请求体 Schema 扩展可选 `supersedes?: string[]`、`allowOverlap?: boolean`：
    - 命中 `PendingPatchOverlapError` 返回 **`409 Conflict`**（`{ ok: false, code: "PENDING_PATCH_OVERLAP", message, overlaps, hint }`）；
    - 命中 `INVALID_SUPERSEDES` 返回 `400 Bad Request`；
    - 成功返回 `{ ok: true, patch, file, summary, supersededPatchIds, pendingCount }` 并广播 `patches:updated` SSE。
  - **新增 `POST /api/graphs/:id/patches/reject-batch`**：
    - 请求体：`{ patchIds: string[] }`（非空字符串数组）；
    - 调用 `rejectPatchesBatch`，成功返回 `{ ok: true, graphId, rejectedIds, skippedIds }`，仅广播 1 次 `patches:updated` SSE。

---

### 10.4 第 3 层 & 第 4 层（P1）：Web 工作台防呆与提醒规范

1. **审阅队列时序透明化（`PatchReviewDrawer.tsx`）**：
   - 保持最新在前排序（与顶部通知横幅 `pendingPatches[0]` 一致）；
   - 当 `pendingPatches.length > 1` 时，Tab 栏明确展示：
     - `#1` 附带 `最新` 徽标；
     - 每个 Tab 显示简短提交时间（复用 `packages/web/src/utils/time.ts`，如 `09:43` / `12-01 23:43`）；
     - 若 `item.overlap.overlappingPatchIds.length > 0`，显示琥珀色重叠警示标识；
   - 元信息卡片补充展示提交时间（相对时间，悬浮显示完整本地时间）与替代溯源徽标（当 `patch.supersedes?.length > 0` 时展示 `已替代 N 份旧提案`）。
2. **跨待审提案重叠警示条（`PatchReviewDrawer.tsx` & `TopBar.tsx`）**：
   - 在审阅抽屉中，当 `item.overlap.overlappingPatchIds.length > 0` 时展示醒目琥珀色警示框：
     - **正在查看非最新提案（索引 > 0 且与更新提案重叠）**：提示「存在更新的重叠待审提案（共同涉及 `Q0`、`Q0_LARGE` 等 N 个节点）。建议优先审阅 `#1 最新` 提案，避免先应用旧版引发覆盖或冲突」，并提供快捷按钮「切到最新提案」；
     - **正在查看最新提案（索引 = 0）**：提示「与队列中另外 N 份旧提案重叠修改了 `Q0`、`Q0_LARGE` 等节点；应用本提案后可一键驳回失效旧提案」。
   - `TopBar` 提案横幅在存在重叠提案时追加轻提示（如 `· 含重叠旧案`）。
3. **应用后一键批量驳回失效旧提案（`store.ts` + `TopBar.tsx` / `PatchReviewDrawer.tsx`）**：
   - 定义「完全失效旧提案」谓词：`item.evaluation?.hasConflicts === true && item.evaluation.defaultSelectedIndices.length === 0`；
   - 当工作台非汇报态且当前图谱存在至少 1 份完全失效旧提案时（例如刚应用完最新提案 `#1` 后，剩余 `#2/#3/#4` 全部冲突）：
     - 在顶栏横幅区域（或抽屉顶部）提供轻量操作条：`检测到 N 份待审提案已与当前图谱完全冲突（0 项可安全应用）` + **「一键驳回失效旧案」**按钮；
     - 点击后调用 `POST /api/graphs/:id/patches/reject-batch`，批量归档为 `rejected`、刷新待审列表并弹出 Toast 反馈（如 `已批量驳回并归档 3 份失效提案`）。
4. **浏览器标签页动态标题提醒（`App.tsx`）**：
   - 在 `App.tsx` 中通过 `useEffect` 同步 `document.title`：
     - **汇报态（`view === "report"`）**：始终保持纯净 `${graphTitle} - tchain`，零待审前缀干扰投屏；
     - **工作态 / 焦点态**：
       - 当前图谱 `pendingPatches.length > 0` → `(${pendingPatches.length}待审) ${graphTitle} - tchain`；
       - 当前图谱无待审，但工作区其他图谱合计 `otherPending > 0` → `(其他图 ${otherPending}待审) ${graphTitle} - tchain`；
       - 全部为 0 → `${graphTitle} - tchain`。

---

### 10.5 实施清单与验收标准（Codex 执行核对表）

#### 改动范围规划

| 阶段 | 层级 | 文件 | 核心改动 |
| :---: | :--- | :--- | :--- |
| **P0** | Core | `packages/core/src/patch.ts`、`index.ts` | 扩展 `PatchStateSchema`（`superseded`）与 `PatchFileSchema`（`supersedes` / `supersededBy` / `supersededAt`）；实现 `extractPatchTouchedTargets`、`findPendingPatchOverlaps`、`computePendingPatchOverlaps` |
| **P0** | Server | `packages/server/src/storage.ts` | 新增 `PendingPatchOverlapError`、`rejectPatchesBatch`；扩展 `proposePatch` 支持 `supersedes` / `allowOverlap` 与节点级写时重叠门禁；`listPendingPatches` 附带 `touched` / `overlap`；`rollbackGraph` 跳过 `superseded` 状态 |
| **P0** | Server | `packages/server/src/mcp.ts` | 新增 `list_pending_patches` 工具；`get_graph_overview` / `get_node_context` 注入轻量化待审提醒；`propose_graph_patch` 支持 `supersedes` / `allowOverlap` 与 `pendingNotice`；更新 `TCHAIN_MCP_INSTRUCTIONS` |
| **P0** | Server | `packages/server/src/server.ts`、`cli.ts` | `GET /patches` 返回 `touched` / `overlap`；`POST /patches` 支持 `supersedes` / `allowOverlap` 及 `409 PENDING_PATCH_OVERLAP`；新增 `POST /patches/reject-batch`；CLI `patch propose` / `list` 同步支持 |
| **P0** | Server | `packages/server/src/store.ts` | 文件监听等待写锁释放后合并通知，待审队列指纹去重，避免批量归档与显式 HTTP 通知重复广播 |
| **P1** | Web | `packages/web/src/api.ts`、`store.ts`、`App.tsx`、`TopBar.tsx`、`PatchReviewDrawer.tsx`、`styles.css` | 审阅队列时间与「最新」徽标、跨提案重叠警示条与快捷切最新、完全失效旧案「一键驳回失效旧案」操作、非汇报态 `document.title` 动态 `(N待审)` 提醒 |

#### 核心验收标准

**P0（Core + Server + MCP + CLI + HTTP）**：
- [x] **向后兼容**：`.tgraph.json` Schema 零变更；存量 174 项测试全部通过；既有不含 `supersedes` / `supersededBy` 的旧 `.patch.json` 正常解析与审阅；
- [x] **重叠检测精度（Core 单测）**：
  - 同节点修改/新增重名节点/修改同一条边 → 准确命中重叠；
  - 同容器下分别 `add_node` 新增两个不同子节点 → **不误报重叠**；
  - 提案 A 级联删除容器、提案 B 在该容器内修改子节点或新增子节点/连边 → 准确命中结构重叠；
- [x] **写时软门禁与 `supersedes` 原子性（Server 测试）**：
  - 修改不重叠节点的两份提案并行提交均成功；
  - 修改重叠节点且未传 `supersedes` / `allowOverlap` → 返回 `PENDING_PATCH_OVERLAP`（HTTP `409`），包含精确重叠提案 ID 与节点列表，且磁盘不产生新文件；
  - 传入合法 `supersedes: [oldId]` → 新提案落盘，旧提案原子归档至 `patches/archive/` 且 `state: "superseded"`、`supersededBy: newId`、`supersededAt` 正确记录，待审列表仅剩新提案；
  - 传入不存在 / 跨图谱 / 已归档的 `supersedes` → 返回 `INVALID_SUPERSEDES`（HTTP `400`），零文件改动；
  - 显式传 `allowOverlap: true` → 放行并存，`listPendingPatches` 正确标出双方 `overlap`；
  - 中文工作区路径下 `supersedes` 归档正常清理旧待审文件；
- [x] **回退不变式（Server 测试）**：提案 A 经「应用 → 回退返待审 → 被提案 B `supersedes` 替代」后，再执行反向回退时，A 保持 `superseded` 绝不复活；
- [x] **批量驳回与 MCP 闭环（集成测试）**：
  - `POST /api/graphs/:id/patches/reject-batch` 批量驳回多份待审提案并跳过已处理项；
  - MCP `list_pending_patches` 返回完整待审信息与重叠关系；`get_graph_overview` / `get_node_context` 在存在待审时附带轻提醒；`propose_graph_patch` 支持 `supersedes` / `allowOverlap` 并正确返回 `supersededPatchIds` / `pendingCount` / `pendingNotice` 与 `PENDING_PATCH_OVERLAP`。

**P1（Web 工作台交互）**：
- [x] 多份待审提案时，抽屉 Tab 显示「最新」标识、提交时间与重叠警示标识；元信息卡片展示提交时间与「已替代 N 份旧提案」；
- [x] 查看存在重叠的旧提案时，警示条明确提示存在更新提案且支持一键切到 `#1 最新`；
- [x] 应用最新提案导致其余旧提案全部冲突后，界面展示「一键驳回失效旧案」入口，点击可一次性归档清理并刷新列表；
- [x] 非汇报态下浏览器标签页标题动态显示 `(N待审)` 前缀，切入汇报态或待审清空后自动恢复纯净标题；
- [x] 全量测试、TypeScript 类型检查与生产构建全部通过。

