import { KB_MIN_ONNX_BYTES, KB_MODEL_FILES, KB_MODEL_ID, KB_MODEL_MIRRORS } from './constants';
import * as download from '../local-models/download';

/**
 * Knowledge-base embedding model provisioning: Qwen3-Embedding-0.6B (q8 ONNX)
 * is never shipped; it is fetched on first use through the shared downloader.
 */

export type { DownloadProgress, ModelStatus } from '../local-models/download';

function spec(minOnnxBytes: number, mirrors: readonly string[] = KB_MODEL_MIRRORS): download.ModelSpec {
  return {
    files: KB_MODEL_FILES,
    mirrors,
    urlFor: (mirror, file) => `${mirror}/${KB_MODEL_ID}/resolve/main/${file}`,
    minBytes: (file) => (file.endsWith('.onnx') ? minOnnxBytes : 0),
  };
}

export interface EnsureOptions {
  onProgress?: (progress: download.DownloadProgress) => void;
  signal?: AbortSignal;
  /** Parallel range requests for large files (default 4). */
  connections?: number;
  mirrors?: string[];
  /** Tests shrink these two thresholds so small fixtures exercise the real code paths. */
  minOnnxBytes?: number;
  splitThreshold?: number;
}

export function isModelReady(dir: string, minOnnxBytes = KB_MIN_ONNX_BYTES): boolean {
  return download.isModelReady(dir, spec(minOnnxBytes));
}

export function modelStatus(dir: string, minOnnxBytes = KB_MIN_ONNX_BYTES): download.ModelStatus {
  return download.modelStatus(dir, spec(minOnnxBytes));
}

export function ensureModel(dir: string, opts: EnsureOptions = {}): Promise<download.ModelStatus> {
  const minOnnxBytes = opts.minOnnxBytes ?? KB_MIN_ONNX_BYTES;
  const mirrors = opts.mirrors ?? KB_MODEL_MIRRORS;
  return download.ensureModel(dir, spec(minOnnxBytes, mirrors), {
    onProgress: opts.onProgress,
    signal: opts.signal,
    connections: opts.connections,
    mirrors,
    splitThreshold: opts.splitThreshold,
  });
}

export function clearModel(dir: string): void {
  download.clearModel(dir);
}

export function hasPartialDownload(dir: string): boolean {
  return download.hasPartialDownload(dir, spec(KB_MIN_ONNX_BYTES));
}
