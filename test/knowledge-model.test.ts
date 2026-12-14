import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KB_MODEL_FILES } from '../src/agent/knowledge/constants';
import { ensureModel, modelStatus } from '../src/agent/knowledge/model';

/**
 * The downloader's real code paths (probe → parallel ranges → assemble, plus
 * resume and mirror fallback) against a local HTTP server. The thresholds are
 * injected so small fixtures still split into multiple ranges.
 */

const BODY = Buffer.from('0123456789abcdef'.repeat(2048)); // 32 KiB
const FILES: Record<string, Buffer> = Object.fromEntries(
  KB_MODEL_FILES.map((file) => [file, file.endsWith('.onnx') ? BODY : Buffer.from(`{"file":"${file}"}`)]),
);

let root: string;
let server: Server | undefined;
let ranges: string[] = [];

const MIN = 16; // anything non-empty counts as a usable .onnx for the test
const SPLIT = 8 * 1024; // 32 KiB split into 4 ranges

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pi-kb-model-'));
  ranges = [];
});

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

async function startServer(opts: { failFirst?: boolean } = {}): Promise<string> {
  server = createServer((req, res) => {
    const url = req.url ?? '';
    if (opts.failFirst && url.startsWith('/bad/')) {
      res.writeHead(503).end('no');
      return;
    }
    const file = KB_MODEL_FILES.find((f) => url.endsWith(`/resolve/main/${f}`));
    if (!file) {
      res.writeHead(404).end();
      return;
    }
    const body = FILES[file];
    const range = req.headers.range;
    if (range) {
      const match = /bytes=(\d+)-(\d+)/.exec(range);
      const start = Number(match?.[1] ?? 0);
      const end = Number(match?.[2] ?? body.length - 1);
      ranges.push(range);
      res.writeHead(206, { 'content-length': String(end - start + 1) });
      res.end(body.subarray(start, end + 1));
      return;
    }
    res.writeHead(200, { 'content-length': String(body.length) });
    res.end(body);
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const addr = server!.address();
  if (!addr || typeof addr === 'string') throw new Error('no port');
  return `http://127.0.0.1:${addr.port}`;
}

describe('model provisioning', () => {
  it('reports what is missing before the download', () => {
    const status = modelStatus(root, MIN);
    expect(status.ready).toBe(false);
    expect(status.missing).toEqual([...KB_MODEL_FILES]);
  });

  it('downloads in parallel ranges, falls back to the next mirror and assembles one file', async () => {
    const base = await startServer({ failFirst: true });
    const progress: number[] = [];
    const status = await ensureModel(root, {
      mirrors: [`${base}/bad`, base],
      connections: 4,
      minOnnxBytes: MIN,
      splitThreshold: SPLIT,
      onProgress: (p) => progress.push(p.done),
    });

    expect(status.ready).toBe(true);
    expect(readFileSync(join(root, 'onnx/model_quantized.onnx'))).toEqual(BODY);
    // The 32 KiB file was fetched as several ranges, not one stream.
    expect(ranges.length).toBeGreaterThanOrEqual(4);
    expect(progress.length).toBeGreaterThan(0);
    // Aggregate progress: the three small files come before the weights.
    expect(progress.at(-1)).toBeGreaterThan(BODY.length);
  });

  it('resumes a partially downloaded range instead of restarting it', async () => {
    const base = await startServer();
    const dest = join(root, 'onnx/model_quantized.onnx');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(root, 'onnx'), { recursive: true });
    // Pretend the first range already got its first 100 bytes.
    writeFileSync(`${dest}.part0`, BODY.subarray(0, 100));

    const status = await ensureModel(root, {
      mirrors: [base],
      connections: 4,
      minOnnxBytes: MIN,
      splitThreshold: SPLIT,
    });
    expect(status.ready).toBe(true);
    expect(readFileSync(dest)).toEqual(BODY);
    // Resume showed up as a range starting at byte 100, not byte 0.
    expect(ranges.some((r) => r.startsWith('bytes=100-'))).toBe(true);
  });

  it('throws with the mirror list when every source fails', async () => {
    const base = await startServer({ failFirst: true });
    await expect(
      ensureModel(root, { mirrors: [`${base}/bad`], minOnnxBytes: MIN, splitThreshold: SPLIT }),
    ).rejects.toThrow(/model download failed/);
  });
});
