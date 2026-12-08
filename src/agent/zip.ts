// Minimal read-only ZIP support for importing an archive the user picked (a DeepSeek
// chat-history export). Only what an export needs: stored and deflated entries, ZIP64
// when a large archive asks for it, and no writing. Reads go through one descriptor and
// are bounded, so a hand-edited archive cannot make the host allocate without limit.
import fs from 'node:fs';
import zlib from 'node:zlib';

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_SIZE = 22;
const ZIP64_LOCATOR_SIZE = 20;
const CENTRAL_HEADER_SIZE = 46;
const LOCAL_HEADER_SIZE = 30;
/** The comment is at most 64 KiB; the record itself sits just before it. */
const EOCD_SEARCH = EOCD_SIZE + 0xffff;

export const ZIP_METHOD_STORED = 0;
export const ZIP_METHOD_DEFLATE = 8;
/** No single entry of an import may decompress past this; chat exports are far smaller. */
export const MAX_ENTRY_BYTES = 256 * 1024 * 1024;
const MAX_CENTRAL_DIRECTORY_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 200_000;

export interface ZipEntry {
  name: string;
  /** 0 stored, 8 deflated. Anything else is refused when read. */
  method: number;
  compressedSize: number;
  size: number;
  /** Offset of the local file header. */
  offset: number;
}

/** Read exactly `length` bytes at `position`; a shorter file is a truncated archive, not empty data. */
function readAt(file: number, length: number, position: number, what: string) {
  const buffer = Buffer.alloc(length);
  const read = fs.readSync(file, buffer, 0, length, position);
  if (read !== length) throw new Error(`Truncated ZIP: ${what}`);
  return buffer;
}

function need(buffer: Buffer, at: number, length: number, what: string) {
  if (at < 0 || length < 0 || at + length > buffer.length) throw new Error(`Truncated ZIP: ${what}`);
}

function readUInt64(buffer: Buffer, at: number) {
  need(buffer, at, 8, '64-bit field');
  const value = buffer.readBigUInt64LE(at);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('ZIP field exceeds the supported size');
  return Number(value);
}

/** Decode a name: UTF-8 when the entry says so, otherwise the same bytes (exports are ASCII or UTF-8). */
function decodeName(buffer: Buffer, at: number, length: number, utf8: boolean) {
  const bytes = buffer.subarray(at, at + length);
  const name = bytes.toString('utf8');
  // A UTF-8 flagged name must round-trip; an unflagged one falls back to latin1 only when it does not.
  if (utf8 || Buffer.from(name, 'utf8').equals(bytes)) return name;
  return bytes.toString('latin1');
}

interface Directory {
  offset: number;
  size: number;
  count: number;
}

function findDirectory(file: number, totalSize: number): Directory {
  const tailSize = Math.min(totalSize, EOCD_SEARCH);
  const tail = readAt(file, tailSize, totalSize - tailSize, 'end of directory');
  let eocd = -1;
  for (let at = tailSize - EOCD_SIZE; at >= 0; at--) {
    if (tail.readUInt32LE(at) === EOCD_SIGNATURE) {
      eocd = at;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a ZIP archive: no end-of-directory record');
  const count = tail.readUInt16LE(eocd + 10);
  const size = tail.readUInt32LE(eocd + 12);
  const offset = tail.readUInt32LE(eocd + 16);
  if (count !== 0xffff && size !== 0xffffffff && offset !== 0xffffffff) return { offset, size, count };

  // ZIP64: the locator sits immediately before the classic record and points at the real one.
  const locator = eocd - ZIP64_LOCATOR_SIZE;
  if (locator < 0 || tail.readUInt32LE(locator) !== ZIP64_LOCATOR_SIGNATURE)
    throw new Error('Unsupported ZIP: the archive claims ZIP64 but has no locator');
  const zip64Offset = readUInt64(tail, locator + 8);
  const record = readAt(file, 56, zip64Offset, 'ZIP64 record');
  if (record.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) throw new Error('Unsupported ZIP: broken ZIP64 record');
  return { count: readUInt64(record, 32), size: readUInt64(record, 40), offset: readUInt64(record, 48) };
}

function zip64Extra(extra: Buffer, entry: ZipEntry): ZipEntry {
  let at = 0;
  while (at + 4 <= extra.length) {
    const id = extra.readUInt16LE(at);
    const length = extra.readUInt16LE(at + 2);
    const body = extra.subarray(at + 4, at + 4 + length);
    if (id === 0x0001) {
      // Fields appear only for the values that overflowed, in this fixed order.
      let field = 0;
      if (entry.size === 0xffffffff && field + 8 <= body.length) {
        entry.size = readUInt64(body, field);
        field += 8;
      }
      if (entry.compressedSize === 0xffffffff && field + 8 <= body.length) {
        entry.compressedSize = readUInt64(body, field);
        field += 8;
      }
      if (entry.offset === 0xffffffff && field + 8 <= body.length) entry.offset = readUInt64(body, field);
      return entry;
    }
    at += 4 + length;
  }
  return entry;
}

function readDirectory(file: number, directory: Directory): Map<string, ZipEntry> {
  if (directory.size > MAX_CENTRAL_DIRECTORY_BYTES) throw new Error('ZIP directory is too large to import');
  if (directory.count > MAX_ENTRIES) throw new Error('ZIP archive has too many entries to import');
  const buffer = readAt(file, directory.size, directory.offset, 'central directory');
  const entries = new Map<string, ZipEntry>();
  let at = 0;
  for (let i = 0; i < directory.count; i++) {
    need(buffer, at, CENTRAL_HEADER_SIZE, 'central directory entry');
    if (buffer.readUInt32LE(at) !== CENTRAL_SIGNATURE) throw new Error('Unsupported ZIP: broken directory');
    const flags = buffer.readUInt16LE(at + 8);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    need(buffer, at + CENTRAL_HEADER_SIZE, nameLength + extraLength + commentLength, 'directory names');
    const name = decodeName(buffer, at + CENTRAL_HEADER_SIZE, nameLength, (flags & 0x800) !== 0);
    const entry: ZipEntry = {
      name,
      method: buffer.readUInt16LE(at + 10),
      compressedSize: buffer.readUInt32LE(at + 20),
      size: buffer.readUInt32LE(at + 24),
      offset: buffer.readUInt32LE(at + 42),
    };
    const extraAt = at + CENTRAL_HEADER_SIZE + nameLength;
    if (entry.size === 0xffffffff || entry.compressedSize === 0xffffffff || entry.offset === 0xffffffff)
      zip64Extra(buffer.subarray(extraAt, extraAt + extraLength), entry);
    // A directory entry is not readable content; only files are kept.
    if (!name.endsWith('/')) entries.set(name, entry);
    at += CENTRAL_HEADER_SIZE + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** A ZIP archive opened for reading one entry at a time. */
export class ZipReader {
  private constructor(
    private readonly file: number,
    readonly entries: Map<string, ZipEntry>,
  ) {}

  static open(path: string): ZipReader {
    const file = fs.openSync(path, 'r');
    try {
      const { size } = fs.fstatSync(file);
      const directory = findDirectory(file, size);
      return new ZipReader(file, readDirectory(file, directory));
    } catch (err) {
      fs.closeSync(file);
      throw err;
    }
  }

  has(name: string) {
    return this.entries.has(name);
  }

  /** Entry names under `prefix`, in archive order. */
  names(prefix: string) {
    return [...this.entries.keys()].filter((name) => name.startsWith(prefix));
  }

  /** The entry's bytes, decompressed. A missing entry reads as empty. */
  read(name: string): Buffer {
    const entry = this.entries.get(name);
    if (!entry) return Buffer.alloc(0);
    if (entry.method !== ZIP_METHOD_STORED && entry.method !== ZIP_METHOD_DEFLATE)
      throw new Error(`Unsupported ZIP compression for ${name}`);
    if (entry.size > MAX_ENTRY_BYTES) throw new Error(`${name} is too large to import`);
    const header = readAt(this.file, LOCAL_HEADER_SIZE, entry.offset, `entry ${name}`);
    if (header.readUInt32LE(0) !== LOCAL_SIGNATURE) throw new Error(`Unsupported ZIP: broken entry ${name}`);
    const dataAt = entry.offset + LOCAL_HEADER_SIZE + header.readUInt16LE(26) + header.readUInt16LE(28);
    const raw = readAt(this.file, entry.compressedSize, dataAt, `entry ${name}`);
    if (entry.method === ZIP_METHOD_STORED) return raw.subarray(0, entry.size);
    const inflated = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, entry.size) });
    if (inflated.length !== entry.size) throw new Error(`ZIP entry ${name} does not match its recorded size`);
    return inflated;
  }

  text(name: string): string {
    return this.read(name).toString('utf8');
  }

  close() {
    fs.closeSync(this.file);
  }
}
