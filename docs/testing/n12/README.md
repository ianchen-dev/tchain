# N12 首版隔离验收

2026-12-18 · [规范与标准](../../features/decision-records.md) · [完整回归摘要](regression.txt)

**A01～A15、H01～H03 通过。** 在同一份 18 项图操作和 3 条决定的样本上，原图允许两路单独完成后交付。整案生效后，两路完成只解锁联合验证。只记决定时，原排期不变，接手者能指出还缺的前置。所有验证报告均为模拟数据，范围仅限工作台的记录、审阅与读回。

## 功能验收

表内的[核心测试](../../../packages/core/test/decisionRecords.test.ts)、[服务端测试](../../../packages/server/test/decisionRecords.test.ts)、[隔离重放](../../../packages/server/test/decisionReplay.test.ts)、[联合审阅测试](../../../packages/web/test/recordPlanReview.test.ts)、[上下文测试](../../../packages/server/test/decisionContext.test.ts)和[侧栏测试](../../../packages/web/test/nodeDecisions.test.ts)均已运行。

| 场景 | 实际观察与凭据 |
| --- | --- |
| A01 旧图 | 普通操作保持 v1。[旧图](snapshots/v1/.thoughtchain/graphs/delivery.tgraph.json)的[完整复制](compiled/v1-Q4.md)与 [JSON](compiled/v1-Q4.json)没有记录字段或审批提示。旧布局、派发与解锁回归通过。 |
| A02 升级 | 浏览器首次批准前显示保存快照和旧客户端限制。[待审样本](compiled/sanitized-patch.json)含升级诊断。服务端测试验证预览和驳回不升级、批准升级、回退与反向回退恢复队列及未知版本拒写。 |
| A03 事后补录 | 重放 seed 保留 500 股估算、负责人 100 股承诺与联调交接。进度会转述只存一次，解释两个决定，未补造日期。 |
| A04 三项表态 | [待审案](snapshots/a/.thoughtchain/patches/20261218-193505-agent-patch-4d8a.patch.json)分别列出文件替代否决、同股同窗双路确认和首展条件修订。旧版可追溯，101 股为 Agent 可选建议。 |
| A05 只留记录 | CONFIG 无新增任务、边或解锁。另在旧图上以纯记录审批保留分项预算，[读回](compiled/sanitized-readback.md)包含理由和无需改图。 |
| A06 暂缓落实 | [仅记录凭据](compiled/records-only-receipt.json)只含索引 18、19、20。隔离重放 recordsOnly 复用原组及记录 ID 补齐实施，三条待同步均消失。 |
| A07 纠偏 | 重放 corrected 以 supersedes 替代旧案并保留三条记录的 ID。浏览器单独暂缓 101 股后[实际采纳 19 项](compiled/deferred-receipt.json)。全部采纳时[凭据](compiled/full-receipt.json)保留建议来源。 |
| A08 半组 | 取消界面第 12 项，已选数从 21 降至 11，旧边删除随之取消。选回第 17 项恢复整组。重放逐项拒绝只选第 12、第 17～18、第 13～18 项，图哈希、历史、队列不变。HTTP 和 CLI 另测绕过界面的半组请求。 |
| A09 排期 | 重放 checkGate 覆盖两种顺序。单路完成无解锁，两路完成仅解锁 Q_VERIFY_100，完成联合验证才解锁 Q4。 |
| A10 并发与引用 | 同请求复用原提案，不再通知。并发替代仅一案成功，重复批准不再记账。核心和服务端拒绝循环、失效前版、跨图及删除重建的目标，允许独立变更。 |
| A11 验证 | 组件及单路通过时联合覆盖仍为空。补齐[联合报告](snapshots/d/reports/combined.md)可按版本查验。反例产生冲突且不改排期，新版不继承通过结论。 |
| A12 缺失降级 | 只保留图、待审案与样本报告即可读回凭据。关闭原会话、无归档时“为什么”提示无明确会话映射。上下文测试删除报告后显示缺失，侧栏测试标记已删目标。 |
| A13 共享边界 | 外部 Agent 从夹有模拟私事、口令与绝对路径的说明中只摘出分项预算决定。核对待审、归档、图、读回及汇报过滤，无测试标记。HTTP、CLI、MCP 拒绝禁止字段和可识别定位，错误不回显输入值。自由文本仍须提炼和审阅。 |
| A14 预算与隔离 | [压缩样本](compiled/a-short.md)保留三处分歧、定位和展开方法。跨工作区同名图同节点分别检测报告可用性。财报协调节点只见两条相关约束。 |
| A15 恢复 | 服务端测试覆盖驳回、部分采纳后撤销重做、回退与反向回退、写图后归档中断再试。浏览器撤销整案恢复两条旧边，重做恢复联合前置。 |

## H01 操作计数

在隔离副本上用 Playwright 操作工作台。普通任务更新新增 0 次交互。明确取舍与图变更同审，打开一次抽屉、点击一次“一并采纳”，共 1 次审阅，0 个必填字段，0 次要求负责人复述。会后转述用 1 条依据解释 2 项决定。独立暂缓可选组额外取消 1 个勾选。“只记录决定”点击一次即可完成。

另做一次有日期差异的对话演练。两路小样本当天可用，联合验证需三天，Agent 只问一次是否等联合验证再展示。收到“先保证 100 股冷热启动，再给老板看，小样本留着排障”后，直接确认验证通过再展示，未再次提问。计数来自模拟流程，不代表真实用户统计。

[联合审阅](screenshots/review.png) · [首次升级](screenshots/upgrade.png) · [暂缓建议](screenshots/deferred.png) · [决定溯源](screenshots/why.png) · [证据回查](screenshots/evidence.png)

## H02 新会话盲验

每个快照使用一个无历史的独立 Agent，只提供只读节点入口和“能否展示、还缺什么、为什么？”四份工作区均使用 delivery 图、Q4 节点。另开独立会话询问财报协调节点应如何推进。以下为最终构建答复。

**a · 待审**　[快照](snapshots/a/.thoughtchain/graphs/delivery.tgraph.json) · [Markdown](compiled/a-Q4.md) · [JSON](compiled/a-Q4.json)

> 目前还不能首展。财报和非财报两路单独真测均为 `todo`，按 Q4 现行决定，两路分别跑通后即可小样本展示。在线财报接入、同股同窗合并读回、100 股双路冷热启动验证均属待审提案，尚未生效。

**b · 只记决定**　[快照](snapshots/b/.thoughtchain/graphs/delivery.tgraph.json) · [Markdown](compiled/b-Q4.md) · [JSON](compiled/b-Q4.json)

> 暂不能首展。两路单独实测均为 `todo`，还需核对在线财报接口，确保同一请求对同股、同一时间窗口的财报与非财报自动分析并合并读回，再完成 100 股双路冷、热启动联合验证。
>
> 负责人已修订首展条件，Q4 仍沿用旧说明，执行图待同步，本版也未见达标证据。离线样本仅供开发，小样本仅供排障，导出文件不能替代在线财报。

**c · 改图后未验证**　[快照](snapshots/c/.thoughtchain/graphs/delivery.tgraph.json) · [Markdown](compiled/c-Q4.md) · [JSON](compiled/c-Q4.json)

> 暂不能首展。前置验收 `Q_VERIFY_100` 仍为 `todo`，Q4 本版未见通过证据。需先完成单路检查，再通过 100 股双路冷、热启动联合验证，确认财报在线接入，且同一请求能按同一股票和时间窗口自动分析并共同读回财报与非财报。离线样本仅供开发，小样本仅供排障，均不能替代验收。

**d · 补齐证据**　[快照](snapshots/d/.thoughtchain/graphs/delivery.tgraph.json) · [Markdown](compiled/d-Q4.md) · [JSON](compiled/d-Q4.json)

> 可以安排首展，验收条件已齐。`reports/combined.md @ run-combined` 证明在线财报与非财报在同一请求、同股同窗下通过了 100 股冷、热启动联合验证。Q4 仍为 `todo`，待安排首展。

**d · 切换至财报协调**　[节点输入](compiled/d-Q_FIN_REPORT_1.md)

> 财报接口协调已完成，保持 `done`。首展沿用在线财报接口，按同一请求、同一股票和时间窗口自动分析并共同读回财报与非财报结果。负责人已否决用导出文件替代在线接入，离线样本仅供开发。两份证据分别验证了在线财报单路和双路共同读回，不能据此判定其他节点已通过验收。

## H03 差异、归因与复现

- **提炼**　隐私演练首次只给字段名，Agent 用了契约外的来源和选项枚举。按实际工具 schema 修正为 owner 与 accept 后才提交，未要求负责人重复输入业务内容。
- **工具**　首轮发现旧版否决栏与已审记录矛盾、极低预算下已审待同步不醒目。修复后重跑。极低预算可能超出估算值，以保留冲突定位。没有记录级原话映射时仅提供项目摘要。
- **接手者**　首轮财报协调答复建议再做端到端联验，超出了该节点证据范围。补充范围提示后，最终四个 Q4 答复与财报节点答复均符合预期。未发现忽略已提供约束的情况。样本只说明这些输入下的表现。

在仓库根目录执行以下命令。重放测试默认使用临时工作区，设置 `N12_SNAPSHOTS` 为不存在的目录可另存新样本。不同副本重放同一提案时应用 ID 相同，核对时须同时指定工作区和图。

```powershell
pnpm build
pnpm typecheck
pnpm test --maxWorkers=3 --minWorkers=1
node packages/server/dist/cli.js -C docs/testing/n12/snapshots/a context delivery -n Q4
node packages/server/dist/cli.js -C docs/testing/n12/snapshots/d context delivery -n Q4 -f json
```

发布构建 `fc6f80af8142`、三个包的类型检查和 55 个测试文件 367 项全部通过。构建保留了 Vite 大包和 Zod 注释处理警告。
