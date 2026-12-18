# 全站迁移 Pimcore Studio 视觉与交互风格设计

- 日期：2026-12-18
- 状态：待批准
- 范围：`frontend/web/src/**` 全部页面与组件，含 `v3/` 与旧 `pages/`、`components/`
- 依据：用户选择「全站覆盖」+「旧页面逐个重写到新 token / antd 组件」路线

## 1. 意图

把 CoreKG Web 前端整体迁移到 Pimcore Studio（2026.4）的视觉与交互语言：淡紫灰画布、白色圆角面板、紫色主强调色、紧凑的 Ant Design 密度、细侧轨导航、面板化内容与清晰的分区。不是简单换色，而是逐页把硬编码色值、零散样式模块和旧原生控件收敛到统一 token 与 antd 组件，让全站看起来是一个产品。

之所以现在做：当前 286 个文件含硬编码 hex，旧页面残留多套紫色/墨绿/蓝色，V3 是蓝色 token 层，同一产品出现两套甚至三套视觉；`docs/contributing/frontend-interaction-spec.md` 的蓝色规范与目标风格冲突，需要一起更新。

## 2. 目标与非目标

### 目标

1. 建立一套 Pimcore Studio 风格的唯一设计令牌层，更新 `tokens.ts`、`tailwind.css`、`theme.ts` 与 `frontend-interaction-spec.md`。
2. 三套导航外壳统一为同一套 Pimcore 式布局：`V3Shell`、`AdminLayout`（`/admin/*`）与旧 `Layout + SettingsSidebar`（`/settings/*`、个人中心）共用共享侧轨/顶栏/面板视觉语言，淡紫灰画布、白色圆角面板、窄图标侧轨 + 可展开导航、紧凑顶栏。
3. 逐页迁移全部页面到新 token 与 antd 组件：V3 页面、旧账号/设置/项目等页面、共享组件与样式模块。
4. 自定义可视化组件（`Neo4jGraph`、PDF/Sheet 预览、`grid-layout`、媒体/图表画布等）保留业务逻辑与渲染能力，但连内部工具栏、面板、按钮、弹层一起重写为 antd/Pimcore 风格。
5. 保持现有路由、API 调用、权限、i18n key、业务流程与可访问性底线不变；测试更新后全部通过。

### 非目标

- 不引入 Pimcore 的后端、Studio API、Perspective 配置、拖拽小部件、多窗口/多标签编辑器等架构能力；只借鉴视觉与交互表达。
- 不改后端、`packages/contracts`、路由结构与业务规则。
- 不新增第三方 UI/样式依赖；继续用现有 React 18 + antd 5 + Tailwind 4。
- 不做暗色模式（仍只支持亮色）。
- 不重写与视觉无关的逻辑、状态管理或接口层。

## 3. 设计令牌与视觉规则（Pimcore Studio 转译）

唯一来源仍是 `frontend/web/src/v3/design/tokens.ts`，Tailwind 变量与其同步；组件不得再写死十六进制色值。

### 3.1 颜色（含对比度实测）

| Token | 值 | 用途 | 对比度 |
| --- | --- | --- | --- |
| `bgPage` | `#F4F1FA` | 淡紫灰画布 | — |
| `bgSurface` | `#FFFFFF` | 面板/卡片/输入 | — |
| `border` | `#E7E2F0` | 分隔线、面板边 | 装饰用 |
| `textPrimary` | `#1F1B2D` | 标题、正文 | 白底 16.8 / 画布 15.0 |
| `textSecondary` | `#4A4458` | 次要正文 | 白底 9.3 / 画布 8.3 |
| `textTertiary` | `#625B73` | 说明、占位、时间戳 | 白底 6.4 / 画布 5.8 |
| `primary` | `#6F2DBD` | 主按钮、链接、选中 | 白字 7.5 |
| `primaryHover` | `#5E2AA8` | hover / active | 白字 8.9 |
| `primaryBg` | `#F3EBFF` | 选中底、弱强调底 | 配 `#1F1B2D` 通过 |
| `success` | `#1A7F37` | 成功 | 5.1（白底） |
| `warning` | `#9A6700` | 警告 | 4.9（白底） |
| `danger` | `#CF222E` | 错误、删除 | 5.4（白底） |

规则：`#6F2DBD` 只用于主强调与交互态，不再保留蓝色主色；旧页面里的 `#CC5DE8`、`#FBE9FF`、`#3D7FFF`、`#165DFF` 等按语义分别收敛到 `primary` / `primaryBg` / 文本或状态 token，不保留装饰性随机紫色。焦点环 2px `primary`，对比度以现有规范为准。

### 3.2 圆角、密度、阴影、字体

- 圆角：控件 6，面板/卡片 8，胶囊 999；表格/弹层沿用 8。
- 主面板：白底 + 1px `border`，圆角 8，内部留白 16–24；页面画布为 `bgPage`，面板之间 12–16 间距；仅浮层/选中态允许轻阴影。
- 控件高度：桌面 32px（V3 现有 36 收紧到 32 以贴近 Pimcore 紧凑密度），小号 24px；触控/窄屏仍保证 44px 点击区。
- 字体：沿用系统字体栈与字号表（12/14/16/20/28），正文 14、辅助 12，数字用 `tabular-nums`。
- 动效：沿用 120–180ms `ease-out` 与 `prefers-reduced-motion` 降级。

### 3.3 外壳与页面结构

- 外壳（三套统一）：左侧 64px 窄轨（品牌/导航图标，选中项淡紫底+紫字，可展开为 240px 文字导航并记住状态）；顶栏薄而轻，当前命名空间/页面标题在左，搜索与用户动作在右；主内容区在淡紫灰画布上以白色圆角面板承载。`V3Shell`、`AdminLayout`、旧 `Layout + SettingsSidebar` 共用同一套共享外壳组件与 token；各自既有导航项与权限不变，只是映射进统一侧轨/顶栏，并同步更新对应路由/外壳测试。
- 页面：标题 + 一行说明 + 唯一主按钮（右上）；内容面板化；表格紧凑、表头淡底、行 hover 浅紫；页面内多视图用下划线 tab（选中紫色）；有筛选/属性面板的页面采用右侧面板布局（不强制为没有筛选的页面新增结构）。
- 弹层/抽屉：白色圆角面板、底部固定操作栏；确认框按钮写动作名；保留现有 antd 语义与可访问性。
- 导航与响应式：1440 / 1024 / 768 三档可用；< 768 侧轨收起为抽屉，表格横向滚动，卡片单列。

## 4. 迁移路线（用户已选 C）

放弃「只做全局 CSS 覆盖」，改为逐页重写视觉层：

1. **基础层（先做）**：更新 `tokens.ts`、`tailwind.css`、`theme.ts`、`docs/contributing/frontend-interaction-spec.md`；调整 `styles/base.scss`、`custom.scss`、`v3/style.css`；更新 `tests/v3-tokens.test.ts` / `v3-theme.test.ts` 等令牌断言；抽取共享外壳/侧轨/顶栏组件并接入 `V3Shell`、`AdminLayout`、旧 `Layout + SettingsSidebar` 三套入口；同步更新 `CommandPalette` 与外壳/路由测试。
2. **V3 页面组**：`v3/pages` 全部页面（命名空间列表/概览/来源/文档/搜索/工作流/标签/词典/图谱列表详情编辑关系搜索/Excel/QA/能力/数据库/设置、登录/初始化/模型/集成/JWT/登录设置），每页按上述规则重写样式并替换硬编码色值；保留既有测试语义。
3. **旧页面组（按路由可达优先级）**：登录/注册/邀请/授权回调、`settings` 下的账号/个人/组织/人员/模型/绑定/收藏点赞/订单、`studios`、公告、全局页、版本页、`dotpen-web` 等；逐页替换为 token + antd 面板，移除对应 SCSS 中的硬编码色值。
4. **共享组件与旧样式模块**：`components/` 公共组件（Layout Header/SidebarWrapper/SearchOverlay、dialog、ItemCard、grid-layout、PersonnelTree、MediaViewer、SheetViewer、common 等）、`styles/*.scss/css` 与旧 `pages/` 下仍被引用或被旧测试覆盖的组件；对已无路由引用且确认无测试/导入的旧页面模块，记录后删除而不是保留死样式（删除前必须 grep 引用与跑测试）。
5. **自定义可视化组件内部重写**：`Neo4jGraph`、PDF/Sheet 预览、`grid-layout`、媒体/图表/画布组件的内部工具栏、面板、按钮、弹层、配色按 Pimcore/antd 风格重写，但保留其核心渲染与业务行为；同步更新相关测试与可访问性标记。
6. **收尾**：全仓扫描 `#[0-9A-Fa-f]{3,8}` 硬编码，迁移范围内归零或解释保留项（如数据可视化调色板/第三方覆盖）；对照 1440/1024/768 截图检查；跑全量检查。

每页完成定义：

- 无新增/残留硬编码十六进制色值（图表、品牌图等确需保留的集中到 token 并注释）；
- 使用 antd 组件与统一 token/class，状态（加载/空/错误/无权限）齐全，图标按钮有 `aria-label`，破坏性操作有确认；
- 路由/权限/i18n/接口调用/交互结果与改前一致；
- 相关测试通过并补充/更新 DOM 断言；窄屏不溢出。

## 5. 约束与风险

- 286 个文件含硬编码色值，改动面大；必须按页面组提交，每步跑 `pnpm --filter @corekg/web typecheck`、`lint`、`test`（必要时根 `pnpm check`），避免一次性大爆炸。
- 旧测试大量依赖文案/DOM 结构/类名；以行为断言为准，结构变化时同步更新测试，不删除有效行为覆盖。
- `frontend-interaction-spec.md` 是现行唯一出处，改 token 前先改文档与令牌实现，避免代码与规范打架。
- 自定义可视化组件内部重写只改表现层与交互外壳，不改数据/图谱/预览核心逻辑；重写时优先保留原有事件回调与状态接口，避免 DOM 变更破坏测试与使用方。
- 不改变任何页面业务逻辑；发现无关 bug 只记录不顺手修。

## 6. 留给实现者的决定

- 每页内部的具体 class 命名、是否抽共享面板/工具栏组件（只在重复 ≥2 页时抽）。
- 旧页面中确无路由引用模块的删除时机（先 grep + 测试确认）。
- 迁移分批评审的拆分粒度。
