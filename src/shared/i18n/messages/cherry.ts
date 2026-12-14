import { defineMessages } from '../define';

// Importing Cherry Studio history, plus the wording the importer writes into the transcript
// it converts (an empty reply, tool results the database left out).
export const cherry = defineMessages({
  'cherry.import': { en: 'Import Cherry Studio…', zh: '导入 Cherry Studio…' },
  'cherry.importHint': {
    en: 'From a Cherry Studio backup (.zip) or cherrystudio.sqlite',
    zh: '来自 Cherry Studio 备份（.zip）或 cherrystudio.sqlite',
  },
  'cherry.pickTitle': { en: 'Choose a Cherry Studio backup or database', zh: '选择 Cherry Studio 备份或数据库' },
  'cherry.pickFilter': { en: 'Cherry Studio backup', zh: 'Cherry Studio 备份' },
  'cherry.title': { en: 'Import Cherry Studio history', zh: '导入 Cherry Studio 历史' },
  'cherry.remote': {
    en: 'Importing reads the backup on this computer. Disconnect the remote session first.',
    zh: '导入要读取这台电脑上的备份，请先断开远程会话。',
  },
  'cherry.noDatabase': {
    en: 'This archive has no cherrystudio.sqlite. Export a backup from Cherry Studio v2 and pick the .zip file.',
    zh: '这个压缩包里没有 cherrystudio.sqlite。请从 Cherry Studio v2 导出备份并选择 .zip 文件。',
  },
  'cherry.legacyBackup': {
    en: 'This is an old Cherry Studio backup (data.json). Export a new backup from Cherry Studio v2 and pick the .zip file.',
    zh: '这是旧版 Cherry Studio 备份（data.json）。请从 Cherry Studio v2 重新导出备份并选择 .zip 文件。',
  },
  'cherry.unsupportedFile': {
    en: 'Choose a Cherry Studio backup .zip or a cherrystudio.sqlite file.',
    zh: '请选择 Cherry Studio 备份 .zip 或 cherrystudio.sqlite 文件。',
  },
  'cherry.notCherryDatabase': {
    en: 'This SQLite file is not a Cherry Studio database.',
    zh: '这个 SQLite 文件不是 Cherry Studio 数据库。',
  },
  'cherry.sqliteUnavailable': {
    en: 'This runtime has no built-in SQLite. Use a Cherry Studio backup .zip instead of a database file.',
    zh: '当前运行时没有内置 SQLite，请改用 Cherry Studio 备份 .zip，而不是数据库文件。',
  },
  'cherry.badChatId': { en: 'Invalid conversation id in the backup', zh: '备份里的对话 ID 无效' },
  'cherry.writeFailed': { en: 'The conversation file could not be written', zh: '对话文件写入失败' },
  'cherry.untitled': { en: 'Untitled conversation', zh: '未命名对话' },
  'cherry.attachment': { en: 'Attachment', zh: '附件' },
  'cherry.emptyReply': { en: '(This reply has no content in the backup.)', zh: '（该回答在备份里没有内容。）' },
  'cherry.errorNote': { en: 'Error: {message}', zh: '错误：{message}' },
  'cherry.toolFailed': { en: 'The tool failed.', zh: '工具调用失败。' },
  'cherry.noResult': { en: '(No result was saved.)', zh: '（没有保存结果。）' },
  'cherry.file': { en: 'File', zh: '文件' },
  'cherry.fileNote': { en: 'File: {name}', zh: '文件：{name}' },
  'cherry.kindAgent': { en: 'Agent', zh: '智能体' },
});
