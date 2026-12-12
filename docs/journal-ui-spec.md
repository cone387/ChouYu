# 活动页 UI 规范

版本：1.1；更新：2026-12-12。
状态：**本文从当前代码实现反推**，记录活动（日志）页实际呈现的界面约定。它不是「全部已验收」的声明；标注为「待确认」的条目尚未由用户明确认可。

适用范围：全局导航「活动」入口（`src/renderer/src/components/Journal/`）。采集、存储、语义检索等能力说明见 [工作日志](work-journal.md)、[日志语义索引](journal-semantic-index.md) 等，本文只讲界面。

## 1. 权威关系

- 全局导航顺序与页面布局沿革见 [全局导航工作区](workspace-navigation.md)。
- 配色、间距、圆角来源为 `styles/tokens.css` 与 `styles/index.css`。
- 2026-12-05 起全部样式表均纳入令牌守卫（逐文件基线 + 无基线文件必须为零），活动页的处理方式见第 7 节。

## 2. 十一个视图

视图导航（`aria-label="日志视图"`）顺序：

概览 · 活动轨迹 · 关键画面 · 日志总结 · 日志问答 · AI 用量 · 项目归档 · 踩坑手册 · 周报草稿 · 语义查找 · 接着做

- 视图导航固定在当天概览上方，切换到不显示概览的视图时导航不上下移动（2026-09-09 用户要求）。
- 选中态使用 `--accent` 文字与 `--hover-bg` 背景，边框透明；不使用彩色左边线。
- 视图按钮禁止文字换行（`white-space: nowrap`），窄窗下由容器滚动承接。

## 3. 页面骨架

- 外层 `.journal-shell` 高度占满视口并纵向滚动，横向内边距 `clamp(20px, 3vw, 40px)`。
- 顶栏含品牌区、记录状态、记录开关与「记录设置」入口，底部以 1px 边框分隔。
- 状态点用 6px 圆点区分记录中（`--success`）与异常（`--error`），不只靠颜色表达——同时提供文字状态。
- 日期切换（前一天／日期输入／后一天／今天）与搜索框、更多操作组成筛选栏；搜索框仅在「活动轨迹」「关键画面」显示。

## 4. 概览与活动面板

- 概览面板为双列网格（当天摘要 + 应用分布），在容器宽度 ≤549px 时收为单列。
- 应用分布提供饼图与横向进度条；饼图用内阴影形成环状，不引入图片资源。
- 证据健康度说明按需展开（`<details>`），不默认占用首屏。
- 窄窗（≤900px）下概览面板移到活动流上方并改为带边框的紧凑卡片。

## 5. 时间线与卡片

- 原始记录为两列网格（时间列 68px + 内容列），时间列右侧有 1px 分隔线与 7px 圆点标记。
- 事项卡片为整块可点击区域，标题最多两行截断（`-webkit-line-clamp: 2`），完整标题仍可通过详情查看。
- 阻塞类事项用 3px `--error` 左边线标识。
- 空状态区分「未开启记录」「已暂停」「采集异常」「当天无记录」「搜索无匹配」五种文案，不统一显示「暂无数据」。
- 分页固定每页 50 条，显示「第 X / Y 页」。

## 6. 详情与设置弹窗

- 详情面板为右侧抽屉（宽 `min(780px, 94vw)`，窄窗占满宽度），头部粘性定位。
- 记录设置为居中弹窗（`min(820px, 94vw)` × `min(640px, 92vh)`），头部与底部操作栏粘性，中间内容独立滚动。
- 设置弹窗内的表单控件聚焦时明确去除轮廓与阴影（`.journal-settings-dialog :is(select, textarea, input):focus`），符合「表单控件聚焦不加彩色描边」的约定。
- 弹窗支持 Esc 关闭，仅关闭当前弹窗。

## 7. 本轮修正（2026-12-05）

### 7.1 间距与圆角令牌化

活动页样式此前完全没有使用设计令牌（353 行全部硬编码像素）。本轮将 210 处声明中**存在精确令牌**的值替换为 `var(--space-*)` / `var(--radius-*)`，替换后把令牌解析回像素与原文件逐行比对**完全一致**，无视觉变化。

未替换的情况：

- 令牌表中不存在的值（3／5／7／9／10／13／14／18／22／24／28／40／64px）保持原样。将其就近吸附到现有刻度会改变渲染，未擅自处理。
- `clamp()` 表达式整体保留。

### 7.2 深色主题阴影

两处硬编码黑色阴影在深色主题下几乎不可见，改为语义令牌：

- `.journal-more > div`：`0 8px 24px #0002` → `var(--shadow-lg)`
- `.journal-mode-switch button[aria-pressed=true]`：`0 1px 4px #0001` → `var(--shadow-sm)`

这是本轮**会改变渲染**的样式改动之一（另一处见第 7.4 节）。阴影令牌定义在 `styles/index.css`（不在 `tokens.css`）：

| 位置 | 改动前 | 浅色 | 深色 |
|---|---|---|---|
| `.journal-more > div` | `0 8px 24px rgba(0,0,0,.133)` | `0 8px 32px rgba(0,0,0,.12)`（模糊 +8px、浓度 −10%） | `0 8px 32px rgba(0,0,0,.4)`（浓度 ×3） |
| `.journal-mode-switch button[aria-pressed=true]` | `0 1px 4px rgba(0,0,0,.067)` | `0 2px 8px rgba(0,0,0,.06)`（偏移 +1px、模糊 +4px、浓度持平） | `0 2px 8px rgba(0,0,0,.2)`（浓度 ×3） |

浅色下两处均为「更宽更柔、浓度略降」，肉眼基本无差；深色下浓度变为 3 倍，下拉面板由不可见变为可见（改动目的），选中态按钮多一圈轻微立体感，与 `.pet-bubble` 既有 `var(--shadow-sm)` 用法一致。

### 7.3 防回退守卫

`DesignTokens.regression.test.ts` 新增「keeps Journal.css from drifting further off the token scale」，以基线值 87 锁住剩余硬编码声明数。基线只允许在进一步令牌化后下调；它不表示该文件已完全令牌化。

### 7.5 全项目令牌化与守卫范围

同一轮把令牌化扩展到全部未守卫样式表：34 个文件共 734 处声明，凡**每个 px 值都能精确映射到令牌**的整条声明才改写，映射后把令牌解析回像素与原文比对一致（无损）。活动页之外的剩余值同样是令牌表里不存在的数值。

守卫相应扩展为三条：

1. 已完全令牌化的 4 个样式表（ChatPanel、Settings、MemorySettingsTab、ConversationSidebar）必须保持零硬编码。
2. `REMAINING_BASELINES` 逐文件钉住剩余数量（33 个文件，合计 636），只防劣化。
3. **不在基线表中的样式表必须零硬编码**——新增组件样式从一开始就得用令牌，避免漂移转移到下一个组件。

### 7.4 焦点偏移对齐

`.journal-shell` 内三处 `:focus-visible`（按钮与文本域、输入与下拉与 `summary`、`.journal-list-scroll`）的 `outline-offset` 由 3px 改为 2px，与全局 `styles/index.css` 的 `outline-offset: 2px` 一致。全项目 3px 仅此三处，2px 有 35 处。

注：全局规则对 `button`／`input`／`select`／`textarea` 使用 `outline: … !important`，因此活动页这些元素上的 `outline` 声明实际不生效；但 `summary` 不在全局选择器列表内，其 `outline` 仍是唯一来源，故保留原声明、仅改偏移量。

## 8. 待确认项与本轮收敛（2026-12-12）

以下列出 2026-12-05 初稿中的待确认项及 2026-12-12 全项目收敛结果：

1. ~~**11px 字号共 6 处**~~ **已于 2026-12-12 全项目收敛**：全项目 17 个样式表共 64 处 `font-size: 11px` 全部收敛为 `var(--font-xs)`（12px），并在 `DesignTokens.regression.test.ts` 增加 12px 最小字号底线守卫。
2. **字重 600 共 7 处**。全项目 24 个样式表共 72 处使用 600，`tokens.css` 未定义字重令牌，600 保持为标题与强调的既有惯例，**不改为 500**。
3. ~~焦点偏移 3px~~ **已于 2026-12-05 对齐为 2px**，见第 7.4 节。
4. ~~`.journal-detail::backdrop` 硬编码遮罩~~ **已于 2026-12-12 全项目收敛**：`styles/index.css` 新增 `--dialog-backdrop` 语义令牌（浅色 `rgba(0, 0, 0, 0.36)`、深色 `rgba(0, 0, 0, 0.56)`），全项目 11 处不透明 `dialog::backdrop` 统一迁移至 `var(--dialog-backdrop)`（3 处透明点击穿透/弹层遮罩保持 `transparent`），并加入回归守卫。
5. ~~视图导航 11 项在窄窗下的滚动定位~~ **已于 2026-12-12 收敛**：切换视图时自动将当前视图按钮平滑滚动至可视区（`scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })`）。
6. 「概览」视图与右侧当天面板内容重叠，职责边界仍待后续确认。
7. 间距/圆角无损进阶令牌化（2026-12-12）：`tokens.css` 补充 `--space-4-5`（10px）、`--space-5-5`（14px）、`--space-6-5`（18px）、`--space-8`（24px）与 `--radius-card`（10px），`Journal.css` 硬编码基线由 87 下调至 19，全项目剩余基线由 636 下调至 318。

## 9. 验证

自动化约束见 `DesignTokens.regression.test.ts`（8 项，含逐文件基线、12px 字号底线与 `--dialog-backdrop` 守卫）与 `JournalSync.test.tsx`。2026-12-12 已补跑 `CHOUYU_JOURNAL_ARTIFACTS=temp/journal-shadows-20261212 node scripts/smoke-electron.js --journal`，实测并人工查看 1024px 与 560px 深浅色截图：`.journal-more > div`（`var(--shadow-lg)`）与 `.journal-mode-switch button[aria-pressed=true]`（`var(--shadow-sm)`）在深浅色下均清晰可见；同时发现并修复 560px 窄窗下 `.journal-more` 换行靠左导致右侧对齐下拉菜单在左边缘被裁切的问题（`.journal-more` 增加 `margin-left: auto`，并新增菜单不越出 `.journal-shell` 边界的 Electron 断言）。
