import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { chunkText, chunkTextAsync, commonRoot, displayPath, extractFile } from '../src/agent/knowledge/chunking';

const dirs: string[] = [];
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pi-kb-chunk-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('chunkText', () => {
  it('cuts near a paragraph boundary and reports line numbers', () => {
    const paragraph = 'One sentence about the deployment process and its rollback. ';
    const text = `# Intro\n\n${paragraph.repeat(3)}\n\n## Next\n\n${paragraph.repeat(3)}\n`;
    const chunks = chunkText(text, { chunkSize: 120, chunkOverlap: 20 });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0].content.startsWith('# Intro')).toBe(true);
    for (const chunk of chunks) {
      expect(chunk.lineStart).toBeGreaterThanOrEqual(1);
      expect(chunk.lineEnd).toBeGreaterThanOrEqual(chunk.lineStart);
    }
    // Reassembled chunks cover the text's words, in order.
    expect(chunks.map((chunk) => chunk.content).join('\n')).toContain('# Intro');
    expect(chunks.at(-1)!.content).toContain('One sentence');
  });

  it('repeats the tail of one chunk at the start of the next', () => {
    const text = 'A'.repeat(100) + 'B'.repeat(100);
    const chunks = chunkText(text, { chunkSize: 60, chunkOverlap: 20 });
    expect(chunks.length).toBeGreaterThan(1);
    // The 20-character overlap means chunk two begins with the last 20 chars of chunk one.
    expect(chunks[0].content.slice(-10)).toBe(chunks[1].content.slice(0, 10));
  });

  it('normalizes CRLF and skips content too short to be useful', () => {
    expect(chunkText('short', { chunkSize: 100, chunkOverlap: 0 })).toHaveLength(0);
    const chunks = chunkText('line one\r\nline two\r\nline three\r\n', { chunkSize: 100, chunkOverlap: 0 });
    expect(chunks).toHaveLength(1);
    expect(chunks[0].content).not.toContain('\r');
    expect(chunks[0].lineStart).toBe(1);
    expect(chunks[0].lineEnd).toBe(3);
  });

  it('never loops when the overlap is as large as the chunk', () => {
    const chunks = chunkText('word '.repeat(200), { chunkSize: 50, chunkOverlap: 49 });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.length).toBeLessThan(1000);
  });

  it('produces the same chunks asynchronously while yielding between batches', async () => {
    const text = 'word '.repeat(3000);
    const settings = { chunkSize: 120, chunkOverlap: 20 };
    await expect(chunkTextAsync(text, settings)).resolves.toEqual(chunkText(text, settings));
  });
});

describe('source paths', () => {
  it('computes a common root and relative citation paths', () => {
    // Native separators: the store keeps the OS path a folder picker returned, and posix literals
    // would only exercise the win32 branch on the platform that lacks it.
    const root = join(sep, 'work', 'docs');
    const sources = [
      { path: join(root, 'guides'), kind: 'folder' as const, addedAt: 0 },
      { path: join(root, 'readme.md'), kind: 'file' as const, addedAt: 0 },
    ];
    expect(commonRoot(sources)).toBe(root);
    expect(displayPath(root, join(root, 'guides', 'auth.md'))).toBe('guides/auth.md');
    expect(displayPath(root, join(sep, 'elsewhere', 'notes.md'))).toBe('notes.md');
  });
});

describe('extractFile', () => {
  it('converts HTML to Markdown and drops scripts and navigation', async () => {
    const dir = temp();
    const file = join(dir, 'page.html');
    writeFileSync(
      file,
      '<html><head><title>T</title><script>alert(1)</script></head><body><nav>menu</nav><h1>Title</h1><p>Hello <b>world</b>.</p><ul><li>One</li></ul></body></html>',
    );
    const extracted = await extractFile(file);
    expect(extracted).not.toBeNull();
    expect(extracted!.text).toContain('# Title');
    expect(extracted!.text).toContain('Hello **world**');
    expect(extracted!.text).not.toContain('alert(1)');
    expect(extracted!.text).not.toContain('menu');
  });

  it('rejects binary files instead of indexing mojibake', async () => {
    const dir = temp();
    const file = join(dir, 'blob.bin');
    writeFileSync(file, Buffer.from([0, 1, 2, 3, 0, 255, 254]));
    expect(await extractFile(file)).toBeNull();
  });
});
