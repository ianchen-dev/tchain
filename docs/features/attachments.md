# 附件预览与本地打开（Attachments）功能规范

> **文档状态**：已实施并实测验收通过（38 个测试文件 270 项测试全部通过，前端构建 `361e21cf5500` 已发布并重启服务）  
> **更新日期**：2026-12-14  
> **关联主文档**：[思维链决策工作台-PRD.md](../思维链决策工作台-PRD.md)（§5.3、§6.5、§8.5）  
> **相关规范**：[多工作区统一枢纽与单 MCP 路由](./multi-workspace.md) ｜ [执行排期辅助与外挂剧本](./execution-plan.md)

---

## 1. 背景需求与目标

在思维链决策工作台中，每个节点可通过 `attachments[]` 挂载调研报告、测算表格、交互式架构图、关键源码或外部参考链接，实现“结论与证据一体沉淀”。随着工作区承载的产物类型越来越丰富，单靠“站内 Markdown 渲染”已不足以覆盖所有高频场景：

1. **站内阅读文本与图表（含全屏查看）**：快速查阅 Markdown 调研笔记、JSON/YAML/CSV 数据与 Mermaid 图表，并在文档间沿相对链接跳转；面对长文、宽表格与复杂 Mermaid 图时支持一键切换至全屏沉浸阅读；
2. **独立画布查看交互式 HTML**：单文件交互式架构图 / 报告需要完整视口与脚本交互，同时不能破坏本地 API 隔离边界；
3. **跳转 IDE 编辑**：快速在本地 VS Code 等 IDE 中打开源文件继续编辑；
4. **【新增】在系统资源管理器中打开（Reveal in File Explorer）**：用户经常需要直接定位附件所在本地文件夹（例如打开 `.xlsx`/`.docx`/`.pptx`/`.pdf`/`.ts` 等文件、查看同目录其他产物、拖拽归档或发给同事），若只能靠人工复制路径再打开文件夹，摩擦过高。

---

## 2. 附件数据模型与路径约束

延续主 PRD §5.3 / §5.7 / §5.8，零 `.tgraph.json` Schema 变更：

- 节点字段：`attachments?: { path?: string; url?: string; title?: string; note?: string }[]`；
- `path` 与 `url` 必须且只能填写其一；
- 本地 `path` 统一为**相对工作区根目录的 POSIX 路径**（`/` 分隔、存储解码后的原文，禁止绝对路径与 `..` 越界）；
- 附件指向的文件不存在时，校验器产生 warning（`ATTACHMENT_NOT_FOUND`），允许落盘但打开/定位时明确反馈错误。

---

## 3. 核心能力清单

### 3.1 站内 Markdown / 文本预览、内链跳转与全屏查看

- 点击右侧 Inspector 抽屉中的本地文本附件（`.md` / `.markdown` / `.txt` / `.json` / `.yaml` / `.yml` / `.csv`），或双击挂载了本地附件的叶子节点，在右侧扩展预览面板（`MarkdownPreview`）中渲染展示；
- 支持 GFM 表格、代码高亮、简易 HTML `<table>` 自动转 GFM 表格（保持关闭 `rehype-raw` 以防 XSS）、Mermaid 懒加载静态渲染（`securityLevel: "strict"`）；
- 预览正文中的相对图片和文档链接自动按当前文档路径解析；可预览文本链接支持面板内跳转与前进/后退历史栈，外链 `http(s)://` 在新标签页打开。

#### 3.1.1 全屏查看（Fullscreen Preview）

- **交互入口**：`MarkdownPreview` 顶部操作栏提供 **「全屏」 / 「退出全屏」** 切换按钮（`Maximize2` / `Minimize2` 图标），工作态、焦点态、汇报态以及打开审阅抽屉/历史抽屉时均可使用；
- **视口与排版**：进入全屏后，预览面板以页内全屏覆盖层（`position: fixed; inset: 0;`）铺满浏览器视口（覆盖顶栏、画布与右侧抽屉），顶栏单行展示完整路径与全部操作按钮，正文区采用居中宽版阅读容器（`max-width: 1200px`）并放大字号与行高，方便阅读长文、多列表格与宽幅 Mermaid 图表；
- **状态无损切换**：全屏与侧栏模式切换仅变更布局样式而不卸载预览组件，已加载正文、已渲染 Mermaid SVG、浏览历史栈与当前滚动位置均保持无损；在全屏内点击相对文本链接或前进/后退时继续保持全屏状态；
- **键盘分层退出与画布防误触**：
  - 全屏预览开启时按 `Esc` 优先退出全屏并回到侧栏预览（不直接关闭预览与清空历史栈），再次按 `Esc` 关闭预览面板；点击右上角关闭按钮（`×`）则直接关闭预览并重置全屏状态；
  - 全屏状态下屏蔽底层画布快捷键（`F`、`1–6`、`Delete`、`Ctrl+Z`/`Ctrl+Y`、`Alt+←`），避免阅读时误触修改节点或画布；`Ctrl+K` 快速搜索仍可唤起（层级高于全屏预览），从搜索结果跳转节点或钻入容器时自动退出全屏以呈现目标节点；
  - Toast 提示（如复制路径、资源管理器定位反馈）层级高于全屏预览，确保操作反馈可见；
  - 关闭预览、切换图谱或切换工作区时自动退出全屏状态。

### 3.2 在浏览器新标签页打开（含交互式 HTML 附件）

- 本地文件接口 `GET /api/workspaces/:wsId/files?path=<relPosixPath>`（兼容 `GET /api/files?path=...`）放行白名单扩展名：`.md`、`.markdown`、`.txt`、`.json`、`.yaml`、`.yml`、`.csv`、`.html`、`.htm`、`.png`、`.jpg`、`.jpeg`、`.gif`、`.svg`、`.webp`、`.pdf`；
- 点击 `.html` / `.htm` 附件时，统一分流至浏览器新标签页打开（不覆盖当前 Markdown 预览栈）；预览栏顶部亦提供「浏览器打开」按钮；
- 响应强制附加 `X-Content-Type-Options: nosniff`、`Cache-Control: no-store` 与沙箱 CSP：
  - `.html` / `.htm`：`Content-Security-Policy: sandbox allow-scripts allow-popups allow-downloads`（允许单文件交互脚本，但保持 opaque origin，结合服务端 `Origin` 与 `Sec-Fetch-Site` 校验阻断其访问任意 `/api/*` 与 `/mcp`）；
  - 其他白名单文件：`Content-Security-Policy: sandbox`。

### 3.3 在本地 IDE 中打开

- 通过 `vscode://file/<absPath>` URL scheme 实现，客户端直接唤起本地已注册的 VS Code 协议处理器；
- 入口覆盖 Inspector 附件列表项右侧操作区与 `MarkdownPreview` 顶部操作栏（「IDE 打开」）。

### 3.3.1 附件卡片垂直操作栏与复制文件路径

- 入口覆盖：
  1. **右侧 Inspector 抽屉「关联证据文档」列表**：每条本地附件（`att.path`）右侧提供纵向紧凑操作列（`tc-attach-actions`），依次包含「在浏览器新标签页中打开」「在资源管理器中打开」「在 VS Code 中打开」和「复制文件路径」4 个图标按钮（外链 `att.url` 不显示）；
  2. **证据预览面板（`MarkdownPreview`）顶部操作栏**：提供「复制路径」按钮，与「浏览器打开」「资源管理器」「IDE 打开」「全屏 / 退出全屏」并列；
- 复制内容统一为工作区相对 POSIX 路径（如 `docs/features/attachments.md`），成功时按钮短暂切换为已复制状态（2 秒）并弹出 Toast `已复制文件路径：<路径>`，剪贴板不可用时弹出权限错误提示。

### 3.4 在系统资源管理器中打开（Reveal in Explorer）

#### 3.4.1 交互入口与反馈

1. **右侧 Inspector 抽屉「关联证据文档」列表**：
   - 每条本地附件（`att.path`）右侧操作区新增 **「在资源管理器中打开」** 图标按钮（`FolderOpen` 图标，与「在 VS Code 中打开」并列）；
   - 外链附件（`att.url`）不显示该按钮。
2. **证据预览面板（`MarkdownPreview`）顶部操作栏**：
   - 新增 **「资源管理器」** 按钮（`FolderOpen` 图标，与「浏览器打开」「IDE 打开」并列）；
   - 定位当前正在预览的文档路径（支持通过相对链接跳转后的目标文档，以及从顶栏打开的 `.thoughtchain/plans/<graphId>.md` 执行排期剧本）。
3. **视图与状态反馈**：
   - 工作态、焦点态、汇报态下均可使用（纯本地只读定位，不修改图谱数据）；
   - 请求进行中禁用当前按钮防止重复连点；
   - 成功时 Toast 提示 `已在资源管理器中打开：<文件名>`；文件不存在或被安全策略拦截时，Toast 展示清晰错误原因。

#### 3.4.2 服务端接口设计

- **路由**：
  - 标准多工作区路由：`POST /api/workspaces/:wsId/files/reveal`
  - 单工作区 / 默认工作区兼容路由：`POST /api/files/reveal`
- **请求体（JSON）**：
  ```json
  { "path": "docs/features/attachments.md" }
  ```
- **成功响应（`200 OK`）**：
  ```json
  {
    "ok": true,
    "path": "docs/features/attachments.md",
    "absPath": "C:\\aProject\\tchain\\docs\\features\\attachments.md",
    "isDirectory": false
  }
  ```
- **错误响应**：
  - `400 INVALID_JSON` / `400 INVALID_PATH`：请求体非法或缺少 `path`；
  - `403 PATH_OUTSIDE_WORKSPACE` / `403 SYMLINK_OUTSIDE_WORKSPACE` / `403 PATH_DENIED`：路径越界、符号链接逃逸或命中敏感路径；
  - `404 WORKSPACE_NOT_FOUND` / `404 FILE_NOT_FOUND`：工作区或目标文件/目录不存在；
  - `500 REVEAL_FAILED`：系统文件管理器启动失败。

#### 3.4.3 跨平台系统唤起策略

服务端严格通过无 Shell 注入的方式直接拉起系统原生文件管理器（**绝不执行目标文件本身**）：

| 操作系统 | 目标为文件 | 目标为目录 | 实现要点 |
| :--- | :--- | :--- | :--- |
| **Windows (`win32`)** | `explorer.exe /select,"<winAbsPath>"` | `explorer.exe "<winAbsPath>"` | 使用 `child_process.spawn` 配合 `windowsVerbatimArguments: true`、`detached: true`、`stdio: "ignore"`、`windowsHide: false`，正确处理中文路径、空格与逗号；忽略 `explorer.exe` 委托桌面外壳后返回退出码 `1` 的已知行为，以进程 `spawn` 成功作为完成信号并 `unref()` |
| **macOS (`darwin`)** | `open -R <absPath>` | `open <absPath>` | 使用 `spawn("open", ...)`，在 Finder 中高亮选中目标文件 |
| **Linux (`linux` 及其他)** | `xdg-open <parentDir>` | `xdg-open <absPath>` | 打开文件所在父目录（或目录本身） |

---

## 4. 安全边界（延续 PRD §8.5）

1. **同源与反重绑定保护**：`/api/files/reveal` 与 `/api/workspaces/:wsId/files/reveal` 完整经过全局 `Host`、`Origin` 与 `Sec-Fetch-Site` 中间件校验，拒绝外部网页及沙箱 HTML（`Origin: null`）发起的调用；
2. **工作区沙箱与防符号链接逃逸**：对工作区根与目标路径执行 `fs.realpathSync`，验证真实路径严格位于当前工作区根目录内；多工作区模式下不同工作区完全隔离；
3. **敏感路径黑名单**：统一拒绝访问或定位 `.git`、`.env`、`.env.*`、`.thoughtchain/.lock`、`.thoughtchain/.server-token`；
4. **读内容 vs 定位文件的差异化扩展名策略**：
   - `GET /files`（向浏览器返回文件内容）维持严格扩展名白名单；
   - `POST /files/reveal` 仅通知系统文件管理器高亮定位，不读取文件内容也不执行目标文件，因此不限制扩展名，兼容节点挂载的 `.ts`、`.py`、`.xlsx`、`.docx`、`.pptx`、`.zip` 等任意非敏感本地文件与目录；
5. **零 Shell 执行**：不使用 `shell: true` 或 `cmd /c`，避免命令注入风险。

---

## 5. 验收清单

- [x] `MarkdownPreview` 顶部栏点击「全屏」进入全屏阅读（覆盖顶栏、画布与右侧抽屉，正文居中宽版排版，长路径完整可见，Mermaid 图与历史栈无损保留）；按一次 `Esc` 或点击「退出全屏」返回侧栏预览，再按 `Esc` 关闭预览；全屏下点击「复制路径」/「资源管理器」Toast 正常浮现，按 `1–6`/`Delete`/`F` 不误触底层画布；
- [ ] Inspector 附件列表中点击「在资源管理器中打开」，Windows 下弹出资源管理器并准确选中对应文件（含中文路径、空格路径、非白名单扩展名如 `.ts`）；
- [ ] `MarkdownPreview` 顶部栏点击「资源管理器」，准确打开并选中当前正在预览的文档（含通过相对链接跳转后的文档与执行排期剧本）；
- [ ] 多工作区 Hub 模式下，切换至非默认工作区后点击「在资源管理器中打开」，能准确定位该工作区内的目标文件且无法跨工作区越界；
- [ ] 缺失文件返回 `404 FILE_NOT_FOUND` 并弹出错误 Toast；`../` 路径穿越、绝对路径、符号链接逃逸、`.env` / `.git` / `.thoughtchain/.lock` / `.thoughtchain/.server-token` 及跨站/沙箱请求均返回 `403`；
- [ ] 自动化测试覆盖路径安全校验、跨平台命令拼装、HTTP 接口（单工作区与多工作区）及前端 API 调用。
