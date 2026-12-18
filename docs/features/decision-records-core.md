# N12_CORE · 提案与读回契约

本页对应 [N12 功能规范](decision-records.md) 第 3～5 节。范围包括 core、服务端和既有入口的字段传递。联合审阅交互、开工摘要和全流程盲验分别由 N12_REVIEW、N12_CONTEXT 和 N12_ACCEPT 交付。

## 提案

`propose_graph_patch`、HTTP 提案与 CLI 文件在原有 `ops` 旁接收可选的 `recordPlan`。字段定义见 [recordSchema.ts](../../packages/core/src/recordSchema.ts)。不传时保留原有五类操作。纯记录传 `ops: []`。例如下面的隔离案例已有 Q4 节点。

```json
{
  "graphId": "delivery",
  "title": "保留分项配置",
  "rationale": "便于核对各项预算",
  "ops": [],
  "recordPlan": {
    "requestId": "config-review-01",
    "records": [{
      "key": "keep-config",
      "type": "decision",
      "source": "owner",
      "targets": [{ "nodeId": "Q4" }],
      "statement": "保留分项配置",
      "topic": "删除分项配置",
      "scope": "一期",
      "choice": "reject",
      "needsChanges": false,
      "reason": "需要逐项核对预算"
    }],
    "groups": []
  }
}
```

- `requestId` 表示同图内的一次提交。重试沿用，纠偏或驳回重提更换。替换待审案仍用 `supersedes`。同案用 `key` 引用，跨案用系统返回的 ID。系统按图 ID 和业务键生成稳定 ID，未改项沿用键，已落图的决定修订用新键和 `replaces`。查询始终同时限定工作区和图。
- `basis.kind` 区分估算、转述、实测与材料。决定通过 `basedOn` 引用当时的依据。补录的 `explains` 只能指向已落图决定。事情发生时间 `occurredAt` 和获知时间 `learnedAt` 可省略，支持年、月、日期和带时区时间。系统在批准时写 `recordedAt`。
- `observation` 必填 `decisionId`、`coverage`、`result` 和 `evidence`。证据包含工作区相对路径 `path`、版本或运行标识 `revision`、时间 `observedAt`。来源与 Patch 作者独立。
- `groups[]` 声明 `key`、`goal`、`recordIds`、`opIndices` 和 `kind`。可选建议用 `optional`，来源默认 `agent`。决定的 `needsChanges` 必须与 `required` 组匹配。一个组可关联多个决定，记录共享义务时必须一起选中这些决定。补齐缺项时传 `records: []`，组键填原组 ID，保留目标及原记录 ID，按当前图重拟操作。
- `resolveRecordPlan` 解析 ID 和必需组。MCP 提交结果中的 `resolved` 用于核对绑定，待审列表中的 `records` 提供索引与 ID。原始草稿仍由 `recordPlan` 承载。提交前筛选共享内容，字段与路径检查无法判断自由文本中的私人语义。

## 选择、提交和恢复

`only` 和 CLI 的 `--only` 使用同一套从 0 开始的索引。图操作占前 `ops.length` 项，记录按提交顺序紧随其后。组只引用图操作。以 [服务端 P2 样本](../../packages/server/test/decisionRecords.test.ts) 为例，0～6 是完整门槛，7 是可暂缓的 101 股建议，8 是无关项，9 是决定。

| 选择 | 结果 |
| --- | --- |
| `[9]` | 仅记决定，显示门槛待同步 |
| `[0,1,2,3,4,5,6,9]` | 同步门槛，建议留在原案 |
| `[0,9]` 或 `[5,6,9]` | 拒绝拆组，整次不写入 |
| `[8]` | 独立应用，旧图仍为 v1 |

`evaluatePatchAgainstGraph` 返回默认选择、冲突和升级提示。预览与落盘都走 `applySelectedPatchOps`。带记录计划的直接请求省略选择时提交全部，任何选中项冲突都会失败。服务端在工作区锁内重读并校验。预览中的时间与历史版本号仅用于演算，提交时由服务端确定。

首次实际记录保存 v1 快照并升级到 v2。顶层 `records` 保留目标标题、版本引用和必需组，`applications` 按批准保存选中索引、新记录、已落实组、新增目标、实际节点和边差异及新解锁 ID。仅记录时后几项为空。部分应用会归档整份提案。写图后归档中断时重试原 Patch，服务端按应用凭据补归档。版本回退恢复图与队列，涉及记录的会话撤销使用仅限 `/ops` 的 `restore_snapshot` 引用，校验当前与目标哈希，归档状态不变。快照超出原有滚动保留范围后撤销会明确失败。

## 查询

`readDecisions(graph, nodeId?, fileExists?)` 返回匹配决定及其版本、依据、补录、实施组、证据。指定节点时只按直接目标、明确的 `subtree` 和实施组新增目标匹配。删除目标会保留标题与 `deleted` 标记。读全部历史可省略节点 ID。

- 用 `active` 筛选有效版本。按 `previous` 与 `replacedBy` 回查。否决同样有效。
- `sync` 取 `unnecessary`、`pending`、`synced` 或 `conflict`。待办看 `pending`，实施出处看 `implemented` 和应用凭据。
- `verificationFor(view, coverage)` 按覆盖范围精确匹配，返回 `unseen`、`passed`、`failed`、`insufficient`、`missing` 或 `conflict`。服务端传入工作区文件检查函数才能识别证据文件缺失。该检查只判断路径可用性。报告是否支持所述结论仍由审阅者核对。

[核心测试](../../packages/core/test/decisionRecords.test.ts) 覆盖 P1 补录、版本、绑定、共享组与验证边界。[服务端测试](../../packages/server/test/decisionRecords.test.ts) 在临时工作区创建 v1 和已审 v2 样本，覆盖提交、选择、排期、并发及恢复。执行服务端测试前先构建 core 和 CLI。
