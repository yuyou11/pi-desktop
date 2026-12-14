import { defineMessages } from '../define';

/** Knowledge-base manager, composer picker and the prompt the model reads. */
export const knowledge = defineMessages({
  'page.knowledge': { en: 'Knowledge bases', zh: '知识库' },

  'sidebar.knowledge': { en: 'Knowledge bases', zh: '知识库' },

  'kb.title': { en: 'Knowledge bases', zh: '知识库' },
  'kb.back': { en: 'Back', zh: '返回' },
  'kb.subtitle': {
    en: 'Import local files and folders; the model searches its own copies offline.',
    zh: '导入本地文件与文件夹，模型离线检索知识库自己的副本。',
  },
  'kb.add': { en: 'New knowledge base', zh: '新建知识库' },
  'kb.newName': { en: 'Name', zh: '名称' },
  'kb.create': { en: 'Create', zh: '创建' },
  'kb.created': { en: 'Created “{name}”', zh: '已创建“{name}”' },
  'kb.removed': { en: 'Removed “{name}”', zh: '已移除“{name}”' },
  'kb.empty': { en: 'No knowledge bases yet.', zh: '还没有知识库。' },
  'kb.emptyHint': {
    en: 'Create one, then import the files or folders it should index.',
    zh: '新建一个，然后导入要索引的文件或文件夹。',
  },
  'kb.files': { en: '{count} files', zh: '{count} 个文件' },
  'kb.chunks': { en: '{count} chunks', zh: '{count} 个片段' },
  'kb.sources': { en: 'Sources: {count}', zh: '来源 {count}' },
  'kb.neverIndexed': { en: 'Not indexed yet', zh: '尚未建立索引' },
  'kb.indexedAt': { en: 'Indexed {when}', zh: '索引于 {when}' },
  'kb.index': { en: 'Build index', zh: '建立索引' },
  'kb.reindex': { en: 'Rebuild index', zh: '重建索引' },
  'kb.indexing': { en: 'Indexing…', zh: '正在索引…' },
  'kb.reading': { en: 'Reading {file}', zh: '正在读取 {file}' },
  'kb.embedding': { en: 'Embedding…', zh: '正在嵌入…' },
  'kb.percent': { en: '{percent}%', zh: '{percent}%' },
  'kb.saving': { en: 'Saving…', zh: '正在保存…' },
  'kb.scanning': { en: 'Scanning sources…', zh: '正在扫描来源…' },
  'kb.delete': { en: 'Remove', zh: '移除' },
  'kb.deleteConfirm': {
    en: 'Remove “{name}” and its copied files? The originals stay on disk.',
    zh: '移除“{name}”及其副本？原始文件仍在磁盘上。',
  },
  'kb.openFolder': { en: 'Open folder', zh: '打开文件夹' },
  'kb.rename': { en: 'Rename', zh: '重命名' },
  'kb.renamePrompt': { en: 'New name', zh: '新名称' },
  'kb.cancel': { en: 'Cancel', zh: '取消' },
  'kb.error': { en: 'Last run: {message}', zh: '上次运行：{message}' },
  'kb.indexDone': {
    en: 'Indexed {chunks} chunks from {files} files',
    zh: '已索引 {files} 个文件、{chunks} 个片段',
  },

  'kb.detailSources': { en: 'Sources', zh: '来源' },
  'kb.addFiles': { en: 'Import files…', zh: '导入文件…' },
  'kb.addFolder': { en: 'Import folder…', zh: '导入文件夹…' },
  'kb.pickFilesTitle': { en: 'Choose files to import', zh: '选择要导入的文件' },
  'kb.pickFolderTitle': { en: 'Choose a folder to import', zh: '选择要导入的文件夹' },
  'kb.noSources': {
    en: 'Nothing imported yet. Files and folders are copied into this knowledge base.',
    zh: '尚未导入内容。文件和文件夹会复制到这个知识库里。',
  },
  'kb.managedHint': {
    en: 'Imports are copies; your original files are never moved or changed.',
    zh: '导入的是副本，原文件不会被移动或修改。',
  },
  'kb.copying': { en: 'Importing {file}', zh: '正在导入 {file}' },
  'kb.importing': { en: 'Importing…', zh: '正在导入…' },
  'kb.backParent': { en: 'Back to parent folder', zh: '返回上级文件夹' },
  'kb.emptyFolder': { en: 'This folder is empty.', zh: '这个文件夹是空的。' },
  'kb.folderIndexing': { en: 'Indexing…', zh: '正在索引中' },
  'kb.sourceFiles': { en: '{count} files', zh: '{count} 个文件' },
  'kb.removeSource': { en: 'Remove source', zh: '移除来源' },
  'kb.removeSourceConfirm': {
    en: 'Remove “{path}” and its copied files? The original stays on disk.',
    zh: '移除“{path}”及其副本？原始文件仍在磁盘上。',
  },
  'kb.noFiles': { en: 'Nothing indexed yet.', zh: '尚未索引任何内容。' },
  'kb.fileError': { en: 'Skipped: {message}', zh: '已跳过：{message}' },
  'kb.filesTitle': { en: 'Indexed files', zh: '已索引文件' },
  'kb.removeFile': { en: 'Remove file', zh: '移除文件' },
  'kb.removeFileConfirm': {
    en: 'Remove the copied “{path}” from this knowledge base? Its original stays on disk.',
    zh: '从知识库中移除副本“{path}”？原始文件仍在磁盘上。',
  },

  'kb.settings': { en: 'Chunking and retrieval', zh: '分块与检索' },
  'kb.settingsTitle': { en: 'Knowledge base settings', zh: '知识库设置' },
  'kb.settingsButton': { en: 'Settings', zh: '设置' },
  'kb.chunkSize': { en: 'Chunk size (characters)', zh: '分块大小（字符）' },
  'kb.chunkOverlap': { en: 'Overlap (characters)', zh: '重叠（字符）' },
  'kb.topK': { en: 'Passages per search', zh: '每次检索片段数' },
  'kb.minScore': { en: 'Minimum score', zh: '最低分数' },
  'kb.saveSettings': { en: 'Save', zh: '保存' },
  'kb.settingsSaved': {
    en: 'Settings saved; rebuild the index to apply chunking.',
    zh: '设置已保存；重建索引后生效。',
  },
  'kb.settingsHint': {
    en: 'Smaller chunks are more precise; larger ones keep more context.',
    zh: '片段越小越精确，越大保留的上下文越多。',
  },

  'kb.agentAccess': { en: 'Agent access', zh: '智能体权限' },
  'kb.allowAgentControl': { en: 'Allow agents to control this knowledge base', zh: '允许智能体控制此知识库' },
  'kb.allowAgentControlHint': {
    en: 'Work and Code agents may add or replace files; Auto mode reviews each change. Deleting files always asks you first. Chat is read-only.',
    zh: 'Work 和 Code 模式的智能体可以增加或替换文件，Auto 模式会审查每次改动；删除文件始终先问你。Chat 模式只读。',
  },

  'kb.about': { en: 'About', zh: '关于' },
  'kb.aboutId': { en: 'ID', zh: 'ID' },
  'kb.aboutCreated': { en: 'Created', zh: '创建于' },
  'kb.aboutContents': { en: 'Contents', zh: '内容' },
  'kb.aboutIndexed': { en: 'Last indexed', zh: '上次索引' },
  'kb.aboutModel': { en: 'Embedding model', zh: '嵌入模型' },
  'kb.aboutPermissions': { en: 'Agent permissions', zh: '智能体权限' },
  'kb.permRead': {
    en: 'Read and search: any session with this base attached',
    zh: '读取与检索：已挂载此知识库的任意会话',
  },
  'kb.permWriteOn': {
    en: 'Add or replace files: Work/Code agents, auto-reviewed',
    zh: '增加或替换文件：允许 Work/Code 智能体，经自动审查',
  },
  'kb.permWriteOff': {
    en: 'Add or replace files: off (agents can only read)',
    zh: '增加或替换文件：已关闭（智能体只能读取）',
  },
  'kb.permDelete': {
    en: 'Delete files: always requires your approval',
    zh: '删除文件：始终需要你手动同意',
  },
  'kb.permChat': { en: 'Chat sessions: read-only', zh: 'Chat 会话：只读' },

  'kb.searchTest': { en: 'Search test', zh: '检索测试' },
  'kb.searchPlaceholder': { en: 'Ask the knowledge base…', zh: '在知识库中检索…' },
  'kb.search': { en: 'Search', zh: '检索' },
  'kb.searching': { en: 'Searching…', zh: '正在检索…' },
  'kb.searchNoResults': { en: 'No matching passage.', zh: '没有匹配的片段。' },
  'kb.searchFailed': { en: 'Search failed: {message}', zh: '检索失败：{message}' },
  'kb.searchNeedsIndex': { en: 'Build the index before searching.', zh: '先建立索引再检索。' },
  'kb.searchResultMeta': { en: '{file}:{line} · score {score}', zh: '{file}:{line} · 分数 {score}' },

  'kb.modelTitle': { en: 'Embedding model', zh: '嵌入模型' },
  'kb.modelName': { en: 'Qwen3-Embedding-0.6B', zh: 'Qwen3-Embedding-0.6B' },
  'kb.modelReady': { en: 'Ready · {size}', zh: '已就绪 · {size}' },
  'kb.modelMissing': { en: 'Not downloaded · {size}', zh: '未下载 · {size}' },
  'kb.download': { en: 'Download model', zh: '下载模型' },
  'kb.downloading': { en: 'Downloading {percent}%', zh: '正在下载 {percent}%' },
  'kb.downloadAssembling': { en: 'Assembling…', zh: '正在合并…' },
  'kb.speed': { en: '{speed}/s · {connections} connections', zh: '{speed}/s · {connections} 个连接' },
  'kb.downloadFailed': { en: 'Download failed: {message}', zh: '下载失败：{message}' },
  'kb.modelHint': {
    en: 'Downloaded from hf-mirror on first use; search then runs locally without a key.',
    zh: '首次使用时从 hf-mirror 下载；之后检索完全在本机运行，不需要 API 密钥。',
  },

  'kb.attachTitle': { en: 'Knowledge bases for this conversation', zh: '本对话使用的知识库' },
  'kb.attachHint': { en: 'Attached to this conversation', zh: '已加入本对话' },
  'kb.attachNone': { en: 'No knowledge base', zh: '不使用知识库' },
  'kb.attach': { en: 'Knowledge', zh: '知识库' },
  'kb.attachNeedsIndex': { en: 'Not indexed', zh: '尚未建索引' },

  // ---- agent prompt and tool results
  'ag.knowledgePrompt': {
    en: "The user attached these local knowledge bases to this conversation: {bases}. Before answering a question that depends on their contents, call pidesk_kb_search and cite the file and line numbers it returns. If nothing useful comes back, say so instead of guessing. pidesk_kb_list shows what is attached. Do not open the knowledge bases' files or folders on disk (including their managed raw/ copies) with read, grep or the shell; the app manages those files.",
    zh: '用户为本次对话挂载了这些本地知识库：{bases}。回答依赖其中内容的问题前，先调用 pidesk_kb_search，并引用它返回的文件与行号；检索不到有用内容时直接说明，不要猜测。pidesk_kb_list 可查看已挂载的知识库。不要用 read、grep 或 shell 直接打开知识库的文件或文件夹（包括应用托管的 raw/ 副本），这些文件由应用管理。',
  },
  'ag.knowledgeWritePrompt': {
    en: "You may also add or replace files in these knowledge bases: {bases}. Use pidesk_kb_write with a relative path and the full text content; the same path replaces the existing file. Use pidesk_kb_delete to delete a file; every deletion waits for the user to approve it. Changes pass auto review. Chat sessions are read-only. Never edit the knowledge bases' files on disk directly with edit, write or the shell.",
    zh: '你也可以在这些知识库中增加或替换文件：{bases}。用 pidesk_kb_write 传入相对路径和完整文本内容，同一路径会替换已有文件；用 pidesk_kb_delete 删除文件，删除始终等待用户同意。改动会经过自动审查。Chat 会话只读。不要用 edit、write 或 shell 直接修改磁盘上的知识库文件。',
  },
  'ag.knowledgePathBlocked': {
    en: 'Knowledge-base files are managed by Pi Desktop and cannot be read or changed with generic file or shell tools. Use pidesk_kb_search / pidesk_kb_list to read them, and pidesk_kb_write / pidesk_kb_delete to change them.',
    zh: '知识库文件由 Pi Desktop 管理，不能用普通文件或 shell 工具直接读写。读取请用 pidesk_kb_search / pidesk_kb_list，修改请用 pidesk_kb_write / pidesk_kb_delete。',
  },
  'ag.kbNoSelection': {
    en: 'No knowledge base is attached to this conversation.',
    zh: '本对话没有挂载知识库。',
  },
  'ag.kbSearchEmpty': {
    en: 'No passage in the attached knowledge bases matched that query.',
    zh: '已挂载的知识库中没有匹配该查询的片段。',
  },
  'ag.kbSearchFailed': {
    en: 'Knowledge search failed: {message}',
    zh: '知识库检索失败：{message}',
  },
  'ag.kbBaseNotFound': {
    en: 'No attached knowledge base named “{base}”.',
    zh: '没有名为“{base}”的已挂载知识库。',
  },
  'ag.kbNotWritable': {
    en: 'Agent control is off for “{base}”, so only the user can change it.',
    zh: '“{base}”未开启智能体控制，只有用户可以修改。',
  },
  'ag.kbWriteFile': {
    en: 'Write {path} to knowledge base {base}',
    zh: '向知识库 {base} 写入 {path}',
  },
  'ag.kbDeleteFile': {
    en: 'Delete {path} from knowledge base {base}',
    zh: '从知识库 {base} 删除 {path}',
  },
  'ag.kbWriteCreated': {
    en: 'Created {path} in {base}.',
    zh: '已在 {base} 中创建 {path}。',
  },
  'ag.kbWriteReplaced': {
    en: 'Replaced {path} in {base}.',
    zh: '已替换 {base} 中的 {path}。',
  },
  'ag.kbWriteIndexed': {
    en: 'The index is updated.',
    zh: '索引已更新。',
  },
  'ag.kbWriteNeedsIndex': {
    en: 'The file is saved but not indexed yet; rebuild the index to search it.',
    zh: '文件已保存但尚未索引；重建索引后可检索。',
  },
  'ag.kbWriteFailed': {
    en: 'Knowledge base write failed: {message}',
    zh: '知识库写入失败：{message}',
  },
  'ag.kbDeleteDone': {
    en: 'Deleted {path} from {base}.',
    zh: '已从 {base} 删除 {path}。',
  },
  'ag.kbDeleteFailed': {
    en: 'Knowledge base delete failed: {message}',
    zh: '知识库删除失败：{message}',
  },
});
