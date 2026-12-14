// Cherry Studio (https://github.com/CherryHQ/cherry-studio) stores its v2 history in
// a SQLite database (`Data/cherrystudio.sqlite`), shipped inside its backup ZIP
// (`cherry-studio.<date>.<host>.<device>.zip`). This module is the contract shared
// by the agent host (which reads that database and converts conversations) and the
// renderer (which lists what the picker can import).

import type { ChatImportChatSummary } from './chat-import';

/** The database inside a Cherry Studio backup archive. */
export const CHERRY_DB_FILE = 'cherrystudio.sqlite';
/** Data/ holds the database and the managed Files/ attachments in a backup. */
export const CHERRY_DATA_DIR = 'Data';
export const CHERRY_FILES_DIR = 'Files';

/** Cherry Studio's ordinary chat topics and its agent sessions. */
export const CHERRY_CHAT_KINDS = ['topic', 'agent'] as const;
export type CherryChatKind = (typeof CHERRY_CHAT_KINDS)[number];

/** The source id a picker row and a session keep, so importing twice does not repeat work. */
export function cherrySourceId(kind: CherryChatKind, id: string): string {
  return `${kind}:${id}`;
}

export function parseCherrySourceId(sourceId: string): { kind: CherryChatKind; id: string } | null {
  const at = sourceId.indexOf(':');
  if (at <= 0) return null;
  const kind = sourceId.slice(0, at);
  const id = sourceId.slice(at + 1);
  if (!(CHERRY_CHAT_KINDS as readonly string[]).includes(kind) || !id) return null;
  return { kind: kind as CherryChatKind, id };
}

export interface CherryExportSummary {
  account: string | null;
  chats: ChatImportChatSummary[];
}

export interface CherryImportRequest {
  /** Backup zip or a direct copy of cherrystudio.sqlite. */
  path: string;
  /** Source ids (`topic:<id>` / `agent:<id>`) to import; empty means every conversation. */
  ids: string[];
}
