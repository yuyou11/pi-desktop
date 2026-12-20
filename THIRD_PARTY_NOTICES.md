# 第三方开源组件与许可声明

Pi Desktop 的这个分支基于已有的开源工作继续开发。本文件列出与本项目有直接复用、改写或参考关系的项目及其许可；其余第三方 npm 依赖的许可随各自安装包分发。

## MIT 许可组件

下列组件的版权归各自作者所有，均按 MIT License 授权。各组件的用途与对应关系如下：

| 组件                                                                                                                                           | 在本项目中的使用                                                                                                                                                                                                                                                                                                                                | 版权                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| [LiusCraft/pi-desktop](https://github.com/LiusCraft/pi-desktop)                                                                                | 上游项目：界面、整体架构与基础功能；本分支在其代码基础上修改                                                                                                                                                                                                                                                                                    | Copyright (c) 2026 LiusCraft     |
| [pi coding agent](https://github.com/badlogic/pi-mono)（`@earendil-works/pi-ai`、`@earendil-works/pi-coding-agent`、`@earendil-works/pi-mcp`） | 直接复用的 pi SDK 与 agent 运行时                                                                                                                                                                                                                                                                                                               | Copyright (c) 2026 Earendil Inc. |
| [shadcn/ui](https://github.com/shadcn-ui/ui)                                                                                                   | 界面组件基础                                                                                                                                                                                                                                                                                                                                    | Copyright (c) 2023 shadcn        |
| [vahidkowsari/pi-local-rag](https://github.com/vahidkowsari/pi-local-rag)                                                                      | 本地知识库的 PDF / DOCX 抽取、Qwen3 本地嵌入与混合检索的参考实现（本项目在此基础上改写）                                                                                                                                                                                                                                                        | Copyright (c) 2026 kowsari       |
| [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)                                                                | Auto 模式 auto-review 的风险分级、封闭决策协议与审查提示词参考其实现；内置 Windows Computer Use MCP 的请求协议、校验、坐标换算、helper 连接、`prepare`/`dispatch` 门控、held-input 提醒与动画器客户端改写自 `dsh-cua` / `dsh-cua-windows` / `dsh-cua-animations`，并随安装包分发其未修改的 win-x64 helper 与 animator（`vendor/computer-use/`） | Copyright (c) 2026 DeepSeek      |

上述各组件的完整 MIT 许可文本如下（版权行见上表）：

```text
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 仅参考或兼容的项目

- **[Cherry Studio](https://github.com/CherryHQ/cherry-studio)**：以 [GNU Affero General Public License v3.0（AGPL-3.0）](https://github.com/CherryHQ/cherry-studio/blob/main/LICENSE) 发布，版权归其贡献者所有。本项目参考了它的知识库托管副本方式，并兼容其 v2 备份与数据库的对话导入格式；没有复制或包含其源代码。
- **Claude desktop / Claude Code**：Anthropic 的非开源产品，仅作为界面与交互体验参考。本项目与 Anthropic 不存在关联、合作或背书关系，未包含其代码或素材；相关名称与商标归其权利人所有。

## 单独授权的素材

内置桌宠 **Deepy 小鲸鱼**（`deepy-whale`）与 **鲸娘**（`whale-girl`）位于 `src/renderer/src/assets/pets/`，不属于上表的 MIT 组件，也不在根目录 MIT License 的授权范围内。两个素材包的 `pack.json` 均标注：

- **作者**：DSH-TUI
- **授权说明**：DSH-TUI 吉祥物，作者授权 dsh-go 使用
- **来源**：`deepy-whale` 来自 DSH-TUI 的 Clawd on Desk 主题包 v1.0.0；`whale-girl` 来自 <https://dshtui.com/pets/whale-girl-emoji/>

素材版权归 DSH-TUI 所有，本项目仅按上述授权说明随应用使用，不将其重新授权为 MIT，也不允许单独提取后用于本项目之外。

## 本项目

本分支新增与修改的代码继续按项目根目录 [LICENSE](LICENSE) 中的 MIT License 分发；上游 LiusCraft/pi-desktop 的版权行保留在该文件中。
