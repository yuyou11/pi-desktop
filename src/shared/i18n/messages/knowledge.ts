import { defineMessages } from '../define';

/** Knowledge base manager, composer picker and the prompt injected when a base is attached. */
export const knowledge = defineMessages({
  'page.knowledge': { en: 'Knowledge bases', zh: '知识库' },

  'sidebar.knowledge': { en: 'Knowledge bases', zh: '知识库' },

  'kb.title': { en: 'Knowledge bases', zh: '知识库' },
  'kb.back': { en: 'Back', zh: '返回' },
  'kb.subtitle': { en: 'Local folders the model can search.', zh: '可被模型检索的本地文件夹。' },
  'kb.add': { en: 'Add folder…', zh: '添加文件夹…' },
  'kb.pickFolderTitle': { en: 'Choose a folder to index', zh: '选择要索引的文件夹' },
  'kb.added': { en: 'Added “{name}”', zh: '已添加“{name}”' },
  'kb.removed': { en: 'Removed “{name}”', zh: '已移除“{name}”' },
  'kb.empty': { en: 'No knowledge bases yet.', zh: '还没有知识库。' },
  'kb.emptyHint': {
    en: 'Add a folder to search it in Chat and Work.',
    zh: '添加一个文件夹，即可在 Chat 和 Work 中检索。',
  },
  'kb.files': { en: '{count} files', zh: '{count} 个文件' },
  'kb.chunks': { en: '{count} chunks', zh: '{count} 个片段' },
  'kb.neverIndexed': { en: 'Not indexed yet', zh: '尚未建立索引' },
  'kb.indexedAt': { en: 'Indexed {when}', zh: '索引于 {when}' },
  'kb.index': { en: 'Build index', zh: '建立索引' },
  'kb.reindex': { en: 'Rebuild index', zh: '重建索引' },
  'kb.indexing': { en: 'Indexing…', zh: '正在索引…' },
  'kb.reading': { en: 'Reading {file}', zh: '正在读取 {file}' },
  'kb.embedding': { en: 'Embedding {done}/{total}', zh: '正在嵌入 {done}/{total}' },
  'kb.saving': { en: 'Saving…', zh: '正在保存…' },
  'kb.scanning': { en: 'Scanning folder…', zh: '正在扫描文件夹…' },
  'kb.delete': { en: 'Remove', zh: '移除' },
  'kb.deleteConfirm': {
    en: 'Remove “{name}” from the knowledge bases? The folder itself is untouched.',
    zh: '从知识库中移除“{name}”？文件夹本身不会被删除。',
  },
  'kb.openFolder': { en: 'Open folder', zh: '打开文件夹' },
  'kb.rename': { en: 'Rename', zh: '重命名' },
  'kb.renamePrompt': { en: 'New name', zh: '新名称' },
  'kb.cancel': { en: 'Cancel', zh: '取消' },
  'kb.error': { en: 'Indexing failed: {message}', zh: '索引失败：{message}' },
  'kb.indexDone': {
    en: 'Indexed {chunks} chunks from {files} files',
    zh: '已索引 {files} 个文件、{chunks} 个片段',
  },

  'kb.modelTitle': { en: 'Embedding model', zh: '嵌入模型' },
  'kb.modelReady': { en: 'Ready · {size}', zh: '已就绪 · {size}' },
  'kb.modelMissing': { en: 'Not downloaded · {size}', zh: '未下载 · {size}' },
  'kb.download': { en: 'Download model', zh: '下载模型' },
  'kb.downloading': { en: 'Downloading {percent}%', zh: '正在下载 {percent}%' },
  'kb.downloadAssembling': { en: 'Assembling…', zh: '正在合并…' },
  'kb.speed': { en: '{speed}/s · {connections} connections', zh: '{speed}/s · {connections} 个连接' },
  'kb.downloadFailed': { en: 'Download failed: {message}', zh: '下载失败：{message}' },

  'kb.attachTitle': { en: 'Knowledge bases for this conversation', zh: '本对话使用的知识库' },
  'kb.attachHint': { en: 'Attached to this conversation', zh: '已加入本对话' },
  'kb.attachNone': { en: 'No knowledge base', zh: '不使用知识库' },
  'kb.attach': { en: 'Knowledge', zh: '知识库' },

  'ag.knowledgePrompt': {
    en: 'The user attached these local knowledge bases to this conversation: {bases}. Use pidesk_kb_search before answering questions that depend on them, and cite results as file:line. Do not search for unrelated questions, and do not paste whole documents.',
    zh: '用户为本对话加入了这些本地知识库：{bases}。回答依赖它们的问题前，先用 pidesk_kb_search 检索，并以 文件:行号 引用结果。无关问题不要检索，也不要整篇粘贴文档。',
  },
  'ag.kbNoSelection': {
    en: 'No knowledge base is attached to this conversation. Ask the user to attach one in the composer.',
    zh: '本对话没有加入知识库。请让用户在输入框旁加入一个。',
  },
  'ag.kbSearchEmpty': {
    en: 'No matching passages were found in the attached knowledge bases.',
    zh: '在已加入的知识库中没有找到匹配片段。',
  },
});
