/** Knowledge bases: local sources, hybrid BM25 + Qwen3 vector search. */
import { join } from 'node:path';
import { KB_MODEL_APPROX_BYTES, KB_MODEL_DTYPE, KB_MODEL_ID, KB_MODEL_NAME, KB_VECTOR_DIM } from '@shared/knowledge';

export { KB_MODEL_DTYPE, KB_MODEL_ID, KB_MODEL_NAME, KB_VECTOR_DIM };
/** Older name for the weight precision; kept as one constant. */
export const KB_DTYPE = KB_MODEL_DTYPE;

/** Qwen3-Embedding is asymmetric: queries carry an instruction, documents do not. */
export const KB_QUERY_INSTRUCTION = 'Given a web search query, retrieve relevant passages that answer the query';

/** Files the runtime loads for the q8 build, in download order. */
export const KB_MODEL_FILES = [
  'config.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'onnx/model_quantized.onnx',
] as const;

/** A partial ONNX file must never be mistaken for usable weights. */
export const KB_MIN_ONNX_BYTES = 100 * 1024 * 1024;

/** Bytes a complete q8 model takes; shown while it downloads. */
export const KB_MODEL_TOTAL_BYTES = KB_MODEL_APPROX_BYTES;

/** Mirrors tried in order. hf-mirror first: it is reachable from mainland China. */
export const KB_MODEL_MIRRORS = ['https://hf-mirror.com', 'https://huggingface.co'];

/** Parallel HTTP ranges for the weights download. */
export const KB_DOWNLOAD_CONNECTIONS = 4;
/** Files below this size are fetched with a single request. */
export const KB_MULTIPART_MIN_BYTES = 8 * 1024 * 1024;

/** Context the tokenizer keeps; longer chunks are truncated. */
export const KB_MAX_TOKENS = 1024;
/** Most chunks one embedding batch may hold; short chunks pack up to this cap. */
export const KB_EMBED_BATCH = 16;
/**
 * Padded tokens (batch size × longest sequence) one embedding forward pass may process.
 * 4 × 1024 tokens keeps the measured peak around 4 GB; 8+ full chunks can exhaust memory
 * and crash onnxruntime with SIGTRAP.
 */
export const KB_EMBED_TOKEN_BUDGET = KB_MAX_TOKENS * 4;
/** A text source bigger than this is skipped (PDFs and DOCX have their own cap). */
export const KB_MAX_TEXT_BYTES = 500_000;
/** Extracted documents are capped too, so one huge PDF cannot exhaust memory. */
export const KB_MAX_DOC_BYTES = 20_000_000;
/** Extracted text is capped as well: chunking runs in the host, not in the embed worker. */
export const KB_MAX_EXTRACTED_CHARS = 2_000_000;
/** Per-file note when extraction stopped at the character cap. */
export const KB_TRUNCATED_TEXT_ERROR = 'Text truncated; only the first part was indexed';
/** How many files one base may index; keeps a mistaken source from running for hours. */
export const KB_MAX_FILES = 5_000;
/** Chunks produced before chunking yields to the event loop. */
export const KB_CHUNK_YIELD_EVERY = 64;
/** Progress events are coalesced to at most one push per interval per base/kind. */
export const KB_PROGRESS_INTERVAL_MS = 150;
/** Idle time before the embedding child process exits and releases the model. */
export const KB_EMBED_IDLE_MS = 60_000;
/** A cancelled batch that has not answered by then is abandoned by restarting the worker. */
export const KB_EMBED_CANCEL_GRACE_MS = 5_000;
/** Most recently used base indexes kept in memory by search. */
export const KB_SEARCH_CACHE_BASES = 4;

export const KB_DIR_NAME = 'knowledge';
/** Imported copies live here, one folder per base. */
export const KB_RAW_DIR = 'raw';
export const KB_REGISTRY_FILE = 'index.json';
/** Lightweight per-base metadata (files, settings, model) read without the index data. */
export const KB_META_FILE = 'meta.json';
export const KB_CHUNKS_FILE = 'chunks.json';
export const KB_VECTORS_FILE = 'vectors.bin';
/** Current index storage version (version 2 kept files and chunks in one file). */
export const KB_INDEX_VERSION = 3;

/** Directories never walked, even when a source folder contains them. */
export const KB_SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  'dist',
  'build',
  'out',
  'target',
  '.next',
  '.nuxt',
  '.cache',
  '__pycache__',
  '.venv',
  'venv',
  '.idea',
  '.vscode',
]);

/** Text-ish sources a knowledge base may index. */
export const KB_TEXT_EXTS = new Set([
  '.md',
  '.mdx',
  '.txt',
  '.rst',
  '.org',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.vue',
  '.svelte',
  '.astro',
  '.py',
  '.rs',
  '.go',
  '.java',
  '.kt',
  '.kts',
  '.scala',
  '.rb',
  '.php',
  '.pl',
  '.lua',
  '.c',
  '.cc',
  '.cpp',
  '.cxx',
  '.h',
  '.hpp',
  '.hxx',
  '.cs',
  '.fs',
  '.swift',
  '.m',
  '.mm',
  '.css',
  '.scss',
  '.sass',
  '.less',
  '.html',
  '.htm',
  '.json',
  '.jsonc',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.xml',
  '.csv',
  '.tsv',
  '.sh',
  '.bash',
  '.zsh',
  '.fish',
  '.ps1',
  '.sql',
  '.graphql',
  '.gql',
  '.proto',
  '.dockerfile',
  '.tf',
  '.hcl',
]);

/** Documents that need an extractor rather than a UTF-8 read. */
export const KB_DOC_EXTS = new Set(['.pdf', '.docx']);

/** Storage for one knowledge base's chunks and vectors. */
export function kbDataDir(root: string, id: string): string {
  return join(root, KB_DIR_NAME, id);
}

/** The base's own copies of imported files. Indexing never reads outside it. */
export function kbRawDir(root: string, id: string): string {
  return join(kbDataDir(root, id), KB_RAW_DIR);
}

/** The shared model cache (outside node_modules so reinstalls keep it). */
export function kbModelDir(root: string): string {
  return join(root, KB_DIR_NAME, 'models', KB_MODEL_ID);
}

/** Transformers.js cache root: <cache>/<model-id>/<file>. */
export function kbModelCacheRoot(root: string): string {
  return join(root, KB_DIR_NAME, 'models');
}
