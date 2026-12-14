# 本地知识库

Pi Desktop 的本地知识库：把文件 / 文件夹**导入**成知识库自己的副本并建立索引，模型在对话里按需检索，全部在本机完成，不需要 API 密钥。

## 用法

1. 左下角 **Pi Desktop** 菜单 → **知识库**（或输入框书本按钮里的「知识库」）打开管理页。
2. **新建知识库** 起一个名字；在详情页右上角用 **导入文件…** / **导入文件夹…** 选择要复制进来的内容（它们在 **建立索引** 左边）。
3. 第一次建立索引前，先在模型卡片点 **下载模型**（约 614 MB，放到 `~/.pi-desktop/knowledge/models/`）。也可以在索引时自动下载。
4. 点 **建立索引**。顶部显示整体阶段与百分比；文件浏览器里，正在索引的文件夹右侧显示「正在索引中」，文件右侧显示该文件自己的索引百分比。
5. 在输入框的书本按钮里勾选知识库，即可加入当前对话。模型会通过 `pidesk_kb_search` 检索，并在回答里引用文件名与行号。

详情页：

- **文件浏览器**占据主区域：只显示当前文件夹，左上角返回上级，顶部显示当前相对路径。点文件夹进入；点文件用系统程序打开，右侧的删除按钮移除该副本和对应索引。
- **右侧栏**：检索测试、分块与检索设置；模型未下载时还有模型卡片。
- **移除文件**：删除知识库里的副本和对应索引，无需重建；原始文件不受影响。
- **分块与检索**：块大小（默认 1024 字符）、重叠（默认 200）、每次检索片段数（默认 6）。改完分块设置后需要 **重建索引**。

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

发布包**不包含**嵌入模型。第一次建立索引（或点「下载模型」）时才从 hf-mirror（回退 huggingface.co）下载到 `~/.pi-desktop/knowledge/models/`：

- 大文件用 **4 路 HTTP Range 并行**（单个进程内的多个连接），支持断点续传和镜像回退；不需要多进程。
- 模型卡片显示总进度条、百分比、速度和连接数；索引过程中触发的下载也显示在同一位置。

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
