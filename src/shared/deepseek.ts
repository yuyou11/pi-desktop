// A DeepSeek chat-history export: `deepseek_data-<date>.zip`, written by the DeepSeek app and
// the web account page. Its `manifest.json` names the format version; every conversation is
// one `chat_sessions/<uuid>.json` and its uploads live in `chat_sessions/<uuid>_files/`.
// This module is the contract shared by the agent host (which parses and converts) and the
// renderer (which lists what the picker can import), so neither side re-declares the shape.

export const DEEPSEEK_LOCAL = 'deepseek';
export const DEEPSEEK_MANIFEST_FILE = 'manifest.json';
export const DEEPSEEK_USER_FILE = 'user.json';
export const DEEPSEEK_SESSIONS_DIR = 'chat_sessions/';
export const DEEPSEEK_SESSION_EXTENSION = '.json';
/** The only export layout this build understands. */
export const DEEPSEEK_FORMAT_VERSION = 3;

/** One conversation of the export, as the import picker lists it. */
export interface DeepSeekChatSummary {
  /** The export's own conversation id; importing twice keeps it from happening. */
  id: string;
  title: string;
  /** `updated_at`, in milliseconds. */
  updatedAt: number;
  messages: number;
  /** Uploads (images and files) the conversation refers to. */
  attachments: number;
  pinned: boolean;
  /** Already in the sidebar: the picker shows it as imported instead of offering it again. */
  imported?: boolean;
}

export interface DeepSeekExportSummary {
  formatVersion: number;
  /** The masked account of `user.json` (an email, when it has one). */
  account: string | null;
  chats: DeepSeekChatSummary[];
}

/** Progress of an import: the host reports each conversation it finishes, by title. */
export interface DeepSeekImportProgress {
  done: number;
  total: number;
}

export interface DeepSeekImportRequest {
  zip: string;
  /** Export conversation ids; an empty list means every conversation in the archive. */
  ids: string[];
}
