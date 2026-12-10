/** Knowledge bases: shared shapes for the agent host, main process and renderer. */

export interface KnowledgeBase {
  id: string;
  name: string;
  path: string;
  createdAt: number;
  updatedAt: number;
  lastIndexedAt: number | null;
  fileCount: number;
  chunkCount: number;
  model: string | null;
  dim: number | null;
  /** Last indexing error, so the manager page can explain a failed run. */
  error?: string | null;
  /** A rebuild is running right now. */
  indexing?: boolean;
}

export const KNOWLEDGE_PHASES = [
  'walking',
  'reading',
  'embedding',
  'saving',
  'downloading',
  'assembling',
] as const;
export type KnowledgePhase = (typeof KNOWLEDGE_PHASES)[number];

/** Ephemeral progress: indexing one base or downloading the shared model. */
export interface KnowledgeProgress {
  /** Base being indexed; null when the progress is the model download. */
  kbId: string | null;
  kind: 'index' | 'download';
  phase: KnowledgePhase;
  done: number;
  total: number;
  file?: string;
  bytesPerSecond?: number;
  connections?: number;
}

export interface KnowledgeModelStatus {
  ready: boolean;
  downloading: boolean;
  bytes: number;
  dir: string;
  missing: string[];
}

/** How many chunks a knowledge search returns by default. */
export const KNOWLEDGE_TOP_K = 6;

/** Tool names the knowledge extension registers (also allowlisted for Chat). */
export const KB_SEARCH_TOOL = 'pidesk_kb_search';
export const KB_LIST_TOOL = 'pidesk_kb_list';
