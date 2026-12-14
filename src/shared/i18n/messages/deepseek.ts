import { defineMessages } from '../define';

// Importing a DeepSeek chat-history export, plus the wording the importer writes into the
// transcript it converts (search steps, a reply the export left out).
export const deepseek = defineMessages({
  'ds.import': { en: 'Import DeepSeek…', zh: '导入 DeepSeek…' },
  'ds.importHint': { en: 'From the DeepSeek app or website', zh: '来自 DeepSeek 应用或网页版' },
  'ds.pickTitle': { en: 'Choose a DeepSeek export', zh: '选择 DeepSeek 导出文件' },
  'ds.pickFilter': { en: 'DeepSeek export', zh: 'DeepSeek 导出包' },
  'ds.title': { en: 'Import chat history', zh: '导入对话历史' },
  'ds.account': { en: 'Account: {account}', zh: '账号：{account}' },
  'ds.searchPlaceholder': { en: 'Search conversations', zh: '搜索对话' },
  'ds.selectAll': { en: 'Select all', zh: '全选' },
  'ds.selectNone': { en: 'Select none', zh: '全不选' },
  'ds.selected': { en: '{count} selected', zh: '已选 {count} 个' },
  'ds.chatMeta': { en: '{messages} messages · {files} files', zh: '{messages} 条消息 · {files} 个附件' },
  'ds.alreadyImported': { en: 'Imported', zh: '已导入' },
  'ds.importAction': { en: 'Import {count}', zh: '导入 {count} 个' },
  'ds.importing': { en: 'Importing {done} of {total}…', zh: '正在导入 {done}/{total}…' },
  'ds.imported': { en: 'Imported {count} conversations', zh: '已导入 {count} 个对话' },
  'ds.importedNone': { en: 'Nothing new to import', zh: '没有新的对话可导入' },
  'ds.remote': {
    en: 'Importing reads the archive on this computer. Disconnect the remote session first.',
    zh: '导入要读取这台电脑上的导出包，请先断开远程会话。',
  },
  'ds.unsupportedFormat': {
    en: 'This export uses format version {version}; only version 3 is supported.',
    zh: '这个导出包的格式版本是 {version}，只支持版本 3。',
  },
  'ds.badJson': { en: 'Damaged export file: {file}', zh: '导出文件损坏：{file}' },
  'ds.badChatId': { en: 'Invalid conversation id in the export', zh: '导出包里的对话 ID 无效' },
  'ds.writeFailed': { en: 'The conversation file could not be written', zh: '对话文件写入失败' },
  'ds.untitled': { en: 'Untitled conversation', zh: '未命名对话' },
  'ds.attachment': { en: 'Attachment', zh: '附件' },

  // Written into imported transcripts, so the old answers read the way they did on DeepSeek.
  'ds.search': { en: 'Searched the web for {queries}', zh: '联网搜索：{queries}' },
  'ds.open': { en: 'Opened {title} — {url}', zh: '打开网页：{title} — {url}' },
  'ds.find': { en: 'Found on the page: {pattern}', zh: '页面内查找：{pattern}' },
  'ds.images': { en: 'Searched for images', zh: '图片搜索' },
  'ds.emptyReply': { en: '(This reply has no content in the export.)', zh: '（该回答在导出包里没有内容。）' },

  // The Chat tab's own sessions.
  'chat.new': { en: 'New chat', zh: '新对话' },
  'chat.chats': { en: 'Chats', zh: '对话' },
  'chat.noChats': { en: 'No chats yet', zh: '还没有对话' },
});
