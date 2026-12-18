# 上下文包：公告分析一期（目标节点：Q4）

> `graphId`: `delivery` | `nodeId`: `Q4` | `type`: `milestone` | `status`: `todo`

## ① 全局目标
- （未定义 goal 节点）

## ② 决策来路
- **相关记录 4 条，冲突或分歧 0 条**。用 get_node_context 在同一节点传 recordId 展开依据、实施与验证。
  - [r_3fb7c8cd3bd85fd70b3cf221] 已记录 · 负责人 · 否决「文件替代在线财报」（一期）：首展须在线接入财报，拒绝用导出文件替代。开发可用离线样本。
  - [r_1325c8143bd8bb31bd0cb43d] 已记录 · 负责人 · 确认（一期）：同一请求按同一股票与时间窗口自动分析并共同读回财报与非财报。
  - [r_d31850f039ea01001afa8e0f] 已记录 · 负责人 · 修订（一期）：首展前完成 100 股双路冷热启动验证，小样本只用于排障。
    - 替代 r_fe03712de294da53f45553f2
  - 另见 r_fe03712de294da53f45553f2（已替代）
- **上游关键决策 / 里程碑**：
  - **Q_VERIFY 一期验收** `[milestone / done]`
    - 说明：单路检查后进行双路冷热启动验收。

## ③ 避坑约束（已否决方案）
- [r_3fb7c8cd3bd85fd70b3cf221] 已否决：文件替代在线财报
- （没有另行标记 discarded 的节点）

## ④ 可恢复路线（已搁置方案）
- （无已搁置路线）

## ⑤ 当前任务与邻接节点
- **当前节点**：**Q4 一期交付** `[milestone / todo]`
  - 任务说明：联合验证通过后安排首展。
- [r_3fb7c8cd3bd85fd70b3cf221] 执行图已同步
- [r_1325c8143bd8bb31bd0cb43d] 执行图已同步
- [r_d31850f039ea01001afa8e0f] 执行图已同步
- **前置依赖**：
  - Q_VERIFY_100 100 股双路冷热启动 `[done via flow]`

## ⑥ 关联证据路径
- 仅列本节点关联版本的证据。判断其他节点的交付条件，请从对应节点查询。
- [r_3fb7c8cd3bd85fd70b3cf221] 仅限「在线财报接口单路」通过 · reports/financial.md @ run-financial
- [r_1325c8143bd8bb31bd0cb43d] 仅限「同一请求按同股同窗共同读回双路分析结果」通过 · reports/request.md @ run-request
- [r_d31850f039ea01001afa8e0f] 仅限「解析组件单独测速」通过 · reports/component.md @ run-component
- [r_d31850f039ea01001afa8e0f] 仅限「非财报单路」通过 · reports/single.md @ run-single
- [r_d31850f039ea01001afa8e0f] 仅限「在线财报与非财报，同一请求同股同窗，100 股冷启动和热启动」通过 · reports/combined.md @ run-combined
