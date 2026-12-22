---
name: pi-desktop-config
description: 直接修改 Pi Desktop 的设置、MCP/连接器、模型、人格、插件等服务配置文件时使用：先读这个，遵守文件位置、格式、校验和生效规则。
---

# 直接修改 Pi Desktop 配置

本技能规定直接编辑 Pi Desktop 软件配置文件时的标准。用户要求修改设置、MCP/连接器、模型、人格、插件等服务时，只要当前会话有写入权限，就可以直接改动对应文件来代为完成；动手前必须先完整阅读相关文件和本规则。

## 通用改动标准

1. **先读后改**：修改前完整读取目标文件。保留未知字段、其他条目、层级和已有格式，只做用户要求的最小改动，不要整文件重写或顺手格式化无关内容。
2. **不要猜字段**：只使用真实存在的文件名、字段名和枚举值。拿不准时先查看现有文件、应用代码或其他配置示例；仍然不确定就询问用户，不要编造配置键或启动命令。
3. **写入前校验**：JSON 文件必须是合法 UTF-8 JSON（不能有注释、尾随逗号或 NaN）。写完后重新读取并解析验证；优先写入临时文件再原子替换，避免写一半留下损坏的文件。不要留下 `.tmp` 文件。
4. **保留秘密**：不要读取或回显 `auth.json` 里的密钥到回复中；不要把 API Key、token、密码写进聊天输出、日志或示例文件。修改时保留原有秘密字段，只改用户明确要求的非秘密部分；不要用占位符覆盖真实密钥。
5. **遵守权限边界**：Chat 和 Plan 会话只读，不能修改文件；没有写入权限或权限确认被拒绝时，改为引导用户在界面操作。不要通过 shell、复制目录或绕过路径门禁来修改受保护文件；不要删除用户的会话、项目、原始文件或应用源码。
6. **避免覆盖并发修改**：应用可能正在写同一个配置文件。写前重新读取最新内容；如果文件在你读取后变了，重新合并后再写。不要让直接改动覆盖用户刚在界面里保存的修改。
7. **说明生效方式**：改完要读回确认，并告诉用户哪些改动立即生效、哪些需要新建会话、在会话里输入 `/reload` 或重启应用；不要声称已经生效却没有验证。

## 配置文件位置

`<dataDir>` 默认是 `~/.pi-desktop`，如果设置了 `PI_DESKTOP_HOME` 则以它为准。
`<agentDir>` 默认是 `~/.pi/agent`，如果设置了 `PI_CODING_AGENT_DIR` 则以它为准。

| 目的                            | 文件                                                                            |
| ------------------------------- | ------------------------------------------------------------------------------- |
| Pi Desktop 应用设置             | `<dataDir>/settings.json`                                                       |
| 人格卡片、人格团队              | `<dataDir>/personas.json`、`<dataDir>/personaTeams.json`、`<dataDir>/personas/` |
| 个人模型服务、API Key、默认模型 | `<agentDir>/models.json`、`<agentDir>/auth.json`、`<agentDir>/settings.json`    |
| 个人 MCP / 连接器               | `<agentDir>/mcp.json`                                                           |
| 项目级 pi 设置、项目级 MCP      | `<project>/.pi/settings.json`、`<project>/.pi/mcp.json`                         |
| IM 渠道配置                     | `<dataDir>/channels/channels.json`                                              |
| 桌面插件注册表                  | `<dataDir>/plugins.json`                                                        |
| 用户档案                        | `<dataDir>/user.md`                                                             |

优先使用现有管理工具（如 `pidesk_settings_*`、`pidesk_customize_*`、`pidesk_persona_manage`、`pidesk_schedule_*`）完成能完成的修改；没有对应工具或用户明确要求直接编辑文件时，再按本规则直接改文件。`auth.json` 只做必要的最小修改，绝不把内容贴到回复里。

## 应用设置：`settings.json`

- 它是 JSON 对象，字段对应 `src/shared/protocol.ts` 的 `Settings`；缺失字段会使用默认值。只写需要修改的键，保留文件中已有但你不认识的键。
- 只能写真实字段和合法枚举，例如 `theme`（`light` / `dark` / `system` / `null`）、`language`（`system` / `en` / `zh`）、`defaultMode`（`chat` / `work` / `code`）、`notify`、`sound`、`suggestions`、`autoReview`、`aiSettings`、`aiCustomize` 等。不要写入派生字段 `resolvedTheme`、`locale`、`pets`。
- 不确定某个设置的确切键名或取值时，先在现有文件里查找，或问用户要改哪一项，不要创建一个看起来合理的假键。
- 应用主进程会监听这个文件并应用大多数外观和通用设置；部分设置只对新会话或下一次操作生效。修改后提醒用户在界面确认效果。

## MCP / 连接器：`mcp.json`

- 个人级：`<agentDir>/mcp.json`，对所有项目生效；项目级：`<project>/.pi/mcp.json`，只在项目受信任时加载。两者结构相同，顶层是 `{ "mcpServers": { ... } }`。
- 服务器名称只能包含字母、数字、`_` 和 `-`；不要使用保留的内置名称 `computer-use`。同一个项目里与个人级名称只差大小写或 `-`/`_` 的条目会冲突。
- 本地 stdio 条目使用 `command`（必填）、`args`（字符串数组）、`env`（字符串键值对象）、`cwd`（可选工作目录）；远程 HTTP 条目使用 `url`（必填，`http://` 或 `https://`）、`headers`（字符串键值对象）、可选 `oauth` / `auth`。同一服务器不要同时写 `command` 和 `url`。
- 可选字段：`description`、`timeout`（正数）、`protocol`（`auto` 或 `2026-07-28`）、`enabled`（只有要关闭时写 `false`）、`chatAvailable`（只有要在 Chat 中启用时写 `true`，默认关闭）、`exposure`（`codemode` / `deferred` / `direct` / `hidden`，默认 `codemode`，默认值可省略）、`toolExposure`（工具名到同样取值的映射）。
- 项目级文件里不含 `command`/`url`/`type` 的同名条目是“覆盖项”，只用于覆盖个人级服务器的 `enabled`、`exposure`、`toolExposure`，不要凭空覆盖不存在的个人级服务器。
- 修改 MCP 后，已有会话输入 `/reload` 或新建会话才会重新加载；项目级配置还要求项目已受信任。不要把明文密钥贴到聊天里：需要填写凭据时放在 `env`、`headers` 或认证配置中，并提醒用户自行核对。

## 其他服务

- 人格：优先生成或更新 `personas.json` 中合法记录；内置 `pi-desktop系统助手` 不可修改，不要把它写进文件来覆盖。人格团队与成员关系保存在 `personaTeams.json`，要保证成员 id 指向真实人格。
- 模型服务和本地语音模型等配置改动后，通常需要新会话或重启才生效；涉及下载模型文件、服务启动命令或外部凭据时，先向用户确认具体服务商、模型名和已有配置，不要编造端点或密钥。
- 定时任务、渠道、插件注册表等可能被运行中的服务缓存在内存并整表写回；除非你确认直接改文件是当前受支持的方式且应用不会覆盖它，否则优先使用对应管理工具或让用户在界面操作，并说明可能需要重启应用。
- 复杂配置不要一次性大改；每次只处理一个明确目标，改完验证并把改动文件和生效方式简要告诉用户。
