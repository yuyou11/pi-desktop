import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import type { KnowledgeSettings, KnowledgeSource } from '@shared/knowledge';
import {
  KB_CHUNK_YIELD_EVERY,
  KB_DOC_EXTS,
  KB_MAX_EXTRACTED_CHARS,
  KB_MAX_DOC_BYTES,
  KB_MAX_FILES,
  KB_MAX_TEXT_BYTES,
  KB_SKIP_DIRS,
  KB_TEXT_EXTS,
} from './constants';

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

export function sha256Bytes(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex').slice(0, 16);
}

export interface RawChunk {
  content: string;
  lineStart: number;
  lineEnd: number;
}

/** Separators tried in order when a chunk has to end before its hard limit. */
const CHUNK_SEPARATORS = ['\n\n', '\n', '。', '！', '？', '. ', '! ', '? ', '；', '; ', '，', ', ', ' '];

function lineIndex(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) if (text[i] === '\n') starts.push(i + 1);
  return starts;
}

/** 1-based line containing a character offset. */
function lineAt(starts: number[], offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

/**
 * Split text into character-sized chunks, preferring a paragraph or sentence
 * boundary near the end. `lineStart`/`lineEnd` point into the original text, so
 * a hit can be cited as `path:line-line`.
 */
function* chunkTextSteps(
  text: string,
  settings: Pick<KnowledgeSettings, 'chunkSize' | 'chunkOverlap'>,
): Generator<RawChunk> {
  const normalized = text.replace(/\r\n?/g, '\n');
  if (normalized.trim().length === 0) return;
  const size = Math.max(1, Math.floor(settings.chunkSize));
  const overlap = Math.max(0, Math.min(Math.floor(settings.chunkOverlap), size - 1));
  const starts = lineIndex(normalized);
  let start = 0;

  while (start < normalized.length) {
    let end = Math.min(start + size, normalized.length);
    if (end < normalized.length) {
      const earliest = start + Math.floor(size * 0.6);
      // lastIndexOf has no lower bound, so search the bounded window instead
      // of scanning the whole prefix for every separator.
      const window = normalized.slice(earliest, end);
      for (const separator of CHUNK_SEPARATORS) {
        const at = window.lastIndexOf(separator);
        if (at >= 0) {
          end = earliest + at + separator.length;
          break;
        }
      }
    }
    if (end <= start) end = Math.min(start + size, normalized.length);

    const raw = normalized.slice(start, end);
    const content = raw.trim();
    if (content.length >= 20) {
      const leading = raw.length - raw.trimStart().length;
      yield {
        content,
        lineStart: lineAt(starts, start + leading),
        // The last character of the trimmed content, not the trailing newline.
        lineEnd: lineAt(starts, Math.max(start + leading, end - 1)),
      };
    }

    if (end >= normalized.length) break;
    const next = end - overlap;
    start = next > start ? next : end;
  }
}

export function chunkText(text: string, settings: Pick<KnowledgeSettings, 'chunkSize' | 'chunkOverlap'>): RawChunk[] {
  return [...chunkTextSteps(text, settings)];
}

/** Chunking yields between stretches so a large document does not freeze the host's event loop. */
export async function chunkTextAsync(
  text: string,
  settings: Pick<KnowledgeSettings, 'chunkSize' | 'chunkOverlap'>,
  opts: { signal?: AbortSignal } = {},
): Promise<RawChunk[]> {
  const chunks: RawChunk[] = [];
  let produced = 0;
  for (const chunk of chunkTextSteps(text, settings)) {
    chunks.push(chunk);
    produced += 1;
    if (produced % KB_CHUNK_YIELD_EVERY === 0) {
      if (opts.signal?.aborted) throw new Error('aborted');
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
  if (opts.signal?.aborted) throw new Error('aborted');
  return chunks;
}

/** True when a file is one this base can index. */
export function isIndexableFile(path: string): boolean {
  const name = basename(path);
  if (name === 'Dockerfile' || name === 'Makefile') return true;
  const ext = extname(name).toLowerCase();
  return KB_TEXT_EXTS.has(ext) || KB_DOC_EXTS.has(ext);
}

export interface CollectedFiles {
  files: string[];
  /** The file cap stopped the walk; the base indexes what it found. */
  truncated: boolean;
  /** Sources that no longer exist. */
  missing: string[];
}

/** Walk every source for indexable files, skipping build output and hidden folders. */
export async function collectSourceFiles(
  sources: KnowledgeSource[],
  excluded: string[] = [],
  /** Root source paths are relative to; omit for absolute sources (import planning, tests). */
  root = '',
): Promise<CollectedFiles> {
  const found = new Set<string>();
  const blocked = new Set(excluded.map((path) => path));
  const missing: string[] = [];
  let truncated = false;

  const add = (path: string) => {
    if (blocked.has(path)) return true;
    if (found.size >= KB_MAX_FILES) {
      truncated = true;
      return false;
    }
    found.add(path);
    return true;
  };

  const walk = async (dir: string) => {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (truncated) return;
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || KB_SKIP_DIRS.has(entry.name)) continue;
        await walk(path);
        continue;
      }
      if (!entry.isFile() || !isIndexableFile(path)) continue;
      if (!add(path)) return;
    }
  };

  for (const source of sources) {
    const path = root ? join(root, source.path) : source.path;
    let info;
    try {
      info = await fs.stat(path);
    } catch {
      missing.push(source.path);
      continue;
    }
    if (info.isDirectory()) await walk(path);
    else if (info.isFile() && isIndexableFile(path)) add(path);
  }

  return { files: [...found].sort(), truncated, missing };
}

/** The deepest folder every source lives in; citations are relative to it. */
export function commonRoot(sources: KnowledgeSource[]): string {
  if (sources.length === 0) return '';
  const roots = sources.map((source) => (source.kind === 'folder' ? source.path : dirname(source.path)));
  if (roots.length === 1) return roots[0];
  const split = roots.map((root) => root.split(sep).filter(Boolean));
  const first = split[0];
  let length = first.length;
  for (const parts of split.slice(1)) {
    length = Math.min(length, parts.length);
    for (let i = 0; i < length; i += 1) {
      if (parts[i] !== first[i]) {
        length = i;
        break;
      }
    }
  }
  return sep + first.slice(0, length).join(sep);
}

/** Display path used in citations and the detail list. */
export function displayPath(root: string, file: string): string {
  if (!root) return basename(file);
  const rel = relative(root, file);
  if (!rel || rel.startsWith('..')) return basename(file);
  return rel.split(sep).join('/');
}

export interface ExtractedFile {
  text: string;
  /** Hash of the source bytes for documents, of the text for plain files. */
  hash: string;
  size: number;
  /** The extractor returned more than the character cap and the tail was dropped. */
  truncated?: boolean;
}

function capText(text: string): { text: string; truncated: boolean } {
  if (text.length <= KB_MAX_EXTRACTED_CHARS) return { text, truncated: false };
  return { text: text.slice(0, KB_MAX_EXTRACTED_CHARS), truncated: true };
}

/** pdf.js and friends can be loud about fonts; keep those warnings out of the host log. */
const RESET_LOG = /^(Warning|Info|Deprecated API usage):/;
async function quietPdfjs<T>(fn: () => Promise<T>): Promise<T> {
  const original = console.log;
  console.log = (...args: unknown[]) => {
    if (typeof args[0] === 'string' && RESET_LOG.test(args[0])) return;
    original(...args);
  };
  try {
    return await fn();
  } finally {
    console.log = original;
  }
}

/**
 * pdf.js decides it is in a browser when `process.versions.electron` is set and
 * `process.type` is not "browser" — which is exactly the utilityProcess. Give it
 * the matrix type and a worker module it can import instead of a DOM Worker.
 */
function pdfjsWorkerSrc(): string | null {
  if (!process.versions.electron || !process.type || process.type === 'browser') return null;
  try {
    const require = createRequire(import.meta.url);
    return pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs')).href;
  } catch {
    return null;
  }
}

async function extractPdf(buffer: Buffer): Promise<string> {
  const globalScope = globalThis as { DOMMatrix?: unknown };
  if (!globalScope.DOMMatrix) {
    try {
      const canvas = (await import('@napi-rs/canvas')) as { DOMMatrix?: unknown };
      if (canvas.DOMMatrix) globalScope.DOMMatrix = canvas.DOMMatrix;
    } catch {
      // pdf.js falls back to its own implementation when it can.
    }
  }
  const { PDFParse } = await import('pdf-parse');
  const workerSrc = pdfjsWorkerSrc();
  if (workerSrc) PDFParse.setWorker(workerSrc);
  const parser = new PDFParse({ data: buffer });
  try {
    const result = await quietPdfjs(() => parser.getText());
    return result.text ?? '';
  } finally {
    await parser.destroy();
  }
}

async function extractDocx(buffer: Buffer): Promise<string> {
  const mammoth = await import('mammoth');
  const result = await mammoth.extractRawText({ buffer });
  return result.value ?? '';
}

async function extractHtml(text: string): Promise<string> {
  const { default: TurndownService } = await import('turndown');
  const turndown = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    blankReplacement: (_content, node) => ((node as { tagName?: string }).tagName === 'BR' ? '\n' : ''),
  });
  turndown.remove(['script', 'style', 'nav', 'footer']);
  return turndown.turndown(text);
}

/**
 * Read a source file as text. PDF and DOCX go through their extractors; HTML is
 * converted to Markdown so headings and lists survive chunking.
 */
export async function extractFile(path: string): Promise<ExtractedFile | null> {
  const ext = extname(path).toLowerCase();
  const info = await fs.stat(path);
  if (info.size === 0) return null;

  if (ext === '.pdf') {
    if (info.size > KB_MAX_DOC_BYTES) return null;
    const buffer = await fs.readFile(path);
    return { ...capText(await extractPdf(buffer)), hash: sha256Bytes(buffer), size: info.size };
  }
  if (ext === '.docx') {
    if (info.size > KB_MAX_DOC_BYTES) return null;
    const buffer = await fs.readFile(path);
    return { ...capText(await extractDocx(buffer)), hash: sha256Bytes(buffer), size: info.size };
  }
  if (info.size > KB_MAX_TEXT_BYTES) return null;

  const text = await fs.readFile(path, 'utf8');
  // Binary files decode into replacement characters or NULs; skip them.
  if (text.includes('\u0000') || text.includes('\uFFFD')) return null;
  if (ext === '.html' || ext === '.htm') {
    return { ...capText(await extractHtml(text)), hash: sha256(text), size: info.size };
  }
  return { ...capText(text), hash: sha256(text), size: info.size };
}
