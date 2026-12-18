# N12_CONTEXT · 开工与回查

从节点开工仍使用原有派发首行和 `get_node_context`。轻量锚点提醒接手者读取上下文。工作台完整复制与服务端从同一工作区的图、待审案和报告可用性编译六段简报。有相关记录时，② 显示表态来源和版本，③ 列出有效否决，⑤ 区分当前排期、待同步组和未审变化，⑥ 分别列出各版本实际覆盖的范围、报告路径和运行标识。

## 从摘要到详情

- 默认取最多 3 条，优先列出冲突、分歧和待同步项。JSON 的 `data.decisions.items` 与 `get_nodes` 返回的每个 `nodes[].decisions.items` 含相同摘要。`index` 保留相关 ID、版本关系及冲突说明。预算不足时保留冲突条数、记录定位和展开入口，因此极低预算下仍可能超过估算上限。
- `get_node_context` 追加 `recordId` 即可核对单条记录。`items[].detail.view` 提供前版、当时依据、事后补充、实施组和验证。HTTP 使用原 `/graphs/:id/context?node=Q4&recordId=...`，CLI 使用 `context delivery --node Q4 --record-id ...`。无关节点的记录 ID 会被拒绝。
- 工作台侧栏点击“为什么”可回查来源和应用凭据，已删除的关联目标保留当时的标题。待审项可跳转回 Patch 抽屉。汇报视图仅显示生效决定及执行、验证状态。
- 节点关联的本机会话不等于表态来源。当前没有记录级原话映射，侧栏只显示经审摘要并提示缺少明确映射。报告可用性根据工作区内真实文件判定，报告正文是否支持结论仍需审阅者核对。

## 用隔离快照核对

在仓库根目录执行下列命令，依次查看待审、只记录和带证据的节点。

```powershell
node packages/server/dist/cli.js --dir docs/testing/n12/snapshots/a context delivery --node Q4
node packages/server/dist/cli.js --dir docs/testing/n12/snapshots/b context delivery --node Q4 --format json
node packages/server/dist/cli.js --dir docs/testing/n12/snapshots/d context delivery --node Q_FIN_REPORT_1
```

[HTTP 与 MCP 对照测试](../../packages/server/test/decisionContext.test.ts) 覆盖相同图和节点在不同工作区的读取、报告移除和极低预算。[侧栏与复制测试](../../packages/web/test/nodeDecisions.test.ts) 核对来源、汇报过滤、已删目标和锚点。
