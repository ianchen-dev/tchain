# 窄容器标题被挤压为竖排

> 状态：待修复  
> 记录日期：2026-12-01  
> 归属：既有容器布局问题，独立 fix，不属于 multi-graph feature 的责任范围  
> 归属依据：用户于 2026-12-01 确认该现象早已存在，非本 feature 引起  
> 发现记录：原 MG-E2E-01 / P2，现独立跟踪为 FIX-CONTAINER-TITLE-01

## 现象与影响

窄容器的标题栏空间不足时，标题文字被挤压为逐字竖排。测试夹具中四字标题「专项分支」的 `.tc-container-title` 实测宽度为 0px、高度为 76px，按标题文字定位的单击/双击操作无法完成。双击标题栏其他区域仍可钻入，子图门户仍能跳转。

![标题挤压现象](../testing/multi-graph-2026-12-01/container-title-layout.jpg)

## 已知复现条件

1. 使用 [测试夹具准备脚本](../testing/multi-graph-2026-12-01/prepare.mjs) 创建独立工作区并启动工作台，操作命令见 [测试报告](../testing/multi-graph-2026-12-01/测试报告.md)。
2. 打开 `?graph=e2e-main&node=Branch`，使用工作态。
3. Branch 容器仅有一个 Entry 子节点，头部包含类型、ID、标题、状态与操作按钮；夹具中还配置了子图门户。
4. 观察标题「专项分支」被挤为竖排。

本轮对照观察：保留门户时标题宽 0px、高 76px；通过 Inspector 清除 Branch 的关联后，宽 54px、高 19px；Ctrl+Z 恢复关联后再次归零。该操作没有改变容器子节点。

该夹具提供一种触发既有布局缺陷的条件；此对照不能用于认定 multi-graph 引入了该缺陷。未在本轮对历史版本或其他头部按钮组合逐一复测。

## 排查线索

- `packages/web/src/components/ContainerNode.tsx`：标题组与操作区共享头部横向空间。
- `packages/web/src/styles.css`：`.tc-container-title-group` 可收缩、`min-width: 0`；非标题徽标和 `.tc-container-actions` 不收缩；标题使用 `overflow-wrap: anywhere`。
- `packages/web/src/layout/sizing.ts`：容器尺寸、padding 与头部空间估算。

头部横向空间分配是当前排查方向，尚未完成根因修复。需一并检查类型、ID、状态、附件、子图入口等不同组合对窄容器的影响，避免仅针对某一个入口打补丁。

## 修复验收要点

- 窄容器中的标题保持可读，不出现宽度归零和非预期逐字竖排。
- 标题栏点击、双击钻入和头部按钮操作正常。
- 检查工作态、焦点态、汇报态，以及长标题和不同头部按钮组合。
- 保留已有跨图跳转、容器折叠和钻入行为。

本文仅记录独立 fix，尚未修改产品代码或实施修复。
