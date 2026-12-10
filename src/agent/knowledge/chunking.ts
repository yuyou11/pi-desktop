import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { KB_CHUNK_LINES, KB_MAX_FILE_BYTES, KB_SKIP_DIRS, KB_TEXT_EXTS } from './constants';

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

export interface RawChunk {
  content: string;
  lineStart: number;
  lineEnd: number;
}

/** Split by lines, preferring a blank line near the 50-line boundary. */
export function chunkText(text: string, maxLines = KB_CHUNK_LINES): RawChunk[] {
  const lines = text.split('\n');
  const chunks: RawChunk[] = [];
  let i = 0;
  while (i < lines.length) {
    let end = Math.min(i + maxLines, lines.length);
    for (let j = end - 1; j > i + 10 && j > end - 15; j -= 1) {
      if (lines[j]?.trim() === '') {
        end = j + 1;
        break;
      }
    }
    const content = lines.slice(i, end).join('\n');
    if (content.trim().length > 20) chunks.push({ content, lineStart: i + 1, lineEnd: end });
    i = end;
  }
  return chunks;
}

/** Walk a folder for text-ish files, skipping build output and hidden caches. */
export async function collectIndexableFiles(root: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string) => {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.name !== '.env') continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (KB_SKIP_DIRS.has(entry.name)) continue;
        await walk(path);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = extname(entry.name).toLowerCase();
      const allowed = KB_TEXT_EXTS.has(ext) || entry.name === 'Dockerfile' || entry.name === 'Makefile';
      if (!allowed) continue;
      try {
        const info = await fs.stat(path);
        if (info.size > 0 && info.size <= KB_MAX_FILE_BYTES) found.push(path);
      } catch {
        // vanished between readdir and stat
      }
    }
  };
  await walk(root);
  found.sort();
  return found;
}

export async function extractText(path: string): Promise<string | null> {
  try {
    const info = await fs.stat(path);
    if (info.size === 0 || info.size > KB_MAX_FILE_BYTES) return null;
    const text = await fs.readFile(path, 'utf8');
    // Binary files decode into replacement characters; skip them.
    if (text.includes('\uFFFD')) return null;
    return text;
  } catch {
    return null;
  }
}

/** Display path relative to the knowledge base root. */
export function relativePath(root: string, path: string): string {
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : basename(path);
}
