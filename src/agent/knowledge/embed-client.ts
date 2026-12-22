import { fork, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { KB_EMBED_BATCH, KB_EMBED_CANCEL_GRACE_MS, KB_EMBED_IDLE_MS } from './constants';
import { embedDocuments, embedQuery } from './embed-core';
import type { EmbedWorkerReply } from './embed-protocol';
import type { DownloadProgress } from './model';

export interface EmbedOptions {
  signal?: AbortSignal;
  onProgress?: (progress: DownloadProgress) => void;
  onBatch?: (done: number, total: number) => void;
}

export interface Embedder {
  /** Flattened row-major vectors, `texts.length * dim` numbers. */
  documents(texts: string[], options?: EmbedOptions): Promise<Float32Array>;
  query(text: string, options?: EmbedOptions): Promise<Float32Array>;
  dispose(): void;
}

/** Runs onnxruntime in this process; only safe outside the Electron host. */
class DirectEmbedder implements Embedder {
  async documents(texts: string[], options: EmbedOptions = {}): Promise<Float32Array> {
    return embedDocuments(this.dataDir, texts, options);
  }

  async query(text: string, options: EmbedOptions = {}): Promise<Float32Array> {
    return embedQuery(this.dataDir, text, options);
  }

  dispose(): void {}

  constructor(private readonly dataDir: string) {}
}

interface QueuedRequest {
  id: number;
  kind: 'document' | 'query';
  texts: string[];
  options: EmbedOptions;
  resolve: (vectors: Float32Array) => void;
  reject: (err: Error) => void;
  aborted: boolean;
  removeAbort?: () => void;
}

/**
 * The host's side of the embedding child process. The worker owns one model and
 * one forward pass at a time; the host schedules that work: queries jump ahead
 * of queued document batches, documents are submitted in fixed batches, and an
 * aborted request sends `cancel` to the worker instead of letting it run on.
 */
class WorkerEmbedder implements Embedder {
  private child: ChildProcess | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private cancelTimer: ReturnType<typeof setTimeout> | null = null;
  private seq = 0;
  private active: QueuedRequest | null = null;
  private readonly queries: QueuedRequest[] = [];
  private readonly documentsQueue: QueuedRequest[] = [];
  private lastStderr = '';

  constructor(private readonly dataDir: string) {}

  async documents(texts: string[], options: EmbedOptions = {}): Promise<Float32Array> {
    if (texts.length === 0) return new Float32Array(0);
    let result: Float32Array | null = null;
    let dim = 0;
    for (let start = 0; start < texts.length; start += KB_EMBED_BATCH) {
      if (options.signal?.aborted) throw new Error('aborted');
      const batch = texts.slice(start, start + KB_EMBED_BATCH);
      const vectors = await this.request('document', batch, {
        signal: options.signal,
        onProgress: options.onProgress,
      });
      if (!result) {
        dim = vectors.length / batch.length;
        if (!Number.isInteger(dim) || dim <= 0) throw new Error('Embedding worker returned an invalid vector shape');
        result = new Float32Array(texts.length * dim);
      }
      if (vectors.length !== batch.length * dim) throw new Error('Embedding worker returned an invalid vector shape');
      result.set(vectors, start * dim);
      options.onBatch?.(Math.min(start + batch.length, texts.length), texts.length);
    }
    return result ?? new Float32Array(0);
  }

  async query(text: string, options: EmbedOptions = {}): Promise<Float32Array> {
    return this.request('query', [text], { signal: options.signal, onProgress: options.onProgress });
  }

  dispose(): void {
    this.clearIdle();
    this.clearCancelTimer();
    this.failAll(new Error('Embedding worker stopped'));
    const child = this.child;
    this.child = null;
    child?.kill();
  }

  private request(kind: 'document' | 'query', texts: string[], options: EmbedOptions): Promise<Float32Array> {
    const id = ++this.seq;
    return new Promise<Float32Array>((resolve, reject) => {
      const item: QueuedRequest = { id, kind, texts, options, resolve, reject, aborted: false };
      if (options.signal) {
        if (options.signal.aborted) {
          reject(new Error('aborted'));
          return;
        }
        const onAbort = () => this.abort(item);
        options.signal.addEventListener('abort', onAbort, { once: true });
        item.removeAbort = () => options.signal?.removeEventListener('abort', onAbort);
      }
      if (kind === 'query') this.queries.push(item);
      else this.documentsQueue.push(item);
      this.pump();
    });
  }

  private pump(): void {
    if (this.active) return;
    this.clearIdle();
    const next = this.queries.shift() ?? this.documentsQueue.shift();
    if (!next) {
      this.armIdle();
      return;
    }
    this.active = next;
    try {
      const child = this.ensureChild();
      child.send({ type: 'embed', id: next.id, dataDir: this.dataDir, texts: next.texts, kind: next.kind });
    } catch (err) {
      this.active = null;
      next.removeAbort?.();
      next.reject(err instanceof Error ? err : new Error(String(err)));
      this.pump();
    }
  }

  private abort(item: QueuedRequest): void {
    if (item.aborted) return;
    item.aborted = true;
    item.removeAbort?.();
    item.removeAbort = undefined;
    item.reject(new Error('aborted'));
    if (this.active === item) {
      // The worker checks the signal at the next batch boundary; wait for its
      // reply before handing it the next request.
      try {
        this.child?.send({ type: 'cancel', id: item.id });
      } catch {
        // A child that already died will fail the active request itself.
      }
      if (!this.cancelTimer) {
        this.cancelTimer = setTimeout(() => {
          this.cancelTimer = null;
          if (this.active !== item) return;
          // The batch ignored the cancel (or is stuck in one forward pass):
          // abandon the worker and let queued work start a fresh one.
          this.active = null;
          const child = this.child;
          this.child = null;
          child?.kill();
          this.pump();
        }, KB_EMBED_CANCEL_GRACE_MS);
        this.cancelTimer.unref?.();
      }
      return;
    }
    const query = this.queries.indexOf(item);
    if (query >= 0) this.queries.splice(query, 1);
    const document = this.documentsQueue.indexOf(item);
    if (document >= 0) this.documentsQueue.splice(document, 1);
  }

  private ensureChild(): ChildProcess {
    if (this.child?.connected) return this.child;
    this.child?.kill();
    this.child = null;
    const workerPath = fileURLToPath(new URL('./knowledge-worker.mjs', import.meta.url));
    if (!existsSync(workerPath)) throw new Error(`Embedding worker not found at ${workerPath}`);
    const child = fork(workerPath, [], {
      // The Electron binary, in plain Node mode: onnxruntime must not inherit
      // the utilityProcess address space (it aborts on aligned allocation).
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      // Results arrive as Float32Array; JSON serialization would turn them into objects.
      serialization: 'advanced',
    });
    this.child = child;
    this.lastStderr = '';
    child.stdout?.resume();
    child.stderr?.on('data', (chunk: Buffer) => {
      this.lastStderr = (this.lastStderr + chunk.toString()).slice(-2000);
    });
    child.on('message', (message: EmbedWorkerReply) => {
      if (this.child === child) this.receive(message);
    });
    child.on('error', (err) => {
      if (this.child !== child) return;
      this.child = null;
      this.failAll(err);
    });
    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      const detail = this.lastStderr.trim() ? `: ${this.lastStderr.trim()}` : '';
      this.failAll(new Error(`Embedding worker exited (${signal ?? `code ${code ?? 'unknown'}`})${detail}`));
    });
    return child;
  }

  private receive(message: EmbedWorkerReply): void {
    if (message.type === 'progress') {
      if (this.active?.id === message.id && !this.active.aborted) this.active.options.onProgress?.(message.progress);
      return;
    }
    const active = this.active;
    if (!active || message.id !== active.id) return;
    this.active = null;
    this.clearCancelTimer();
    active.removeAbort?.();
    if (!active.aborted) {
      if (message.type === 'result') active.resolve(message.vectors);
      else active.reject(new Error(message.message));
    }
    this.pump();
  }

  private failAll(err: Error): void {
    this.clearCancelTimer();
    const active = this.active;
    this.active = null;
    active?.removeAbort?.();
    active?.reject(err);
    for (const queue of [this.queries, this.documentsQueue]) {
      for (const item of queue.splice(0)) {
        item.removeAbort?.();
        item.reject(err);
      }
    }
  }

  private armIdle(): void {
    if (this.idleTimer || !this.child || this.active) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.active || this.queries.length || this.documentsQueue.length) return;
      const child = this.child;
      this.child = null;
      child?.kill();
    }, KB_EMBED_IDLE_MS);
    this.idleTimer.unref?.();
  }

  private clearIdle(): void {
    if (!this.idleTimer) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private clearCancelTimer(): void {
    if (!this.cancelTimer) return;
    clearTimeout(this.cancelTimer);
    this.cancelTimer = null;
  }
}

/**
 * Pick where embeddings run: the sandboxed child under Electron, in-process
 * everywhere else (tests and plain Node). Model downloads are shared.
 */
export function createEmbedder(dataDir: string): Embedder {
  return process.versions.electron ? new WorkerEmbedder(dataDir) : new DirectEmbedder(dataDir);
}
