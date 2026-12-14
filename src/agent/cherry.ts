// Importing Cherry Studio (https://github.com/CherryHQ/cherry-studio) v2 history.
//
// Cherry Studio stores its history in `Data/cherrystudio.sqlite` (inside its backup
// `cherry-studio.<date>.<host>.<device>.zip`). Ordinary chats are topic/message trees;
// agent sessions are agent_session/agent_session_message rows with their parts in
// agent_session_message_part. Every conversation becomes an ordinary pi session file,
// so continuing the conversation and exporting it again reuse the normal machinery.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync, DatabaseSyncOptions } from 'node:sqlite';
import type {
  AssistantMessage,
  Message,
  TextContent,
  ThinkingContent,
  ToolCall,
  ToolResultMessage,
  Usage,
} from '@earendil-works/pi-ai';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { buildMessage, LIMITS, type Attachment } from '@shared/attachments';
import type { ChatImportChatSummary } from '@shared/chat-import';
import {
  CHERRY_DATA_DIR,
  CHERRY_DB_FILE,
  CHERRY_FILES_DIR,
  cherrySourceId,
  parseCherrySourceId,
  type CherryChatKind,
  type CherryExportSummary,
} from '@shared/cherry';
import { tr } from '@shared/i18n/runtime';
import { prepareStoredImage, safeName } from './attachments';
import { ZipReader } from './zip';

type Row = Record<string, unknown>;
type CherryPart = Row & { type: string };
type MessageContent = AssistantMessage['content'][number];
type DatabaseConstructor = new (path: string, options?: DatabaseSyncOptions) => DatabaseSync;

/**
 * node:sqlite exists from Node 22.5 on, but the pi-remote plugin also loads this
 * module in a plain pi process. Load it on first use so a host without SQLite can
 * still start and only reports the limitation when someone opens Cherry history.
 */
let databaseConstructor: DatabaseConstructor | undefined;

function openDatabase(file: string): DatabaseSync {
  if (!databaseConstructor) {
    try {
      const require = createRequire(import.meta.url);
      databaseConstructor = require('node:sqlite').DatabaseSync as DatabaseConstructor;
    } catch {
      throw new Error(tr('cherry.sqliteUnavailable'));
    }
  }
  return new databaseConstructor(file, { readOnly: true });
}

const FILE_ENTRY_ID = /^[A-Za-z0-9._-]{1,200}$/;
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp']);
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
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
};

const ZERO_COST = Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 });

function zeroUsage(): Usage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { ...ZERO_COST },
  };
}

function record(value: unknown): Row | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function num(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return fallback;
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** Accepts both epoch milliseconds and ISO strings in older Cherry Studio rows. */
function millis(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string') {
    const at = Date.parse(value);
    if (Number.isFinite(at)) return at;
  }
  return fallback;
}

function isDeleted(row: Row): boolean {
  return row.deleted_at !== null && row.deleted_at !== undefined && num(row.deleted_at, 0) !== 0;
}

function nameOf(value: unknown, fallback: string): string {
  return str(value)?.trim() || fallback;
}

// ------------------------------------------------------------ reading the archive

interface CherryArchive {
  /** The SQLite file to open read-only (a temporary extraction for a backup zip). */
  dbPath: string;
  /** Bytes of a file under Data/ (for example `Files/<id>.png`), or null when absent. */
  readDataFile(relative: string): Buffer | null;
  close(): void;
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function containerKind(filePath: string): 'zip' | 'sqlite' | 'other' {
  const fd = fs.openSync(filePath, 'r');
  try {
    const head = Buffer.alloc(16);
    const read = fs.readSync(fd, head, 0, head.length, 0);
    const bytes = head.subarray(0, read);
    if (bytes.length >= 2 && bytes.toString('latin1', 0, 2) === 'PK') return 'zip';
    if (bytes.length >= 15 && bytes.toString('latin1', 0, 15) === 'SQLite format 3') return 'sqlite';
    return 'other';
  } finally {
    fs.closeSync(fd);
  }
}

function openCherryArchive(inputPath: string): CherryArchive {
  const kind = containerKind(inputPath);
  if (kind === 'zip') {
    const zip = ZipReader.open(inputPath);
    try {
      const names = [...zip.entries.keys()];
      const wanted = `${CHERRY_DATA_DIR}/${CHERRY_DB_FILE}`;
      const dbName =
        names.find((name) => name.replace(/\\/g, '/') === wanted) ??
        names.find((name) => name.replace(/\\/g, '/') === CHERRY_DB_FILE) ??
        names.find((name) => name.endsWith(`/${CHERRY_DB_FILE}`));
      if (!dbName) {
        if (names.some((name) => /(^|\/)data\.json$/i.test(name.replace(/\\/g, '/'))))
          throw new Error(tr('cherry.legacyBackup'));
        throw new Error(tr('cherry.noDatabase'));
      }
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-desktop-cherry-'));
      const dbPath = path.join(dir, CHERRY_DB_FILE);
      try {
        fs.writeFileSync(dbPath, zip.read(dbName));
      } catch (err) {
        fs.rmSync(dir, { recursive: true, force: true });
        throw err;
      }
      return {
        dbPath,
        readDataFile(relative) {
          const rel = relative.replace(/\\/g, '/').replace(/^\/+/, '');
          for (const name of [`${CHERRY_DATA_DIR}/${rel}`, rel]) {
            if (zip.has(name)) return zip.read(name);
          }
          return null;
        },
        close() {
          zip.close();
          fs.rmSync(dir, { recursive: true, force: true });
        },
      };
    } catch (err) {
      zip.close();
      throw err;
    }
  }
  if (kind === 'sqlite') {
    const dir = path.dirname(path.resolve(inputPath));
    return {
      dbPath: inputPath,
      readDataFile(relative) {
        const rel = relative.replace(/\\/g, '/').replace(/^\/+/, '');
        for (const base of [dir, path.join(dir, CHERRY_DATA_DIR)]) {
          const target = path.resolve(base, rel);
          if (!isInside(base, target)) continue;
          try {
            return fs.readFileSync(target);
          } catch {
            // Try the next layout; the database may sit beside a Data/ folder instead of in it.
          }
        }
        return null;
      },
      close() {},
    };
  }
  if (/\.(json|bak)$/i.test(inputPath)) throw new Error(tr('cherry.legacyBackup'));
  throw new Error(tr('cherry.unsupportedFile'));
}

// ------------------------------------------------------------ database helpers

function tableSet(db: DatabaseSync): Set<string> {
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Row[];
  return new Set(rows.map((row) => str(row.name)).filter((name): name is string => name !== null));
}

function columnSet(db: DatabaseSync, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info("${table}")`).all() as Row[];
  return new Set(rows.map((row) => str(row.name)).filter((name): name is string => name !== null));
}

function selectRows(db: DatabaseSync, sql: string, ...params: (string | number | null)[]): Row[] {
  return db.prepare(sql).all(...params) as Row[];
}

function selectRow(db: DatabaseSync, sql: string, ...params: (string | number | null)[]): Row | null {
  return (db.prepare(sql).get(...params) as Row | undefined) ?? null;
}

function groupCounts(rows: Row[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const id = str(row.id);
    if (id) counts.set(id, num(row.n, 0));
  }
  return counts;
}

function readPins(db: DatabaseSync, tables: Set<string>): Set<string> {
  const pins = new Set<string>();
  if (!tables.has('pin')) return pins;
  let rows: Row[];
  try {
    rows = selectRows(db, 'SELECT entity_type, entity_id FROM pin');
  } catch {
    return pins;
  }
  for (const row of rows) {
    const type = str(row.entity_type);
    const id = str(row.entity_id);
    if (!id) continue;
    if (type === 'topic') pins.add(cherrySourceId('topic', id));
    else if (type === 'session' || type === 'agent_session') pins.add(cherrySourceId('agent', id));
  }
  return pins;
}

function timestampOf(row: Row, fallback: number, keys: string[]): number {
  for (const key of keys) {
    if (row[key] !== undefined && row[key] !== null) {
      const at = millis(row[key], NaN);
      if (Number.isFinite(at)) return at;
    }
  }
  return fallback;
}

function topicSummaries(
  db: DatabaseSync,
  tables: Set<string>,
  imported: ReadonlySet<string>,
  pins: ReadonlySet<string>,
): ChatImportChatSummary[] {
  if (!tables.has('topic') || !tables.has('message')) return [];
  const topics = selectRows(db, 'SELECT * FROM topic');
  const hasDeleted = columnSet(db, 'message').has('deleted_at');
  const counts = groupCounts(
    selectRows(
      db,
      `SELECT topic_id AS id, COUNT(*) AS n FROM message WHERE role != 'root'${hasDeleted ? ' AND deleted_at IS NULL' : ''} GROUP BY topic_id`,
    ),
  );
  const attachments =
    tables.has('chat_message_file_ref') && tables.has('file_entry')
      ? groupCounts(
          selectRows(
            db,
            "SELECT m.topic_id AS id, COUNT(*) AS n FROM chat_message_file_ref r JOIN message m ON m.id = r.source_id WHERE r.role = 'attachment' GROUP BY m.topic_id",
          ),
        )
      : new Map<string, number>();
  const chats: ChatImportChatSummary[] = [];
  for (const row of topics) {
    if (isDeleted(row)) continue;
    const id = str(row.id);
    if (!id) continue;
    const sourceId = cherrySourceId('topic', id);
    chats.push({
      id: sourceId,
      title: nameOf(row.name, tr('cherry.untitled')),
      updatedAt: timestampOf(row, Date.now(), ['last_activity_at', 'updated_at', 'created_at']),
      messages: counts.get(id) ?? 0,
      attachments: attachments.get(id) ?? 0,
      pinned: pins.has(sourceId),
      ...(imported.has(sourceId) ? { imported: true } : {}),
    });
  }
  return chats;
}

function agentSummaries(
  db: DatabaseSync,
  tables: Set<string>,
  imported: ReadonlySet<string>,
  pins: ReadonlySet<string>,
): ChatImportChatSummary[] {
  if (!tables.has('agent_session') || !tables.has('agent_session_message')) return [];
  const sessions = selectRows(db, 'SELECT * FROM agent_session');
  const counts = groupCounts(
    selectRows(
      db,
      "SELECT session_id AS id, COUNT(*) AS n FROM agent_session_message WHERE role != 'root' GROUP BY session_id",
    ),
  );
  const attachments =
    tables.has('agent_session_message_file_ref') && tables.has('file_entry')
      ? groupCounts(
          selectRows(
            db,
            "SELECT m.session_id AS id, COUNT(*) AS n FROM agent_session_message_file_ref r JOIN agent_session_message m ON m.id = r.source_id WHERE r.role = 'attachment' GROUP BY m.session_id",
          ),
        )
      : new Map<string, number>();
  const chats: ChatImportChatSummary[] = [];
  for (const row of sessions) {
    if (isDeleted(row)) continue;
    const id = str(row.id);
    if (!id) continue;
    const sourceId = cherrySourceId('agent', id);
    chats.push({
      id: sourceId,
      title: nameOf(row.name, tr('cherry.untitled')),
      updatedAt: timestampOf(row, Date.now(), ['last_activity_at', 'updated_at', 'created_at']),
      messages: counts.get(id) ?? 0,
      attachments: attachments.get(id) ?? 0,
      pinned: pins.has(sourceId),
      kind: 'agent',
      ...(imported.has(sourceId) ? { imported: true } : {}),
    });
  }
  return chats;
}

/** What the database holds, without writing anything: the import picker shows this list. */
export function scanCherryExport(pathName: string, imported: ReadonlySet<string> = new Set()): CherryExportSummary {
  const archive = openCherryArchive(pathName);
  try {
    const db = openDatabase(archive.dbPath);
    try {
      const tables = tableSet(db);
      if (!tables.has('topic') && !tables.has('agent_session')) throw new Error(tr('cherry.notCherryDatabase'));
      const pins = readPins(db, tables);
      const chats = [...topicSummaries(db, tables, imported, pins), ...agentSummaries(db, tables, imported, pins)].sort(
        (a, b) => b.updatedAt - a.updatedAt,
      );
      return { account: null, chats };
    } finally {
      db.close();
    }
  } finally {
    archive.close();
  }
}

// ------------------------------------------------------------ reading conversations

interface CherryFileEntry {
  id: string;
  origin: string;
  name: string;
  ext: string | null;
  size: number;
  externalPath: string | null;
}

interface CherryStoredMessage {
  id: string;
  role: string;
  createdAt: number;
  updatedAt: number;
  parts: CherryPart[];
  status: string;
  modelId: string | null;
  snapshot: unknown;
  stats: unknown;
}

interface CherryConversation {
  sourceId: string;
  kind: CherryChatKind;
  title: string;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
  messages: CherryStoredMessage[];
  /** Attachments per message id, collected from file refs and file parts. */
  attachments: Map<string, CherryFileEntry[]>;
}

function fileEntryFromRow(row: Row): CherryFileEntry | null {
  const id = str(row.id);
  if (!id || !FILE_ENTRY_ID.test(id)) return null;
  return {
    id,
    origin: str(row.origin) ?? 'internal',
    name: str(row.name) ?? tr('cherry.attachment'),
    ext: str(row.ext),
    size: num(row.size, 0),
    externalPath: str(row.external_path),
  };
}

function readFileEntry(db: DatabaseSync, tables: Set<string>, id: string): CherryFileEntry | null {
  if (!tables.has('file_entry') || !FILE_ENTRY_ID.test(id)) return null;
  const row = selectRow(db, 'SELECT * FROM file_entry WHERE id = ?', id);
  return row ? fileEntryFromRow(row) : null;
}

function addEntry(map: Map<string, CherryFileEntry[]>, messageId: string, entry: CherryFileEntry) {
  const list = map.get(messageId) ?? [];
  if (!list.some((item) => item.id === entry.id)) list.push(entry);
  map.set(messageId, list);
}

function partFileEntryId(part: CherryPart): string | null {
  const cherryMeta = record(record(part.providerMetadata)?.cherry);
  return str(cherryMeta?.fileEntryId) ?? str(part.fileEntryId);
}

function collectAttachments(
  db: DatabaseSync,
  tables: Set<string>,
  messages: CherryStoredMessage[],
  refTable: 'chat_message_file_ref' | 'agent_session_message_file_ref',
  joinTable: 'message' | 'agent_session_message',
  ownerColumn: 'topic_id' | 'session_id',
  ownerId: string,
): Map<string, CherryFileEntry[]> {
  const byMessage = new Map<string, CherryFileEntry[]>();
  if (!tables.has('file_entry') || messages.length === 0) return byMessage;
  const knownMessages = new Set(messages.map((message) => message.id));
  if (tables.has(refTable) && tables.has(joinTable)) {
    const refRows = selectRows(
      db,
      `SELECT r.source_id AS __message_id, f.* FROM ${refTable} r
         JOIN ${joinTable} m ON m.id = r.source_id
         JOIN file_entry f ON f.id = r.file_entry_id
         WHERE m.${ownerColumn} = ? AND r.role = 'attachment'
         ORDER BY r.created_at, r.id`,
      ownerId,
    );
    for (const row of refRows) {
      const messageId = str(row.__message_id);
      if (!messageId || !knownMessages.has(messageId)) continue;
      const entry = fileEntryFromRow(row);
      if (entry) addEntry(byMessage, messageId, entry);
    }
  }
  // Older/newer rows may only carry the file entry on the file part itself.
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type !== 'file') continue;
      const id = partFileEntryId(part);
      if (!id) continue;
      const entry = readFileEntry(db, tables, id);
      if (entry) addEntry(byMessage, message.id, entry);
    }
  }
  return byMessage;
}

function parseStoredMessage(row: Row, partsOverride?: CherryPart[]): CherryStoredMessage {
  const data = record(parseJson(row.data)) ?? {};
  const inline = Array.isArray(data.parts)
    ? data.parts.filter((part): part is CherryPart => {
        const value = record(part);
        return value !== null && typeof value.type === 'string';
      })
    : [];
  const createdAt = timestampOf(row, Date.now(), ['created_at', 'updated_at']);
  return {
    id: str(row.id) ?? crypto.randomUUID(),
    role: str(row.role) ?? 'assistant',
    createdAt,
    updatedAt: timestampOf(row, createdAt, ['updated_at', 'created_at']),
    parts: partsOverride ?? inline,
    status: str(row.status) ?? 'success',
    modelId: str(row.model_id),
    snapshot: parseJson(row.message_snapshot),
    stats: parseJson(row.stats),
  };
}

/** Walk `parent_id` from `head` back to the virtual root; the root itself is not a message. */
function walkBranch(head: Row | undefined, byId: ReadonlyMap<string, Row>): Row[] {
  const branch: Row[] = [];
  const seen = new Set<string>();
  let current = head;
  while (current) {
    const id = str(current.id);
    if (!id || seen.has(id)) break;
    seen.add(id);
    if (str(current.role) !== 'root') branch.push(current);
    const parent = str(current.parent_id);
    current = parent ? byId.get(parent) : undefined;
  }
  return branch.reverse();
}

function latestMessage(byId: ReadonlyMap<string, Row>): Row | undefined {
  let latest: Row | undefined;
  let latestAt = -Infinity;
  for (const row of byId.values()) {
    if (str(row.role) === 'root') continue;
    const at = timestampOf(row, 0, ['created_at', 'updated_at']);
    const id = str(row.id) ?? '';
    const latestId = latest ? (str(latest.id) ?? '') : '';
    if (at > latestAt || (at === latestAt && id > latestId)) {
      latest = row;
      latestAt = at;
    }
  }
  return latest;
}

function readTopicConversation(
  db: DatabaseSync,
  tables: Set<string>,
  pins: ReadonlySet<string>,
  topicId: string,
): CherryConversation | null {
  const topic = selectRow(db, 'SELECT * FROM topic WHERE id = ?', topicId);
  if (!topic || isDeleted(topic)) return null;
  const rows = tables.has('message')
    ? selectRows(db, 'SELECT * FROM message WHERE topic_id = ?', topicId).filter((row) => !isDeleted(row))
    : [];
  const byId = new Map<string, Row>();
  for (const row of rows) {
    const id = str(row.id);
    if (id) byId.set(id, row);
  }
  const head = byId.get(str(topic.active_node_id) ?? '') ?? latestMessage(byId);
  const messages = walkBranch(head, byId).map((row) => parseStoredMessage(row));
  const sourceId = cherrySourceId('topic', topicId);
  const createdAt = timestampOf(topic, Date.now(), ['created_at', 'updated_at']);
  return {
    sourceId,
    kind: 'topic',
    title: nameOf(topic.name, tr('cherry.untitled')),
    pinned: pins.has(sourceId),
    createdAt,
    updatedAt: timestampOf(topic, createdAt, ['last_activity_at', 'updated_at', 'created_at']),
    messages,
    attachments: collectAttachments(db, tables, messages, 'chat_message_file_ref', 'message', 'topic_id', topicId),
  };
}

function readAgentConversation(
  db: DatabaseSync,
  tables: Set<string>,
  pins: ReadonlySet<string>,
  sessionId: string,
): CherryConversation | null {
  const session = selectRow(db, 'SELECT * FROM agent_session WHERE id = ?', sessionId);
  if (!session || isDeleted(session)) return null;
  const rows = tables.has('agent_session_message')
    ? selectRows(db, 'SELECT * FROM agent_session_message WHERE session_id = ?', sessionId)
    : [];
  const byId = new Map<string, Row>();
  let hasParents = false;
  for (const row of rows) {
    const id = str(row.id);
    if (!id) continue;
    byId.set(id, row);
    if (row.parent_id !== undefined && row.parent_id !== null) hasParents = true;
  }

  let partsByMessage: Map<string, CherryPart[]> | null = null;
  if (tables.has('agent_session_message_part')) {
    const partRows = selectRows(
      db,
      'SELECT message_id, payload FROM agent_session_message_part WHERE session_id = ? ORDER BY seq',
      sessionId,
    );
    partsByMessage = new Map();
    for (const row of partRows) {
      const messageId = str(row.message_id);
      const payload = record(parseJson(row.payload));
      if (!messageId || !payload || typeof payload.type !== 'string') continue;
      const list = partsByMessage.get(messageId) ?? [];
      list.push(payload as CherryPart);
      partsByMessage.set(messageId, list);
    }
  }

  const head = hasParents ? (byId.get(str(session.active_node_id) ?? '') ?? latestMessage(byId)) : undefined;
  const ordered = hasParents
    ? walkBranch(head, byId)
    : rows
        .filter((row) => str(row.role) !== 'root')
        .sort((a, b) => {
          const delta =
            timestampOf(a, 0, ['created_at', 'updated_at']) - timestampOf(b, 0, ['created_at', 'updated_at']);
          return delta || (str(a.id) ?? '').localeCompare(str(b.id) ?? '');
        });
  const messages = ordered.map((row) => {
    const id = str(row.id);
    return parseStoredMessage(row, id && partsByMessage?.has(id) ? partsByMessage.get(id) : undefined);
  });
  const sourceId = cherrySourceId('agent', sessionId);
  const createdAt = timestampOf(session, Date.now(), ['created_at', 'updated_at']);
  return {
    sourceId,
    kind: 'agent',
    title: nameOf(session.name, tr('cherry.untitled')),
    pinned: pins.has(sourceId),
    createdAt,
    updatedAt: timestampOf(session, createdAt, ['last_activity_at', 'updated_at', 'created_at']),
    messages,
    attachments: collectAttachments(
      db,
      tables,
      messages,
      'agent_session_message_file_ref',
      'agent_session_message',
      'session_id',
      sessionId,
    ),
  };
}

// ------------------------------------------------------------ converting messages

function outputText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function toolArguments(value: unknown): ToolCall['arguments'] {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    try {
      return JSON.parse(JSON.stringify(value)) as ToolCall['arguments'];
    } catch {
      return {};
    }
  }
  if (value === undefined || value === null) return {};
  return { input: JSON.parse(JSON.stringify(value)) as ToolCall['arguments'][string] };
}

function usageOf(stats: unknown): Usage {
  const value = record(stats);
  if (!value) return zeroUsage();
  const input = num(value.inputTokens, 0);
  const output = num(value.outputTokens, 0);
  const inputDetails = record(value.inputTokenDetails);
  const outputDetails = record(value.outputTokenDetails);
  const cacheRead = num(inputDetails?.cacheReadTokens, 0);
  const cacheWrite = num(inputDetails?.cacheWriteTokens, 0);
  const reasoning = outputDetails?.reasoningTokens;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    ...(typeof reasoning === 'number' && Number.isFinite(reasoning) ? { reasoning } : {}),
    totalTokens: num(value.totalTokens, input + output + cacheRead + cacheWrite),
    cost: { ...ZERO_COST },
  };
}

function modelInfo(message: CherryStoredMessage): { provider: string; model: string } {
  const snapshot = record(message.snapshot);
  const model = record(snapshot?.model);
  let provider = str(model?.provider);
  let modelId = str(model?.id);
  if ((!provider || !modelId) && message.modelId) {
    const at = message.modelId.indexOf('::');
    if (at > 0) {
      provider ??= message.modelId.slice(0, at);
      modelId ??= message.modelId.slice(at + 2);
    } else {
      modelId ??= message.modelId;
    }
  }
  return { provider: provider || 'cherry-studio', model: modelId || 'cherry-studio' };
}

function emptyReplyText(): string {
  return tr('cherry.emptyReply');
}

/** One Cherry assistant message, split where tool calls need their results between them. */
function assistantMessages(message: CherryStoredMessage): Message[] {
  const segments: { content: MessageContent[]; result?: ToolResultMessage }[] = [];
  let content: MessageContent[] = [];
  let errorMessage: string | null = null;
  const { provider, model } = modelInfo(message);

  for (const part of message.parts) {
    const type = part.type;
    if (type === 'text') {
      const text = str(part.text);
      if (text && text.trim()) content.push({ type: 'text', text } satisfies TextContent);
      continue;
    }
    if (type === 'reasoning') {
      const text = str(part.text);
      if (text && text.trim()) content.push({ type: 'thinking', thinking: text } satisfies ThinkingContent);
      continue;
    }
    if (type === 'dynamic-tool' || type.startsWith('tool-')) {
      const toolCallId = str(part.toolCallId) ?? crypto.randomUUID();
      const suffix = type.startsWith('tool-') ? type.slice(5) : '';
      const toolName = str(part.toolName) ?? (suffix || 'tool');
      const call: ToolCall = {
        type: 'toolCall',
        id: toolCallId,
        name: toolName,
        arguments: toolArguments(part.input),
      };
      content.push(call);
      const state = str(part.state);
      const partError = str(part.errorText);
      const hasOutput = Object.hasOwn(part, 'output') && part.output !== undefined;
      const isError = state === 'output-error' || state === 'output-denied' || (partError !== null && !hasOutput);
      let resultText: string;
      if (isError) resultText = partError ?? outputText(part.output) ?? tr('cherry.toolFailed');
      else if (hasOutput) resultText = outputText(part.output);
      else resultText = tr('cherry.noResult');
      const result: ToolResultMessage = {
        role: 'toolResult',
        toolCallId,
        toolName,
        content: [{ type: 'text', text: resultText || tr('cherry.noResult') } satisfies TextContent],
        isError,
        timestamp: message.updatedAt,
      };
      segments.push({ content, result });
      content = [];
      continue;
    }
    if (type === 'data-code') {
      const data = record(part.data);
      const code = str(data?.content) ?? str(part.content);
      if (code) {
        const language = str(data?.language) ?? '';
        content.push({ type: 'text', text: `\`\`\`${language}\n${code}\n\`\`\`` } satisfies TextContent);
      }
      continue;
    }
    if (type === 'data-error') {
      const data = record(part.data);
      const text = str(data?.message) ?? str(data?.name);
      if (text) {
        errorMessage = text;
        content.push({ type: 'text', text: `> ${tr('cherry.errorNote', { message: text })}` } satisfies TextContent);
      }
      continue;
    }
    if (type === 'data-translation') {
      const text = str(record(part.data)?.content);
      if (text && text.trim()) content.push({ type: 'text', text } satisfies TextContent);
      continue;
    }
    if (type === 'data-compact') {
      const data = record(part.data);
      const text = str(data?.compactedContent) ?? str(data?.content);
      if (text && text.trim()) content.push({ type: 'text', text } satisfies TextContent);
      continue;
    }
    if (type === 'file') {
      const name = str(part.filename) ?? str(part.name) ?? tr('cherry.file');
      content.push({ type: 'text', text: tr('cherry.fileNote', { name }) } satisfies TextContent);
      continue;
    }
    // data-video, data-agent-task-event, data-knowledge-scope, data-clear, data-retry,
    // data-compaction-anchor, data-conversation-reset and unknown parts are internal state.
  }

  if (content.length > 0 || segments.length === 0) {
    segments.push({ content: content.length > 0 ? content : [{ type: 'text', text: emptyReplyText() }] });
  }

  const messages: Message[] = [];
  const lastIndex = segments.length - 1;
  segments.forEach((segment, index) => {
    const isLast = index === lastIndex;
    const assistant: AssistantMessage = {
      role: 'assistant',
      content: segment.content,
      api: 'openai-completions',
      provider,
      model,
      usage: index === 0 ? usageOf(message.stats) : zeroUsage(),
      stopReason: segment.result ? 'toolUse' : isLast && message.status === 'error' ? 'error' : 'stop',
      ...(isLast && message.status === 'error' && errorMessage ? { errorMessage } : {}),
      timestamp: message.createdAt,
    };
    messages.push(assistant);
    if (segment.result) messages.push(segment.result);
  });
  return messages;
}

interface AttachmentSink {
  save(name: string, bytes: Buffer): string;
}

function sessionFiles(folder: string): AttachmentSink {
  return {
    save(name, bytes) {
      const dir = path.join(folder, 'files');
      fs.mkdirSync(dir, { recursive: true });
      const clean = safeName(name, tr('cherry.attachment'));
      const file = path.join(dir, clean === '.' || clean === '..' ? `file-${crypto.randomUUID()}` : clean);
      fs.writeFileSync(file, bytes);
      return file;
    },
  };
}

function extensionOf(entry: CherryFileEntry): string {
  return (entry.ext ?? '').trim().replace(/^\./, '').toLowerCase();
}

function displayName(entry: CherryFileEntry): string {
  const ext = extensionOf(entry);
  return ext && !entry.name.toLowerCase().endsWith(`.${ext}`) ? `${entry.name}.${ext}` : entry.name;
}

async function attachmentsFor(
  entries: CherryFileEntry[],
  archive: CherryArchive,
  files: AttachmentSink,
): Promise<Attachment[]> {
  const attachments: Attachment[] = [];
  for (const entry of entries.slice(0, LIMITS.count)) {
    if (entry.origin !== 'internal') continue;
    const ext = extensionOf(entry);
    const relative = `${CHERRY_FILES_DIR}/${entry.id}${ext ? `.${ext}` : ''}`;
    const bytes = archive.readDataFile(relative);
    if (!bytes?.length || bytes.length > LIMITS.fileBytes) continue;
    const name = safeName(displayName(entry), tr('cherry.attachment'));
    if (IMAGE_EXTENSIONS.has(ext)) {
      const image = await prepareStoredImage(bytes);
      if (image) {
        attachments.push({
          id: entry.id,
          kind: 'image',
          name,
          mimeType: image.mimeType,
          size: bytes.length,
          data: image.data,
        });
        continue;
      }
    }
    attachments.push({
      id: entry.id,
      kind: 'file',
      name,
      mimeType: MIME_BY_EXTENSION[ext] ?? 'application/octet-stream',
      size: bytes.length,
      path: files.save(`${entry.id}-${name}`, bytes),
    });
  }
  return attachments;
}

async function userMessage(
  message: CherryStoredMessage,
  entries: CherryFileEntry[],
  archive: CherryArchive,
  files: AttachmentSink,
): Promise<Message | null> {
  const text = message.parts
    .filter((part) => part.type === 'text')
    .map((part) => str(part.text) ?? '')
    .filter((part) => part.trim())
    .join('\n')
    .trim();
  const attachments = await attachmentsFor(entries, archive, files);
  if (!text && attachments.length === 0) return null;
  const built = buildMessage({ text, attachments });
  return {
    role: 'user',
    content: built.images.length ? [{ type: 'text', text: built.message }, ...built.images] : built.message,
    timestamp: message.createdAt,
  };
}

async function toMessages(
  conversation: CherryConversation,
  archive: CherryArchive,
  files: AttachmentSink,
): Promise<Message[]> {
  const messages: Message[] = [];
  for (const message of conversation.messages) {
    if (message.role === 'user') {
      const converted = await userMessage(message, conversation.attachments.get(message.id) ?? [], archive, files);
      if (converted) messages.push(converted);
    } else if (message.role === 'assistant') {
      messages.push(...assistantMessages(message));
    }
  }
  return messages;
}

// ------------------------------------------------------------ writing the sessions

export interface CherryImportedChat {
  sourceId: string;
  title: string;
  pinned: boolean;
  /** The conversation's own folder: its cwd, its session file and its saved uploads. */
  cwd: string;
  sessionFile: string;
  createdAt: number;
  updatedAt: number;
}

export interface CherryImportOptions {
  /** Backup zip or a direct copy of cherrystudio.sqlite. */
  path: string;
  /** Source ids to import; empty means all of them. */
  ids: string[];
  /** Folder the per-conversation folders go under. */
  rootDir: string;
  /** Called after each conversation is written, for the progress line. */
  onProgress?(done: number, total: number): void;
}

function allSourceIds(db: DatabaseSync, tables: Set<string>): string[] {
  const ids: string[] = [];
  if (tables.has('topic')) {
    for (const row of selectRows(db, 'SELECT id, deleted_at FROM topic')) {
      if (isDeleted(row)) continue;
      const id = str(row.id);
      if (id) ids.push(cherrySourceId('topic', id));
    }
  }
  if (tables.has('agent_session')) {
    for (const row of selectRows(db, 'SELECT id, deleted_at FROM agent_session')) {
      if (isDeleted(row)) continue;
      const id = str(row.id);
      if (id) ids.push(cherrySourceId('agent', id));
    }
  }
  return ids;
}

/** Convert the selected conversations into pi session files. Nothing is registered in the sidebar here. */
export async function importCherryChats(opts: CherryImportOptions): Promise<CherryImportedChat[]> {
  const archive = openCherryArchive(opts.path);
  try {
    const db = openDatabase(archive.dbPath);
    try {
      const tables = tableSet(db);
      if (!tables.has('topic') && !tables.has('agent_session')) throw new Error(tr('cherry.notCherryDatabase'));
      const pins = readPins(db, tables);
      const wanted = opts.ids.length ? opts.ids : allSourceIds(db, tables);
      const imported: CherryImportedChat[] = [];
      let done = 0;
      for (const sourceId of wanted) {
        const ref = parseCherrySourceId(sourceId);
        if (!ref) throw new Error(tr('cherry.badChatId'));
        const conversation =
          ref.kind === 'topic'
            ? readTopicConversation(db, tables, pins, ref.id)
            : readAgentConversation(db, tables, pins, ref.id);
        if (!conversation) {
          done += 1;
          opts.onProgress?.(done, wanted.length);
          continue;
        }
        const folder = path.join(opts.rootDir, crypto.randomUUID());
        fs.mkdirSync(folder, { recursive: true });
        const files = sessionFiles(folder);
        const messages = await toMessages(conversation, archive, files);
        const manager = SessionManager.create(folder, folder);
        manager.appendSessionInfo(conversation.title);
        for (const message of messages) manager.appendMessage(message);
        const sessionFile = manager.getSessionFile();
        if (!sessionFile) throw new Error(tr('cherry.writeFailed'));
        imported.push({
          sourceId: conversation.sourceId,
          title: conversation.title,
          pinned: conversation.pinned,
          cwd: folder,
          sessionFile,
          createdAt: conversation.createdAt,
          updatedAt: conversation.updatedAt,
        });
        done += 1;
        opts.onProgress?.(done, wanted.length);
        // Rendering an image is CPU-bound: yield so the host still answers while a large import runs.
        await new Promise((resolve) => setImmediate(resolve));
      }
      return imported;
    } finally {
      db.close();
    }
  } finally {
    archive.close();
  }
}
