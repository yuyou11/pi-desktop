/** Knowledge bases: local, per-folder, hybrid BM25 + Qwen3 vector search. */
import { join } from 'node:path';

/** ONNX embedding model, downloaded on first use (never bundled). */
export const KB_MODEL_ID = 'onnx-community/Qwen3-Embedding-0.6B-ONNX';
export const KB_VECTOR_DIM = 1024;
export const KB_DTYPE = 'q8';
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

/** Mirrors tried in order. hf-mirror first: it is reachable from mainland China. */
export const KB_MODEL_MIRRORS = ['https://hf-mirror.com', 'https://huggingface.co'];

/** Parallel HTTP ranges for the weights download. */
export const KB_DOWNLOAD_CONNECTIONS = 4;
/** Files below this size are fetched with a single request. */
export const KB_MULTIPART_MIN_BYTES = 8 * 1024 * 1024;

export const KB_CHUNK_LINES = 50;
export const KB_EMBED_BATCH = 16;
export const KB_MAX_TOKENS = 1024;
export const KB_MAX_FILE_BYTES = 500_000;

export const KB_DEFAULT_TOP_K = 6;
export const KB_DEFAULT_ALPHA = 0.4;

export const KB_DIR_NAME = 'knowledge';
export const KB_REGISTRY_FILE = 'index.json';
export const KB_CHUNKS_FILE = 'chunks.json';
export const KB_VECTORS_FILE = 'vectors.bin';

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

/** Storage for one knowledge base's chunks and vectors. */
export function kbDataDir(root: string, id: string): string {
  return join(root, KB_DIR_NAME, id);
}

/** The shared model cache (outside node_modules so reinstalls keep it). */
export function kbModelDir(root: string): string {
  return join(root, KB_DIR_NAME, 'models', KB_MODEL_ID);
}

/** Transformers.js cache root: <cache>/<model-id>/<file>. */
export function kbModelCacheRoot(root: string): string {
  return join(root, KB_DIR_NAME, 'models');
}
