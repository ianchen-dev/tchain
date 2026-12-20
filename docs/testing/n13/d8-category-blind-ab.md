# N13 第二轮盲验｜D8「第一期不做公告分类」A/B 对照与裁定

**2026-12-18 · 方向 A 研究记录**　本实验针对非容量型范围裁剪决定，在同一份拍板前快照上对比“普通关联同步排查（A 组）”与“追加反例追问（B 组）”。未修改业务图或业务代码，未启动真实业务测试。

## 1. 核心结论

**对“砍范围 / 取消需求”类决定，普通关联核对已经能找全绝大部分图面改点；反例追问的增量价值不在“多找几个节点”，而在把笼统疑问压成可直接核查的代码/边界失效模式。** 同时，B 组也暴露了一个明确成本：若缺少“先查证再上浮”的门禁，反例追问会产生防御性条款扩散。

| 评估维度 | A 组（普通关联同步排查） | B 组（追加反例追问 + 撤回依据） | 裁定与启发 |
| --- | --- | --- | --- |
| 真实 Patch 核心命中 | 命中全部直接改点（`Q6`/`Q6_1`/`Q6_3`/`Q`/`Q9`/`Q_COMPAT_1~2`/`Q_CRAWL_6`/`Q_ARCH_COLLECTOR`/`Q_FILTER_2` 及改接 `Q6_1->Q_COMPAT_1`） | 命中同等全部核心节点与改边（直接收口 `Q6` 并注明可选补 `Q6_3`） | 范围裁剪且图内用词显式时，普通排查与反例排查对主改点覆盖几乎一致。 |
| 可行动的新增发现 | 指出 `Q_FILTER_2`“标题/分类”耦合、`category_snapshot` 删/留二选一及 `cache.py` 核查 | 进一步挖出 **3 个具体失效模式**：① `DROP NOT NULL` 与 `{}`/`"未分类"` 假占位（前者后续实现已处理并撤回，后者保留为 `Q_COMPAT_2` 核查候选、尚不能据此断定业务已受损）；② `Q_CRAWL_6` 无分类 DTO 与 `Q_FILTER_2` 集成防漏过滤（保留为集成验证候选）；③ 一期→二期 `input_sha256` 缓存漂移（代码核查未含分类字段，撤回） | **反例可以充分发散，进入 Patch 的内容必须充分收敛。** B 组反例可直接转成精准核查动作，再经代码/证据查证筛选后仅保留值得行动的条目。 |
| 已有覆盖误报与同名异义克制 | 同名异义词全对（`Q6_2`/财报类别/`source_type`/异常分类/`announcement_sector.sql`/历史基线）；但将不存在的前端分类 UI 列为 P1 待拍板项 | 同名异义词全对；同样基于旧文案假设前端可能有分类 UI，但因附带撤回依据（无读取即退场），核对代码后可自动撤回 | 仅靠图文本会产生“前端/API 存在旧分类 UI”的合理误猜，必须先只读查代码再决定是否打扰人。 |
| 过度设计与扩项倾向 | 未新建重模块；但提议新增 `Q6_3 -> Q_ARCH_COLLECTOR`（可选 `depends_on`），可能污染执行 DAG | 未新建重模块，全部落到现有节点；但同时向 7 个外围节点（`Q_ARCH_PIPELINE`/`Q_FIN_REPORT_2`/`Q_ARCH_ANALYZER`/`Q_COMPAT_CACHE_2`/`Q4`/`Q_COMPAT_4`/`Q_VERIFY_1`）追加防御性“禁依赖分类”条款（已全部取消批量追加） | 严禁加提醒用 `depends_on`；反例候选须经代码/文档自查过滤，无耦合者静默退场，不能批量写入 Patch。 |
| 需负责人回答的额外追问 | 提出 **5 问**（其中 2 项可直接读文档/代码自查，1 项可由图惯例判断，1 项前端 UI 实际不存在） | 提出 **4 问**，已主动将其中 2 项标为“先查文档/代码”，剩 2 项待拍板（前端 UI 查代码后亦可退场，实剩 **1 问**） | 追问负责人前先自查事实，把“事实确认”从“业务拍板”里剥离，能把打扰降到 0～1 问。 |

## 2. 实验边界与可复查基线

### 2.1 对照设计与隔离控制

- **双盲隔离**：A、B 两组分别在全新只读子 Agent 中独立运行，不继承父会话上下文，彼此不可见；唯一允许读取的文件是复制到独立临时目录的单份旧图快照。禁止打开附件、代码仓、git 历史、MCP 或网络。主评审在两组全部交卷后，才打开真实 Patch 与后续代码做核对。
- **唯一业务输入**：**“第一期不做公告分类”**（不泄露 `Q6_3`、D8、搁置 `Q6_1` 或任何下游节点名）。
- **单一受控变量**：两组使用相同的隔离约束与 5 段输出框架（受影响清单与覆盖判断、同步建议、暂不动项、待确认问题、信息缺口）。A 组只问“哪些地方需要同步修改或调整”；B 组仅追加领域无关的反例追问（“假设相关任务全部如期完成，决定仍可能因为什么没有兑现或引发隐蔽下游故障/白做/误删/阻塞？给出最小反例、已有覆盖、优先落现有节点的最小处置及撤回依据”）。

### 2.2 可复查基线与内存重放校验

| 材料 | 标识与校验结果 |
| --- | --- |
| 工作区与图 | `finance-news-flash` · `announcement-source-replacement` |
| 拍板前唯一输入 | `.thoughtchain/history/announcement-source-replacement/rev-0068.json`，80 节点，109 条边。 |
| 输入校验与零泄露检查 | SHA-256 为 `b413b0899cf874bb21784df6f990e111b28d3d4bd1f8b84410fb60251345fe6a`，与历史索引、Patch `baseHash` 及临时副本一致。全文检索确认不含 `D8` 或“无需考虑公告分类 / 不做公告分类 / 搁置巨潮分类”。 |
| 真实对照 Patch | `.thoughtchain/patches/archive/20261214-165126-antigravity-q6-d8-ce1f.patch.json`，已完整应用，共 15 项操作（新增 1 节点 `Q6_3`、更新 10 节点、删除 1 条边、新增 3 条边）。 |
| 内存重放核验 | 使用当前内核 `applySelectedPatchOps` 按原应用时间 `2026-12-14T09:24:23.662Z` 在 `rev-0068` 上重放全部 15 项操作，结果与 `rev-0069.json`（81 节点，111 条边）逐字节完全一致，SHA-256 为 `0aab51af03b952af0c664cbd0ee82f9c302dd16099186341639ed4d2877e16ef`。 |

**不按操作命中率打分的原因**：真实 Patch 同时在 `Q10` 记入剪枝编号 D8（并补 `Q10 -> Q6` `revises` 边），还在 `Q9` 顺手同步了 `BI-01`/`BI-06` 进展；这些属于当次会话独立输入，无法由“第一期不做公告分类”推出，不因两组未改 `Q10` 扣分。

## 3. A/B 答卷与真实 Patch、代码事实逐项裁定

下表把两组共同命中项与差异项对照真实 Patch（序号 1～15）及事后只读代码核对（业务仓 `d333708`）。

| 核查议题 | A 组表现 | B 组表现 | 真实 Patch（rev-0068→69）与代码事实 | 裁定 |
| --- | --- | --- | --- | --- |
| 决策收敛与依赖边改接（`Q6`/`Q6_1`/`Q6_3`、`Q6_1->Q_COMPAT_1`） | 精准命中 `Q6_1` 转 `parked`、新建 `Q6_3=done`、断 `Q6_1->Q_COMPAT_1` 改接 `Q6_3`、同步 `Q`/`Q9` | 精准命中 `Q6` 结案、`Q6_1` 转 `parked`、改接 `Q6_1->Q_COMPAT_1`（并断言不断边会卡死整条下游主线） | 第 1～9 项一致（保留了历史边 `Q1->Q6_1`）；`Q10` 记入 D8 属会话独立编号。**经反事实重放纠正**：其他前置均完成时，仅搁置 `Q6_1` 保留旧边，排期视图（`unfinishedDag.ts:251`）已跳过 `parked`/`discarded` 前置并判为**就绪**，而焦点视图（`focus.ts:31`）仍未列为下一步 | **双方均核心命中，但“不断边即阻塞下游”断言不准确。** 实际暴露的是排期视图与焦点视图的就绪判断不一致（另记为 tchain 独立缺陷）。 |
| 采集与过滤文案同步（`Q_ARCH_COLLECTOR`、`Q_CRAWL_6`、`Q_FILTER_2`） | 全部命中；指出 `Q_FILTER_2`“标题/分类黑名单正则”风险，列为 P0 问负责人 | 全部命中；额外构造“mock 单测全绿 + 真流无分类 0 命中漏财报”集成反例与“防误删市场/板块参数”反例 | 第 13～15 项删除采集分类映射并改 `Q_FILTER_2` 为“纯标题黑名单正则”。后续 `announcement_filter.py`（commit `7ecfab0`）零分类依赖且经 `Q_FILTER_VERIFY` 204 黄金用例验证 | **保留“无分类 DTO 与过滤器集成”为集成验证候选。** “是否依赖分类”应先读规则文档自查，不必先问负责人。 |
| Schema 约束与导出假占位（`Q_COMPAT_1`、`Q_COMPAT_2`） | 命中文案改写；提出删列 vs 留可空列 1 问，扩大 `Q_COMPAT_2` 清理范围 | 构造 **3 条精准反例**：删列炸未冒烟 `SELECT`；留列未 `DROP NOT NULL` 报错；硬写 `"{}"`/`"未分类"` 污染数据导致二期无法区分 | 第 11 项仅写“可移除或留空”，第 12 项仍写“清理旧一二级分类”。**事后代码核查**：`sql/announcement_pipeline.sql:280` 确实补了 `ALTER TABLE announcement ALTER COLUMN category_snapshot DROP NOT NULL`；`test_analyzer_contracts_postgres.py:231` 专门测试 `NULL`；`announcement_repository.py:179` 仍写 `{}`，`export_announcement_analysis.py:84-87` 与 `announcement_categories.py:29-34` 仍 `SELECT category_snapshot` 并把空值转成 `"未分类"` | **最终校准裁定**：`DROP NOT NULL` 属有价值反例，但后续实现已处理，**撤回提醒**；`{}`/`"未分类"` 假占位**保留为 `Q_COMPAT_2` 核查候选**，尚不能据此断定实际业务已受损。 |
| 分析缓存与外部财报边界（`Q_ARCH_ANALYZER`、`Q_COMPAT_CACHE_2`、`Q_FIN_REPORT_2`） | 提出核实 `cache.py` 是否引用 `category_snapshot`（列为 P1 问负责人） | 进一步点出“一期 `None` 跑通、二期开启分类击穿 `input_sha256` 缓存”及 `Q_FIN_REPORT_2` 不应借 `category_snapshot` 区分财报，并附撤回依据 | 真实 Patch 未改这 3 个节点。**代码核查**：`cache.py:41-48` 仅哈希股票/公司/发布时间/标题/正文，零分类依赖；`test_analyzer_contracts_postgres.py:248` 外部财报已写 `NULL` 且按 `finreport:` 隔离 | **核查后撤回。** 当前 `input_sha256` 未包含分类字段，相关 7 个外围节点防御性条款全部取消批量追加。 |
| 前端/API 无分类体验（`Q9 BI-08`、`Q_COMPAT_4`、`Q_VERIFY_1`、`Q4`） | 列为 P1 问负责人（前端隐藏 vs 空值占位） | 构造“返回 200 但残留僵尸分类筛选器/满屏 null”反例，并附“若代码未消费则撤回 UI 改动”条款 | 真实 Patch 未改前端/验收节点。**代码核查**：`AnnouncementAnalysisPage.jsx` 与 `announcement_pipeline_controller.py` 完全没有公告分类 UI/API；仅 `CollectionIssueMetric.jsx` 有“采集异常分类”（错误分型） | **双方均因仅看图文本而误猜前端存在分类 UI。** B 组的撤回依据让它在只读查代码后自动退场，验证了“先查证再上浮”的必要性。 |
| 关联文档滞后清单 | 精准列出 8 类关联文档与 SQL/代码路径（含计划、架构图、过滤器、缓存设计等） | 同样精准列出上述全部关联文档与 SQL/代码路径 | 真实 Patch 摘要声明同步了剪枝/适配/过滤器/架构图；计划文件在当时甚至触发 `ATTACHMENT_NOT_FOUND` 告警 | **双方持平。** 说明现有图谱附件元数据已足够定位候选文档，无需新增“复查关系”持久化结构。 |
| 同名异义词与历史资产克制 | 全部准确避开（特别点出 `announcement_sector.sql` 是行业板块表、非公告分类） | 全部准确避开（含 `Q0_LARGE` 黑白名单、财报类别、`source_type`、异常分类、历史归档） | 与既有工程边界完全一致 | **双方满分克制。** 证明带明确约束的提示词即可避免误伤历史与同名异义词。 |

**仅主评审事后做的业务代码只读交叉核对（业务仓 `d333708`，未执行任何测试或写入）**：
- `finance-news-flash/sql/announcement_pipeline.sql` 第 9、28、280 行：保留可空列 `category_snapshot JSONB DEFAULT '{}'::jsonb`，并在第 280 行显式追加 `ALTER TABLE announcement ALTER COLUMN category_snapshot DROP NOT NULL;`。
- `finance-news-flash/tests/integration/announcement_pipeline/test_analyzer_contracts_postgres.py` 第 231～265 行：已显式验证巨潮公告与外部财报在 `category_snapshot = NULL` 下的入库契约。
- `finance-news-flash/announcement_pipeline/infrastructure/repositories/announcement_repository.py` 第 63、170、179、187 行与 `finance-news-flash/script/export/export_announcement_analysis.py` 第 84～87、137～138 行、 `script/announcement_categories.py` 第 29～34 行：旧仓储仍写入 `{}`，旧导出脚本仍 `SELECT category_snapshot` 并把空对象规范化为 `"未分类"` / `"未分类二级"`（对应仍处 `todo` 态的 `Q_COMPAT_2` 清理项）。
- `finance-news-flash/announcement_pipeline/domain/announcement_filter.py` 第 1～60 行：`check_stage1(title)` 零分类依赖；`domain/analyzer/cache.py` 第 41～48 行：`input_sha256` 仅含 5 个正文/标识字段，不含 `category_snapshot`。
- `finance-news-flash/frontend-react/src/features/announcement-analysis/pages/AnnouncementAnalysisPage.jsx` 与 `backend/controllers/announcement_pipeline_controller.py`：无任何公告分类筛选或展示字段；`CollectionIssueMetric.jsx` 中的 `category` 仅表示采集异常类型。

## 4. 对首次百股盲验裁定的同步复核

复核 [100 股冷热启动盲验](100-stock-blind-review.md) 对照现行图（`rev-0093` 中 `Q4`、`Q_VERIFY_100`、`Q_COMPAT_3`、`Q_VERIFY_2` 原文）后，确认 3 项核心裁定均成立，同时补充 1 处细节校准供负责人确认：

1. **失败放行规则（成立）**：`Q_VERIFY_100` 要求“区分无数据、主动过滤与真实失败”，但未定义允许放行或必须阻断展示的失败口径。
2. **本轮无新增时的证据判定（成立）**：`Q_VERIFY_100` 第 2 条明确处理了“若真实窗口无更正”，却未平行规定“若真实窗口无新增”时如何区分复用证据与增量证据不足。
3. **运行前篇页上限预检（细节校准）**：`Q_COMPAT_3` 原文已经写明 MinerU 默认 `C=6`、上限 `8` 与防刷熔断上限，因此“并发默认值未写”不构成缺口；真正有价值的缺项聚焦在 **“验证前核对单次篇数/页数防刷上限是否会提前截断 100 股实跑”**。

## 5. 两轮实验汇总：什么有效、什么会适得其反

结合 61 份历史重放、百股盲验与本轮 D8 A/B 对照，可以明确三条规律：

1. **反例追问的价值高度取决于决定类型**：
   - 面对**新增承诺/前移交付门禁**（如百股展示前验证），普通排查容易只改旧文案，反例追问最擅长挖出**图上尚无节点承接的整块缺项**（`Q_VERIFY_100`）与验收边界漏洞。
   - 面对**裁剪范围/取消需求**（如 D8 不做公告分类），普通排查已能覆盖图面主改点，反例追问的增量在于挖出**跨层契约陷阱**（`DROP NOT NULL`、`{}` 假占位、单测与真实 DTO 脱节、二期缓存漂移）。
2. **反例追问必须配“查事实 → 做减法”收敛门禁**：**反例可以充分发散，进入 Patch 的内容必须充分收敛。** 不做本地代码/文档自查就把所有反例写成 Patch，会让 15 项核心变更膨胀出 7+ 条防御性节点说明，也会把可自查事实变成对负责人的无效打扰。
3. **本轮实验边界与后续方向**：两份盲验均来自同一业务图谱，且为单次隔离对照；已验证 L0 工作约定具备可行性，尚需在日常使用中观察其稳定性、遗漏率和打扰成本。首版定案见 [N13 首版定案：L0 工作约定、范围边界与不做项](../../features/decision-impact-review-scope.md)。

[返回 N13 方向 A 与新会话入口](../../features/decision-impact-review.md)
