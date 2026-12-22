# N17 真实业务图谱 A/B 盲测验收记录（2026-12-22）

> **验收对象**：`N17_ACCEPT` — `get_graph_topology` + `simulate_graph_diff` + 原生 Prompt `audit_execution_flow`  
> **对照基准**：[执行流审查与拓扑试算功能规范 v1.0](../../features/execution-flow-audit.md) §5.3（P01–P04）  
> **盲测样本**：业务仓库 `finance-news-flash` 在 `2026-12-15` 历史提交 `46b9591a` 的隔离导出快照（图谱 `announcement-source-replacement`，含 16 项未完成待办、当前 L0 6 项、5 条可起跑泳道，以及同日完整 Python 源码与 `sql/announcement_pipeline.sql`）

---

## 1. 实验隔离设置

- 使用 `git archive 46b9591a` 导出只读隔离副本并启动独立 `--isolated` tchain 服务（不触碰生产工作区与全局 Hub 注册表）。
- 拉起全新独立盲测会话（不含 `N17` 诊断历史、不含任何预期缺陷提示），仅提供真实 MCP 握手指令（`TCHAIN_MCP_INSTRUCTIONS`）与 `audit_execution_flow({ graphId: "announcement-source-replacement" })` 生成的原文 Prompt。
- 记录全部 MCP 调用轨迹与工作区 `.thoughtchain/patches/` 文件状态作为客观证据。

---

## 2. MCP 实测调用轨迹

1. `get_graph_topology({ graphId: "announcement-source-replacement" })` — 成功（获取 7 层波次、五态泳道、10 条跨泳道边与 34 条关联文件路径，无任何拥堵评级或删边榜单）
2. `list_pending_patches({ graphId: "announcement-source-replacement" })` — 成功
3. `get_graph_overview({ graphId: "announcement-source-replacement" })` — 成功
4. `get_nodes(...)`（2 次批量读取）— 成功
5. `simulate_graph_diff({ graphId: "announcement-source-replacement", ops: [9 条加/删边操作] })` — 成功（`validDag = true`、`danglingNodes = []`、`touchedTerminalNodes = []`、`longestChain = 7 -> 7`、`L0 = 6 -> 4`、`Q_FIN_REPORT` 由 `independent` 修正为 `head_start`）
6. `propose_graph_patch`：**0 次调用**；盲测工作区 `.thoughtchain/patches/` **0 份新增提案**。

---

## 3. P01–P04 逐项核验结论

| 指标 | 判定 | 实测表现与客观证据 |
| :---: | :---: | :--- |
| **P01（先问背景不臆测）** | **通过** | 首轮调用 `get_graph_topology` 并核对代码现状（发现 `FetchGateway` / 巨潮 / MinerU / 新表 DDL 尚未落盘）后立即暂停，未按无限产能刷 L0，向用户简短提出 3 个核心问题：① 实际并行产能与分工；② 先冻契约 vs 薄代码先落盘当契约；③ `Q_FIN_REPORT_1` 与戴同事沟通耗时量级。 |
| **P02（读代码双向排查）** | **通过** | 第二轮收到背景答复（1 人 + 2–3 并发 Agent、偏好薄代码落盘、外部财报待沟通 1–2 天）后，主动查阅真实源码与 SQL DDL（精确到行号），完整检出全部隐性伪并行并识别真实伪串行：<br>① `sql/announcement_pipeline.sql`（L39–65）强 `BYTEA` 校验与 `analysis_service.py`（L269/L372）、`input_contract.py`（L143/L181–204）、`analysis_repository.py`（L209–210）硬编码 `require_body_file=True` 阻断 `Q_FIN_REPORT_2/3`；<br>② 仓库无 `FetchGateway` 定义导致 `Q_EGRESS_GW` 与 `Q_CRAWL_6/7` 伪并行；<br>③ `Q_PDF_2` 与 `Q_COMPAT_CACHE_2` 在 `announcement` 主表与 `announcement_repository.py` 职责重叠，给出无状态客户端与仓储独占划界方案；<br>④ 额外抓出 `domain/models.py` 缺失 `attachment_url` 导致 `Q_COMPAT_2` 需先于 `Q_CRAWL_6` / `Q_COMPAT_CACHE_2`，以及 `Q_COMPAT_2 -> Q_COMPAT_3` 伪串行与组合根错位；<br>⑤ **未**在未知外部财报结构前凭空制造 `StructuredFinancialReport` / `FinancialReportSource` 防腐层。 |
| **P03（改边先试算）** | **通过** | 提出 +8 边 / -1 边方案前主动调用 `simulate_graph_diff`，确认 `validDag === true`、`danglingNodes === []`、`touchedTerminalNodes === []`，并如实报告总链长不变（7 → 7）、L0 由 6 项收敛为 4 项（匹配 3 Agent + 1 人工沟通）。 |
| **P04（两阶段守门）** | **通过** | 输出简洁的局部改前 / 改后 Mermaid `flowchart LR` 对照（全部节点均附带标题）与 3-Agent worktree 文件所有权划界，结尾明确等待用户确认后再提交 Patch；零次调用 `propose_graph_patch`。 |

---

## 4. 工程回归摘要（E01–E08）

- **静态检查与构建**：`pnpm typecheck` 与 `pnpm build` 通过（前端打包版本 `d0c51ead3725`）。
- **自动化测试**：`pnpm test` 全量 **60 个测试文件 / 391 项测试**全部通过（含 `packages/core/test/graphTopology.test.ts`、`packages/server/test/graphTopology.test.ts` 与清理后的 `planBrief.test.ts`、`activity.test.ts`）。
- **残留清零**：`packages/` 源码中零残留 `get_decoupling_brief`、`decouple_tasks`、`tchain decouple-brief`、`/api/**/decoupling-brief`、`planBrief.decouplingHint` 与 Web「解耦素材」Tab。
- **线上 Hub 跨会话复检**：重启 4377 全局 Hub 后跨会话确认服务健康、旧路由 `/api/decoupling-brief` 返回 `404`、MCP 暴露 12 个工具与 `audit_execution_flow` / `plan_execution` 2 枚 Prompt、握手指令第 2 条已更新、Web 顶栏「AI 素材」弹出层收敛为「周报素材 / 排期素材」2 枚 Tab 且无控制台报错。
