# 本地知识库

Pi Desktop 的本地知识库：把文件 / 文件夹**导入**成知识库自己的副本并建立索引，模型在对话里按需检索，全部在本机完成，不需要 API 密钥。

## 用法

1. 左下角 **Pi Desktop** 菜单 → **知识库**（或输入框书本按钮里的「知识库」）打开管理页。
2. **新建知识库** 起一个名字；在详情页右上角用 **导入文件…** / **导入文件夹…** 选择要复制进来的内容（它们在 **建立索引** 左边）。
3. 第一次建立索引前，可在 **设置 → 本地模型** 点嵌入模型的 **下载模型**（约 614 MB，放到 `~/.pi-desktop/knowledge/models/`）。不手动下载时，建立索引也会自动下载。
4. 点 **建立索引**。顶部显示整体阶段与百分比；文件浏览器里，正在索引的文件夹右侧显示「正在索引中」，文件右侧显示该文件自己的索引百分比。
5. 在输入框的书本按钮里勾选知识库，即可加入当前对话。Chat / Work 的新对话页面同样有书本按钮，选中的知识库会随第一条消息带入新会话。模型会通过 `pidesk_kb_search` 检索，并在回答里引用文件名与行号。

详情页：

- **文件浏览器**占据主区域：只显示当前文件夹，左上角返回上级，顶部显示当前相对路径。点文件夹进入；点文件用系统程序打开，右侧的删除按钮移除该副本和对应索引。
- **右侧栏**：检索测试。
- **移除文件**：删除知识库里的副本和对应索引，无需重建；原始文件不受影响。
- **设置（齿轮按钮）**：列表卡片和详情页右上角都能打开同一个知识库的设置面板。里面有分块与检索、允许智能体控制开关，以及「关于」。
- **分块与检索**：块大小（默认 1024 字符）、重叠（默认 200）、每次检索片段数（默认 6）。改完分块设置后需要 **重建索引**。

## 智能体控制

每个知识库的设置面板里有 **允许智能体控制此知识库** 开关（默认关闭）。关闭时智能体只能检索；打开后，挂载了该知识库的 Work / Code 会话会额外收到写入指令，并可使用 `pidesk_kb_write` / `pidesk_kb_delete`。设置面板的 **关于** 显示知识库的 ID、创建时间、来源与内容数量、上次索引时间、嵌入模型，以及当前生效的权限说明。

- **读取与检索**：知识库被挂载到任意会话（包括 Chat）即可检索。
- **增加 / 替换文件**：`pidesk_kb_write` 在 `raw/` 里写入文本文件（相对路径，只接受文本类扩展名），同一路径直接替换旧文件；新文件若不在已有来源下会自动登记为文件来源，并清除该路径之前的「已移除」记录。在 Auto 模式下由自动审查判断，其他权限模式下会先询问用户。嵌入模型已就绪时会自动增量重建索引，否则文件先保存、提示需要重建索引。
- **删除文件**：`pidesk_kb_delete` 只能删除文件（不能删文件夹来源），并且**每次**都要用户在权限卡片中手动同意：不经过自动审查，不提供「始终允许」，Bypass 模式下同样询问。
- **Chat 只读**：Chat 会话永远没有写 / 删权限，工具不在它的工具列表里，权限门也会拒绝。
- **访问边界**：知识库文件（`~/.pi-desktop/knowledge/`，包括 `raw/` 副本）只能通过知识库工具访问。desktop-kit 的路径门禁会阻止 `read` / `grep` / `find` / `ls` / `edit` / `write` 和 shell 工具直接访问这些目录，提示词也要求模型不要绕过工具。该门禁按路径文本识别，是防止误操作的护栏，不是操作系统级隔离；动态拼路径的脚本、MCP 或自定义扩展不在检测范围内。

## 支持的文件

- 文本与源码：`.md`、`.txt`、`.ts`、`.py`、`.json`、`.yaml`、`.html` 等几十种扩展名，见 `src/agent/knowledge/constants.ts`。
- 文档：`.pdf`（文本型）、`.docx`（mammoth）、HTML（turndown 转 Markdown）。
- 文件夹会递归扫描，跳过 `node_modules`、`.git`、`dist` 等构建输出和隐藏目录。
- 单个文档抽取后的文本最多保留 2,000,000 个字符，超出部分截断，文件行会标出截断提示。

暂不支持：扫描版 PDF 的 OCR、PPTX/XLSX、URL 抓取、rerank 模型、自动监听。外部文件改动后需要重新导入（同一路径会替换副本），再建立索引；未变化的文件会复用向量。引用里的行号针对抽取后的文本，不保留 PDF 页码。

## 文件和文件夹会复制进知识库

采用 Cherry Studio 的托管方式：每个知识库有自己的目录，导入的文件和文件夹会**复制**进去，索引只读取副本。

```
~/.pi-desktop/knowledge/
├─ index.json                 # 知识库注册表
├─ models/                    # 共享的 Qwen3 嵌入模型
└─ <知识库 id>/
   ├─ raw/                    # 导入的副本（就是索引对象）
   ├─ meta.json               # 文件元数据（详情页只读这个小文件）
   ├─ chunks.json             # 片段文本
   └─ vectors.bin             # 打包的 Float32 向量
```

- 导入文件夹会递归复制其中的可索引文件，保留相对路径；跳过 `node_modules`、`.git`、`dist` 等构建输出和隐藏目录。空文件夹也会保留一个空来源。
- 原始文件不会被移动、修改或删除；删除知识库只删 `raw/` 和索引。
- 同一个外部路径再次导入会**替换**它的旧副本，而不是再复制一份；修改了外部文件后，重新导入即可刷新副本，再建立索引（未变化的文件按大小 / mtime / 哈希复用向量）。
- 同一个文件夹可以分别导入多个知识库，各自持有一份副本。
- 导入期间显示进度与百分比；完成后才能建立索引，目前不支持中途取消导入。

## 模型下载

发布包**不包含**嵌入模型。第一次建立索引，或在 **设置 → 本地模型** 点「下载模型」时才从 hf-mirror（回退 huggingface.co）下载到 `~/.pi-desktop/knowledge/models/`：

- 大文件用 **4 路 HTTP Range 并行**（单个进程内的多个连接），支持断点续传和镜像回退；不需要多进程。
- **设置 → 本地模型** 的卡片显示总进度条、百分比、速度和连接数；索引过程中触发的下载也显示在该卡片上。
- 同一页面还提供纪要语音识别模型选择：**Paraformer-zh-streaming**（流式，约 226 MB）、**SenseVoice-Small**（约 896 MB）、**Fun-ASR-Nano-2512**（约 3.9 GB）和 **Qwen3-ASR-0.6B**（约 3.8 GB）。模型按需下载到 `~/.pi-desktop/speech/models/<model>/`；后三个使用 Silero VAD 分段并调用内置 ONNX Runtime 在 CPU 上推理，原模型仍走 sherpa-onnx 流式识别。另有**自定义本地服务（OpenAI 兼容）**选项：用户填写 Base URL、模型名和可选 API Key，纪要会把分段 WAV 以 multipart 上传到 `{Base URL}/audio/transcriptions` 并读取返回的 `text`，适合连接自己启动的本地 GPU 转写服务（只需要额外下载约 2.2 MB 的 Silero VAD）。还可选填启动/关闭命令：软件在开始录音前执行启动命令并等待转写接口可用，停止录音或退出应用时执行关闭命令。

## 工作方式

- **嵌入模型**：`onnx-community/Qwen3-Embedding-0.6B-ONNX`（q8，1024 维）。文档原样嵌入，查询加 Qwen3 的 instruction 前缀；last-token pooling + L2 归一化。
- **检索**：BM25（含中文二元组）+ 向量余弦，按 0.35 / 0.65 混合后归一化；取 topK，可用最低分数过滤。没有模型时退化为 BM25。
- **存储**：`~/.pi-desktop/knowledge/index.json` 是知识库注册表；每个库一个目录，`raw/` 存副本，`meta.json` 存文件元数据，`chunks.json` 存片段，`vectors.bin` 存打包的 Float32 向量。详情页和文件浏览器只读 `meta.json`；旧版本把元数据放在 `chunks.json` 里的索引仍可读取，下次写入时转成新格式。没有原生数据库，便于备份和测试。
- **增量**：按文件大小 / mtime / 内容哈希复用上一次的片段和向量，只嵌入新增或变化的文件；`force` 重建会全部重来。
- **进程**：onnxruntime 在 Electron utilityProcess 里可能触发 SIGILL，所以嵌入跑在 `ELECTRON_RUN_AS_NODE=1` 启动的子进程（`knowledge-worker.mjs`）里；PDF/DOCX 抽取在 agent host 进程里完成，分块会定期让出事件循环，失败的文件会记录在列表里，不影响其他文件。嵌入按 16 条一批提交，知识库查询插在文档批次之间优先执行；取消请求会发给 worker 并在批次边界生效，空闲一分钟后回收模型，下次使用时按需重启。

## 代码位置

- 类型与文案：`src/shared/knowledge.ts`、`src/shared/i18n/messages/knowledge.ts`
- 协议：`src/shared/protocol.ts` 的 `knowledge:*` 通道、`knowledge` 资源和事件
- host：`src/agent/knowledge/`（manager / import / store / indexer / chunking / search / model / embed-client / worker），`hub.ts` 创建 manager 并注册工具
- 界面：`src/renderer/src/knowledge/KnowledgePage.tsx`、`components/composer/KnowledgeMenu.tsx`、`store/actions.ts`
- 测试：`test/knowledge.test.ts`、`knowledge-chunking.test.ts`、`knowledge-model.test.ts`、`knowledge-prompt.test.ts`
