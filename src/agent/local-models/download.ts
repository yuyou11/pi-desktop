import { createReadStream, createWriteStream, existsSync, renameSync, rmSync, statSync } from 'node:fs';
import { mkdir, open, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

/**
 * Model provisioning for the "no weights in the package" rule.
 *
 * Models are never shipped: they are fetched on first use into the app data
 * folder, with per-file resume, mirror fallback and — for large files —
 * parallel HTTP ranges so a fast link is actually saturated.
 */

export interface ModelSpec {
  files: readonly string[];
  /** Mirrors tried in order; `urlFor` turns one into the URL of a file. */
  mirrors: readonly string[];
  urlFor: (mirror: string, file: string) => string;
  /** Files below this size are treated as missing (a partial download must not look usable). */
  minBytes?: (file: string) => number;
}

export interface ModelStatus {
  ready: boolean;
  dir: string;
  bytes: number;
  missing: string[];
  /** True while a download is running in this process. */
  downloading: boolean;
}

export interface DownloadProgress {
  /** File currently being worked on, e.g. `onnx/model_quantized.onnx`. */
  file: string;
  done: number;
  /** Total bytes of the current file; 0 until the size is known. */
  total: number;
  /** Aggregate bytes/second over a short window. */
  bytesPerSecond: number;
  /** How many parallel range requests are active. */
  connections: number;
  phase: 'downloading' | 'assembling';
}

export interface EnsureOptions {
  onProgress?: (progress: DownloadProgress) => void;
  signal?: AbortSignal;
  /** Parallel range requests for large files (default 4). */
  connections?: number;
  /** Override the spec's mirror list (tests point this at a local server). */
  mirrors?: readonly string[];
  /** Tests shrink this threshold so small fixtures exercise the real code paths. */
  splitThreshold?: number;
}

function fileSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

function isComplete(dir: string, file: string, spec: ModelSpec): boolean {
  const size = fileSize(join(dir, file));
  if (size === 0) return false;
  const min = spec.minBytes?.(file) ?? 0;
  return min <= 0 || size >= min;
}

function missingFiles(dir: string, spec: ModelSpec): string[] {
  return spec.files.filter((file) => !isComplete(dir, file, spec));
}

/** Write with backpressure; listeners are removed per wait so a big download never leaks them. */
function writeChunk(stream: ReturnType<typeof createWriteStream>, chunk: Uint8Array): Promise<void> | true {
  if (stream.write(chunk)) return true;
  return new Promise<void>((resolve, reject) => {
    const done = () => {
      stream.off('drain', done);
      stream.off('error', fail);
      resolve();
    };
    const fail = (err: Error) => {
      stream.off('drain', done);
      stream.off('error', fail);
      reject(err);
    };
    stream.once('drain', done);
    stream.once('error', fail);
  });
}

const active = new Map<string, Promise<ModelStatus>>();
const activeKey = (dir: string) => resolve(dir);

export function isModelReady(dir: string, spec: ModelSpec): boolean {
  return missingFiles(dir, spec).length === 0;
}

export function modelStatus(dir: string, spec: ModelSpec): ModelStatus {
  const missing = missingFiles(dir, spec);
  const bytes = spec.files.reduce((sum, file) => sum + fileSize(join(dir, file)), 0);
  return { ready: missing.length === 0, dir, bytes, missing, downloading: active.has(activeKey(dir)) };
}

/**
 * Download anything missing. Concurrent calls for one directory share one run.
 * Throws only when every mirror failed; callers can then keep working without the model.
 */
export function ensureModel(dir: string, spec: ModelSpec, opts: EnsureOptions = {}): Promise<ModelStatus> {
  const status = modelStatus(dir, spec);
  if (status.ready) return Promise.resolve(status);
  const key = activeKey(dir);
  const running = active.get(key);
  if (running) return running;
  let task: Promise<ModelStatus>;
  task = runEnsure(dir, spec, opts).finally(() => {
    if (active.get(key) === task) active.delete(key);
  });
  active.set(key, task);
  return task;
}

async function runEnsure(dir: string, spec: ModelSpec, opts: EnsureOptions): Promise<ModelStatus> {
  const mirrors = [...new Set((opts.mirrors ?? spec.mirrors).map((m) => m.replace(/\/+$/, '')))];
  const connections = Math.max(1, opts.connections ?? 4);
  const splitThreshold = opts.splitThreshold ?? 8 * 1024 * 1024;
  await mkdir(dir, { recursive: true });

  // One bar for the whole model, not one per file: a small tokenizer file
  // finishing must not reset the readout to 0 before the weights start.
  let grandTotal = 0;
  let completed = 0;
  for (const file of spec.files) {
    const dest = join(dir, file);
    const present = fileSize(dest);
    if (isComplete(dir, file, spec)) {
      grandTotal += present;
      completed += present;
      continue;
    }
    for (const mirror of mirrors) {
      const size = await probeSize(spec.urlFor(mirror, file), opts.signal);
      if (size) {
        grandTotal += size;
        break;
      }
    }
  }

  let speed = 0;
  let lastBytes = 0;
  let lastAt = Date.now();

  const report = (file: string, done: number, total: number, phase: DownloadProgress['phase'] = 'downloading') => {
    const overall = completed + done;
    const overallTotal = grandTotal || total;
    const now = Date.now();
    const dt = now - lastAt;
    if (dt >= 300) {
      const instant = ((overall - lastBytes) * 1000) / dt;
      // Exponential moving average keeps the readout from jumping around.
      speed = speed === 0 ? instant : speed * 0.7 + instant * 0.3;
      lastBytes = overall;
      lastAt = now;
    }
    opts.onProgress?.({
      file,
      done: overall,
      total: overallTotal,
      bytesPerSecond: Math.max(0, speed),
      connections: phase === 'assembling' ? 0 : connections,
      phase,
    });
  };

  for (const file of spec.files) {
    if (isComplete(dir, file, spec)) continue;
    const dest = join(dir, file);

    let lastError: unknown;
    for (const mirror of mirrors) {
      const url = spec.urlFor(mirror, file);
      try {
        await downloadWithFallback(
          url,
          dest,
          connections,
          splitThreshold,
          (done, total, phase) => report(file, done, total, phase),
          opts.signal,
        );
        lastError = undefined;
        break;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') throw err;
        lastError = err;
      }
    }
    if (lastError !== undefined) {
      throw new Error(
        `model download failed for ${file}: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
      );
    }
    completed += fileSize(dest);
  }

  return modelStatus(dir, spec);
}

async function downloadWithFallback(
  url: string,
  dest: string,
  connections: number,
  splitThreshold: number,
  onProgress: (done: number, total: number, phase: DownloadProgress['phase']) => void,
  signal?: AbortSignal,
): Promise<void> {
  const size = await probeSize(url, signal);
  const canSplit = size !== null && size >= splitThreshold && connections > 1;
  if (!canSplit) {
    await downloadSingle(url, dest, onProgress, signal);
    return;
  }
  try {
    await downloadParts(url, dest, size, connections, splitThreshold, onProgress, signal);
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') throw err;
    // Some mirrors reject ranges; fall back to one stream from scratch.
    rmSync(dest, { force: true });
    rmParts(dest);
    await downloadSingle(url, dest, onProgress, signal);
  }
}

async function probeSize(url: string, signal?: AbortSignal): Promise<number | null> {
  try {
    const res = await fetch(url, { method: 'HEAD', redirect: 'follow', signal });
    if (!res.ok) return null;
    const length = Number(res.headers.get('content-length') ?? 0);
    return length > 0 ? length : null;
  } catch {
    return null;
  }
}

async function downloadSingle(
  url: string,
  dest: string,
  onProgress: (done: number, total: number, phase: DownloadProgress['phase']) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(url, { redirect: 'follow', signal });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length') ?? 0);
  const tmp = `${dest}.part`;
  const out = createWriteStream(tmp, { flags: 'w' });
  let done = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      if (signal?.aborted) throw new Error('aborted');
      done += chunk.byteLength;
      await writeChunk(out, chunk);
      onProgress(done, total, 'downloading');
    }
  } finally {
    await new Promise<void>((resolve) => out.end(resolve));
  }
  if (total > 0 && fileSize(tmp) !== total) {
    rmSync(tmp, { force: true });
    throw new Error(`truncated (${fileSize(tmp)}/${total})`);
  }
  renameSync(tmp, dest);
}

const partPath = (dest: string, index: number) => `${dest}.part${index}`;

function rmParts(dest: string) {
  for (let i = 0; i < 64; i += 1) rmSync(partPath(dest, i), { force: true });
}

/** Split the file into `connections` ranges; each range resumes from its own partial file. */
async function downloadParts(
  url: string,
  dest: string,
  size: number,
  connections: number,
  splitThreshold: number,
  onProgress: (done: number, total: number, phase: DownloadProgress['phase']) => void,
  signal?: AbortSignal,
): Promise<void> {
  const count = Math.min(connections, Math.ceil(size / splitThreshold) || 1);
  const ranges: Array<{ start: number; end: number; index: number }> = [];
  const chunk = Math.ceil(size / count);
  for (let i = 0; i < count; i += 1) {
    const start = i * chunk;
    const end = Math.min(size - 1, start + chunk - 1);
    if (start <= end) ranges.push({ start, end, index: i });
  }

  const parts = ranges.map((r) => partPath(dest, r.index));
  const progress = progressReporter(parts, size, onProgress);

  await Promise.all(
    ranges.map(async (range, i) => {
      await downloadRange(url, parts[i], range.start, range.end, progress.add, signal);
    }),
  );

  onProgress(size, size, 'assembling');
  await assemble(parts, dest);
  rmParts(dest);
}

function progressReporter(
  parts: string[],
  total: number,
  onProgress: (done: number, total: number, phase: DownloadProgress['phase']) => void,
) {
  // Resume: already-downloaded ranges count towards progress too.
  let last = parts.reduce((sum, part) => sum + fileSize(part), 0);
  return {
    add: (delta: number) => {
      last += delta;
      onProgress(last, total, 'downloading');
    },
    get done() {
      return last;
    },
  };
}

async function downloadRange(
  url: string,
  part: string,
  start: number,
  end: number,
  add: (delta: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  const have = fileSize(part);
  const from = start + have;
  if (from > end) return;
  if (have === 0) await mkdir(dirname(part), { recursive: true });

  const res = await fetch(url, {
    headers: { Range: `bytes=${from}-${end}` },
    redirect: 'follow',
    signal,
  });
  if (res.status !== 206 || !res.body) throw new Error(`range unsupported (HTTP ${res.status})`);

  const out = createWriteStream(part, { flags: have > 0 ? 'a' : 'w' });
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      if (signal?.aborted) throw new Error('aborted');
      await writeChunk(out, chunk);
      add(chunk.byteLength);
    }
  } finally {
    await new Promise<void>((resolve) => out.end(resolve));
  }

  const expected = end - start + 1;
  const got = fileSize(part);
  if (got !== expected) throw new Error(`range incomplete (${got}/${expected})`);
}

/** Concatenate part files into the destination without buffering the whole model. */
async function assemble(parts: string[], dest: string): Promise<void> {
  const handle = await open(`${dest}.assembling`, 'w');
  try {
    for (const part of parts) {
      const input = createReadStream(part, { highWaterMark: 4 * 1024 * 1024 });
      for await (const chunk of input) {
        const buffer = chunk as Buffer;
        let offset = 0;
        while (offset < buffer.byteLength) {
          const { bytesWritten } = await handle.write(buffer, offset, buffer.byteLength - offset);
          offset += bytesWritten;
        }
      }
    }
  } finally {
    await handle.close();
  }
  await unlink(dest).catch(() => undefined);
  renameSync(`${dest}.assembling`, dest);
}

export function clearModel(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

export function hasPartialDownload(dir: string, spec: ModelSpec): boolean {
  return spec.files.some((file) => existsSync(`${join(dir, file)}.part`));
}
