# 鼠标侧键导航

`@local/dsh-sidekey-navigation` 是一个 DSH Client 插件，为 **Windows 版 DSH Desktop** 提供类似浏览器的鼠标侧键前进、后退。

> Window-local Back/Forward navigation for DSH Desktop using the standard mouse side buttons.

代码仓库：<https://github.com/No-name0719/dsh-sidekey-navigation>

## 收录状态

已收录到 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 社区目录（分类 `ui`）；dsh-market 从该目录同步插件信息：

- 目录条目：[No-name0719__dsh-sidekey-navigation.yml](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/data/plugins/No-name0719__dsh-sidekey-navigation.yml)
- 收录 PR：[awesome-dsh-plugin#25767](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/25767)
- 目录详情页：[No-name0719/dsh-sidekey-navigation](https://awesome-dsh-plugin.com/p/No-name0719/dsh-sidekey-navigation/)

## 兼容性

- **仅测试 Windows 版 DSH Desktop**：在 DSH `0.3.0-rc.4` 上验证。浏览器/Web 版未测试，其他操作系统也未验证，不保证可用。
- `package.json` 的 `engines.dsh` 为 `^0.3.0-rc.2`，不满足该范围的 DSH 版本会拒绝加载。
- 物理侧键必须由桌面端作为页面 DOM 鼠标事件送达；具体边界见[边界与限制](#边界与限制)。

## 安装

### 方式一：通过 dsh-market 安装（推荐）

1. 在 DSH Desktop 中打开已安装的 **dsh-market**（「插件」页里的插件市场）。
2. 搜索 `sidekey`、`鼠标侧键导航` 或 `No-name0719/dsh-sidekey-navigation`，打开条目点击安装，完成后启用。
3. 按界面提示刷新页面或重启 DSH Desktop。

> 插件尚未发布到 npm，dsh-market 安装时仍使用本仓库的 GitHub 源。若市场索引尚未刷新到该条目，可使用方式二直接安装。

### 方式二：在 DSH Desktop 内直接填写 GitHub 源

1. 打开 DSH Desktop，在左侧栏进入 **插件（Plugins）**。
2. 点击右上角的 **添加插件（Add plugin）**。
3. 在输入框填写 GitHub 源 `github:No-name0719/dsh-sidekey-navigation`，点击 **安装**。
4. 安装完成后点击 **立即启用**，按界面提示刷新页面或重启 DSH Desktop；若界面还没有出现效果，完全退出后重新打开 DSH Desktop。

> 插件尚未发布到 npm，请填写带 `github:` 前缀的完整源，而不是包名 `@local/dsh-sidekey-navigation`。

### 方式三：命令行安装（仅桌面 profile，可选）

```powershell
dsh plugin --profile desktop add github:No-name0719/dsh-sidekey-navigation
```

安装后按界面提示刷新页面或完全退出并重新打开 DSH Desktop，再到 **插件** 页确认插件已启用。DSH Desktop 的 profile 由客户端管理；不确定 profile 名或应用内安装已经可用时，优先使用方式一。

### 安装说明

- 不需要 API Key、登录或额外配置，不读写文件，不连接外部服务。
- 导航历史只保存在当前窗口内存中，刷新、关闭或重载插件后清空；卸载插件即可移除。
- 想确认侧键事件是否到达页面：启用后按一次鼠标前进/后退键，再在开发者工具控制台执行 `window.__dshSidekeyHistory.snapshot()`，查看 `diagnostics.inputEvents`（详见[使用与诊断](#使用与诊断)）。

## 功能

- 鼠标侧键后退（DOM `button === 3`）和前进（DOM `button === 4`）。
- 每次前进或后退都会在窗口顶部短暂弹出“当前页面：…”提示，说明现在看到的是哪一页：会话页显示“工作区路径 · 会话名 · 当前视图”（空白会话显示“新会话”，没有自定义标题的工作区不重复名称）；功能区显示“插件 · 已安装”“插件 · 插件详情页 · 名字”“插件 · 实验性插件”等，标签、详情标题和面包屑都取当前界面的实际文字。已经到历史尽头或目标无法恢复时，会加上“（无法退回）”或“（无法前进）”；阻塞式对话框拦住侧键时也会给出同样的反馈。提示约 5 秒后淡出，不接收点击，也不进入历史。
- 左侧功能区的主面板之间前进、后退，包括插件提供的主面板。
- Plugins 页里的“更多”列表、组合包详情、官方插件详情和组件行配置页各算一个位置：从列表点进具体插件后，按后退回到原来的列表（包括“更多”和贡献标签里的列表），按前进重新打开该详情。
- 在会话之间前进、后退，并恢复该会话当时选中的会话视图；包括新建后还没有发送消息的空白会话，切到其他会话或面板后按后退会回到这个空白会话和它未发送的草稿。
- 空白会话隐藏会话视图栏，发出第一条消息后才出现；这两个状态算同一位置，所以发送第一条消息不会多出一步。
- 在会话上方视图中前进、后退；插件贡献到同一视图栏的标签同样适用。
- 在功能面板里的标签行之间前进、后退，包括已安装插件面板里的标签行；同一面板里的多个标签行会同时记录。
- 对折叠在会话视图 More 菜单中的选项使用菜单选中状态恢复。
- 一次按压只走一步：一次物理按压产生的 `pointerup`、`mouseup`、`auxclick` 只算一次；上一步还没走完时再按，会排队再走一步，不会取消重做。
- 后退后发生新导航会截断原来的前进分支；重复位置不重复记录；失效目标跳过；标签上的计数徽标变化不算新位置。
- 页面在用户操作之后自行变化（数据加载、列表行数变化）时修正当前记录，不另记一条；按后退时会跳过与当前页面相同的记录，保证一按就有可见变化。
- 按压前刚做的点击会先记入历史再后退。
- 历史仅保存在当前渲染进程内存中，刷新、关闭或重载插件即清空。不使用 `localStorage`，不写入 Session，不向网络发送数据。

## 标签行的识别

面板里的一行控件只有在能判断“当前是哪一项”时才进入历史。按可靠程度分三种：

1. **无障碍标签**：`role="tablist"` 里的 `role="tab"`，用 `aria-selected="true"` 判断。DSH 自带的会话视图栏和 Plugins 页标签属于这一类，直接读取。
2. **显式状态行**：同一行至少 2 个控件，其中恰有一个带 `aria-selected="true"`、`aria-current="page|true|step|location"`、`aria-pressed="true"`、单选类角色的 `aria-checked="true"`、`data-state="active"` 或 `data-active="true"`。直接读取。
3. **样式标记行**：控件不暴露任何状态，但同一行至少 3 个样式一致的控件中，恰有一个的 class 或内联样式与其余不同（CSS Modules 常见的 `tab` / `tab on`）。这一类**不会只凭外观记录**：只有观察到“点击某个控件后，标记移到被点的控件，且这一行的文字没有变化”，才确认它是选择行。确认后记录并可恢复；第一次点击之前的选中项会补写进点击前的那条记录，所以第一次后退也能回到点击前看到的标签。

插件作者可以给行容器加 `data-sidekey-tablist="名字"`：这样第 3 类不需要点击确认，直接按样式标记读取，位置键也固定为这个名字。

以下内容不会被当成标签行：菜单、对话框、列表框、树、表格里的控件；外链；带 `aria-haspopup` / `aria-expanded` 的控件；禁用控件；文字超过 24 个字符的控件；只有一个控件的容器。

## 使用与诊断

安装并启用后不需要打开额外页面，直接按鼠标侧键即可。插件在窗口上提供只读诊断对象 `window.__dshSidekeyHistory`：

```js
window.__dshSidekeyHistory.snapshot()      // 当前历史、游标、位置、最近输入事件和错误
window.__dshSidekeyHistory.inspectTabs()   // 当前面板里识别到的标签行及其读法
window.__dshSidekeyHistory.back()          // 与后退侧键相同
window.__dshSidekeyHistory.forward()       // 与前进侧键相同
window.__dshSidekeyHistory.dispatchButton('back') // 在页面 body 派发可取消的 auxclick button=3
window.__dshSidekeyHistory.probeControl('今天')  // 按钮文字：按在这个控件上会命中什么、是否被遮挡或在嵌入内容里
```

`snapshot().lastHint` 是最近一次弹出的页面提示文字（还没弹过时为 `null`）。

`snapshot().diagnostics` 里：

- `inputEvents`：最近到达页面的 `pointerup`、`mouseup`、`auxclick`。
- `ignored`：到达了但没有导航的事件及原因（`embedded` 嵌入内容、`modal` 阻塞式对话框）。
- `lastResult`：上一次前进/后退的结果，`skipped` 列出因为与当前页面相同而被跳过的记录下标。

`inspectTabs().groups` 的 `kind` 说明每一行属于上面哪一种：`aria`、`exposed`、`marker`（显式声明）、`confirmed`（已确认）、`candidate`（还不能读）；`embeds` 和 `modalBlockers` 列出会拦住侧键的嵌入内容和对话框。

## 边界与限制

- **物理侧键必须最终作为页面 DOM 鼠标事件送达。** 纯 Client 插件无法接收只到 Electron 主进程的 `app-command`。如果实际鼠标驱动或 Electron 不把侧键送达页面，插件无法替代原生桥。安装后应先按一次侧键，在诊断快照的 `diagnostics.inputEvents` 确认是否收到事件；没有记录时该硬件/驱动路径不受支持。
- 第 3 类是行为推断。点击后改文字（例如“安装”变成“安装中…”）或标记不动的行不会被记录。极少数情况下，一排至少 3 个样式一致、点击后只给被点项加样式而不改文字的操作按钮可能被误判为标签行，届时后退/前进会再次点击它；发现这种情况请给那一行加 `data-sidekey-ignore`。
- 少于 3 个控件的行不做第 3 类识别；已确认的行在控件少于 3 个后不再读取。
- 标签行的位置键由这一行自己的文字生成（忽略计数和顺序），其他行出现或消失不会改变它；文字相同的行按先后顺序区分。行自己的文字变了，恢复会改为按标签文字在面板内唯一匹配；找不到就跳过该条记录。
- “页面自行变化”按“自上次记录以来没有新的用户输入，且在 2.5 秒内”判断。没有用户输入而超过 2.5 秒才出现的新标签行，会被记成一条新记录。
- 右侧栏、设置浮层、弹窗及嵌入的网页/终端内部不作为独立历史位置。
- Plugins 页里由 `plugins.tab` 贡献者自行绘制的子页面没有可用的打开入口：从这样的页面按后退会离开它回到所属标签的列表，前进会跳过这条记录。组合包、官方插件和组件行详情页由 `pluginNavigation` 的公开方法恢复，不模拟点击卡片。
- 阻塞式对话框打开时消费侧键但不导航。
- 标签适配依赖 DSH `0.3.0-rc.2` 的 `role="tab"`、`aria-selected`、`[data-conversation-tabs]`、`[data-global-panel]` 与菜单 `aria-current="page"`，在 `0.3.0-rc.4` 上重新验证过标签行读取。Plugins 页详情适配依赖 `0.3.0-rc.4` 的 `[data-plugin-panel]`、`[data-plugin-detail]`、`[data-plugin-item-detail]`、`[data-plugin-row-detail]`、`[data-plugin-group="more"]`、`[data-plugin-rows]` 与 `pluginNavigation` 服务（`openList`、`openBundle`、`openItem`）；升版后需要重新验证。
- 不记录滚动、搜索词、计数、草稿文字、弹窗、主题/语言、消息流或重命名。筛选行如果本身就是一行可选项（例如分类胶囊），会按标签行记录。
- 空白会话的头部不会挂载会话探针，因此会话身份改读主对话内容根上的 `data-conversation-session`；切换到空白会话或发送第一条消息时会话视图栏出现或消失都按同一位置处理，升版后需要重新确认这个属性仍然存在。
- 页面提示的文字来自当前界面的实际文字：侧栏当前功能区按钮的 `aria-current="page"` 与 `aria-label`、Plugins 页的标签/标题/面包屑、会话服务（`sessions`）和 Workspace 服务（`workspaces`）里的标题与路径。服务或结构读不到时退回面板名或包名，不影响导航本身；流程结束后新出现的提示元素带 `data-sidekey-page-hint` 和 `data-sidekey-ignore`，挂在 `document.body` 上，不是标签行也不会被记录。

## 可选 surface 接口

其他 Client 插件可以可选使用本插件提供的 `sidekeyHistory` 服务，记录标签行表达不了的子页面：

```js
const history = ctx.get('sidekeyHistory')
const dispose = history?.registerSurface({
  id: 'workbench', // 本插件命名空间内的唯一 id
  applies: route => route.panelId === 'acme-workbench',
  read: () => store.getSnapshot().navigation, // 可 JSON 序列化的导航坐标
  subscribe: listener => store.subscribe(listener),
  validate: value => value.pageId === 'overview' || store.hasPage(value.pageId),
  restore: value => store.actions.go(value), // 只做导航，不执行破坏性业务动作
})
```

- `read()` 返回 `undefined` 表示当前不适用。
- 坐标进入内存历史的 `surfaces[id]`；首次注册替换当前记录，之后变化作为新的导航记录。
- 目标插件卸载或 `validate` 失败时该位置不可恢复，后退会跳过它。
- 服务是可选扩展，不要求任何插件安装；未登记也没关系，标准标签行仍由内置识别处理。

## 开发与验证

```powershell
node scripts/build.mjs
node --check client.js
node --test test/*.test.mjs
```

源码位于 `src/history.mjs`（无 DOM 依赖的内存历史与异步导航器）、`src/groups.mjs`（无 DOM 依赖的标签行判定）和 `src/runtime.mjs`（DSH 适配、标签行读取、恢复与输入）。构建脚本将其内嵌为 DSH Client 的延迟工厂 `client.js`，并在构建时解析一遍，嵌入出错会直接让构建失败。

本机验证用的界面不随正式包发布：设置 `$env:SIDEKEY_DEBUG_OVERLAY='1'` 后构建，会在右下角加一个诊断面板（显示历史和识别结果，并提供慢速三连事件、连按两次等测试按钮，`Alt+1`/`Alt+2` 后退/前进，`Alt+3`/`Alt+4` 模拟一次按压/连按）。验证完去掉该变量重新构建并重载插件。`fixtures/driver` 是更早的临时驱动和第三方多标签面板，安装时会受 profile 里其他插件的版本检查影响，不属于正式包资源。

本插件已收录到 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)（dsh-market 的插件目录来源），当前状态见[收录状态](#收录状态)。`scripts/submit-to-awesome-dsh-plugin.mjs` 是投稿时使用的幂等辅助脚本；已收录后再次运行只会报告已收录，不会重复提交 PR。

详情页直接使用本 README 与 `meta.description`，不附带预览图。
