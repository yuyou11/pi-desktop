// The import's archive reader: a small, bounded ZIP reader for a user-picked export.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ZipReader } from '../src/agent/zip';
import { makeZip } from './zip-builder';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-desktop-zip-'));
const write = (name: string, bytes: Buffer) => {
  const file = path.join(tmp, name);
  fs.writeFileSync(file, bytes);
  return file;
};

describe('zip reader', () => {
  it('reads stored and deflated entries and their names', () => {
    const zip = ZipReader.open(
      write(
        'mixed.zip',
        makeZip([
          { name: 'a.txt', data: Buffer.from('plain') },
          { name: 'deep/b.txt', data: Buffer.from('compressed text '.repeat(50)), deflate: true },
          { name: 'empty.txt', data: Buffer.alloc(0) },
        ]),
      ),
    );
    try {
      expect(zip.names('deep/')).toEqual(['deep/b.txt']);
      expect(zip.text('a.txt')).toBe('plain');
      expect(zip.text('deep/b.txt')).toBe('compressed text '.repeat(50));
      expect(zip.read('empty.txt').length).toBe(0);
      expect(zip.has('missing.txt')).toBe(false);
      expect(zip.read('missing.txt').length).toBe(0);
    } finally {
      zip.close();
    }
  });

  it('skips directory entries and keeps UTF-8 names', () => {
    const zip = ZipReader.open(
      write(
        'names.zip',
        makeZip([
          { name: 'folder/', directory: true },
          { name: 'folder/对话.json', data: Buffer.from('{}') },
        ]),
      ),
    );
    try {
      expect([...zip.entries.keys()]).toEqual(['folder/对话.json']);
      expect(zip.text('folder/对话.json')).toBe('{}');
    } finally {
      zip.close();
    }
  });

  it('refuses what is not a ZIP', () => {
    const notZip = write('not.zip', Buffer.from('definitely not a zip file'));
    expect(() => ZipReader.open(notZip)).toThrow(/end-of-directory/);
    // A refused archive leaves no descriptor open behind it.
    expect(() => ZipReader.open(notZip)).toThrow(/end-of-directory/);
  });

  it('reports an entry that runs past the file instead of returning half of it', () => {
    const bytes = makeZip([{ name: 'a.txt', data: Buffer.from('0123456789'), deflate: true }]);
    // Point the only directory record at a local header that is not in the file at all.
    const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    bytes.writeUInt32LE(bytes.length + 4096, central + 42);
    const zip = ZipReader.open(write('past-end.zip', bytes));
    try {
      expect(() => zip.read('a.txt')).toThrow(/Truncated ZIP/);
    } finally {
      zip.close();
    }
  });
});
