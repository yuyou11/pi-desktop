// Importing a DeepSeek chat-history export (see `@shared/deepseek` for the format).
//
// Every conversation becomes an ordinary pi session file, written through the SDK's own
// SessionManager, so the transcript, attachments, continuing the conversation and exporting
// it again all reuse the normal session machinery. DeepSeek's message tree is cut down to the
// branch the user actually saw (`current_message_id` back to the root): regenerated answers
// are alternatives, not turns.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Message, TextContent, ThinkingContent, ToolCall } from '@earendil-works/pi-ai';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { buildMessage, LIMITS, type Attachment } from '@shared/attachments';
import {
  DEEPSEEK_FORMAT_VERSION,
  DEEPSEEK_MANIFEST_FILE,
  DEEPSEEK_SESSION_EXTENSION,
  DEEPSEEK_SESSIONS_DIR,
  DEEPSEEK_USER_FILE,
  type DeepSeekChatSummary,
  type DeepSeekExportSummary,
} from '@shared/deepseek';
import { tr } from '@shared/i18n/runtime';
import { prepareStoredImage, safeName } from './attachments';
import { ZipReader } from './zip';

// ------------------------------------------------------------ the export's own shapes

interface RawFile {
  id?: string;
  file_name: string;
  file_size?: number;
  export_path: string;
  is_image?: boolean;
  width?: number;
  height?: number;
}
interface RawResult {
  url?: string;
  title?: string;
  site_name?: string;
}
interface RawFragment {
  type: string;
  content?: string;
  files?: RawFile[];
  queries?: string[];
  results?: RawResult[];
  pattern?: string;
  url?: string;
  title?: string;
  site_name?: string;
}
interface RawMessage {
  id: number;
  parent_id: number | null;
  role: string;
  inserted_at?: string;
  fragments?: RawFragment[];
}
interface RawChat {
  id: string;
  title?: string;
  pinned?: boolean;
  current_message_id?: number | null;
  inserted_at?: string;
  updated_at?: string;
  messages?: RawMessage[];
}

/** The one conversation file a summary id names, refusing anything that is not a plain file name. */
const chatFile = (id: string) => `${DEEPSEEK_SESSIONS_DIR}${id}${DEEPSEEK_SESSION_EXTENSION}`;
const CHAT_ID = /^[A-Za-z0-9-]{1,128}$/;

const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  csv: 'text/csv',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/** DeepSeek's own provider/model, recorded on the historical replies so their metadata stays truthful. */
const DEEPSEEK_API = 'openai-completions';
const DEEPSEEK_PROVIDER = 'deepseek';
const CHAT_MODEL = 'deepseek-chat';
const REASONING_MODEL = 'deepseek-reasoner';
const ZERO_USAGE = Object.freeze({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});

const millis = (value: unknown, fallback: number) => {
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : fallback;
};

// ------------------------------------------------------------ reading the archive

function readJson(zip: ZipReader, name: string): unknown {
  const text = zip.text(name);
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(tr('ds.badJson', { file: name }));
  }
}

/** Every conversation file in the archive, in archive order. */
function chatFiles(zip: ZipReader) {
  return zip.names(DEEPSEEK_SESSIONS_DIR).filter((name) => /^chat_sessions\/[^/]+\.json$/.test(name));
}

function accountOf(user: unknown): string | null {
  if (!user || typeof user !== 'object') return null;
  const record = user as Record<string, unknown>;
  if (typeof record.email === 'string' && record.email.trim()) return record.email;
  const mobile = record.mobile as Record<string, unknown> | undefined;
  if (mobile && typeof mobile.mobile_number === 'string' && mobile.mobile_number.trim()) return mobile.mobile_number;
  return null;
}

/** The branch the user saw: `current_message_id` back to the root, oldest first. */
export function activeBranch(chat: RawChat): RawMessage[] {
  const messages = Array.isArray(chat.messages) ? chat.messages : [];
  const byId = new Map(messages.map((message) => [message.id, message]));
  let current: RawMessage | undefined =
    (chat.current_message_id != null ? byId.get(chat.current_message_id) : undefined) ?? messages[messages.length - 1];
  const branch: RawMessage[] = [];
  const seen = new Set<number>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    branch.push(current);
    current = current.parent_id != null ? byId.get(current.parent_id) : undefined;
  }
  return branch.reverse();
}

function countAttachments(chat: RawChat) {
  let count = 0;
  for (const message of chat.messages ?? [])
    for (const fragment of message.fragments ?? []) if (fragment.type === 'FILE') count += fragment.files?.length ?? 0;
  return count;
}

export function summarize(chat: RawChat, imported: ReadonlySet<string>): DeepSeekChatSummary {
  return {
    id: chat.id,
    title: chat.title?.trim() || tr('ds.untitled'),
    updatedAt: millis(chat.updated_at, millis(chat.inserted_at, Date.now())),
    messages: (chat.messages ?? []).length,
    attachments: countAttachments(chat),
    pinned: chat.pinned === true,
    ...(imported.has(chat.id) ? { imported: true } : {}),
  };
}

/** What the archive holds, without writing anything: the import picker shows this list. */
export function scanDeepSeekExport(zipPath: string, imported: ReadonlySet<string> = new Set()): DeepSeekExportSummary {
  const zip = ZipReader.open(zipPath);
  try {
    const manifest = readJson(zip, DEEPSEEK_MANIFEST_FILE) as { export_format_version?: unknown } | null;
    const formatVersion = Number(manifest?.export_format_version);
    if (formatVersion !== DEEPSEEK_FORMAT_VERSION)
      throw new Error(tr('ds.unsupportedFormat', { version: String(manifest?.export_format_version ?? '?') }));
    const chats: DeepSeekChatSummary[] = [];
    for (const name of chatFiles(zip)) {
      const chat = readJson(zip, name) as RawChat | null;
      if (!chat || typeof chat.id !== 'string') continue;
      chats.push(summarize(chat, imported));
    }
    chats.sort((a, b) => b.updatedAt - a.updatedAt);
    return { formatVersion, account: accountOf(readJson(zip, DEEPSEEK_USER_FILE)), chats };
  } finally {
    zip.close();
  }
}

// ------------------------------------------------------------ converting one conversation

/** Where the converter reads an upload from and writes the ones a message keeps by path. */
export interface ChatFiles {
  /** Bytes of `export_path`, or null when the archive does not carry them. */
  read(exportPath: string): Buffer | null;
  /** Store one non-image upload and return its absolute path. */
  save(name: string, bytes: Buffer): string;
}

async function attachmentsOf(files: RawFile[], source: ChatFiles): Promise<Attachment[]> {
  const attachments: Attachment[] = [];
  for (const file of files.slice(0, LIMITS.count)) {
    const bytes = source.read(file.export_path);
    if (!bytes?.length) continue;
    const name = safeName(file.file_name, tr('ds.attachment'));
    if (file.is_image) {
      const image = await prepareStoredImage(bytes, { width: file.width, height: file.height });
      if (!image) continue;
      attachments.push({
        id: file.id || crypto.randomUUID(),
        kind: 'image',
        name,
        mimeType: image.mimeType,
        size: bytes.length,
        data: image.data,
      });
    } else {
      if (bytes.length > LIMITS.fileBytes) continue;
      const extension = name.split('.').pop()?.toLowerCase() ?? '';
      attachments.push({
        id: file.id || crypto.randomUUID(),
        kind: 'file',
        name,
        mimeType: MIME_BY_EXTENSION[extension] ?? 'application/octet-stream',
        size: bytes.length,
        path: source.save(file.id ? `${file.id}-${name}` : name, bytes),
      });
    }
  }
  return attachments;
}

/** The search steps DeepSeek ran before answering, as one blockquote the transcript reads naturally. */
function searchNotes(fragments: RawFragment[]) {
  const notes: string[] = [];
  for (const fragment of fragments) {
    if (fragment.type === 'TOOL_SEARCH' && fragment.queries?.length)
      notes.push(tr('ds.search', { queries: fragment.queries.join('、') }));
    else if (fragment.type === 'TOOL_OPEN' && (fragment.title || fragment.url))
      notes.push(
        tr('ds.open', {
          title: fragment.title || fragment.site_name || fragment.url || '',
          url: fragment.url ?? '',
        }),
      );
    else if (fragment.type === 'TOOL_FIND' && fragment.pattern)
      notes.push(tr('ds.find', { pattern: fragment.pattern }));
    else if (fragment.type === 'TOOL_IMAGE_SEARCH') notes.push(tr('ds.images'));
  }
  return notes;
}

/** One user turn: its text plus its uploads, encoded the way this app stores any prompt. */
async function userMessage(message: RawMessage, source: ChatFiles): Promise<Message | null> {
  const text = (message.fragments ?? [])
    .filter((fragment) => fragment.type === 'REQUEST')
    .map((fragment) => fragment.content ?? '')
    .join('\n\n')
    .trim();
  const files = (message.fragments ?? []).flatMap((fragment) =>
    fragment.type === 'FILE' ? (fragment.files ?? []) : [],
  );
  const attachments = await attachmentsOf(files, source);
  if (!text && !attachments.length) return null;
  const built = buildMessage({ text, attachments });
  return {
    role: 'user',
    content: built.images.length ? [{ type: 'text', text: built.message }, ...built.images] : built.message,
    timestamp: millis(message.inserted_at, Date.now()),
  };
}

function assistantMessage(message: RawMessage): Message {
  const fragments = message.fragments ?? [];
  const thinking = fragments
    .filter((fragment) => fragment.type === 'THINK')
    .map((fragment) => fragment.content ?? '')
    .filter((text) => text.trim())
    .join('\n\n');
  const notes = searchNotes(fragments);
  const answer = fragments
    .filter((fragment) => fragment.type === 'RESPONSE' || fragment.type === 'TEMPLATE_RESPONSE')
    .map((fragment) => fragment.content ?? '')
    .filter((text) => text.trim())
    .join('\n\n');
  // Separate quote paragraphs keep each step on its own line instead of one wrapped block.
  const text = [notes.length ? notes.map((note) => `> ${note}`).join('\n>\n') : '', answer]
    .filter(Boolean)
    .join('\n\n');
  const content: (TextContent | ThinkingContent | ToolCall)[] = [];
  if (thinking) content.push({ type: 'thinking', thinking });
  content.push({ type: 'text', text: text || tr('ds.emptyReply') });
  return {
    role: 'assistant',
    content,
    api: DEEPSEEK_API,
    provider: DEEPSEEK_PROVIDER,
    model: thinking ? REASONING_MODEL : CHAT_MODEL,
    usage: { ...ZERO_USAGE, cost: { ...ZERO_USAGE.cost } },
    stopReason: 'stop',
    timestamp: millis(message.inserted_at, Date.now()),
  };
}

/** The conversation as pi messages: the active branch, oldest first, with its uploads. */
export async function toMessages(chat: RawChat, source: ChatFiles): Promise<Message[]> {
  const messages: Message[] = [];
  for (const message of activeBranch(chat)) {
    if (message.role === 'USER') {
      const converted = await userMessage(message, source);
      if (converted) messages.push(converted);
    } else if (message.role === 'ASSISTANT') messages.push(assistantMessage(message));
  }
  return messages;
}

// ------------------------------------------------------------ writing the sessions

export interface DeepSeekImportedChat {
  /** The export's conversation id, kept on the session so the picker knows it is in. */
  sourceId: string;
  title: string;
  pinned: boolean;
  /** The conversation's own folder: its cwd, its session file and its saved uploads. */
  cwd: string;
  sessionFile: string;
  createdAt: number;
  updatedAt: number;
}

export interface DeepSeekImportOptions {
  zip: string;
  /** Export ids to import; empty means all of them. */
  ids: string[];
  /** Folder the per-conversation folders go under. */
  rootDir: string;
  /** Called after each conversation is written, for the progress line. */
  onProgress?(done: number, total: number): void;
}

/** Convert the selected conversations into pi session files. Nothing is registered in the sidebar here. */
export async function importDeepSeekChats(opts: DeepSeekImportOptions): Promise<DeepSeekImportedChat[]> {
  const zip = ZipReader.open(opts.zip);
  try {
    const wanted = opts.ids.length
      ? opts.ids
      : chatFiles(zip).map((name) => path.basename(name, DEEPSEEK_SESSION_EXTENSION));
    const imported: DeepSeekImportedChat[] = [];
    let done = 0;
    for (const sourceId of wanted) {
      if (!CHAT_ID.test(sourceId)) throw new Error(tr('ds.badChatId'));
      const chat = readJson(zip, chatFile(sourceId)) as RawChat | null;
      if (!chat) continue;
      const folder = path.join(opts.rootDir, crypto.randomUUID());
      fs.mkdirSync(folder, { recursive: true });
      const messages = await toMessages(chat, chatFilesIn(zip, folder));
      const manager = SessionManager.create(folder, folder);
      const title = chat.title?.trim() || tr('ds.untitled');
      manager.appendSessionInfo(title);
      for (const message of messages) manager.appendMessage(message);
      const sessionFile = manager.getSessionFile();
      if (!sessionFile) throw new Error(tr('ds.writeFailed'));
      imported.push({
        sourceId,
        title,
        pinned: chat.pinned === true,
        cwd: folder,
        sessionFile,
        createdAt: millis(chat.inserted_at, millis(chat.updated_at, Date.now())),
        updatedAt: millis(chat.updated_at, millis(chat.inserted_at, Date.now())),
      });
      done += 1;
      opts.onProgress?.(done, wanted.length);
      // Rendering an image is CPU-bound for a few hundred milliseconds: yield between conversations so the
      // host still answers other calls (and delivers this one's progress) while a large import runs.
      await new Promise((resolve) => setImmediate(resolve));
    }
    return imported;
  } finally {
    zip.close();
  }
}

/** The converter's view of the archive: uploads come from the zip, other files land beside the session. */
function chatFilesIn(zip: ZipReader, folder?: string): ChatFiles {
  return {
    read: (exportPath) => (exportPath ? zip.read(exportPath) : null),
    save: (name, bytes) => {
      if (!folder) throw new Error('The import folder is missing');
      const dir = path.join(folder, 'files');
      fs.mkdirSync(dir, { recursive: true });
      const clean = safeName(name, tr('ds.attachment'));
      // `safeName` keeps dots, so a bare `..` would step out of the folder.
      const file = path.join(dir, clean === '.' || clean === '..' ? `file-${crypto.randomUUID()}` : clean);
      fs.writeFileSync(file, bytes);
      return file;
    },
  };
}
