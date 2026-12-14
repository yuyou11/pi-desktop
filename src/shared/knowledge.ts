/** Knowledge bases: local files and folders the model can search, shared by all three processes. */

/** ONNX embedding model, downloaded on first use (never bundled). */
export const KB_MODEL_ID = 'onnx-community/Qwen3-Embedding-0.6B-ONNX';
export const KB_MODEL_NAME = 'Qwen3-Embedding-0.6B';
export const KB_VECTOR_DIM = 1024;
/** q8 weights: the best CPU speed/quality tradeoff, about 614 MB. */
export const KB_MODEL_DTYPE = 'q8';
export const KB_MODEL_APPROX_BYTES = 614 * 1024 * 1024;

/** Default number of passages a search returns. */
export const KNOWLEDGE_TOP_K = 6;

/** Tool names the knowledge extension registers (also allowlisted for Chat). */
export const KB_SEARCH_TOOL = 'pidesk_kb_search';
export const KB_LIST_TOOL = 'pidesk_kb_list';
/** Write/delete tools are never available in Chat; delete always asks the user. */
export const KB_WRITE_TOOL = 'pidesk_kb_write';
export const KB_DELETE_TOOL = 'pidesk_kb_delete';

/** What an agent may do with a base it has attached: only read, or also add/replace files. */
export const KNOWLEDGE_AGENT_ACCESS = ['read', 'write'] as const;
export type KnowledgeAgentAccess = (typeof KNOWLEDGE_AGENT_ACCESS)[number];

/** A source is either one file or a folder, copied into the base's own folder. */
export type KnowledgeSourceKind = 'file' | 'folder';

/** What the picker selected: an external path that will be copied into the base. */
export interface KnowledgeImport {
  path: string;
  kind: KnowledgeSourceKind;
}

export interface KnowledgeSource {
  /** Path inside the base's managed `raw/` folder, relative and POSIX-separated. */
  path: string;
  /** The external path this was imported from, for display only. */
  origin?: string;
  kind: KnowledgeSourceKind;
  addedAt: number;
}

/**
 * Per-base knobs, Cherry Studio style: chunks are cut by character count with an
 * overlap, and retrieval asks for `topK` passages above `minScore`.
 */
export interface KnowledgeSettings {
  /** Target chunk size in characters. */
  chunkSize: number;
  /** Characters repeated between neighbouring chunks. */
  chunkOverlap: number;
  /** Passages a search returns. */
  topK: number;
  /** Hybrid score below which a passage is dropped; 0 keeps everything. */
  minScore: number;
}

export const KNOWLEDGE_SETTINGS_LIMITS = {
  chunkSize: { min: 200, max: 4000, default: 1024 },
  chunkOverlap: { min: 0, max: 1000, default: 200 },
  topK: { min: 1, max: 30, default: KNOWLEDGE_TOP_K },
  minScore: { min: 0, max: 1, default: 0 },
} as const;

/** The settings a new knowledge base starts with. */
export function defaultKnowledgeSettings(): KnowledgeSettings {
  return {
    chunkSize: KNOWLEDGE_SETTINGS_LIMITS.chunkSize.default,
    chunkOverlap: KNOWLEDGE_SETTINGS_LIMITS.chunkOverlap.default,
    topK: KNOWLEDGE_SETTINGS_LIMITS.topK.default,
    minScore: KNOWLEDGE_SETTINGS_LIMITS.minScore.default,
  };
}

export interface KnowledgeBase {
  id: string;
  name: string;
  sources: KnowledgeSource[];
  /** Files the user removed from an indexed folder; the folder keeps being watched. */
  excluded: string[];
  createdAt: number;
  updatedAt: number;
  lastIndexedAt: number | null;
  /** Files that produced at least one chunk in the last run. */
  fileCount: number;
  chunkCount: number;
  model: string | null;
  dim: number | null;
  settings: KnowledgeSettings;
  /** The user's switch for this base: agents always read, but only write when this is 'write'. */
  agentAccess: KnowledgeAgentAccess;
  /** Last indexing error, so the manager page can explain a failed run. */
  error?: string | null;
  /** An index rebuild is running right now. */
  indexing?: boolean;
}

/** One indexed file, as the base's detail view lists it. */
export interface KnowledgeFile {
  /** Display path inside the base, used in citations. */
  path: string;
  /** Absolute source file. */
  source: string;
  size: number;
  chunks: number;
  indexedAt: number;
  error?: string;
}

export interface KnowledgeBaseDetail {
  base: KnowledgeBase;
  files: KnowledgeFile[];
}

/** One row of the base's file browser. */
export interface KnowledgeEntry {
  name: string;
  /** Path relative to the base's raw/ folder, POSIX-separated. */
  path: string;
  kind: 'file' | 'folder';
  size?: number;
  chunks?: number;
  error?: string;
}

/** One directory of the base's raw/ folder. */
export interface KnowledgeDirectory {
  /** Current directory relative to raw/; '' is the root. */
  path: string;
  /** The parent directory, or null at the root. */
  parent: string | null;
  entries: KnowledgeEntry[];
}

/** A file the current index run is reading or embedding. */
export interface KnowledgeFileProgress {
  path: string;
  /** 0-100: reading counts as the first 10%, embedding the rest. */
  percent: number;
}

/** One retrieved passage. */
export interface KnowledgeHit {
  kbId: string;
  kbName: string;
  /** Display path inside the base. */
  file: string;
  lineStart: number;
  lineEnd: number;
  content: string;
  /** Blended score in 0..1. */
  score: number;
  bm25: number;
  vector: number;
}

export const KNOWLEDGE_PHASES = [
  'copying',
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
  /** Base being indexed or imported; null when the progress is the model download. */
  kbId: string | null;
  kind: 'index' | 'download' | 'import';
  phase: KnowledgePhase;
  done: number;
  total: number;
  file?: string;
  bytesPerSecond?: number;
  connections?: number;
  /** Files being read or embedded right now, for per-file progress in the browser. */
  files?: KnowledgeFileProgress[];
}

export interface KnowledgeModelStatus {
  ready: boolean;
  downloading: boolean;
  bytes: number;
  dir: string;
  missing: string[];
}

/** What the renderer sends to create a base; imports are copied after it exists. */
export interface KnowledgeDraft {
  name: string;
  imports?: KnowledgeImport[];
}

/** Editable fields; absent ones stay as they are. */
export interface KnowledgePatch {
  name?: string;
  settings?: Partial<KnowledgeSettings>;
  agentAccess?: KnowledgeAgentAccess;
}

/** One search request, shared by the page's search test and the host tools. */
export interface KnowledgeSearchRequest {
  ids: string[];
  query: string;
  topK?: number;
  minScore?: number;
  /** Lets the caller cancel a running search instead of waiting for its embedding. */
  searchId?: string;
}
