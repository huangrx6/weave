# Weave 前端 UI 规则与设计偏好

适用于 `web/src/` 的 Electron 桌面界面，含主窗口、独立工具窗口和桌面里的移动端管理页。菜单栏、官网和远程客户端有各自的技术栈。仓库约束见[根目录开发约定](../AGENTS.md)。用户本次明确提出的设计要求优先于下文的默认偏好。

**同一种操作，在不同页面应该看起来一样、用起来一样。** 用户最在意的是控件对齐、状态清楚、切换流畅。看到一张标了红框的截图，先判断用户指出的是哪个状态，再查相同控件在其他入口的表现。截图上的标注、临时数据和缩放后的像素值不用照搬。

## 动手前先做三个判断

1. **已有哪个页面做对了？** 从同类页面的 TSX 追到共享组件、样式和令牌。检查实际 DOM、计算样式和最终生效的选择器。发现旧页面有一套单独写的样式，先确认它是否还需要。
2. **改动应该放在哪里？** 多处都错，修共享层并检查调用方。只有一处错，先去掉该处的覆盖或改用已有组件。局部 CSS 负责布局、宽度、内容密度和有明确语义的差异。不要为消除一处双框再给每个页面写一次 `:focus`。
3. **这个元素帮助用户做了什么？** 能直接切换就直接切换。去掉只重复现有信息的图标、提示、横幅、下拉和状态栏。删入口前确认它没有独有功能，随后清理失效的状态、事件、导入和选择器。

## 先找组件

| 场景 | 从这里开始 | 使用要点 |
| --- | --- | --- |
| 操作按钮 | [buttons.css](src/shared/styles/buttons.css) · [基础控件](src/styles/app/01-shell-foundation.css) | 主次操作用 `.primary-button`、`.secondary-button`，纯图标用 `.icon-button` 和明确的 `aria-label`。紧凑行内按钮加 `.is-compact`，搜索框内的直接子按钮已自动适配。 |
| 选择值、执行操作 | [Select](src/shared/ui/Select.tsx) · [ActionMenu](src/shared/ui/ActionMenu.tsx) | 值选择传 `value`、`options`、`onChange`、`label`。操作菜单用 `items`、`onClose`，按钮触发传锚点，右键触发传坐标。 |
| 模型选择 | [ModelField](src/features/models/ModelField.tsx) · [CatalogModelDialog](src/features/models/CatalogModelDialog.tsx) | 表单使用 ModelField，含引擎的入口使用 ThreadModelPicker，统一进入模型目录。搜索、预览和取消不写入。确认只更新当前字段或对应作用域，按能力显示思考强度。 |
| 日期、时间、数字、行内改名 | [DatePicker](src/shared/ui/DatePicker.tsx) · [TimePicker](src/shared/ui/TimePicker.tsx) · [Stepper](src/shared/ui/Stepper.tsx) · [RangeControl](src/shared/ui/RangeControl.tsx) · [InlineRename](src/shared/ui/InlineRename.tsx) | 复用键盘操作、编辑和提交行为。 |
| 设置页 | [SettingsPageHeader](src/shared/settings/SettingsPageHeader.tsx) · [PreferenceGroup / PreferenceRow](src/shared/settings/PreferenceGroup.tsx) · [SettingsTabs](src/shared/settings/SettingsTabs.tsx) · [SegmentedControl](src/shared/settings/SegmentedControl.tsx) | 页面切换用标签，少量互斥选项用分段控件。标题、说明和右侧操作沿用设置页布局。 |
| 方案库与应用范围 | [SettingsProfileLibrary / SettingsProfileDefaults / SettingsProfileBinding](src/shared/settings/SettingsProfileLibrary.tsx) | 工具、权限、Harness 只并列展示项目空间、聊天空间、房间三项默认方案。当前项目或工作树的单独绑定放在方案编辑器中。概览和编辑器共用绑定数据与保存逻辑，区分单独指定与跟随上级。 |
| 详情标签与自定义选项 | [SettingsTabs](src/shared/settings/SettingsTabs.tsx) · [ChoiceGroup](src/shared/ui/ChoiceGroup.tsx) | 详情抽屉用 `<SettingsTabs panel … />`，方向键直接切换。独立布局的单选项或标签组用 `ChoiceGroup`。标签用 `aria-controls` 指向面板，面板用 `aria-labelledby` 指回当前标签。 |
| 表单、详情、确认 | [SettingsDialog](src/shared/settings/SettingsDialog.tsx) · [DetailDialog](src/shared/ui/DetailDialog.tsx) · [ConfirmDialog](src/shared/ui/ConfirmDialog.tsx) | 表单保留未保存更改保护。操作确认用 `useActionConfirmation()`，挂载返回的 `dialog` 并等待 `confirm()` 结果。 |
| 侧栏与弹出内容 | [SideDrawer](src/shared/ui/SideDrawer.tsx) · [PopoverSurface](src/shared/ui/PopoverSurface.tsx) · [定位间距](src/shared/ui/spacing.ts) | 浮层跟随触发点，考虑窗口边界、滚动和所属弹窗。优先使用现成菜单的定位与关闭逻辑。 |
| 工作台标签 | [ScrollableTabList](src/shared/ui/ScrollableTabList.tsx) · [workbench-tabs.css](src/shared/styles/workbench-tabs.css) | 组件负责溢出滚动和让当前项可见。调用方在当前项外层标记 `data-current-tab`，处理切换、关闭和键盘导航。见 [ToolTabList](src/features/tool-window/ToolTabList.tsx)。 |
| 对话卡片与反馈 | [ReplyCard](src/shared/ui/ReplyCard.tsx) · [LoadingState](src/shared/ui/LoadingState.tsx) · [FeatureEmptyState](src/shared/ui/FeatureEmptyState.tsx) · [Toast](src/shared/ui/Toast.tsx) | 沿用现有卡片的标题、正文、页脚和操作列。短反馈就近显示，避免同一状态出现三次。 |

## 样式只有一个来源

全局入口是 [app.css](src/styles/app.css)。跨功能组件样式放 `src/shared/styles/`，业务和壳层样式放所属模块的 `styles/`。先找语义变量，再选通用档位。下表的尺寸是当前默认值，落代码时使用变量。

| 要决定的事 | 选择依据 |
| --- | --- |
| 颜色、边框和阴影 | [palette.css](src/styles/palette.css) 是颜色字面量与颜色计算的唯一来源。优先用 `--text`、`--muted`、`--border`、`--divider` 等语义令牌。浮层、菜单、弹窗共用 `--dialog-surface`。 |
| 字号和字重 | [typography.css](src/styles/typography.css) 里的 `--text-body`、`--text-item`、`--text-label`、`--text-description`、`--weight-medium` 等按用途选择。对话内容保留可调字号。 |
| 控件和图标 | [tokens.css](src/styles/tokens.css) 与 [icon-sizes.css](src/styles/icon-sizes.css)。紧凑、常规、设置页控件分别用 `--control-sm`、`--control`、`--settings-control-height`，当前为 30、34、36px。弹窗字段用 `--dialog-field-height`。常规图标按钮用 `--icon-button` 配 `--icon-sm`，行内小操作用 `--icon-button-compact` 配 `--icon-xs`。 |
| 间距和圆角 | 图文间隔用 `--button-icon-gap`，操作组用 `--action-gap`，弹窗用 `--dialog-gutter`、`--dialog-field-gap`、`--dialog-section-gap`。圆角按用途选 `--radius-field`、`--radius-button`、`--radius-popover`、`--radius-dialog`。 |
| 弹窗尺寸 | [dialog-frame.css](src/shared/styles/dialog-frame.css) 中 `data-dialog-size` 的 `xs`、`sm`、`md`、`lg`、`xl` 分别对应确认、短表单、选择器、编辑器和工作区。搜索结果变少时，保持选择器标题和操作区的位置稳定。 |

### 输入框只画一层焦点

普通表单直接用原生 `input`、`textarea`，交给[共享输入样式](src/styles/app/01-shell-foundation.css)和[表单布局](src/shared/styles/settings-form.css)。同一行用同一档高度，核对文字起点、左右内边距和图标中心。鼠标点击后边线轻微增强，Tab 导航加深同一条边。保留键盘和高对比度模式的焦点反馈，避免全局取消 `outline`。

- 带搜索图标、清空按钮的输入用 `.search-field`。其他组合输入用 `.field-frame`。两者都要求 `input` 是直接子元素，外层统一绘制背景、边线和焦点，内部保持透明。
- 标签改名、命令面板等已有容器承担焦点反馈时，内部可用 `.field-inner`。普通输入框不要加这个类。已有自定义清空按钮时，检查是否又出现了浏览器自带的 ×。
- 角色指令、任务说明、验收条件等长文本默认允许纵向拖动，保留[统一拖动手柄](src/styles/dsh-scrollbar.css)。自动增高的消息输入区、全高编辑器、终端内部输入和只读字段按自身交互处理。
- 输入区处理回车、Esc 和快捷键前，用 [isComposingKey](src/shared/lib/keyboard-navigation.ts) 判断输入法是否还在组字。中文选词时，回车不能误提交表单。

例如给列表加一个可清空的搜索框，局部样式只需要安排它在工具栏里的宽度。

```tsx
<div className="search-field">
  <Search aria-hidden="true" />
  <input type="search" aria-label="搜索角色" placeholder="搜索角色"
    value={query} onChange={event => setQuery(event.target.value)} />
  {query && (
    <button type="button" className="icon-button" aria-label="清空搜索" onClick={() => setQuery('')}>
      <X aria-hidden="true" />
    </button>
  )}
</div>
```

遇到双框，分别查看外壳和内部输入的 `border`、`outline`、`box-shadow`、`background`。检查弹窗和设置页是否再次匹配了内部输入。可对照[任务分配](src/features/team/TeamPlanEditor.tsx)和[调用记录搜索](src/features/usage/RequestEventsSettings.tsx)。

### 提示只补充看不到的信息

先问移开提示后用户会缺少什么。完整可见的名称、普通文字按钮、整行空白都不需要重复解释。纯图标可补动作或快捷键，必要信息和报错要能直接看到。

- 短提示沿用 [TitleHints](src/shared/ui/TitleHints.tsx) 对 `title` 的处理。用 [HintButton](src/shared/ui/HintButton.tsx) 时只传 `hint` 或沿用 `aria-label` 作为提示，避免再加 `title`。截断补全可在行上加 `data-overflow-hint="fields"`，实际被裁切的文字节点加 `data-hint-text=""`。示例见[项目列表](src/shell/spatial/ProjectGalleryView.tsx)。
- 项目路径、会话摘要、成员任务等确有额外信息时，复用 [projectHint、boardHint](src/shell/spatial/preview-hints.ts) 和 [HintPreview](src/shared/ui/HintPreview.tsx)。标题与时间或状态同排，摘要简短，路径等次要信息分组。
- 侧栏中的结构化预览用 `data-hint-rail` 标记所在栏，优先显示在右侧，空间不足再试左侧，两侧都不够再回到列内上下避让。主内容区优先上下避让。列表快速划过时不连续弹卡，键盘也要能获取必要说明。

## 已明确的界面偏好

**弹框和高亮。** 短表单沿用 `SettingsDialog` 默认尺寸，按内容定高。搜索、切页和多栏选择器保留稳定高度。字段使用 `.settings-field`，标签与控件的距离小于两组字段之间的距离。菜单和列表悬停用 `--nav-hover-bg`，键盘当前项用 `--selected-bg`。深浅主题都要对照实际面板检查高亮、输入框和底色能否区分，覆盖鼠标切换与方向键选择。

**加载提示。** 同一请求只显示一处加载反馈。使用 `LoadingState` 时，同行文字旁用 `inline`，独占一行用 `row`，内容区用 `section`，填满面板用 `panel`。图标与文字同行时垂直居中，独立提示整体在可用区域居中，单侧操作按钮不能挤偏提示。

**层级和对齐。** 普通工具栏图标常态透明，悬停再反馈。选中标签和当前导航行用克制的中性底色。标题、正文、空状态、日志首列共享可见的左边线。删除装饰图标后一起收回空列。多列列表由列表统一定义列宽，行通过 subgrid 等方式共享列线。用含默认项、不同操作数量和长文本的混合数据检查文字起点与开关位置。拖拽分隔线可以有较大的命中区，视觉上保持细、浅，避免整条亮线和常驻像素读数。

**动效与中断。** 弹框淡入时保留文字原尺寸，按 Esc 从当前进度退出。折叠箭头、留白和正文同步展开与收起。跳到远处直接定位，短距离只滚动目标面板。主动开启减少动效或跟随系统时都要能操作，在最窄容器里也要能看到加载失败的重试入口。

**角色管理。** 预设与模板共用[角色卡片](src/features/team/TeamRoleCard.tsx)，顶部页签沿用设置页标准样式。详情中图标与单行内容对齐，长字段独占整行，截断后可查看全文。编辑器各区共用弹框底色，记忆分类的滑块移动后轻微回弹，减少动效时直接定位。角色记忆入口共用简笔脑形图标 [MemoryIcon](src/shared/ui/studio-icons.ts)。分类为空时用小图标配一句短提示，省去示例段落和重复的跳转按钮。

**流式对话。** 上翻阅读时暂停跟随，滚动工具输出只影响内层。切换成员保留各自的阅读位置，隐藏期间跳过高度测量。追加调用时保留已展开的详情和键盘焦点。长回复收尾时核对段间距、代码换行、交接卡开合和整段复制。

**聊天回复。** 普通聊天、Bot 私聊、房间、项目对话和团队成员对话共用 [实时状态与计时](src/features/conversation/transcript/NarrativeWorkstream.tsx)。普通聊天、Bot 私聊和房间共用[回复组件](src/features/temporary-chat/ChatReply.tsx)和[状态判断](src/features/temporary-chat/chat-reply-progress.ts)。实时进度固定在输入框正上方，左侧与输入框对齐，一轮使用同一计时起点。思考详情保留在对应回复中。房间进度可向上展开查看发言次序，点已完成的发言可跳回原文并保留草稿，按 Esc 收起后焦点回到进度按钮。项目和团队成员通过[项目进度](src/features/team/ThreadReplyProgress.tsx)显示可见轮次的状态，等待审批时保留原地审批卡。改动后运行 [qa-chat-bubbles](../scripts/qa/qa-chat-bubbles.mjs)、[qa-conversation-typography](../scripts/qa/qa-conversation-typography.mjs) 和 [qa-thread-process](../scripts/qa/qa-thread-process.mjs) 对照五处。

**项目对话。** 项目经理和成员沿用聊天空间的[共享气泡](src/features/conversation/styles/conversation-reply.css)。派发后，用一张[团队协作卡](src/features/team/ThreadBatchCard.tsx)呈现同一批任务。任务按批准顺序排列，等待授权时能定位成员请求。协作记录按实际回报顺序展示各次摘要，保留原始定位，收起原始分工与已退回的汇总。当前经理汇总独立成气泡。只有核对计划、验收版本和实际合并结果后才能在卡头显示已合入，合并前的长汇总可展开。改动后用 [qa-reply-cards](../scripts/qa/qa-reply-cards.mjs) 对照宽窄栏、待验收、依赖重做和已合入。

**路径与侧栏。** [顶栏](src/shell/spatial/SpatialHeader.tsx)的项目名和线程名沿用同一套路径按钮尺寸、字重与交互，和右侧按钮垂直对齐。项目对话和聊天空间的右上角依次固定收件箱与右栏开关，右栏展开、收起时保持位置。待处理数用图标右上角标，数量变化不挤动其他按钮。聊天顶栏只放当前聊天和关联记录，Bot 管理放在左侧 Bot 菜单，影响下一次发送的设置放在输入框。分支用独立、轻量的圆角包裹。项目线程切换器只列项目根线程，团队成员会话留在团队入口。团队列表的运行指示用中性灰、固定占位，重要错误仍应可辨识。

**开发工作台。** [文件树开关](src/features/dev-studio/DevStudio.tsx)保留在工作台底栏左侧，展开与收起始终能在原处操作。图标和文案描述下一步动作，`aria-expanded` 表示当前状态。不要重新加上重复的工作区名称、全宽底栏或另一套展开按钮。

**启动配置。** 参考 JetBrains 的工作流，优先让常用动作直接可达，按服务类型展开高级参数。比如[启动配置](src/features/dev-studio/LaunchDialog.tsx)支持多服务独立配置和组合启动，[Spring Boot](src/features/dev-studio/SpringLaunch.tsx) 能选模块和主类从源码运行，不要求每次先打包。只在适用时显示 Maven、settings.xml 和本地仓库等选项。

**终端与运行日志。** 两个入口随时互切，各自保留当前会话。多服务按服务名切换日志，终端用实际 Shell 名，重名再编号。[终端面板](src/features/terminal/TerminalPanel.tsx)保留直接新建的加号，避免无用途的下拉。运行历史有实际内容时保留。失败原因和退出码在日志里可查，避免顶部大红横幅重复报错。

**可关闭的标签。** 按[会话标签](src/features/dev-studio/StudioSessionTabs.tsx)的结构，在 `.workbench-tab` 上用 `data-active` 表示选中，使用共享圆角底色。切换按钮 `.workbench-tab-hit` 与关闭按钮 `.tab-close` 并列，避免嵌套按钮。所有可关闭标签常显 ×，包括后台标签和单独打开的摘要。标签栏溢出时用滚轮、触控板和键盘切换，保持当前项可见，省去两端滚动箭头。

右侧工作台的标签按标题自然宽度排列，「＋」紧跟最后一个标签。可用空间不足时再省略标题，缩到最小宽度后允许横向滚动。

**操作连续性。** 新建后及时显示当前标签。切换、收起再展开、关闭确认后，保留邻近标签、输入焦点、滚动位置和未提交内容。终端等可见且尺寸有效后再测量，避免字距突然拉大或重复输出。沿用共享动效时长和减少动态效果设置。

**浏览器和电脑操控。** [实时预览](src/shell/spatial/ActivityStage.tsx)与讲解对齐，放在对应回答中。两种来源切换时保持原位置，只有主动钉住才浮动。点图在右侧放大，原处只留摘要，收回不交还控制权。接管等操作停稳再显示确认。结束后从[结果横条](src/features/conversation/transcript/InteractionReceipt.tsx)回看，不为历史记录额外截图。

## 交付前按改动范围验证

- [ ] 对照同类页面，检查有无重复控件、失效 CSS、临时覆盖和已移除功能的残留入口。
- [ ] 复现用户指出的状态，再测浅色、深色、宽窗、窄栏、长名称、空数据和多项数据。改共享控件时至少再查一个不同入口。
- [ ] 走一遍悬停、点击、Tab、Esc、禁用、报错和恢复。检查焦点可见、无双框、无跳动，浮层不裁切，关闭后焦点有去处。涉及多行文本时实际拖动一次。
- [ ] 修改 CSS 后运行 `node --test tests/web/theme.test.mjs`。主题测试不能代替交互检查。按下表选脚本，先看脚本所需环境和构建条件。完整检查、真实开发桌面验收和临时产物清理遵循[仓库约定](../AGENTS.md)。

| 需要验证 | 从仓库根目录用 `node` 运行对应脚本 |
| --- | --- |
| 弹框中断、侧栏伸缩、加载与重试 | [qa-shared-interactions](../scripts/qa/qa-shared-interactions.mjs) · [qa-desktop-motion](../scripts/qa/qa-desktop-motion.mjs) · [qa-page-transitions](../scripts/qa/qa-page-transitions.mjs) |
| 表单、选择器、步进器、键盘焦点 | [qa-field-surfaces](../scripts/qa/qa-field-surfaces.mjs) · [qa-settings-surfaces](../scripts/qa/qa-settings-surfaces.mjs) |
| 模型列表列对齐、响应式换行 | [qa-model-columns](../scripts/qa/qa-model-columns.mjs) |
| 角色编辑、模型入口、头像与材质 | [qa-role-editor](../scripts/qa/qa-role-editor.mjs) |
| 任务分配、对话卡片、团队列表 | [qa-reply-cards](../scripts/qa/qa-reply-cards.mjs) · [工作空间开发环境验收](../scripts/qa/qa-workspace-unified.mjs) |
| 长回复、工具详情、成员切换 | [qa-streaming-markdown](../scripts/qa/qa-streaming-markdown.mjs) · [qa-thread-process](../scripts/qa/qa-thread-process.mjs) · [工作空间开发环境验收](../scripts/qa/qa-workspace-unified.mjs) 会使用实际配置的模型额度 |
| 提示是否必要、预览位置 | [qa-tooltips](../scripts/qa/qa-tooltips.mjs) · [qa-tooltip-previews](../scripts/qa/qa-tooltip-previews.mjs) |
| 标签切换、终端恢复、服务日志 | [qa-workbench-tabs](../scripts/qa/qa-workbench-tabs.mjs) · [qa-dev-studio-terminal](../scripts/qa/qa-dev-studio-terminal.mjs) · [qa-tool-window-terminal-restore](../scripts/qa/qa-tool-window-terminal-restore.mjs) · [qa-dev-studio-output](../scripts/qa/qa-dev-studio-output.mjs) |

后续新增共享组件、调整令牌或确认一条可复用偏好时，更新对应小节。一次性截图、测试数据和某个页面的特殊尺寸留在各自场景，避免扩成全局规则。
