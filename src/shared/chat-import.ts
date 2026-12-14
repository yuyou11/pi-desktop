/** One conversation row any chat-history import picker can show. */
export interface ChatImportChatSummary {
  /** Source-specific id; importing twice keeps it from happening. */
  id: string;
  title: string;
  /** Last activity, in milliseconds. */
  updatedAt: number;
  messages: number;
  attachments: number;
  pinned: boolean;
  /** Source-specific label, e.g. Cherry Studio's agent sessions; omitted for ordinary chats. */
  kind?: string;
  /** Already in the sidebar: the picker shows it as imported instead of offering it again. */
  imported?: boolean;
}

export const CHAT_IMPORT_SOURCES = ['deepseek', 'cherry'] as const;
export type ChatImportSource = (typeof CHAT_IMPORT_SOURCES)[number];
