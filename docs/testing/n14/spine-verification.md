# N14_SPINE · 独立「脉络」视图（`view=spine`）双真实图 DOM 核对与验收记录

**2026-12-20**　承接 [下半场方案稿 v0.4](../../features/decision-evolution-and-learning.md) 第 3.3 节 ③ 与第 6 节交付凭据要求（“两张真实图的截图与 DOM 核对”）。本次在本地 4377 全局 Hub（PID `63344`，前端构建 `5dbe9b926448`）对 `finance-news-flash` · `announcement-source-replacement` 与 `tchain` · `tchain` 两张真实图执行只读浏览器渲染、DOM 核对与交互验收，全程未修改任何图谱数据。

## 1. 自动化测试基线

- `pnpm typecheck`：3 包（`@tchain/core`、`@tchain/web`、`tchain`）全部通过。
- `pnpm exec vitest run --maxWorkers=3`：60 个测试文件 393 项测试全部通过（含新增 `packages/core/test/spine.test.ts` 4 项与 `packages/web/test/spineView.test.ts` 5 项，覆盖六步确定性规则、B05 零回归、B09 去重与 URL 恢复、B10 待审仅显示数量角标、ELK 隐藏执行容器卡片化及穿透连线文案）。
- `pnpm build`：后端与打包前端（`5dbe9b926448`）构建通过，4377 Hub 已通过 WMI 重启并跨会话复检 `/api/health` 正常。

## 2. 真实图一：公告图（`finance-news-flash` / `announcement-source-replacement`）

访问 URL：`http://127.0.0.1:4377/?workspace=finance-news-flash&graph=announcement-source-replacement&view=spine`（1440×900）

| 核对项 | 实测结果 | 结论 |
| --- | --- | --- |
| 顶栏第四视图与投屏安全 | 视图页签「脉络」`aria-selected="true"`；显示「全屏投屏」按钮；撤销/重做/历史按钮及待审展开横幅数量均为 `0` | 通过 |
| 脉络摘要条与可见节点数（B09） | 摘要条：`脉络视图 · 34/79 节点`、`折叠 2 处搁置/否决`、`已审决定 6`；画布 `[data-node-id]` 实测 `34` 个（与 `spine-count.mjs` 重放完全一致） | 通过 |
| 搁置/否决容器默认折叠 | `Q_LONG_PDF`、`Q_PDF_HYBRID` 均渲染为 `data-spine-shelved-card="true"` 折叠摘要卡；施工叶子 `Q_LONG_PDF_1`、`Q_PDF_HYBRID_1` 及补录新增节点 `Q_VERIFY_100` 默认均不在画布 DOM 中（`0`） | 通过 |
| 点击展开搁置折叠卡 | 点击 `Q_LONG_PDF` 卡内「展开」后，`Q_LONG_PDF_1` 立即出现，画布节点数 `34 → 39`，摘要条同步更新为 `折叠 1 处搁置/否决` | 通过 |
| 穿透连线标注 | 检测到 `20` 条穿透连线徽标（示例：`经过 1 个执行步骤 · ×2`、`经过 3 个执行步骤`、`经过 4 个执行步骤`、`经过 6 个执行步骤`） | 通过 |
| 有效决定承载与不重复计数 | `Q4` 显示角标 `3 决定`（全图 8 个节点承载角标，摘要条按决定 ID 严格去重为 `已审决定 6`，不重复计数） | 通过 |
| 从角标进入侧栏演进与只读保护 | 点击 `Q4` 打开右侧只读抽屉（0 个可编辑输入框、0 个删除按钮），展开「为什么」可见「演进（共 2 版）」与 `Q_VERIFY_100` 及默认折叠的「关联背景（2，非本决定直接依据）」 | 通过 |
| URL 刷新恢复（B09） | 直接打开含 `?view=spine` 路由或刷新后 URL 仍保留 `view=spine`、视图状态与 34 节点集合一致（路由双向解析另由 `spineView.test.ts` 单测覆盖） | 通过 |
| B05 回归（汇报态与泳道） | 切至「汇报态」后 `.tc-spine-summary-bar` 消失；开关「泳道」正常渲染 11 条泳道图例并可干净退出 | 通过 |

截图存证：

- [announcement-spine.png](screenshots/announcement-spine.png)（公告图 `view=spine` 全景，34/79 节点、2 处搁置折叠卡、已审决定 6）
- [announcement-spine-q4-sidebar.png](screenshots/announcement-spine-q4-sidebar.png)（展开 `Q_LONG_PDF` 后点击 `Q4` 侧栏只读查看「为什么 → 演进（共 2 版）」与 `Q_VERIFY_100`）

## 3. 真实图二：`tchain` 自举演进图（`tchain` / `tchain`）

访问 URL：`http://127.0.0.1:4377/?workspace=tchain&graph=tchain&view=spine`（1440×900）

| 核对项 | 实测结果 | 结论 |
| --- | --- | --- |
| 脉络摘要条与可见节点数 | 摘要条：`脉络视图 · 39/58 节点`、`已审决定 3`；画布 `[data-node-id]` 实测 `39` 个（与 `spine-count.mjs` 确定性重放完全一致） | 通过 |
| 纯执行子任务容器卡片化 | `S3`、`S4` 渲染为 `.tc-card`（非空容器框），底部明确显示 `已隐藏 3 个执行步骤` / `已隐藏 4 个执行步骤` 及「钻入查看」入口 | 通过 |
| 第 6 步落实节点与搁置入口 | `N14_SPINE`（及同批实施组新增节点）保留可见并带 `落实节点` 角标（`data-spine-retention="implemented_target"`）；搁置叶子 `N15_PRINCIPLES` 保留可见（`data-spine-retention="shelved"`） | 通过 |
| 有效决定承载与去重计数 | `S5_AI`（`2 决定`）、`N13`（`1 决定`）、`N14`（`1 决定`）、`N15`（`1 决定`）4 处角标覆盖全部 3 条有效决定，摘要条严格去重为 `已审决定 3` | 通过 |

截图存证：

- [tchain-spine.png](screenshots/tchain-spine.png)（`tchain` 图 `view=spine` 全景，39/58 节点、已审决定 3、`S3`/`S4` 摘要卡片与落实节点标记）

## 4. 待审记录仅显示数量角标（B10）

因生产工作区当前无待审 Patch，B10 由两层隔离自动化单测完整验证（不污染真实工作区）：

- `packages/core/test/spine.test.ts`：向 `projectGraph(..., { view: "spine", pendingPatches })` 注入含敏感文案的待审 Patch，验证可见节点集合零变化、按节点与全图精确去重计数 `pendingRecordCount`、折叠容器与纯执行叶子待审计数正确提升，且 `RenderGraph` 序列化结果零泄漏待审文本。
- `packages/web/test/spineView.test.ts`：验证 `DecisionList` 在 `spine: true` 下渲染已审决定与「演进」，待审记录仅输出数量角标 `待审 2`，零输出待审陈述/提案标题/实施目标/`查看待审提案` 按钮及未审图历史推断。
