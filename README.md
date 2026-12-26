<div align="center">

# Pi-studio

**[pi coding agent](https://github.com/badlogic/pi-mono) 的桌面端 · 仿 Claude desktop 的 Work / Code 双模式**

[![build](https://img.shields.io/github/actions/workflow/status/yuyou11/pi-studio/build.yml?branch=main&label=build%20%26%20test&logo=githubactions&logoColor=white)](https://github.com/yuyou11/pi-studio/actions/workflows/build.yml)
[![release](https://img.shields.io/github/actions/workflow/status/yuyou11/pi-studio/release.yml?label=release&logo=github)](https://github.com/yuyou11/pi-studio/actions/workflows/release.yml)
[![version](https://img.shields.io/github/v/release/yuyou11/pi-studio?include_prereleases&sort=semver&label=version)](https://github.com/yuyou11/pi-studio/releases)
[![downloads](https://img.shields.io/github/downloads/yuyou11/pi-studio/total?label=downloads)](https://github.com/yuyou11/pi-studio/releases)
[![coverage](https://img.shields.io/codecov/c/github/yuyou11/pi-studio?logo=codecov&logoColor=white)](https://codecov.io/gh/yuyou11/pi-studio)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

![platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux-lightgrey)
![electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)
![react](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![typescript](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)
![node](https://img.shields.io/badge/Node-%E2%89%A522.12-339933?logo=nodedotjs&logoColor=white)
![tests](https://img.shields.io/badge/tests-vitest%20%2B%20playwright-6E9F18?logo=vitest&logoColor=white)

---

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="#功能一览">功能一览</a> ·
  <a href="#架构">架构</a> ·
  <a href="#测试">测试</a> ·
  <a href="#打包与发布">打包与发布</a> ·
  <a href="#开源声明与致谢">开源声明</a> ·
  <a href="#已知限制--下一步">已知限制</a>
</p>

</div>

<p align="center">
  <img src="docs/screenshots/new-session.png" alt="Code 新建会话页：待你回复的会话和未合并的 PR" width="32%">
  <img src="docs/screenshots/code.png" alt="Code 模式：对话、Diff 面板、PR 条" width="32%">
  <img src="docs/screenshots/work.png" alt="Work 模式：进度、生成的文件、权限确认" width="32%">
</p>
<p align="center"><sub>左：新建会话页，列出等你回复的会话和未合并的 PR（Draft / Open / Checks failing / Ready to merge…）　·　中：Code 模式修 bug，右侧是 Diff　·　右：Work 模式整理收件箱，移动文件前先问你（均为离线演示模型）</sub></p>

## 简介

界面仿照 Claude desktop，侧栏分 **Chat** 和 **Code** 两侧：Chat 里是纯对话，也可以在其中新建 Work 文件夹任务。界面用 React + TypeScript + [shadcn/ui](https://ui.shadcn.com) 构建；agent 直接复用 **pi SDK**（`createAgentSession`），所有会话跑在一个常驻的 Electron utilityProcess 里。Claude 风格界面里 pi 没有的能力（权限模式、计划审批、待办、子 agent、后台任务）由内置的 desktop-kit 扩展补上。

| | 做什么 |
|---|---|
| 💬 **Chat** | 没有项目的只读对话：选「新对话」直接聊，能读文件、搜网页，但不会改动电脑，也没有右侧工作区；DeepSeek / Cherry Studio 导入的历史也落在这里。 |
| 💻 **Code** | 在项目的独立 git worktree 里写代码，配有 diff、PR / CI 状态、终端和预览。 |
| 🗂️ **Work** | 从 Chat 侧的「新任务」进入：在你选的文件夹里做知识类工作，比如整理文件、写文档、做简报；不选文件夹时会新建一个临时工作区。右侧面板显示进度、Pi-studio 生成的文件和任务上下文。 |
| 📚 **知识库** | 把本地文件 / 文件夹导入成知识库自己的副本并建索引（Cherry Studio 式托管），模型用 `pidesk_kb_search` 按需检索并引用行号。嵌入模型是本地 Qwen3-Embedding-0.6B（q8，首次使用下载），BM25 + 向量混合检索；说明见 [docs/knowledge.md](docs/knowledge.md)。 |

## 功能一览

- 🔐 **权限模式**：Auto / Ask / Workspace edits（工作区内修改）/ Plan / Bypass；Work 和 Code 默认「工作区内修改」，工作区内的操作始终执行，涉及工作区外时先询问。Chat 会话始终只读，没有权限模式。
- 🌳 **独立 worktree**：每个 Code 会话一个分支，互不干扰，删会话时一并清理。
- 🔀 **PR 条与 CI 自动化**：host 内监听 PR，CI 变红自动修、可合并时自动合并。
- 🧠 **后台小请求**：会话命名、下一句输入预测，不占会话上下文。
- 🤖 **子 agent 与后台任务**：`explore` / `plan` 内置，自定义身份放 `~/.pi-desktop/agents/`。
- ⏰ **定时任务**：手动 / 每小时 / 每天 / 工作日 / 每周 / 一次性 / cron。
- 🧩 **Customize**：技能、MCP、插件、提示模板，读写 pi 自己的文件，和 CLI 一致。
- 🖥️ **Computer Use（仅 Windows）**：内置 MCP 服务，在 Customize → Connectors 或 Pi-studio 菜单 → MCP 服务里只能开关，不能修改、删除或覆盖；默认关闭，对之后新建的 Work / Code 会话生效，Chat 和子代理不注册。完整复用 DSH 的 Windows helper 与动画器：UI Automation 树、窗口截图（长边 2048 px / 2 MiB 的模型图像准备）、窗口内后台输入与显式系统键鼠输入；操作时在被控窗口上绘制 DSH 的钴蓝色边框和指针 / 点击 / 拖动反馈，输入等到动画到达派发点才发出。同时沿用 DSH 的 `prepare`→`dispatch` 门控、超时 / 取消的宽限确认、held-input 提醒与清理、输入间隔等待和完整操作指引；Linux 版不包含在内。
- 🎭 **人格卡片与人格团队**：身份 / 性格 / 背景作为 `persona` 段，对模型的要求作为最后的 `persona_suffix` 段；可选替换默认身份，编辑下一轮生效。另有一个只展示给别人的「描述」字段，不加入模型提示词。人格团队可以把人格卡片拖进团队或直接在团队里新建，团队有名称和主理人格；主理人格可以把团队里的其他人格赋予对话中创建的子代理。内置不可删除的「Pi-studio系统助手」，帮助新手入门、安装配置语音识别模型与 MCP 连接器，并解答常见设置问题；它可按 `pi-desktop-config` 技能中的改动标准直接编辑设置、MCP 等服务配置文件；只有使用它时可以调用人格管理工具 `pidesk_persona_manage`，其他会话会在默认提示词中引导用户到系统助手人格会话修改人格配置。
- 🌐 **远程**：遥控另一台电脑上的 Pi-studio 或装了 `pi-remote` 的 pi 命令行。
- 📎 **附件与引用**：粘贴截图、拖入文件，Diff / 文件正文里选代码加评论。
- 📥 **导入 DeepSeek 对话**：把 DeepSeek 应用 / 网页版导出的 `deepseek_data-*.zip` 转成 Chat 会话，保留思考、联网搜索步骤和上传的图片，导入后可以接着聊。
- 📥 **导入 Cherry Studio 对话**：从 Cherry Studio v2 的备份 `.zip` 或 `data/cherrystudio.sqlite` 导入普通对话和 Agent 会话，保留当前分支、思考、工具调用与结果、上传的图片和文件。

## 快速开始

正常使用不用构建：
- Windows：[Releases](https://github.com/yuyou11/pi-studio/releases/latest) 下载并运行 `Pi-studio-<版本>-win-x64-setup.exe`。
- Linux x86_64：从同一 Release 选择 `Pi-studio-<版本>-linux-x86_64.AppImage`、`Pi-studio-<版本>-linux-amd64.deb`、`Pi-studio-<版本>-linux-x86_64.rpm` 或 `pi-studio-<版本>-1-x86_64.pkg.tar.zst`（见 [Linux](#linux)）。

从源码跑：

```bash
npm install
npm run dev        # electron-vite 开发模式（界面热更新）
npm run build && npm start   # 构建后运行
npm run build && npm run demo  # 打开内置演示项目，默认使用离线演示模型（仅未打包运行可用）
```

- 需要 Node 22.12+（构建与测试用）；运行时 agent 跑在 Electron 自带的 Node 上。
- 想和已安装的 Pi-studio 同时运行：用 `make dev` / `make demo`，它们各自使用 `~/.pi-desktop-dev` / `~/.pi-desktop-demo` 和对应的 Electron profile；`npm start` 使用独立 Electron profile（`~/.pi-desktop/electron-preview`），仍读写真实的 `~/.pi-desktop` 数据；直接 `npm run dev` / `npm run demo` 仍用默认目录（会与已安装版抢单实例锁）。它们仍共用当前目录的 `out/`，同时跑请换一个 worktree。
- 离线 demo 只在未打包运行（`npm run dev` / `npm run demo` / 测试）时启用，打包产物不含 `demo/` 目录也不注册 demo 模型。启动时会把 `demo/todo-app`（Code 演示项目）和 `demo/work-workspace`（Work 演示文件夹：收件箱、日程、待办）复制到 `~/.pi-desktop/demo`。不配置任何 API Key 也能用 **Demo (offline)** 模型体验完整流程。
- 接真实模型：打开设置（`Ctrl/⌘+,`）→ **模型管理**，和 pi CLI 用同一套配置：
  - **账号登录**：Anthropic（Claude Pro/Max）、OpenAI（ChatGPT）、GitHub Copilot、xAI、Meta、Kimi、OpenRouter、Radius 等 provider 的 OAuth 登录，浏览器授权或设备码，凭证写入 `~/.pi/agent/auth.json`。
  - **API 密钥**：所有支持密钥的 provider，交互流程和 pi 的 `/login` 完全一致（包括需要多个环境变量的 provider）。
  - **自定义端点**：OpenAI Chat Completions / Responses、Anthropic Messages、Google Generative AI 兼容地址写入 `~/.pi/agent/models.json`；可以直接从端点的 `/models` 拉取模型列表。每个模型都能编辑名称、上下文大小、最大输出、四项每百万 token 价格、推理与图像输入能力；[models.dev](https://models.dev) 仅补充缺失值，手动值（包括免费价格 0）始终优先。保存不等待公开目录网络请求；目录中的 0 token 限制会忽略，重新保存端点也能清理旧配置里的无效 0 值。密钥仍只存 `auth.json`，本地端点自动写入 pi 的占位密钥。
  - **选择模型**：只决定切换模型列表里显示哪些模型，保存在本机 `settings.json` 的 `hiddenModels`，不写 `models.json`，也不影响已有会话、定时任务和工具；OpenCode Go 这类按模型分协议的网关同样可用。
  - 环境变量、`auth.json`、`models.json` 里已有的配置都会识别；你在 `~/.pi/agent` 里装的扩展、技能、提示模板和 MCP 服务器照常加载，和 CLI 一致。
- 设置窗口（`Ctrl/⌘+,`）是独立窗口：外观（浅色 / 深色 / 跟随系统、侧边栏、界面与对话内容字体大小）、通用（通知、输入预测、默认分区、自动审查最长等待时间）、模型管理、项目与文件夹（Code 项目、Work 文件夹、worktree 位置）、关于。偏好保存在 `~/.pi-desktop/settings.json`，修改后主窗口立即跟随；preload 用同步 IPC（`app:boot`）拿到首屏需要的值，不会先闪一下再变色。

## 数据目录

Pi-studio 只把**自己的**数据放在 `~/.pi-desktop`（可用 `PI_DESKTOP_HOME` 指向别的位置，测试就靠它隔离）。pi 的配置留在 pi 自己的默认位置，Electron 的 Chromium 数据留在系统默认目录，互不混用。

| 位置 | 内容 |
|---|---|
| `~/.pi-desktop/settings.json` | 应用偏好：主题、通知、输入预测、默认分区、worktree 位置… |
| `~/.pi-desktop/sessions.json`、`projects.json`、`workFolders.json` | 会话元数据、Code 项目列表、Work 文件夹列表 |
| `~/.pi-desktop/personas.json`、`personas/` | 人格卡片、人格团队和封面；数据由 agent host 持有，远程会话用运行它的那台机器的卡片与团队 |
| `~/.pi-desktop/cache/models-dev.json` | models.dev 目录缓存（按天刷新，可随时删除） |
| `~/.pi-desktop/demo/` | 首次启动复制的演示项目和 Work 演示文件夹 |
| `~/.pi-desktop/work/` | 没有选择文件夹时 Work 任务的临时工作区 |
| `~/.pi-desktop/extensions/` | Pi-studio 自己的扩展目录，和 pi 的扩展分开，不污染 `~/.pi` |
| `~/.pi-desktop/.worktree/` | Code 会话 git worktree 的默认根目录；可在设置 → 项目与文件夹 → Worktree 位置改成任意本地文件夹，只影响之后新建的会话 |
| `~/.pi/agent/` | pi 自己的配置：`auth.json`、`models.json`、`sessions/`、扩展 / 技能 / 提示模板、MCP。路径由 pi SDK 决定（`PI_CODING_AGENT_DIR` 可覆盖），Pi-studio 只在原处读写，不搬家 |
| Electron 的 Chromium 数据 | 仍在系统默认位置，和上面的应用配置无关 |

## 本地知识库

左下角 **Pi-studio** 菜单 → **知识库** 可以新建知识库、导入文件或文件夹、建立索引，输入框的书本按钮里也能进入管理页并把知识库挂到当前对话。

- **托管副本**：导入的文件 / 文件夹复制到 `~/.pi-desktop/knowledge/<id>/raw/`，索引只读副本；原文件不动，删除知识库不会删原文件。同一个外部路径再次导入会替换旧副本，方便刷新改动。
- **完全本地**：发布包不含嵌入模型；首次使用从 hf-mirror 下载 `Qwen3-Embedding-0.6B-ONNX`（q8，约 614 MB）到 `~/.pi-desktop/knowledge/models/`，采用 4 路 Range 并行下载并显示进度条。检索不需要联网或 API 密钥。
- **混合检索**：BM25（中文按二元组切词）+ 向量余弦；没有模型时自动退化为关键词检索。
- **增量索引**：未改动的文件复用上一次的片段和向量；改了分块设置或点“重建索引”才全部重来。
- **模型工具**：挂载后向该会话注入知识库提示，并注册 `pidesk_kb_search` / `pidesk_kb_list`；检索结果带文件名和行号。在单个知识库的设置里打开「允许智能体控制」后，Work / Code 会话还能用 `pidesk_kb_write` 增加或替换文件（经过自动审查）、用 `pidesk_kb_delete` 删除文件（每次都要手动同意）；Chat 始终只读。知识库目录受路径门禁保护，普通文件工具和 shell 不能直接读写，提示词也要求模型使用这组工具。详情见 [docs/knowledge.md](docs/knowledge.md)。
- **管理页**：支持 PDF / DOCX / HTML / 文本与源码；详情页是按文件夹浏览的文件树，索引时文件夹显示「正在索引中」、文件显示自身百分比，右侧栏做检索测试和分块设置。导入 / 重建在顶部，副本删除会同步清理索引。

旧版本（原地索引）的知识库会在启动时自动把外部来源复制进新的 `raw/` 托管目录，然后需要重建索引；旧索引文件会被丢弃。实现细节和数据布局见 [docs/knowledge.md](docs/knowledge.md)。

## 架构

```
Renderer (src/renderer)            Main (src/main)                  Agent host (src/agent, utilityProcess)
┌────────────────────────────┐ IPC ┌──────────────────────────┐ port ┌──────────────────────────────────────┐
│ React + shadcn/ui          │◀───▶│ 窗口 / 设置 / 项目        │◀────▶│ SessionHub                           │
│ zustand 状态，pi 事件 →     │     │ 对话框、剪贴板、shell     │      │  每个会话一个 AgentSessionRuntime     │
│ transcript（store/）        │     │ 会话调用原样转发给 host    │      │  （pi SDK，进程内）                    │
│ preload：只暴露协议里的通道 │     │ host 崩溃后下次调用自动重启│      │  desktop-kit · demo 模型 · 命名 · git │
└────────────────────────────┘     └──────────────────────────┘      └──────────────────────────────────────┘
                     src/shared：三方共用的协议类型、附件消息格式、工具预览
```

<details>
<summary><b>目录 / 文件一览</b>（点击展开）</summary>

| 目录 / 文件 | 作用 |
|---|---|
| `src/shared/protocol.ts` | 三个进程之间的契约：渲染进程能调用的每个通道（`Api`）、哪些转发给 agent host（`HOST_CHANNELS`）、host 推回的事件流（`HostEvent`）、交互请求（`UiRequest`） |
| `src/agent/app-paths.ts` | 应用自己的数据目录（`~/.pi-desktop`、`PI_DESKTOP_HOME`）、worktree 根目录、扩展目录；pi 的配置目录只读解析，不搬家 |
| `src/agent/hub.ts` | 会话元数据、worktree、`createAgentSessionRuntime` 创建 / 恢复会话、事件转发、交互请求（权限 / 计划 / 扩展对话框）、子 agent、会话命名、CLI 会话导入 |
| `src/agent/desktop-kit.ts` | 每个会话一个实例的 pi 扩展：权限模式、output style、`bash`（含 `workdir`，见下）、`pidesk_todo_write`、`pidesk_exit_plan_mode`、`pidesk_task`（子 agent）、`pidesk_bg_*`（后台 shell）、`pidesk_suggest_task`、会话间通信；`src/agent/manage-tools.ts` 里的 `pidesk_schedule_*`（定时任务）和 `pidesk_customize_*`（技能 / 连接器 / 插件），让 AI 在对话里代你管理 Scheduled 和 Customize 页 |
| `src/agent/shell-session.ts` | 模型的 shell：一个会话共用的常驻 bash（命令经临时脚本 + 结束标记驱动），以及“每条命令一个进程”的回退 |
| `src/agent/model-admin.ts` | 模型管理：provider / 登录方式枚举、OAuth 与 API key 登录事件桥接、登出、自定义端点保存与热加载 |
| `src/agent/endpoints.ts` | `models.json` 读写（保留手写字段）、`/models` 发现、本地端点占位密钥 |
| `src/agent/models-dev.ts` | models.dev 目录（按天缓存）：按模型 ID / canonical ID 匹配上下文、输出上限和价格 |
| `src/agent/scheduler.ts` / `src/shared/schedule.ts` | 定时任务：任务存储与调度循环（host 内）；计划类型、cron 解析、下次运行时间（host 与界面共用的纯函数） |
| `src/agent/knowledge/` | 本地知识库：注册表、导入副本（`raw/`）、PDF/DOCX/HTML 抽取、字符分块、JSON + 向量文件存储、BM25 + Qwen3 混合检索、嵌入子进程与 host 工具（见 [docs/knowledge.md](docs/knowledge.md)） |
| `src/agent/customize.ts` / `src/agent/agents.ts` | Customize 页后端（技能 / MCP / 插件 / 提示模板读写 pi 自己的文件）；子 agent 身份加载 |
| `src/agent/deepseek.ts` / `src/agent/zip.ts` | DeepSeek 导出包的解析与转换：只读 zip（stored / deflate / ZIP64），按 `current_message_id` 还原对话分支，附件、思考、联网搜索步骤写成普通 pi 会话 |
| `src/agent/cherry.ts` | Cherry Studio v2 备份 / 数据库的解析与转换：用 `node:sqlite` 只读打开 `Data/cherrystudio.sqlite`，按 `active_node_id` 还原 topic / agent_session 分支，把思考、工具调用及结果、附件写成普通 pi 会话 |
| `src/agent/plugins.ts` / `src/agent/plugin-host.ts` | 桌面插件：清单发现与启用/授权登记（`~/.pi-desktop/plugins.json`）；host 入口在 agent 进程里加载并回答页面的调用 |
| `src/main/plugins.ts` / `src/shared/plugin-sdk.ts` | `pidesk-plugin://` 文件服务（包内路径 + CSP）与页面调用的转发；iframe 里的 `pidesk` API |
| `src/agent/pr-watch.ts` | host 内的 PR watcher（轮询 `gh pr view` / `glab mr view`，必要时起 turn） |
| `src/agent/naming.ts` / `src/agent/suggest.ts` | 后台小请求：会话命名与下一句输入预测（`completeSimple`，不进会话上下文） |
| `src/agent/side-model.ts` | 给后台请求挑同 provider 里最便宜的小模型 |
| `src/agent/demo-model.ts` | 离线演示模型：pi-ai 的 faux provider 注册到共享的 `ModelRuntime`，按脚本调用 pi 的**真实工具** |
| `src/agent/index.ts` | utilityProcess 入口：按 id 关联调用与结果，事件单向推送 |
| `src/main/agent-client.ts` | 启动 / 重启 agent host，`call(method, ...args)` |
| `src/renderer/src/store/transcript.ts` | pi 事件流 → transcript 条目的纯函数（流式文本 / 思考、工具组、权限卡片、计划、todo） |
| `src/renderer/src/store/actions.ts` | 发送、插话 / 排队、停止、模式 / 模型 / 思考强度、面板、PR 轮询等界面逻辑 |
| `src/renderer/src/components/` | 侧边栏、对话、输入框（附件、`/` 命令、`@` 文件 / 终端 / 变更 / 会话）、右侧工作区（Diff / 预览 / 文件 / 终端 / 计划 / 子 agent / 文件查看器 / Work 进度） |

</details>

为什么用一个常驻 utilityProcess：pi SDK 是 ESM、会执行工具和用户扩展，放在主进程里重负载时会拖慢窗口、崩溃会带走整个应用；而每会话一个进程又浪费资源。现在 agent host 崩溃只会让正在运行的会话中断，下一条消息会自动重启并从会话文件恢复。

### pi 事件与界面的对应

| 界面 | pi SDK |
|---|---|
| 发送 / 运行中 ↵ 插话 / Ctrl·⌘+↵ 排队 / Esc | `session.prompt` / `prompt(..., { streamingBehavior: "steer" })` / `followUp` / `clearQueue` + `abort` |
| 流式回复、思考 | `message_update`（`text_delta`、`thinking_delta`），以 `message_end` 为准 |
| 工具组 “Ran…, read…, edited…” | `tool_execution_start` / `_end` |
| 待办卡片 | `todo_write` 工具结果里的 `details.todos` |
| 运行结束 | `agent_settled`（`agent_end` 之后 pi 还可能自动重试，不能当作结束） |
| 模型 / 思考强度 / 上下文圆环 | `ModelRuntime.getAvailable`、`setModel`、`setThinkingLevel`、`getSessionStats` |
| `/compact` `/context` `/clear` `/export` | 请求时上下文压缩、`getSessionStats`、`runtime.newSession()`、`exportToHtml` |
| `/reload` | `session.reload()`：保留对话，重载技能、提示模板、扩展与 MCP |
| 终端面板里输入的命令 | `executeBash`（输出会进入下一轮上下文） |
| Transcript view（Normal / Thinking / Verbose） | 纯前端：思考始终单独一行（折叠时取思考内容自己的最后三个词），按模式决定是否展开思考与工具步骤 |
| Output style（Default / Proactive / Concise / Explanatory / Learning） | desktop-kit 在 `before_agent_start` 追加对应系统提示 |

### Transcript view 与 Output style

会话标题旁的下拉菜单（或 `Ctrl/⌘+O`）控制 transcript 的详细程度，对应 Claude desktop Code tab 的三个视图：

| 模式 | 显示内容 |
|---|---|
| **Normal**（默认） | 思考折叠成一行：思考中显示「正在思考中」，结束后显示 `思考 · <这段思考的最后三个词>`（不足三个就全部显示，例如 `思考 · 文件的内容`），点开看流式思考；同一段回复里的工具调用合并成一行摘要，例如 `Ran 2 commands, read 3 files, edited a file +14 −1` |
| **Thinking** | 思考默认展开（流式可见），工具调用仍折叠成摘要 |
| **Verbose** | 展开工具组，显示每次命令、读文件和思考内容 |

助手每次输出正文前，会把它之前紧邻的思考块和工具组再收成一条收纳行，例如 `思考 2 轮 · 运行 1 条命令 · 读取 3 个文件`；没有内容的类别不显示。点击这一行展开原来的工具组，再点收起。Normal 默认折叠，Thinking / Verbose 默认展开，手动点击后的选择优先。

`Output style` 在同一菜单里，和权限模式一样即时生效（直接改 desktop-kit 的会话状态）；它改变的是 Pi-studio 的回答方式，不是界面，也不是权限。Normal 模式是默认值，选择保存在 localStorage；`Output style` 同时写入当前会话元数据，恢复会话后继续生效。

> 提示：Claude desktop 里 `Thinking` 只在会话已经产生过思考后出现；这里也做了同样的处理。`Ctrl+O` 只在可用的模式之间循环。

### 历史消息操作

历史用户消息下方提供复制、回退和创建分支。回退会移除当前上下文中的该消息和后续对话，按逆序恢复期间由 Pi-studio 的 edit / write 工具产生的文件改动，并把文字与可恢复的附件放回输入框；新分支创建独立会话、保留原对话，从所选消息之前开始并恢复原文。消息使用 pi 的稳定 entry ID 定位，重复文字不会定位错；回退位置和文件恢复会立即持久化。任务运行时暂时禁用历史操作。

### 上下文压缩

`/compact`、上下文弹窗里的「立即压缩」以及自动触发（达到阈值、溢出、轮数间隔、模型切换）都只改变**下一次请求发给模型的消息**，不会删除或隐藏 transcript 里的任何消息，也不会替换成摘要卡片。确定性检查点（不调用模型）替换较早的历史，最近的消息按比例原样保留；会话、工具调用和附件保持原样，重开会话看到的仍是完整对话。每次压缩触发时只在消息流里留下一行「上下文已压缩 · 已压缩 N 条历史记录（约 T 词元）」，点击这行会在右侧栏打开本次的上下文摘要。

压缩前可以先从请求中剪掉旧的重复工具输出和陈旧报错；如果压力已回到阈值以下，就跳过摘要。检查点在两次压缩之间保持不变，后续请求只在其后追加新消息，因此提供方的前缀缓存可以继续命中；只有真正触发新压缩时才会重写一次前缀。pi 自己的会话压缩会保持关闭，避免它改写会话投影。transcript 里的压缩标记和状态只用于显示与恢复，不会进入发给模型的消息。

### 空闲会话重建上下文

隔了很久再对一个会话说话时，提供方那边的 prompt cache 早就过期，整段历史只能按全价重发。所以在下一次真实消息之前，如果会话空闲超过了阈值、上下文又足够大（`IDLE_RESET_MIN_TOKENS`），就先把上下文重建：

- 旧消息用 `SessionManager.appendContextEdit(id, null)` 从模型上下文里移除。这是 append-only 的投影编辑，**不删会话文件、不调用模型、不花钱**；和 `/compact` 的请求时替换不同，它会留下可见的交接卡，并从会话投影里移除旧消息。
- 留下一张交接卡（`custom_message`，`customType` 为 `pi-desktop-handoff`）：最近的请求、最后停在哪儿、改过和看过的文件，以及「需要更早的决定时用 `pidesk_search_session` 查，不要猜」。transcript 里这张卡是一行「上下文已重建 · 空闲 5m · 丢弃 64.2k tokens」，被它替掉的历史默认收起，点「显示之前的 N 条消息」再从会话文件读回（`sessions:handoffHistory`）。
- `pidesk_search_session` 检索的是本会话自己的 JSONL，包含 tool call 的参数和命令输出，所以文件路径和报错都能搜到；返回最新几条摘录。

阈值按 `模型自己的设置 → 模型声明的缓存寿命 → 全局值` 解析：pi-ai 的模型目录里 Anthropic 等提供方已经声明了 `promptCache`（如 `short: 300` / `long: 3600` 秒），所以 Claude 默认 5 分钟就重建；没有声明的模型走全局值（默认 60 分钟，0 表示关闭）。设置 → 通用 → 空闲上下文里可以改全局值，也可以给单个模型覆盖（0 = 只关这个模型）。`PI_CACHE_RETENTION=long` 时按长档解析，和 pi 判断缓存是否还热的规则一致。

### 会话与项目管理

- **从 PR 开始**：在 Code 的新建会话页粘贴 GitHub.com 的 Open / Draft PR 链接（需在运行项目的电脑上配置 Git 和已登录的 `gh`）。已有匹配项目会复用，否则选择上级目录克隆；Pi 在独立 worktree 里接续原 PR，Diff 对比目标分支，更新时推回来源分支（含 fork）。重复打开同一链接可返回已有会话。不会同步另一台电脑的聊天或未推送修改。

- **新建会话立刻进入对话页**：`sessions:create` 只写元数据就返回；git worktree 和 Agent（扩展、MCP）在第一次启动时后台创建，进度以 `setup` 事件推给界面，对话里显示“正在启动会话…”的步骤卡片，失败时带原因，再发一条消息会重试。打开已有会话时同样显示。
- **归档 / 删除**（侧边栏会话右侧的「…」、顶栏菜单、More → Archived sessions）：归档只关闭 Agent，对话和 worktree 原样保留，可随时恢复；删除会清掉对话文件和 Pi-studio 自己创建的 worktree（有未提交改动或未推送提交时先在确认框里说明；有只存在于该分支的提交时分支会保留）。用户自己建的 worktree、从 pi CLI 导入的会话文件永远不会被删。
- **移除项目**（项目标题右侧「…」）：只是不再出现在 Pi-studio 里，文件夹不动，它的会话被归档，可以在 Archived sessions 里找回。
- **打开的文件夹本身是另一个项目的 worktree**：添加项目时会问“作为主仓库项目下的新会话”还是“独立项目”。前者直接在这个 worktree 里工作（不再新建 worktree，Diff 以它离开主分支的位置为基线），需要时一并添加主仓库为项目。
- **交给新会话**：可以直接说「把刚讨论的 CI 问题交给新会话，从 `origin/main` 开新 worktree」。Agent 用 `pidesk_create_session` 把相关讨论整理为新会话的首条任务，不复制聊天记录或未提交改动。默认沿用 New Session 页对目标项目的工作树和基准分支选择，不继承父会话的分支。
- **建议任务**：Agent 发现额外工作时用 `pidesk_suggest_task` 提议，不会自行启动。**Start** 立即打开新会话的启动页，**Do it here** 发给当前会话，也可以忽略。**Start all** 打开第一条，其余在后台启动。子会话挂在来源会话下面，选择会记在卡片上。
- **会话之间通信**：同一项目的会话可以互相 `pidesk_list_sessions` / `pidesk_read_session` / `pidesk_send_message`。消息以带发送者标记的用户消息送达，接收方显示为“来自会话 …”卡片，可点回发送方；对方正忙时排队到当前一轮结束后；已归档会话收不到；同一对会话 10 分钟内最多 8 条，防止互相回复停不下来。发送受权限模式约束（plan 模式拒绝，default 模式会先问）。

### 会话标题、描述与发现

- 任务开始后，侧边栏先显示由用户第一条消息生成的简短占位标题与描述。自动标题只根据第一条用户消息在首次后台概括时命名一次，后续轮次不再刷新；描述每轮根据最新任务和助手的进展更新一次，长轮次最多增加一次中途更新。请求使用当前会话的模型，不带工具、不读附件或工具输出，也不阻塞对话；生成失败保留已有信息。
- 手动重命名会锁定标题，描述仍可更新。也可以在会话的「…」菜单暂停或恢复标题与描述的自动更新。
- 工作中的会话每次请求模型时，都会看到同项目最多四条相关或正在工作的会话摘要，不会自动读入它们的对话。需要时可以查看详情、询问进展或分享有用发现；发消息仍受原有权限和限流约束。在「设置 → 通用 → 会话」可以关闭自动发现。

### 输入预测

每轮任务结束（`agent_settled`，主动中断不算）后，如果当前打开的会话输入框是空的、窗口也没有隐藏，界面会通过 `sessions:suggest` 让 agent host 单独请求一次模型，猜用户下一句会说什么，并以灰色 ghost text 显示在空输入框里。

- 和会话命名一样，这次请求**不经过会话**：不带工具，8 秒超时（全上下文 20 秒）；不占会话上下文，也不会写进 transcript。
- **模型**（设置 → 通用 → 输入预测 → 预测模型）：**自动**（默认，session 所属 provider 里单价最低的小模型）、**跟随会话**（用会话当前的模型，更好但可能更贵）、**指定模型**（从已配置凭据的模型里选一个）。指定的模型不可用时回退到自动；离线 Demo 模型不参与预测。
- **上下文**：默认最近 6 条 user / assistant 消息，可改成 1–50 条；打开「全部上下文」会发送整段对话，并按预测模型的上下文窗口截断（最多约 12 万字符）。工具输出不参与；消息里附带的文件 / 选区上下文会在发送前剔除。
- **采用**：在空输入框里按 `→`（光标在末尾时）或 `Tab`，灰色文字变成真正的草稿，再按 `↵` 发送；`Esc` 忽略。任何输入都会让预测消失；切换会话、开始新的一轮或停止运行会取消或丢弃旧的预测。
- 预测失败、超时、返回拒绝或复述上一句时什么都不显示；可以在 设置 → 通用 → 输入预测 关闭（默认开启）。

### 会话布局与滚动位置

- **每个会话记住自己的布局**：哪些面板开着（Diff / 预览 / 文件 / 终端 / 进度 / 子 agent）、分栏的宽度、以及被放大的那张卡片，都跟着会话走，切回来原样恢复。文件发生改动不会自动打开 Diff——只有你自己点顶部按钮或 `Ctrl/⌘+D` 才会打开。布局按会话 id 记在 localStorage（`pd_panels:<id>` 和分栏尺寸），重启应用后依然有效。
- **滚动位置**：切回会话时回到上次停留的位置；只有会话在关闭期间产生了新消息（侧边栏有未读圆点）时才直接跳到最新一条。往上翻时底部中央会出现悬浮的 **Latest** 按钮，点一下平滑回到底部，回去后自动消失。
- **大 diff 默认折叠**：单个文件改动达到 400 行，或新旧内容合计 200 KB 时，Diff 面板只显示文件头和 `Large diff · +a −b lines · hidden by default`，点 **Show diff** 才渲染行（生成文件如 lockfile / 打包产物同样默认折叠）。改动行数按内容指纹缓存，同一份内容不会重复做一次 O(n²) 的行级 diff。

### 文件工具预览与附件

- **Read / Edit / Write**：展开工具行可查看带行号的读取片段、本次编辑的红绿 diff，或实际写入的内容快照。点击文件名会在现有右侧文件查看器打开**当前正文**并定位；历史快照不会被当前正文或累计 Git diff 替代。需要累计改动时使用独立的 **Diff** 入口。
- **选区与评论**：在 Diff 或文件正文预览中选择代码，可以附加为上下文或添加评论；也可点击行号旁的 `+`，用 Shift 点击选择多行。评论编辑器显示在选区下方，引用和评论以可移除卡片加入当前会话草稿，随下一条消息发送；模型收到文件路径、行号、旧侧 / 新侧和选中代码的快照。最多 20 项引用，总内容最多 100,000 个字符。
- **树列表右键菜单**：Diff 和 Files 中的文件、文件夹支持附加为上下文，复制绝对路径 / 相对路径 / 名称，用 VS Code / Cursor / Terminal / 默认应用打开，以及在 Finder（其他平台为文件管理器）中显示。Terminal 打开所选文件的所在目录；已删除的文件可从 Diff 快照引用。
- **添加附件**：Code 和 Work 的输入框都支持粘贴截图、复制的本地文件、拖入文件，以及点击 **+** 多选文件。发送前可以预览和移除，也可以只发附件。多行文字保留换行、制表符和缩进，富文本只提取纯文本，不加载其中的远程内容。
- **`@` 与 `/` 菜单**：两个菜单都按模糊匹配排序（任意顺序的字符也算命中：前缀优先，其次词首，再次分散字符），项目有几千个文件时也只扫一遍、只留前几十项，不会因为列表变长而卡。`@` 可以引用项目文件、当前会话的终端标签页（抓取最近 N 行，N 在 设置 → Code → 终端）、工作区变更（跟 Diff 面板一致：会话基准以来改动的文件和行数），以及同项目的其它会话（只发标题和 id，模型需要时用 `pidesk_read_session` 去读）。`/` 列出应用自己的命令和 pi 的技能 / 提示模板。
- **`!` 命令**：以 `!` 开头的消息不发给模型，而是在**会话自己的 shell** 里执行 —— 也就是模型跑命令用的那个 shell，`cd` 和 `export` 会沿用，命令从模型上次停下的目录开始。输出边跑边显示成一条终端块，结束后作为一条 `bashExecution` 消息留在会话里，下一轮模型能看到；`!!` 同样执行，但输出不进模型上下文。执行期间按 `Esc`（或输入框里的 Stop）会中断它。`!` 命令不能携带附件或 `@` 引用；`!` 后面没有命令时只会提示，不会发出去。
- **内联 badge**：`@` 引用和消息开头的 `/命令` 在输入框里就画成药丸，发送后仍以 badge 嵌在消息气泡里；点 badge 查看当时抓取到的内容（终端快照、变更文件列表、另一个会话），文件 badge 直接打开文件。快照在选中那一刻拍下，所以提示词里的内容和 badge 里看到的完全一致；删掉 badge 的 token，这段上下文就不会随消息发出。
- **发送与恢复**：附件单独排列在文字气泡上方，图片可点击放大。图片使用 pi 原生 image blocks 传给支持图片的模型并随会话保存；普通文件是供 agent 读取的**本地路径引用**，不会自动解析 PDF / Office，也不会另存一份。移动或删除原文件后，该引用可能失效。
- **草稿与取消**：会话间草稿互相隔离；导入失败或发送失败不会清空附件。停止运行时，已取消的排队消息可恢复为草稿；有新草稿时显示 Restore / Discard，避免覆盖。未发送草稿仅在本次应用运行期间保留。
- **默认限制**：每条消息最多 10 个附件，单个源文件最多 500 MiB、源文件合计最多 500 MiB。图片会缩放至最长边 2000 px，单张输出 base64 最多 4.5 MiB、图片 base64 合计最多 20 MiB。不支持图片的模型会明确报错；应用自己处理的 slash command（`/compact`、`/clear` 等）带附件会被拒绝，不会静默执行后丢掉附件，`/skill` 之类的技能消息可以带 `@` 引用。

历史恢复沿用 pi 会话里的 `session.messages`：可恢复当前会话上下文中的附件。上下文压缩不再改变这些消息；空闲重建的会话仍保留一张交接卡，被它替掉的历史默认收起，点击时再从会话文件读回；不提供历史分支浏览器。文件正文预览限于当前会话工作目录内、最多 1 MiB 的文本文件；历史内联工具片段不受文件后来移动或删除影响。

### 会话目标 `/goal`

输入 `/goal 修复失败用例，并以 npm test 通过为准` 会立即开始。单独输入 `/goal` 查看目标和状态；`/goal pause` 暂停，`/goal resume` 继续，`/goal clear` 清除。模型需要给出完成证据或说明阻碍。每次开始或恢复最多自动续跑 10 次，不改变会话权限；中断后重新打开会话不会自行续跑。

### PR 条与 CI 自动化

Code 会话输入框上方的 PR 条报告当前分支的 PR：状态颜色、`+2,504 −132` 这样的改动规模、评审意见数，以及一个 CI 圆点（未开 PR 时这里显示工作区里待提交的改动）。点编号在 GitHub 打开 PR。

悬停编号会展开一张卡片：`Merge conflicts` / `Draft` / `Checks failing` / `Ready to merge` 这类状态、PR 标题、作者、改动行数和文件数、最近更新时间。数据来自 `gh pr view`（GitLab 仓库用 `glab mr view` 和 `glab api`，Merge Request 在这里同样叫 PR；未解决的讨论按「Changes requested」处理，没有行数统计），token 读不到的字段就不显示，条本身照常工作。

点 **CI** 打开检查面板：逐条列出每个检查的结果（点名字直接打开那一条的日志），一行说明是全部通过、几个在跑还是几个失败，右上角通往 GitHub 的 checks 页。同一个检查重跑过几次也只列最新的一次：旧的结果不会再混进来，也不会被误判成失败。面板底部两个开关保存在会话里，重启后仍然有效：

还没建 PR 时也可以说「提前开启 CI 自动修复」。AI 设置当前 Code 会话的开关，PR 出现后由同一个 watcher 接手，不会开启自动合并。AI 预开的事件按会话的常规权限执行；随时可以在 PR 条的 **CI** 面板关闭。

- **Auto-fix CI, resolve conflicts & address comments**：CI 失败时读日志并修复；PR 与目标分支有冲突时，即使 CI 没有失败，也会把最新目标分支合入当前分支，解决冲突、测试并推送。同一提交的 CI 失败和冲突各只触发一次；同时发现时，与新评审意见在同一轮处理。此开关不会合并 PR。
- **Auto-merge when ready**：GitHub 确认可合并、CI 明确通过、当前提交没有排队或运行中的工作流，也没有待处理的评审意见时，自动让 agent 用 `gh pr merge --auto` 开启自动合并；每个 PR 一次。尚未收到检查结果（包括未配置 CI）不会触发自动合并。

**监听发生在 host 里，不是让 agent 去盯着。** 每个打开着的 Code 会话在 agent host 里有一个 PR watcher：`gh pr view` 每 15 秒看一次（CI 已结束就退到 60 秒，`gh` 连续失败则退避到 5 分钟），把状态推给 PR 条，并在 CI 变红、出现合并冲突、有新的评论/评审或 PR 变得可合并时**自己起一个 turn**。这类 turn 的消息不是用户发的，transcript 里渲染成一张事件卡片——`CI 失败 · PR #4`、新评论原文、失败检查列表，下面实时显示「Pi 正在处理…」/「等待你的确认」；展开还能看到交给 Pi 的说明。重开会话后卡片仍在。修复的 turn 在 `push` 后就结束，不会自己去 `gh pr checks --watch` 或轮询 CI：下一次结果仍由 host 的 watcher 看准了再起新 turn。

会话正在跑的时候事件不会插队，等它空闲后的下一次查看再发，所以既不会打断你，也不会丢。因为那是真正的 turn，`git push` 这类高风险命令仍然会先问你（这就是卡片上「等待你的确认」的由来）。

### 定时任务（Scheduled）

侧边栏的 **Scheduled**（Code 和 Work 各列自己的任务）让任务按计划自动运行。任务在 agent host 里执行，应用开着才会触发。

- **计划类型**：手动、每小时、每天、工作日、每周、一次性、cron（5 个字段，本地时间）。
- **每次运行都是一个全新会话**：Code 可选在独立 worktree 里跑；Work 可指定文件夹，或每次用临时工作区。权限模式和模型随任务保存。
- **调度规则**：host 里每 30 秒检查一次；应用关闭期间错过的任务启动时补跑一次（最多回溯 7 天）；上一次运行还没结束就跳过；一次性任务跑完自动停用。
- 页面支持立即运行、暂停、编辑，并保留最近 30 次运行记录（可跳到对应会话）。

### Customize

**Customize** 页把 pi 的扩展点做成界面，读写的都是 pi 自己的文件，所以和 CLI 始终一致：

| 分区 | 对应 pi |
|---|---|
| Skills | `SKILL.md` 技能目录 |
| Connectors | MCP 服务器（`mcp.json`，个人级和 `<项目>/.pi/mcp.json`） |
| Plugins | pi packages（`settings.json` 的 `packages`） |
| 桌面插件 | 同一个包里的 `piDesktop` 段：侧边栏页面 + 它自己的 host 入口，见 [docs/plugins.md](docs/plugins.md) |
| Commands | 提示模板（`/` 命令） |
| Subagents | 子 agent 身份，见下 |

项目级条目只对已信任的项目生效。修改技能、提示模板、扩展或 MCP 后，在已有会话输入 `/reload` 即可重新加载，无需新建会话；对话历史、模型和权限模式保持不变，命令菜单与上下文弹窗同步刷新。运行中的任务、后台任务或 shell 命令须先结束；重载失败会保留输入，方便重试。

Connectors 里的 MCP 服务器可以单独开启「在 Chat 中可用」（默认关闭）。开启后该服务器才在 Chat 会话中加载，工具以直接可用的方式提供给模型；未开启的服务器不会出现在 Chat 里，Chat 的其它只读限制不变。

### DeepSeek 对话导入

侧栏 Chat 标签的「导入 DeepSeek…」读取 DeepSeek 应用 / 网页版导出的 `deepseek_data-<日期>.zip`（`manifest.json` 的 `export_format_version` 为 3）：

- 先扫描整包，弹窗按标题搜索、勾选；已导入过的对话标「已导入」，不会再导一次。
- 每个对话写成一个普通 pi 会话（`~/.pi-desktop/chats/<id>/`，会话文件与附件都在里面），标题沿用原对话并锁定，导入后可以直接继续聊。
- 只保留你当时看到的那条分支（从 `current_message_id` 回溯到根）；重新生成的回答是备选，不重复导入。
- 思考存成 thinking 块（Thinking / Verbose 视图可见）；联网搜索、打开网页、页面内查找、找图写成回答开头的引用行；上传的图片按附件内嵌，其它文件存进会话目录的 `files/`。
- 转换在 host 里完成，弹窗显示进度；删除会话时连同它的目录一起删除。

### Cherry Studio 对话导入

侧栏 Chat 标签的「导入 Cherry Studio…」读取 Cherry Studio v2 的备份 `cherry-studio.<日期>.<主机>.<设备>.zip`，或直接选择它的 `Data/cherrystudio.sqlite`：

- 支持普通对话（`topic`）和 Agent 会话（`agent_session`）；扫描后在同一个弹窗里按标题搜索、勾选，已导入的标「已导入」且不会再导一次。
- 只保留当前选中的分支（从 `active_node_id` 沿 `parent_id` 回溯到虚拟根），重新生成的分支不会混进来。
- 思考、工具调用及结果、代码块、错误和文件都会转成普通 pi 会话：工具调用与结果按往返拆分；上传的图片按附件内嵌，其它文件存进会话目录的 `files/`。
- 每个对话保存到 `~/.pi-desktop/chats/<id>/`，标题锁定，导入后可以继续聊；旧版 Cherry Studio v1 的 `data.json` / IndexedDB 备份不支持，请用当前版本重新导出备份。

### 模型的 shell

pi 默认每条命令起一个进程，一条命令里的 `cd` 到下一条就没了。Pi-studio 用自己的 `bash`（`src/agent/shell-session.ts`）替换了它：

- **共用一个 shell（默认）**：每个会话一个常驻 shell，`cd` 和 `export` 的变量带到下一条命令，和 Claude Code 一样。命令先写进临时脚本再 `source`，所以模型写错引号或 heredoc 只会让那条命令失败，不会卡住 shell；超时或停止会杀掉整个进程组，下一条命令自动换一个新的。
- **每条命令独立**：每条命令单独一个进程，从会话目录开始。
- 两种模式都可以给 `bash`（以及 `pidesk_bg_shell`）传 `workdir`，在子目录里跑一条命令而不用 `cd`；共用 shell 下用子 shell 包住，不改变 shell 当前所在目录。
- 命令把 shell 留在会话目录之外时，结果末尾会多一行 `[shell folder: …]`，模型据此知道自己站在哪（`read` / `edit` 的相对路径仍按会话目录算）。
- 切换在 设置 → 通用 → 基础 → 命令使用的 shell（Work 和 Code 都会生效），立即生效；只作用于 `bash`。Windows 上如果改用 pi 的 `powershell` 工具，仍然是每条命令一个进程。
- 共用 shell 起不来时（例如 Windows 没装 Git Bash）自动退回每条命令一个进程，并在结果里说明一次。

### 后台任务与子 agent

- **子 agent**（`pidesk_task`）：内置 `explore`、`plan` 两种身份；自己的身份是 `~/.pi-desktop/agents/*.md`（frontmatter 写 `name`、`description`、可选 `model` 和 `tools` 白名单，正文是系统提示），可在 Customize → Subagents 里编辑。权限实时完全沿用父会话当前的配置：Auto 模式下经过同一套自动审查，Ask / Workspace edits 按同样规则询问或放行，Plan 下同样只读，Bypass 下同样不再询问；父会话的文件和目录授权实时生效，子 agent 自己选择的「始终允许」只记在子 agent 自己，不写回父会话。
- **后台运行**：`pidesk_task` 可带 `run_in_background`，`pidesk_bg_shell` 启动长期存活的 shell 命令；两者都立即返回。任务运行期间没有定时提醒，完成后报告/输出作为任务通知记录进对话和 **Background tasks** 面板，但不会自动开始新的模型回合，模型在下一条消息或下次打开会话时才看到。需要当轮结果时用 `pidesk_bg_output` 查看。提示词要求模型在给出最终结果前用 `pidesk_bg_kill` 停掉不再需要的后台进程。两类任务共用 **Background tasks** 面板，可单条停止或全部停止；它们不随当前回合结束，主对话的停止按钮也只停当前回合。归档、删除会话或退出应用时才会强制关闭这些任务；`/reload` 仍要求先结束运行中的任务。
- 内置工具统一使用 `pidesk_` 前缀；transcript 仍能读懂旧会话里记录的裸名称。

### 远程（Remote）

一台电脑上的 Pi-studio 可以遥控另一台电脑上的会话，会话始终在**被遥控的那台**运行（文件、shell、模型凭据都在那边），这边只是界面。有两种被遥控的对象，对 Desktop 客户端来说协议完全相同：

- **另一台 Pi-studio**：设置 → 远程 →「共享这台电脑」开启，把地址和访问令牌告诉对方。
- **只装了 pi 命令行的电脑**：安装 `pi-remote` 插件（`pi install npm:@liuscraft/pi-remote`，设置 → 远程 里有现成命令；开发时可 `pi install` 仓库里的 `plugin/pi-remote` 目录），在 pi 里执行 `/remote start [--lan] [--port N]`，或用 `pi --remote` 启动即自动开启；`/remote status | token | rotate | stop`。插件在 pi 进程内跑一个无头的 session hub（共用 pi 的登录与模型配置，状态放 `~/.pi-remote`，`PI_REMOTE_HOME` 可改），pi 退出服务即停止。插件与 App 版本同号发布（见「发布一个版本」）。

连接端：设置 → 远程 →「连接到远程」添加地址 + 令牌并点「连接」，主窗口整体切换为对方的项目与会话（侧边栏底部显示连接状态与「断开」）；断开后回到本机。断线会自动重连，重连后重新读取对方的会话状态。

协议（`src/shared/remote.ts`，实现在 `src/agent/remote/`）：不引入新依赖，纯 HTTP —— `POST /v1/rpc {method,args}` 对应 agent host 的一次调用，`GET /v1/events` 是 SSE 事件流（即 `HostEvent`），`GET /v1/ping` 免令牌用于识别。`ping` 带 `version`（`REMOTE_API_VERSION`），两边对不上时连接直接失败并说明该更新哪一边，不会连上去才在某个调用上莫名其妙地报错。凭 `Authorization: Bearer <令牌>` 鉴权。服务端只放行 `HOST_CHANNELS`、项目/文件夹列表与 `remote:browse`；浏览器登录类调用（`models:login*`）因需要对方本机界面而不开放。`ProjectBook` 保存对方的项目列表，所以远程添加项目是在对方的目录树里选。

跨网络连接：Pi-studio 的远程功能**默认关闭**（不监听任何端口）。要从外网连，开启「通过 Cloudflare Tunnel 公开」（插件用 `/remote start --tunnel`）：本机用 `cloudflared tunnel --url` 起一个免账号的 `https://xxx.trycloudflare.com` 快速隧道，设置页显示该地址，对方当作连接地址填入即可（HTTPS，无需端口映射）。需先安装 `cloudflared`；地址每次启动都会变。隧道对公网可达，所以令牌就是唯一的门，别泄露。

安全模型：**令牌等于对方那台电脑上的命令执行权限**（会话能跑 shell），按密码保管。默认只监听 `127.0.0.1`（可配合 SSH 隧道 / Tailscale）；开启「局域网访问」后监听所有网卡，但连接**不加密**，不要暴露到公网。

远程模式下的限制：终端面板、「在编辑器中打开」、「在访达中显示」作用于本机文件系统，不可用；文件附件是本机路径，对方读不到（图片内联，可用）；定时任务只在 Pi-studio 主机上有，插件主机没有；插件模式下 `models:login*` 需在那台电脑上用 `pi` 完成登录。

### 其他界面细节

- **Mermaid**：回复里的 `mermaid` 代码块渲染成图。
- **桌宠**：输入框旁的状态宠物，可在设置里关闭或换皮肤；侧边栏的会话状态图标一眼看出谁在跑、谁在等批准。
- **系统通知**：需要批准或会话完成时发 OS 通知，点击跳回对应会话；toast 只用于出问题的情况。

### Chat、Work 与 Code 的区别

| | Chat | Code | Work |
|---|---|---|
| 工作目录 | 自己的文件夹 `~/.pi-desktop/chats/<id>`，没有项目 | 项目的独立 worktree（`pi-desktop/<名字>` 分支，默认在 `~/.pi-desktop/.worktree`，可在设置里改根目录） | 选定的文件夹，直接修改；或新建的临时工作区（`~/.pi-desktop/work`） |
| 会话配置 | desktop-kit profile `chat` | desktop-kit profile `code` | desktop-kit profile `work`，追加系统提示 `src/agent/work-prompt.md` |
| 右侧面板 | 只有会话概要 | Diff、计划、子 agent、终端、预览 | 进度、生成的文件（可预览、打开、在文件夹中显示）、上下文；默认收起 |
| 底部 | — | PR 条 + CI 状态 | — |
| 额外需要确认的命令 | — | — | 删除 / 移动文件（`rm` `mv` `del`…）、往外发数据（`scp` `rsync`、带 POST/上传参数的 `curl`/`wget`、`mail`） |

侧栏 Chat 侧的落地页是新对话：在输入框里发第一句就建一个 Chat 会话。要跑文件夹任务，点「新任务」进 Work 的任务页（选文件夹、看灵感）。三种会话创建时都不打开右侧面板，需要时用标题栏的面板按钮打开；把它关掉的状态也会记住。

### 权限模式（desktop-kit）

pi 本身不做权限确认。desktop-kit 在 `tool_call` 钩子里按模式决定放行、拦截，还是询问用户；询问通过 `KitHost.ask()` 变成一条带 `toolCallId` 的 `UiRequest`（`kind: "permission"` / `"plan"`），由界面渲染成权限卡片或计划审批。其他 pi 扩展调用的 `ctx.ui.select / confirm / input / editor` 也会变成 transcript 里的卡片。

| 模式 | 工作区内编辑 | 工作区内命令 | 工作区外操作 | 高风险命令 |
|---|---|---|---|---|
| Auto | 放行 | 自动审查 / 询问 | 询问（可先自动审查） | 询问（Work 中删除 / 移动文件也算高风险） |
| Ask permissions | 询问 | 询问（只读命令放行） | 询问 | 询问 |
| Workspace edits（Work / Code 默认） | 放行 | 放行 | 询问 | 工作区内放行；工作区外询问 |
| Plan | 拦截 | 只读命令放行 | 拦截 | 拦截 |
| Bypass | 放行 | 放行 | 放行 | 放行 |

- 「工作区内修改」把会话的工作文件夹（Code 为会话 worktree 或项目目录）当作工作区：区内所有操作始终执行，需要离开工作区时弹出权限申请。
- 编辑项目目录**之外**的文件，除 Bypass 外一律询问。
- 选择“始终允许”时：命令按前两个词记入本会话白名单；编辑则把本会话切换到 Workspace edits。
- 模式保存在每个会话自己的 desktop-kit 状态里，界面随时切换，下一次工具调用立即生效（运行中也一样）；计划审批、“始终允许”编辑引起的模式变化通过 `meta` 事件通知界面。
- 停止运行或会话关闭时，等待中的询问会自动取消。

## 测试

```bash
npm run typecheck   # main / agent / preload 与渲染进程两套 tsconfig
npm test            # vitest：真实的进程内 pi 会话 + desktop-kit + 演示模型，无需 API Key
npm run test:coverage # 同上并输出覆盖率（CI 上传到 Codecov）
npm run test:desktop # 构建后用项目自带的 Electron 运行 Playwright 窗口交互测试
npm run test:desktop -- shortcuts.spec.ts # 单独运行快捷键 Demo
```

<details>
<summary><b>测试文件一览</b>（点击展开）</summary>

- `test/hub.e2e.test.ts`：Auto 模式在隔离 worktree 里修 bug（修复前测试真的失败，修复后真的通过，主工作区不被改动）、worktree 默认根目录与设置里的自定义根目录、Ask 模式拒绝、Plan 模式审批后切到 Workspace edits、运行中切换模式、进程内子 agent、高风险命令仍需询问、带图片附件的会话关闭后从会话文件恢复、`/clear`、首条提示词命名与手动重命名；Work 整理收件箱时（Auto 模式）只有移动文件需要确认、拒绝后文件保持原样、生成简报文件、临时工作区。
- `test/desktop/interactions.spec.ts`：临时配置目录（`PI_DESKTOP_HOME`）中的真实 Electron 窗口，覆盖模型元数据编辑、价格 0、token 限制校验、文件菜单、预览引用、Diff 评论、随消息发送及历史回退 / 分支；`test/context-reference.test.ts` 覆盖引用格式、草稿隔离与恢复、容量限制。
- `test/desktop/shortcuts.spec.ts`：在离线 Demo 中用键盘选择新会话选项、回答问题、从排序后的 Work / Code 列表打开会话，并验证设置窗口的改键、冲突提示和恢复默认。手动演示可发送「快捷键演示」。
- `test/desktop/sessions.spec.ts`：真实窗口里的会话生命周期（新建、归档、恢复、删除、移除项目），以及每个会话自己的工作区（不会自动弹出 Diff，切回来时布局还在）。
- `test/desktop/pr-import.spec.ts`：离线演示「从 PR 开始」的读取、克隆、拉取进度和失败重试。用本地仓库创建真实 worktree，无需 GitHub 登录。可以单独运行 `npm run test:desktop -- pr-import.spec.ts`，截图保存在 `test-results/desktop/`。
- `test/session-ui-memory.test.ts` / `test/diff-fold.test.ts`：面板与滚动位置的记忆（按会话隔离、删除会话时清掉），以及大 diff 的折叠阈值和改动行数缓存。
- `test/schedule.test.ts` / `test/background-tasks.test.ts` / `test/agents.test.ts` / `test/customize.test.ts`：计划与 cron 计算、后台任务生命周期、子 agent 身份加载、Customize 对 pi 配置文件的读写。
- `test/bash-shell.test.ts`：Windows 上挑 `bash.exe` 的规则（标准 Git 安装、`where git` 指向的自定义安装、MSYS2，以及绝不选中 System32 的 WSL 启动器）。
- `test/attachment-message.test.ts` / `test/attachments-backend.test.ts`：附件消息往返、校验限制、剪贴板格式（Windows / Linux）和图片规范化。
- `test/tool-previews.test.ts` / `test/files.test.ts`：原生工具输出、行号 / 分页，以及文件边界、符号链接（需要系统允许创建符号链接）、二进制和大小限制。
- `test/naming.test.ts`、`test/suggest.test.ts`、`test/side-model.test.ts`、`test/git-pr.test.ts`：命名规则、输入预测的上下文裁剪与回复清洗、小模型挑选、`gh pr view` 结果映射。

</details>

## Pi SDK 依赖更新

应用的 `@earendil-works/pi-ai` 和 `@earendil-works/pi-coding-agent` 保持同一精确版本，并提交 `package-lock.json`，保证本地和 CI 使用同一套依赖。只把版本改成 `^1.x.x` 或 `latest` 不会自动更新 CI：`npm ci` 始终按 lockfile 安装。

[Dependabot 配置](.github/dependabot.yml) 合入默认分支后，每个工作日检查 npm 上的 Pi 新版本，把 `@earendil-works/pi-*` 的直接依赖更新合并成一个 PR，同时更新清单和 lockfile；其他依赖不在本次版本更新范围内。无需新增 Action 或 token，PR 会触发现有 `build.yml` 的 lint、类型检查、测试与 Windows / Linux 打包检查，确认通过后手动合并，不自动发布应用。配置项见 [GitHub 文档](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference)。

也可以手动同步更新：

```bash
npm install --save-exact @earendil-works/pi-ai@latest @earendil-works/pi-coding-agent@latest
npm run typecheck
npm test
```

`plugin/pi-remote/package.json` 中的 Pi `peerDependencies: "*"` 保持不变：插件使用宿主提供的 SDK，不单独安装或锁定一份。

## 打包与发布

### Windows

需要 Windows + Node 22.19+，不需要额外工具链（NSIS 由 electron-builder 自动下载）。

```powershell
npm ci
npm run pack:win       # 只出 dist/win-unpacked/Pi-studio.exe，最快
npm run dist:win       # NSIS 安装包 dist/Pi-studio-<版本>-win-x64-setup.exe
```

默认未签名（安装时会有 SmartScreen 提示）。要签名就设 `CSC_LINK`（pfx 路径或 base64）和 `CSC_KEY_PASSWORD`；CI 里对应仓库 secret `WIN_CERT_PFX` / `WIN_CERT_PASSWORD`。tag 推送时 `release.yml` 的 `windows` job 会把安装包挂到同名 Release。

Windows 上 agent 的 `bash` 工具需要一个真的 bash：Pi-studio 启动时会从标准 Git 安装、`where git.exe` 指向的位置、以及 PATH 里的 MSYS2 / Cygwin 中挑一个，并把它的目录放到 PATH 最前面。找不到时不会退到 `C:\Windows\System32\bash.exe`（那是 WSL 启动器，没装发行版时会直接报 `execvpe(/bin/bash) failed`）。从资源管理器 / PowerShell 直接启动也能正常工作，不需要在 Git Bash 里运行。

### Linux

Release 提供 x86_64 的 **AppImage、deb、rpm 和 pacman 包**，都不用安装 Node（将版本号换成实际版本）：

```bash
# AppImage：任意发行版，赋予执行权限后直接运行
chmod +x Pi-studio-0.2.0-linux-x86_64.AppImage
./Pi-studio-0.2.0-linux-x86_64.AppImage

# Debian / Ubuntu
sudo dpkg -i Pi-studio-0.2.0-linux-amd64.deb

# Fedora / RHEL / openSUSE
sudo dnf install ./Pi-studio-0.2.0-linux-x86_64.rpm

# Arch Linux / CachyOS
sudo pacman -U pi-studio-0.2.0-1-x86_64.pkg.tar.zst
```

如提示缺少 `libfuse.so.2`，安装发行版的 FUSE 2 兼容库（Ubuntu 22.04 为 `libfuse2`，24.04 为 `libfuse2t64`）。升级时退出旧版本，换用新的 AppImage 即可。

从源码打包需在 x86_64 Linux 上使用 Node 22.19+、Python 3、make 和 C++ 编译器（`npm ci` 会编译终端依赖 `node-pty`）。要同时打 rpm 和 pacman 包还需要 `rpmbuild`、`bsdtar` 和 `zstd`（Ubuntu/Debian：`sudo apt-get install rpm libarchive-tools zstd xz-utils`；Arch：`sudo pacman -S rpm`）：

```bash
npm ci
npm run pack:linux     # 解包版：dist/linux-unpacked/pi-studio
npm run dist:linux     # 发布包：AppImage + deb + rpm + pacman
```

只打 Arch Linux / CachyOS 的 pacman 包（无需 AppImage 的 FUSE 依赖）：

```bash
npm run dist:arch      # dist/pi-studio-<版本>-1-x86_64.pkg.tar.zst
sudo pacman -U dist/pi-studio-<版本>-1-x86_64.pkg.tar.zst
```

### 发布一个版本

```bash
make release                  # 把最新的 v* tag 递增 patch（v0.1.2 → v0.1.3），给 HEAD 打 tag 并 push
make release BUMP=minor       # 递增 minor（BUMP=patch|minor|major）
make release VERSION=0.2.0     # 直接指定版本
make release DRY_RUN=1         # 只打印要打的 tag，不真的打、不 push
```

版本号以 tag 为准，CI 里写进 package.json，所以本地不 bump 也不提交。`scripts/release.mjs` 会先挡住几种常见误操作：worktree 脏、版本不比最新 tag 大（`FORCE=1` 可绕过）、tag 已在本地或 origin 存在；push 失败会把本地 tag 删掉，方便改完重试。`make release` 只打 tag + push，不 push 分支，HEAD 没推到上游时会给个 warning。

推上去的 `v*` tag 触发 `.github/workflows/release.yml`：Windows 的 x64 安装包和 Linux 的 x86_64 AppImage + deb + rpm + pacman 并行构建，上传到同名 Release。本仓库不发布 macOS 产物。Linux 用户可在下载目录运行 `sha256sum -c SHA256SUMS-linux.txt` 校验这四个 Linux 包。

`.github/workflows/build.yml` 在 PR 上检查打包结果：Windows 检查解包目录；Ubuntu 22.04 跑 lint、类型检查、测试和覆盖率，构建全部 Linux 包并解开最终的 AppImage，检查应用入口、pi SDK 和 pi-remote，并用包内的 Electron 加载 `node-pty`。也可以在分支上手动运行 `release.yml`，从 workflow artifacts 下载 Linux 包试用，不会发布 Release。

### 一个刻意的选择

- **`asar: false`**：agent host 里的 pi SDK 要从文件系统读自己的资源、用 jiti 加载用户的 TS 扩展、加载预编译 `.node` 并启动工具二进制；全部保持普通文件最省心。代价是 app 目录里有一万多文件。

README 里的界面图由 `npm run build && node scripts/screenshots.mjs` 用离线演示模型重新生成到 `docs/screenshots/`。

图标是 `scripts/make-icon.mjs` 用 `@napi-rs/canvas` 生成的：把 `build/icon-bg.jpg` 裁成圆角背景，叠加居中的白色 `Pi` 字标。换背景或改字标后跑 `make icon`，会一起更新 `build/icon.png`、`build/icon-win.png` 和 `build/icons/`。

## 开源声明与致谢

本仓库是在 [LiusCraft/pi-desktop](https://github.com/LiusCraft/pi-desktop) 基础上继续修改的个人分支，不是上游的官方发行版。完整版权行、许可文本和授权范围见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)；此处是摘要。

| 项目 | 在本项目中的使用 | 许可 |
|---|---|---|
| [LiusCraft/pi-desktop](https://github.com/LiusCraft/pi-desktop) | 上游项目：界面、整体架构与基础功能；本分支在其代码基础上修改 | [MIT](https://github.com/LiusCraft/pi-desktop/blob/main/LICENSE) |
| [pi coding agent](https://github.com/badlogic/pi-mono) | 通过 `@earendil-works/pi-ai`、`@earendil-works/pi-coding-agent`、`@earendil-works/pi-mcp` 直接复用 pi SDK | [MIT](https://github.com/badlogic/pi-mono/blob/main/LICENSE) |
| [shadcn/ui](https://github.com/shadcn-ui/ui) | 界面组件基础 | [MIT](https://github.com/shadcn-ui/ui/blob/main/LICENSE.md) |
| [vahidkowsari/pi-local-rag](https://github.com/vahidkowsari/pi-local-rag) | 本地知识库：PDF / DOCX 抽取、Qwen3 本地嵌入与混合检索的参考实现，本项目在此基础上改写 | [MIT](https://github.com/vahidkowsari/pi-local-rag/blob/main/LICENSE) |
| [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) | Auto 模式 auto-review：风险分级、封闭决策协议与审查提示词的参考实现 | [MIT](https://github.com/deepseek-ai/deepseek-harness/blob/master/LICENSE) |

以下项目仅参考设计或兼容格式，未复用其源代码：

- [Cherry Studio](https://github.com/CherryHQ/cherry-studio) 以 [AGPL-3.0](https://github.com/CherryHQ/cherry-studio/blob/main/LICENSE) 发布。本项目参考其知识库的托管副本方式，并兼容其 v2 备份 / 数据库的对话导入格式。
- Claude desktop、Claude Code 是 Anthropic 的非开源产品，仅作为界面和交互体验参考；本项目与 Anthropic 无关联，未包含其代码或素材，相关名称与商标归其权利人所有。

内置的 Deepy 小鲸鱼、鲸娘桌宠素材（位于 `src/renderer/src/assets/pets/`）不适用本项目的 MIT 许可：素材的 `pack.json` 标注作者为 DSH-TUI，授权说明为「DSH-TUI 吉祥物，作者授权 dsh-go 使用」，来源为 DSH-TUI 的 Clawd on Desk 主题包与 <https://dshtui.com/pets/whale-girl-emoji/>。

除上表项目外，其余第三方依赖的许可随各自的 npm 包提供；本项目自身的代码与修改按根目录 [LICENSE](LICENSE) 的 MIT License 分发。

## 已知限制 / 下一步

- 定时任务只在应用运行时触发，没有系统级后台服务。
- Work 还没接日历、邮箱这类连接器；可以通过 pi 的 MCP（`~/.pi/agent/mcp.json`）或扩展接入。
- **Cloud 环境**还没实现，菜单里是禁用状态。
- pi 的 `find` 工具依赖 `fd`，pi 会自动下载；在离线环境下这一项会失败（`grep` 用系统里的 `rg`）。
- **PR / CI 状态**依赖 `gh`（GitHub）或 `glab`（GitLab，含自建实例）CLI 已登录。按 `origin` 的域名判断用哪个；域名里没有 github/gitlab 字样的自建主机会依次尝试两者。
- **预览**面板只允许 `localhost` 地址。
- React 重写版已在 Windows 11 上用真实窗口跑通离线 demo（Code 修 bug + Diff 面板、Work 整理收件箱 + 权限确认），并加载了用户自己的 pi 扩展。旧版的 Playwright 界面测试（`test/ui-*.js`）随旧界面一起移除，界面自动化测试待补。
- 没有静默更新：Windows 可从应用内打开新版安装包，Linux 从更新提示跳到 Release 下载新版 AppImage。
