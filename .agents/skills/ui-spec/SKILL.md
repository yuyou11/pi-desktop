---
name: "ui-spec"
description: "Pi Desktop 的界面规范：改渲染进程、加页面/面板或加一类要显示的数据前先读。含 host↔界面的数据刷新订阅模型（HOST_RESOURCES / changed / subscribeResource、各资源发布点、六类失效模式）与界面文案国际化规则。"
---

# 界面规范

Pi Desktop 的界面约定。改渲染进程、加页面或面板、加一类要显示的数据之前先读这里；不合规的写法会留下「要重载窗口才看到新值」的缺陷。

视觉规则见根目录 `design.md`，token 来源是 `src/renderer/src/styles/globals.css`。
常驻面板、独立卡片和输入区外壳统一使用 `surface-flat`：一圈轻量边界，不加底部投影。
扁平不等于无边界：标题栏、标签栏、文件树用 `chrome` 底色与必要的 `divider` 分隔建立层级；
嵌套行用留白分组，不逐项套框。保留状态、控件与焦点提示，浮层不属于常驻表面。
视觉检查要用有实际 Diff、打开文件、终端和分支操作条的布局，不能只看空面板。

## 1. 数据刷新：host 与界面的订阅模型

界面上显示的 host 拥有数据（agent 进程或 main 进程写的），**不在视图里保存副本当真相**。数据变了由拥有方发一个信号，所有**挂载中**的视图各自重读。

- `src/shared/protocol.ts` — `HOST_RESOURCES` 与 `HostEvent = { type: 'changed'; resource }`
- `src/renderer/src/store/resources.ts` — `subscribeResource(resource, load)` / `notifyResource(resource)`
- `src/renderer/src/store/actions.ts` — `handleHostEvent` 把 `changed` 转给总线；全局 slice（`models`、`projects`、`workFolders`、`tasks`）在模块级注册重读
- `src/renderer/src/settings/SettingsApp.tsx` — 设置窗口（第二个 BrowserWindow）把 `changed` 转给同一条总线

各个资源的拥有方与发布点：

| 资源 | 拥有方 | 发布自 |
|---|---|---|
| `models` | agent | `ModelAdmin.changed()`：登录、登出、端点保存/删除、刷新 |
| `tasks` | agent | `src/agent/index.ts` 里的 `Scheduler` 回调 |
| `customize` | agent | `hub` 的 `CustomizeHost` 包装，走 `afterChange('customize', …)` |
| `sessionResources` | agent | `hub.reload()` 成功后；已加载会话重读 state / commands，不重放对话 |
| `plugins` | agent（`~/.pi-desktop/plugins.json`） | `plugins:setEnabled` handler，写成功后 `hub.resourceChanged('plugins')`；装/删包走 `customize` 那条 |
| `artifacts` | agent | `hub` 的 `ArtifactHost` 包装，以及 `artifacts:fromFile` handler |
| `activity` | agent | `sessions:prompt` handler，`recordPrompt` 之后 |
| `workFolders` | main（列表）+ agent（模型写的笔记/编辑） | `src/main/index.ts` 的 `listsChanged('workFolders')`；`pidesk_remember` / `pidesk_project_manage` 后 `hub.resourceChanged('workFolders')` |
| `projects` | main | `src/main/index.ts` 的 `listsChanged('projects')` |
| `knowledge` | agent | `KnowledgeManager.persist()`（建库、改名、增删来源 / 文件、索引完成）与每次索引结束 |

### 加一类新的 host 数据（三步，缺一不可）

1. 在 `HOST_RESOURCES` 里加名字。
2. 在**写入点**、且**写成功之后**发布一次：agent 里 `hub.resourceChanged('x')`；main 里 `broadcast('host:event', { type: 'changed', resource: 'x' })`。
3. 在显示它的地方重读：全局列表 → 在 `actions.ts` 注册重读函数；页面局部状态 → 在已有的挂载加载旁边加 `subscribeResource('x', load)`（一个 effect，两个触发：挂载 + 变更）。

**事件不带数据。** 视图自己决定查询参数（项目作用域、分页、过滤），带 payload 会和 host 真正持有的状态打架。

### 两条通道，两个拥有方，不要造第三条

- agent 拥有的数据 → `changed`（信号，视图重读）
- main 进程的设置 → `settings:changed`（带完整 payload 的推送，`App` / `SettingsApp` 直接应用）

### 已经修过的失效模式（加视图前逐条自查）

1. **视图只在挂载时读一次。** 也要订阅：组合器思考等级、Customize、Artifacts、RecentArtifacts、Activity、设置页 `ModelsSection` / `ModelPicker`。
2. **全局 slice 刷新了，但打开的视图持有同一数据的快照。** 视图那份也要刷 —— `reloadSessionLevels()` 处理 `s.levels` 与 `st.levels`。
3. **`openSession` 对已加载会话直接 return**，重进什么都不读。用 `sessions:state` + `revalidateSession()` 重读 model / levels / thinking / stats / commands，不重发 transcript。
4. **host 改了 meta 却没 `emitMeta`。** prompt / settle / rewind 后的 `m.updatedAt` 必须发布，否则侧边栏排序与「x 分钟前」冻结到重载。
5. **同一份列表存在两个窗口。** 谁写谁广播，两个窗口都订阅 —— 设置页的 Projects 分区曾自己存一份，连切走再切回都是旧的。
6. **用 focus 或轮询顶替事件。** 只有真正的外部变化（比如在另一窗口配好存储桶）才留轮询/焦点；应用自己做的改动一律订阅。

### 其它约定

- 未挂载的视图收不到通知：页面在导航时卸载，所以「离开再回来」仍是第二道防线，但**不能是唯一一道**。
- `changed` 走普通 `HostEvent` 流，远端客户端自动受益；旧 host 不发时降级为「挂载时重读」。
- 不要再造按功能命名的事件（`models_changed`、`work_folders`、带 payload 的 `tasks` 都已删除）。
- 相关测试：`test/resources.test.ts`（总线）、`test/hub.e2e.test.ts`（`hub.sessionState()`、Work 项目记忆）、`test/work-project.test.ts`（写成功后才通知）。store 与总线逻辑继续在 Node 环境测，不依赖 DOM。
- 渲染组件和 hook 测试在文件头加 `// @vitest-environment jsdom`，复用 `test/renderer-dom.ts` 的 bridge、浏览器 API 和清理。参见 `test/diff-since.test.tsx`、`test/diff-comparison-renderer.test.ts`、`test/diff-panel.test.tsx`：保留真实菜单、hook 和 store，只替换 host 调用及依赖布局/worker 的虚拟视图；这类测试计入 `npm run test:coverage`。

### 工具在对话中的位置

- 工具需要独立卡片、用户交互或通过调用 ID 接收后台进度时，注册为 `exposure: 'model-only'`，让 SDK 保存完整的顶层调用和结果。普通读写、搜索、命令等仍可由 codemode 编排；在工具组里复用普通工具行和统计。脚本保留独立的源码和输出入口，不把嵌套工具写进模型对话。
- Pi Desktop 自带的普通工具优先显示动作、对象和结果状态，原始工具名和输出留在「详情」，常用操作可直接放在工具行上。Codemode 中走同一套工具行与状态，历史只保存渲染实际使用的结构化字段和受限输出；不从工具回复文案反推状态或对象。第三方工具保持通用渲染。
- 待办更新是例外：`pidesk_todo_write` 可独立调用，也可在 Codemode 中调用。两种入口都保存同一种仅供界面使用的会话条目，并从该条目驱动实时更新和回放。
- 待办清单在 Composer 上方的固定抽屉和工作进度面板展示最新状态，不在对话正文重复展示历史快照。新用户消息实际送达时，只清空已经全部完成的清单；未完成清单原样保留。验证时同时检查实时事件与会话回放，不能依赖脚本输出或截短的参数预览重建清单。

## 2. 文案

- **走国际化。** 用户看得到的文字（按钮、提示、错误、发给模型的预设指令）不要写死在代码里：在 `src/shared/i18n/messages/` 里加一条同时带 `en` 和 `zh` 的消息；组件内用 `useT()`，组件外用 `t()`（渲染进程）或 `tr()`（`@shared/i18n/runtime`，主进程 / agent 进程 / 共享代码）。
- **新增语言**：在 `locales.ts` 的 `LOCALES` 加一项，类型检查会指出缺的译文。
- **简洁高效。** 界面里的文案（标题、按钮、提示、说明）短而直接，不口语化、不长篇解释；必须详细说明时，旁边放一个 tips 图标悬浮查看，不要把长说明直接铺在界面上。
