# tchain「AI 上下文复制 & MCP 变更协作」优化需求文档

节点上下文的记录、证据和冲突投影见 [N12 开工与回查](decision-records-context.md)。同一提案内的依据、决定、验证和实施组见 [N12 提案契约](decision-records-core.md)。

- **文档版本**：v1.1（已实施，commit `2e0363b`）
- **创建日期**：2026-12-14
- **更新日期**：2026-12-16
- **涉及仓库**：`tchain`（`packages/core` / `packages/web` / `packages/server`）
- **需求来源**：真实项目（`finance-news-flash` / `announcement-source-replacement` 节点 `Q6` 决策变更）中，用户通过工作台向带 `tchain-mcp` 的 AI Agent 发起图谱变更与文档同步的端到端复盘。

---

## 一、问题背景

在 ThoughtChain（`tchain`）的日常使用中，存在两类高频人机协作场景：

1. **无 MCP 的外部对话场景**（如网页版 AI）：AI 无法读取本地图谱文件，用户通过节点详情面板的 **「复制 AI 上下文」**（`InspectorDrawer.tsx` → `compileContext`）将 6 段式 Markdown 上下文简报粘贴给 AI，让新会话快速了解来龙去脉。
2. **已接入 `tchain-mcp` 的本地 Agent 变更协作场景**（如 Antigravity / Claude Code / Codex）：用户在工作台定位到待变更节点（如决策节点 `Q6`），结合该节点信息向 Agent 发出变更指令，要求 Agent 联动排查下游受影响节点、同步业务文档并提交 `propose_graph_patch`。

当前 `tchain` 的上下文编译与 MCP 读取能力主要围绕**单节点阅读（场景 1）**设计，在**场景 2（高并发查改、多节点联动 Patch）**下暴露出明显的路由摩擦、信息盲区与 Token 浪费。

---

## 二、核心痛点分析

| 编号 | 痛点类别 | 现状与真实表现（以 `Q6` 变更实测为例） | 根因定位 |
| :---: | :--- | :--- | :--- |
| **P1** | **缺少机读定位标识，开局走弯路** | 用户复制节点卡片或使用「复制 AI 上下文」后，文本中只含图谱中文标题（`任务10：公告数据源替代与流程接入`），不含 `graphId` 与 `workspace`。Agent 无法直接精确路由，要么额外调用 `list_graphs` 做标题反查，要么在无图谱提示时全仓 grep 绕路。 | [`renderMarkdown`](../../packages/core/src/context.ts#L123-L126) 标题未输出 `graphId`；前端直调 `compileContext` 未注入 `workspaceId`；[`search_nodes`](../../packages/server/src/mcp.ts#L568-L576) 强制要求 `graphId`。 |
| **P2** | **有 MCP 与无 MCP 场景混用同一份重型上下文** | 对已接 `tchain-mcp` 的 Agent，直接粘贴完整 6 段式简报会把几千字重复的 `① 全局目标` 与几十条远端附件全部塞进聊天框，稀释用户变更指令且浪费上下文窗口；而用户手打片段又容易漏掉 `graphId`/子节点状态。 | [`InspectorDrawer.tsx`](../../packages/web/src/components/InspectorDrawer.tsx#L336-L351) 仅有单一按钮「复制 AI 上下文」，无面向 MCP Agent 的轻量锚点模式。 |
| **P3** | **容器节点存在“子树对外边”盲区，易留悬空依赖** | 修改决策容器 `Q6` 时，`get_node_context(Q6)` 的 `⑤` 段仅列出了子节点 `Q6_1`/`Q6_2` 的标题，完全未呈现 `Q6_1 --depends_on--> Q_COMPAT_1` 这条关键出边。若未逐个再查子节点，把 `Q6_1` 改为 `parked` 后会留下悬空阻塞边。 | [`compileContext`](../../packages/core/src/context.ts#L408-L423) 的 `predecessors`/`successors`/`revises*` 仅统计 `nodeId` 本身，未聚合 `descendantsMap.get(nodeId)` 的跨边界连线。 |
| **P4** | **前端复制不限长，远端附件严重刷屏** | 点击「复制 AI 上下文」不设 `maxTokens`，当远端兄弟分支或搁置分支（如 `Q_PDF_HYBRID`）挂有多份长 `note` 实测报告时，剪贴板动辄输出数千字与当前节点弱相关的附件明细。 | [`InspectorDrawer.tsx`](../../packages/web/src/components/InspectorDrawer.tsx#L339) 调用 `compileContext` 未传裁剪/折叠参数；[`evidencePaths`](../../packages/core/src/context.ts#L425-L446) 虽已按距离排序，但未保留 `distance` 字段供分层渲染。 |
| **P5** | **MCP 批量改下游节点时 Token 暴涨且缺原始字段** | 一次决策变更常需联动更新 5~10 个下游节点（本次共查 11 个节点）。连续调 `get_node_context` 每次都重复返回整段全局目标、上游长结论与全量证据列表，80%+ 内容重复并频繁触发大输出落盘；且 Markdown 渲染视图丢失原始结构，不利于 `update_node` 精准保真改写。 | MCP 仅有面向单点阅读的 `get_node_context`，缺少面向 Patch 构造的轻量批量原始读取工具 `get_nodes`；同时 `search_nodes` 不支持跨工作区全图检索。 |

---

## 三、总体解决思路

围绕 **“前端一键复制更精准轻量 + 核心编译器补齐容器边视角与远端折叠 + MCP 补齐批量读原值与跨图检索”** 三层协同改造：

```mermaid
flowchart LR
    subgraph CORE["@tchain/core (context.ts)"]
        C1["R1: renderMarkdown 顶部机读元信息行"]
        C2["R3: ⑤ 段补充子树对外边摘要"]
        C3["R4: evidencePaths 携带 distance 并支持远端折叠"]
        C4["R2: 新增 compileNodeAnchor 轻量锚点编译"]
    end

    subgraph WEB["@tchain/web (InspectorDrawer.tsx)"]
        W1["R2: 主按钮 + 下拉双模式<br/>完整上下文 / 轻量 MCP 锚点"]
        W2["R4: 默认开启远端附件折叠<br/>并传入 workspaceId"]
    end

    subgraph MCP["@tchain/server (mcp.ts)"]
        M1["R5a: 新增 get_nodes 批量读取原始节点 JSON"]
        M2["R5b: search_nodes 支持 graphId 可选跨全工作区检索"]
    end

    C1 --> W1
    C2 --> W1
    C2 --> C4
    C3 --> W2
    C4 --> W1
    W1 -->|"用户一键复制 + 变更说明"| AGENT["AI Agent"]
    AGENT -->|"精确 graphId/nodeId"| M1
    AGENT -->|"无 graphId 时兜底"| M2
```

---

## 四、详细需求与解决方式（R1 ~ R5）

### R1：`renderMarkdown` 顶部补一行机读元信息

- **目标**：无论从 Web 按钮、CLI 还是 MCP 导出 Markdown 上下文，AI 都能在首行无歧义提取路由四元组，无需再通过图谱中文标题反查 `graphId`。
- **解决方式**：
  1. 在 `CompileContextOptions` 中新增可选参数 `workspaceId?: string`（Web 端传入 `activeWorkspaceId`，MCP/CLI 端传入解析后的 `ws.id`）。
  2. 在 `CompiledContextData` 中补充可选字段 `workspaceId?: string`。
  3. 在 [`renderMarkdown`](../../packages/core/src/context.ts#L123-L126) 标题行紧下方固定插入一行机读元信息：
     ```markdown
     # 上下文包：任务10：公告数据源替代与流程接入（目标节点：Q6）

     > `workspace`: `finance-news-flash` | `graphId`: `announcement-source-replacement` | `nodeId`: `Q6` | `type`: `decision` | `status`: `todo`
     ```
     - 若未传入 `workspaceId`，自动省略 `workspace` 项，保持其余字段稳定顺序。
     - 若节点存在状态继承（`inheritedStatusFrom`），写作 `status`: `parked (inherited from Q_PDF_HYBRID)`。
  4. **兼容性**：属于纯增量信息行，不影响现有 6 段式 Markdown 结构与 `format: "json"` 字段契约。

---

### R2：前端拆成「完整上下文」与「轻量 MCP 锚点」双模式（主操作 + 下拉菜单）

- **目标**：区分「无 MCP 外部对话」与「已接 `tchain-mcp` 的本地 Agent 变更协作」两类场景，让用户能一键复制恰到好处的信息量。
- **解决方式**：
  1. **核心层新增轻量锚点编译函数**（`@tchain/core`，如 `compileNodeAnchor(graph, nodeId, options?)` 或 `compileContext` 扩展 `mode?: "full" | "anchor"`）：
     - 输出紧凑 Markdown（目标控制在 ~150–400 tokens），固定包含：
       - 机读元信息头（同 R1：`workspace` / `graphId` / `nodeId` / `type` / `status`）
       - 当前节点：`title`、`description`、`conclusion`、`statusNote`、`metrics`、`linkedGraph`
       - 结构关系：所属容器链（仅 ID + 标题单行面包屑）、直接子节点列表（ID / 标题 / type / status）、直接出入边 + **子树对外边摘要（复用 R3）**
       - 当前节点直接挂载的附件路径（`distance = 0`，不含远端附件）
       - 可选底部占位（由前端「变更指令模式」决定是否附带，或保持纯粹锚点由用户在上方书写变更指令；建议默认**纯粹锚点**，不强塞空模板，避免不改图只提问时还要手动删占位符）。
  2. **前端 UI 改造**（[`InspectorDrawer.tsx`](../../packages/web/src/components/InspectorDrawer.tsx#L416-L426)）：
     - 将原有单一按钮改造为 **Split Button（主按钮 + 下拉箭头菜单）**：
       - **主按钮**：一键触发当前默认模式（建议记住用户上次选择的模式，存于 `localStorage`，首次默认可为「复制 AI 上下文」或按团队偏好切换），Toast 明确提示所复制模式与估算 Token 数（例如：`已复制 Q6 的轻量 MCP 锚点（约 180 tokens）`）。
       - **下拉菜单项**：
         1. **复制完整 AI 上下文（6 段简报）** — 适合无 MCP 的新会话/网页 AI，默认开启 R4 远端附件折叠；
         2. **复制完整 AI 上下文（展开全部附件）** — 不折叠远端附件，供需要全量证据清单时使用；
         3. **复制轻量 MCP 锚点** — 适合已接 `tchain-mcp` 的本地 Agent，极省 Token，专用于发起变更/讨论。

---

### R3：在 `compileContext` 的 `⑤` 中补充「子树对外边摘要」

- **目标**：消除修改容器节点（如 `Q6`、`Q_FILTER`、`Q_CRAWL`）时的跨边界依赖盲区，防止搁置/删除/重构容器内子节点时遗漏外部连线。
- **解决方式**：
  1. **核心层计算逻辑**（[`context.ts`](../../packages/core/src/context.ts#L394-L423)）：
     - 当 `children.length > 0`（即目标节点为容器）时，取其全部子孙集合 `descendantSet = new Set(derived.descendantsMap.get(nodeId) ?? [])`，子树总集合 `subtreeSet = new Set([nodeId, ...descendantSet])`。
     - 遍历 `descendantSet` 中每个子孙节点 `d` 的所有 `incomingEdges` 与 `outgoingEdges`：
       - **子树对外输入边**（`subtreeExternalIncoming`）：`edge.source` 不在 `subtreeSet` 内，记录 `{ innerNodeId: d, innerNodeTitle, externalNodeId: edge.source, externalNodeTitle, externalStatus, edgeKind }`；
       - **子树对外输出边**（`subtreeExternalOutgoing`）：`edge.target` 不在 `subtreeSet` 内，记录 `{ innerNodeId: d, innerNodeTitle, externalNodeId: edge.target, externalNodeTitle, externalStatus, edgeKind }`。
     - 去重并按节点顺序稳定排序，写入 `CompiledContextData.currentAndNeighbors.subtreeExternalEdges`（同时纳入 `format: "json"` 与轻量锚点输出）。
  2. **Markdown 渲染**（`⑤ 当前任务与邻接节点` 末尾，仅在非空时输出）：
     ```markdown
     - **子树对外边摘要（子节点跨容器连线）**：
       - 输入：`Q1 不购买Gangtise数据服务 [done]` --`depends_on`--> `Q6_1 考虑采用：巨潮资讯自带无层级公告分类`
       - 输出：`Q6_1 考虑采用：巨潮资讯自带无层级公告分类` --`depends_on`--> `Q_COMPAT_1 冻结巨潮单源公告持久化 Schema [todo]`
     ```
  3. **叶节点零冗余**：若目标节点无子节点或子树无跨边界连线，不输出该小节。

---

### R4：前端复制支持折叠远端附件

- **目标**：避免远端祖先/搁置分支的大量长 `note` 附件在剪贴板中刷屏，突出当前节点及近邻的直接证据，同时保留远端文档的可发现性。
- **解决方式**：
  1. **核心层保留距离元数据并增加折叠选项**（[`context.ts`](../../packages/core/src/context.ts#L23-L30)）：
     - `ContextEvidenceEntry` 新增 `distance: number`（直接取自已计算好的 `upstreamDistance.get(n.id) ?? 0`）。
     - `CompileContextOptions` 新增：
       - `collapseRemoteEvidence?: boolean`（默认 `false` 保持 API/CLI 既有行为兼容；Web 端主按钮默认传 `true`）；
       - `remoteEvidenceThreshold?: number`（默认 `2`，即 `distance <= 1` 为近端证据、`distance >= 2` 为远端证据）。
  2. **分层渲染规则**（当 `collapseRemoteEvidence: true` 时）：
     - **近端证据（`distance <= 1`：目标节点自身 + 直接父节点/直接前置节点）**：保持现有完整展示（`[nodeId] 标题 — \`path\`（完整 note）`）。
     - **远端证据（`distance >= 2`：如顶层 `Q`、远端 `Q8`/`Q_PDF_HYBRID` 等）**：折叠为精简索引区，省略冗长 `note`，仅保留 `[nodeId] 标题 — \`path\`` 单行索引，并在段尾标注已折叠条数，例如：
       ```markdown
       - **远端参考证据（距离 ≥ 2，已省略备注，共 9 条）**：
         - [Q] 【公告数据源替代】交互式系统架构图 — `docs/.../announcement_source_replacement_architecture.html`
         - [Q_PDF_HYBRID] 302.ai MinerU 2.5 质量与速度实测报告 — `docs/.../【PDF解析】302.ai MinerU2.5质量与速度实测.md`
       ```
     - 若远端证据仍超过上限（如 > 10 条），可仅保留前 10 条并注明 `…其余 N 条远端附件已折叠，可通过 get_node_context 查看`。

---

### R5：MCP 侧新增批量轻量读原值工具 `get_nodes` + `search_nodes` 支持跨图搜索

#### R5a：新增 MCP 工具 `get_nodes`

- **定位**：专门服务于 Agent 在**构造 `propose_graph_patch` 前批量核对目标节点与受影响下游节点的原始字段**，替代多次调用 `get_node_context` 造成的 80%+ 重复 Token 浪费。
- **输入参数 Schema**（[`packages/server/src/mcp.ts`](../../packages/server/src/mcp.ts)）：
  ```ts
  {
    workspace: WORKSPACE_ARG_SCHEMA,
    graphId: z.string().min(1).describe("图谱 ID"),
    nodeIds: z.array(z.string().min(1)).min(1).max(50).describe("要读取的节点 ID 列表（最多 50 个）"),
    fields: z.array(z.enum([
      "parentId", "type", "title", "status", "statusNote", "description",
      "conclusion", "metrics", "attachments", "linkedGraph", "report",
      "createdAt", "updatedAt", "statusChangedAt"
    ])).optional().describe("可选：仅返回指定的原始字段子集；省略时返回节点全部原始字段"),
    includeEdges: z.boolean().default(true).describe("是否附带每个节点的直接出入边及容器子树对外边（默认 true）")
  }
  ```
- **返回结构（纯 JSON，无全局目标/历史背景冗余）**：
  ```json
  {
    "ok": true,
    "workspaceId": "finance-news-flash",
    "workspaceRoot": "C:\\aProject\\News_flash\\finance-news-flash",
    "graphId": "announcement-source-replacement",
    "graphHash": "sha256:...",
    "nodes": [
      {
        "id": "Q6",
        "raw": { "...节点在 .tgraph.json 中的精确原始字段..." },
        "derived": {
          "effectiveStatus": "todo",
          "inheritedStatusFrom": null,
          "isContainer": true,
          "childrenIds": ["Q6_1", "Q6_2"]
        },
        "edges": {
          "incoming": [],
          "outgoing": [],
          "subtreeExternalIncoming": [
            { "innerNodeId": "Q6_1", "source": "Q1", "kind": "depends_on" }
          ],
          "subtreeExternalOutgoing": [
            { "innerNodeId": "Q6_1", "target": "Q_COMPAT_1", "kind": "depends_on" }
          ]
        }
      }
    ],
    "notFoundIds": [],
    "pendingPatches": { "...若目标节点命中待审提案则附带摘要..." }
  }
  ```
- **核心价值**：
  - 一次调用拿齐 10 个受影响节点的精确原始字段（保留真实换行符、`metrics`、`attachments`），供 `update_node` 零失真改写；
  - 附带 `edges` 与 `subtreeExternal*`，彻底避免漏改连线；
  - 预计可将多节点联动变更场景的读图 Token 消耗降低 **70%~85%**，消除频繁落盘读临时文件。

#### R5b：升级 `search_nodes` 支持跨工作区全图搜索（`graphId` 可选）

- **现状**：[`search_nodes`](../../packages/server/src/mcp.ts#L568-L606) 强制要求 `graphId`，而同文件下方 [`get_graph_activity`](../../packages/server/src/mcp.ts#L614) 已支持省略 `graphId` 自动汇总工作区所有有效图谱。
- **解决方式**：
  1. 将 `search_nodes` 的 `graphId` 改为 `z.string().min(1).optional().describe("可选，图谱 ID；省略时扫描工作区所有有效图谱")`。
  2. **传入 `graphId` 时**：保持现有返回格式完全不变（向后兼容）。
  3. **省略 `graphId` 时**：遍历工作区全部有效图谱调用 `searchNodes(graph, query, status)`，每条命中附带 `graphId` 与 `graphTitle`，返回汇总结果：
     ```json
     {
       "ok": true,
       "workspaceId": "finance-news-flash",
       "workspaceRoot": "...",
       "scope": "workspace",
       "scannedGraphs": 4,
       "skippedInvalidGraphs": [],
       "count": 15,
       "hits": [
         {
           "graphId": "announcement-source-replacement",
           "graphTitle": "任务10：公告数据源替代与流程接入",
           "id": "Q6",
           "type": "decision",
           "title": "...",
           "status": "todo",
           "effectiveStatus": "todo",
           "matchedFields": ["id", "title"]
         }
       ]
     }
     ```
  4. **补充匹配优化**：若 `query` 精确命中某个节点的 `id`（大小写不敏感，如 `Q6`），在跨图结果中将该精确命中项排在最前，确保 Agent 仅凭节点 ID 就能一步定位所属图谱。

---

## 五、改造前后协作流程对比

```mermaid
flowchart TD
    subgraph BEFORE["改造前（本次 Q6 实测）"]
        B1["用户粘贴：Q6 标题片段 + 变更决策"] --> B2["Agent 无 graphId，全仓扫文档反查"]
        B2 --> B3["逐个调 get_node_context × 11 次<br/>80% 重复上下文 + 7 次落盘读临时文件"]
        B3 --> B4["额外查 Q6_1 才偶然发现 Q6_1→Q_COMPAT_1 出边"]
        B4 --> B5["从渲染 Markdown 手工还原长文案提交 Patch"]
    end

    subgraph AFTER["改造后（目标流程）"]
        A1["用户在工作台点「复制轻量 MCP 锚点」<br/>顶部写变更决策一起发给 Agent"] --> A2["Agent 首行直取 workspace + graphId + Q6<br/>并直接看到 Q6_1→Q_COMPAT_1 子树对外边"]
        A2 --> A3["1 次 search_nodes 查受影响节点<br/>+ 1 次 get_nodes 批量拿精确原始 JSON"]
        A3 --> A4["同步文档并一次性精准提交 Patch"]
    end
```

---

## 六、实施范围、落地决策与验收状态

### 落地细节补充

- **双模式默认选项与持久化**：Web 端 Split Button 首次默认选中 **`full-collapsed`（复制完整 AI 上下文 · 6 段简报，默认折叠远端附件备注）**，与旧版主按钮保持行为兼容；用户任选模式后写入 `localStorage`（键名 `tchain:inspector-context-copy-mode`），后续主按钮一键复用上次选择。
- **HTTP 接口一致性**：除 MCP `get_node_context` 与 Web 前端外，HTTP `GET /api/graphs/:id/context`（`packages/server/src/server.ts`）亦同步透传 `workspaceId`。
- **MCP 工具总数**：由 10 个扩展至 **11 个**（`list_workspaces` + 9 个只读发现/编译工具 + 1 个提案写入工具 `propose_graph_patch`），仍严格不暴露直接写图工具。

### 涉及模块与文件

| 模块 | 文件 | 变更内容 |
| :--- | :--- | :--- |
| `@tchain/core` | [`packages/core/src/context.ts`](../../packages/core/src/context.ts) | R1 元信息头、R2 `compileNodeAnchor` 轻量锚点编译器、R3 `computeSubtreeExternalEdges` 子树对外边计算与渲染、R4 `distance` 字段与 `collapseRemoteEvidence` 远端附件折叠 |
| `@tchain/web` | [`packages/web/src/utils/contextCopy.ts`](../../packages/web/src/utils/contextCopy.ts)、[`InspectorDrawer.tsx`](../../packages/web/src/components/InspectorDrawer.tsx)、[`styles.css`](../../packages/web/src/styles.css) | R2 三模式 Split Button（主操作 + 下拉菜单 + `localStorage` 模式记忆）、R4 透传 `workspaceId` 与默认 `collapseRemoteEvidence: true` |
| `@tchain/server` | [`packages/server/src/mcp.ts`](../../packages/server/src/mcp.ts)、[`server.ts`](../../packages/server/src/server.ts) | R5a 新增 `get_nodes` 批量读取工具；R5b `search_nodes` 支持 `graphId` 可选与精确 ID 置顶；`get_node_context` 与 HTTP `/graphs/:id/context` 透传 `workspaceId`；更新 `TCHAIN_MCP_INSTRUCTIONS` |
| 测试 | [`packages/core/test/context.test.ts`](../../packages/core/test/context.test.ts)、[`packages/web/test/contextCopy.test.ts`](../../packages/web/test/contextCopy.test.ts)、[`packages/server/test/mcpContextTools.test.ts`](../../packages/server/test/mcpContextTools.test.ts) 等 | 覆盖容器子树对外边、远端附件折叠、轻量锚点输出、双模式持久化、`get_nodes` 批量/字段裁剪/`notFoundIds`/`pendingPatches`、`search_nodes` 跨图与精确 ID 排序（42 个测试文件、294 条用例全部通过） |

### 验收标准（Definition of Done）

- [x] **R1**：在 Web 端点击复制后，剪贴板前 3 行包含精确的 `workspace`、`graphId`、`nodeId`、`type`、`status`（状态继承时显式注明 `inherited from ...`）。
- [x] **R2**：节点详情面板支持一键复制默认模式，且可通过下拉菜单切换「完整上下文（折叠远端附件）」「完整上下文（展开全部附件）」「轻量 MCP 锚点」并持久化至 `localStorage`；轻量锚点对典型决策节点的输出控制在 ~400 tokens 以内。
- [x] **R3**：对含跨容器依赖边的容器节点（如 `Q6`）编译上下文或锚点时，`⑤` 段准确列出 `Q6_1 → Q_COMPAT_1` 等子树对外出入边；叶节点与无跨边容器不输出空小节。
- [x] **R4**：开启 `collapseRemoteEvidence: true` 时，`distance <= 1` 附件保留完整 `note`，`distance >= 2` 附件折叠为无 `note` 的紧凑索引列表（超 10 条截断提示）；关闭时与旧输出完全一致。
- [x] **R5**：
  - 调用 `get_nodes(graphId, nodeIds)` 可单次返回最多 50 个节点的精确原始字段、派生状态、出入边及子树对外边，支持 `fields` 子集与 `includeEdges`，缺失 ID 显式归入 `notFoundIds` 并附带命中的 `pendingPatches` 摘要；
  - 省略 `graphId` 调用 `search_nodes(query="Q6")` 可跨工作区全部有效图谱返回结果，精确匹配 `id` 的条目置顶，且传入 `graphId` 时保持原契约 100% 向后兼容。
