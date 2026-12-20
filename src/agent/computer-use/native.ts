/**
 * Windows Computer Use native helper transport.
 * Adapted from DeepSeek Harness `dsh-cua-windows/src/native-runtime.ts`,
 * `dsh-cua/src/native-client.ts` and `native-build.ts` (MIT, Copyright (c) 2026 DeepSeek).
 *
 * The single named-pipe transport stays in this file, but the request semantics follow DSH's
 * native client: one ordered request at a time, `prepare` observation before dispatch, `dispatch`
 * and `cancel` control frames, a grace period while native cancellation is acknowledged, and
 * request/response byte bounds.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createConnection, type Socket } from 'node:net';
import type { Readable } from 'node:stream';
import { NativePrepareFrame, type CuaPointer } from './protocol';

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type NativeParams = Record<string, Json>;

const PROTOCOL_VERSION = 1;
const CONNECT_TIMEOUT_MS = 600_000;
const GRACE_MS = 60_000;
const REQUEST_TIMEOUT_MS = 60_000;
const SCREENSHOT_TIMEOUT_MS = 60_000;
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const MAX_REQUEST_BYTES = 1024 * 1024;

function debug(message: string): void {
  if (process.env.PIDESK_CUA_DEBUG === '1') process.stderr.write(`[computer-use-native] ${message}\n`);
}

export class CuaError extends Error {
  readonly code: string;
  constructor(code: string, message: string, options?: ErrorOptions) {
    super(`${code}: ${message}`, options);
    this.name = 'CuaError';
    this.code = code;
  }
}

function failure(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new CuaError('NATIVE_TIMEOUT', message)), ms);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Bounded newline-delimited JSON frames over one stream. */
class LineReader {
  private buffer: Buffer = Buffer.alloc(0);
  private readonly queue: unknown[] = [];
  private waiter: {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer?: ReturnType<typeof setTimeout>;
  } | null = null;
  private handler: ((value: unknown) => void) | null = null;
  private failed: Error | undefined;

  constructor(
    stream: Readable,
    private readonly maxBytes: number,
    private readonly onFailure: (error: Error) => void,
  ) {
    stream.on('data', (chunk: Buffer) => this.receive(chunk));
    stream.on('error', (error) => this.fail(failure(error)));
    stream.on('end', () => this.fail(new CuaError('NATIVE_EOF', 'Native connection ended')));
    stream.on('close', () => this.fail(new CuaError('NATIVE_EOF', 'Native connection closed')));
  }

  private receive(chunk: Buffer): void {
    if (this.failed) return;
    debug(`frame chunk ${chunk.length} bytes`);
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(10, offset);
      const end = newline < 0 ? chunk.length : newline + 1;
      this.buffer = Buffer.concat([this.buffer, chunk.subarray(offset, end)]);
      if (this.buffer.length > this.maxBytes) {
        this.fail(new CuaError('NATIVE_RESPONSE_LIMIT', 'Native frame exceeded the configured byte limit'));
        return;
      }
      if (newline >= 0) {
        const line = this.buffer.subarray(0, this.buffer.length - 1).toString('utf8');
        this.buffer = Buffer.alloc(0);
        let value: unknown;
        try {
          value = JSON.parse(line);
        } catch (error) {
          this.fail(new CuaError('NATIVE_PROTOCOL', 'Native helper returned invalid JSON', { cause: error }));
          return;
        }
        this.deliver(value);
      }
      offset = end;
    }
  }

  private deliver(value: unknown): void {
    if (this.handler) {
      this.handler(value);
      return;
    }
    if (this.waiter) {
      this.waiter.resolve(value);
      return;
    }
    if (this.queue.length < 64) {
      this.queue.push(value);
      return;
    }
    this.fail(new CuaError('NATIVE_PROTOCOL', 'Too many unread native frames'));
  }

  private fail(error: Error): void {
    if (this.failed) return;
    this.failed = error;
    const waiter = this.waiter;
    this.waiter = null;
    if (waiter) {
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.onFailure(error);
  }

  next(timeoutMs: number): Promise<unknown> {
    if (this.failed) return Promise.reject(this.failed);
    const queued = this.queue.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: (value: unknown) => {
          if (waiter.timer) clearTimeout(waiter.timer);
          if (this.waiter === waiter) this.waiter = null;
          resolve(value);
        },
        reject: (error: Error) => {
          if (waiter.timer) clearTimeout(waiter.timer);
          if (this.waiter === waiter) this.waiter = null;
          reject(error);
        },
        timer: setTimeout(() => {
          waiter.reject(new CuaError('NATIVE_TIMEOUT', `Native helper did not answer within ${timeoutMs} ms`));
          this.fail(new CuaError('NATIVE_TIMEOUT', 'Native helper readiness timed out'));
        }, timeoutMs),
      };
      waiter.timer.unref?.();
      this.waiter = waiter;
    });
  }

  setHandler(handler: (value: unknown) => void): void {
    this.handler = handler;
    for (const value of this.queue.splice(0)) {
      try {
        handler(value);
      } catch (error) {
        this.onFailure(failure(error));
      }
    }
  }
}

/** The pointer to draw before a pointer action, as reported by the helper's `prepare` frame. */
export interface NativePrepare {
  pointer?: CuaPointer;
}

/**
 * Receives the `prepare` frame the helper sends once one request has passed its checks and is
 * about to act. The helper waits for a `dispatch` control frame after this resolves when the
 * frame asked for it.
 */
export type NativePrepareObserver = (prepare: NativePrepare) => Promise<void>;

export interface NativeRequestOptions {
  /** Cancels the request; the connection survives when native cleanup acknowledges it. */
  signal?: AbortSignal;
  /** Ask the helper for a `prepare` frame and observe it before the operation dispatches. */
  observePrepare?: NativePrepareObserver;
  /** Override the per-request deadline. */
  timeoutMs?: number;
}

interface ActiveRequest {
  id: string;
  method: string;
  resolve: (value: Json) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
  graceTimer?: ReturnType<typeof setTimeout>;
  interruption?: CuaError;
  observePrepare?: NativePrepareObserver;
  signal?: AbortSignal;
  onAbort?: () => void;
}

export interface NativeWireOptions {
  timeoutMs?: number;
  screenshotTimeoutMs?: number;
  graceMs?: number;
  maxRequestBytes?: number;
}

interface NativeWireHandlers {
  /** Write one newline-delimited frame to the transport; throwing fails the wire. */
  send(frame: string): void;
  /** Called when the wire itself failed and the connection must be closed. */
  onFailure(error: Error): void;
}

/**
 * Request state machine for the helper's JSONL protocol, independent of the socket and process.
 * It implements DSH's semantics for `prepare` / `dispatch`, `cancel`, deadlines and the grace
 * period before a cancellation is treated as a failed connection.
 */
export class NativeWire {
  private active: ActiveRequest | null = null;
  private failed: Error | undefined;
  private readonly timeoutMs: number;
  private readonly screenshotTimeoutMs: number;
  private readonly graceMs: number;
  private readonly maxRequestBytes: number;

  constructor(
    private readonly handlers: NativeWireHandlers,
    options: NativeWireOptions = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
    this.screenshotTimeoutMs = options.screenshotTimeoutMs ?? SCREENSHOT_TIMEOUT_MS;
    this.graceMs = options.graceMs ?? GRACE_MS;
    this.maxRequestBytes = options.maxRequestBytes ?? MAX_REQUEST_BYTES;
  }

  get closed(): boolean {
    return this.failed !== undefined;
  }

  /**
   * Send one request. Calls made concurrently are rejected with `NATIVE_BUSY`: the runtime queues
   * requests above this layer, while the wire allows exactly one in flight.
   */
  request(method: string, params: NativeParams, options: NativeRequestOptions = {}): Promise<Json> {
    if (this.failed) return Promise.reject(this.failed);
    if (this.active) return Promise.reject(new CuaError('NATIVE_BUSY', 'Await native operations sequentially'));
    const { signal } = options;
    if (signal?.aborted)
      return Promise.reject(new CuaError('NATIVE_CANCELLED', 'Operation was cancelled before dispatch'));
    const id = randomUUID();
    const timeoutMs =
      options.timeoutMs ??
      (method === 'screenshot' ? Math.min(this.timeoutMs, this.screenshotTimeoutMs) : this.timeoutMs);
    const frame = `${JSON.stringify({ id, method, params, ...(options.observePrepare ? { prepare: true } : {}) })}\n`;
    if (Buffer.byteLength(frame) > this.maxRequestBytes) {
      return Promise.reject(
        new CuaError('NATIVE_REQUEST_LIMIT', 'Request exceeded the configured byte limit before dispatch'),
      );
    }
    debug(`request ${method}`);
    return new Promise<Json>((resolve, reject) => {
      const active: ActiveRequest = {
        id,
        method,
        resolve,
        reject,
        signal,
        observePrepare: options.observePrepare,
      };
      this.active = active;
      const abort = (): void => {
        this.interrupt(
          active,
          new CuaError('NATIVE_CANCELLED', 'Operation cancelled; inspect fresh state before retrying input'),
        );
      };
      active.onAbort = abort;
      if (signal) signal.addEventListener('abort', abort, { once: true });
      active.timer = setTimeout(() => {
        this.interrupt(active, new CuaError('NATIVE_TIMEOUT', `Operation exceeded ${timeoutMs}ms`));
      }, timeoutMs);
      active.timer.unref?.();
      try {
        this.handlers.send(frame);
      } catch (error) {
        this.fail(new CuaError('NATIVE_IO', `Writing ${method} to the Windows helper failed`, { cause: error }));
      }
    });
  }

  /** Handle one parsed frame from the helper (reply, diagnostic, prepare or closed). */
  receive(raw: unknown): void {
    if (this.failed) return;
    if (!raw || typeof raw !== 'object') {
      this.fail(new CuaError('NATIVE_PROTOCOL', 'Windows helper returned an invalid frame'));
      return;
    }
    const message = raw as Record<string, unknown>;
    if (typeof message.type === 'string') {
      if (message.type === 'diagnostic') {
        debug(`diagnostic ${JSON.stringify(message).slice(0, 512)}`);
        return;
      }
      if (message.type === 'closed') return;
      if (message.type === 'prepare') {
        this.prepare(message);
        return;
      }
      this.fail(new CuaError('NATIVE_PROTOCOL', `Unexpected helper frame: ${String(message.type)}`));
      return;
    }
    const active = this.active;
    if (!active || message.id !== active.id) {
      this.fail(new CuaError('NATIVE_PROTOCOL', 'Helper reply has no matching request'));
      return;
    }
    if (message.error && typeof message.error === 'object') {
      const detail = message.error as Record<string, unknown>;
      const error = new CuaError(
        String(detail.code || 'NATIVE_OPERATION'),
        String(detail.message || 'Helper refused the operation'),
      );
      const outcome = active.interruption ?? error;
      this.finishActive(active, { error: outcome });
      if (error.code === 'NATIVE_RESPONSE_LIMIT') this.fail(error);
      return;
    }
    this.finishActive(active, { value: message.result as Json });
  }

  /** Hand a prepare frame to the observer of its request; dispatch once the observer settles. */
  private prepare(raw: unknown): void {
    const parsed = NativePrepareFrame.safeParse(raw);
    if (!parsed.success) {
      this.fail(new CuaError('NATIVE_PROTOCOL', 'Helper prepare frame is invalid', { cause: parsed.error }));
      return;
    }
    const active = this.active;
    if (!active?.observePrepare || parsed.data.requestId !== active.id) {
      this.fail(new CuaError('NATIVE_PROTOCOL', 'Helper prepare frame has no matching request'));
      return;
    }
    let observed: Promise<void>;
    try {
      observed = Promise.resolve(active.observePrepare(parsed.data.pointer ? { pointer: parsed.data.pointer } : {}));
    } catch (error) {
      debug(`prepare observer failed: ${failure(error).message}`);
      return;
    }
    if (!parsed.data.wait) return;
    void observed.then(
      () => {
        if (this.active === active) this.control({ type: 'dispatch', id: active.id }, 'dispatch');
      },
      (error: unknown) => {
        debug(`prepare observer failed: ${failure(error).message}`);
      },
    );
  }

  private control(frame: { type: 'cancel' | 'dispatch'; id: string }, action: string): void {
    try {
      this.handlers.send(`${JSON.stringify(frame)}\n`);
    } catch (error) {
      this.fail(new CuaError('NATIVE_IO', `Sending native ${action} failed`, { cause: error }));
    }
  }

  private interrupt(active: ActiveRequest, error: CuaError): void {
    if (this.active !== active || active.interruption) return;
    active.interruption = error;
    if (active.timer) clearTimeout(active.timer);
    this.control({ type: 'cancel', id: active.id }, 'cancellation');
    active.graceTimer = setTimeout(() => {
      this.fail(
        new CuaError(
          'NATIVE_CLEANUP',
          'Native operation did not acknowledge cancellation and may have taken effect. Acquire fresh application handles and inspect the desktop before repeating input',
          { cause: error },
        ),
      );
    }, this.graceMs);
    active.graceTimer.unref?.();
  }

  private finishActive(active: ActiveRequest, outcome: { error?: CuaError; value?: Json }): void {
    if (this.active !== active) return;
    this.active = null;
    if (active.timer) clearTimeout(active.timer);
    if (active.graceTimer) clearTimeout(active.graceTimer);
    if (active.signal && active.onAbort) active.signal.removeEventListener('abort', active.onAbort);
    if (outcome.error) active.reject(outcome.error);
    else active.resolve(outcome.value as Json);
  }

  private rejectActive(error: Error): void {
    const active = this.active;
    if (!active) return;
    this.active = null;
    if (active.timer) clearTimeout(active.timer);
    if (active.graceTimer) clearTimeout(active.graceTimer);
    if (active.signal && active.onAbort) active.signal.removeEventListener('abort', active.onAbort);
    active.reject(error);
  }

  /** The transport failed: reject the active request without calling `onFailure` back. */
  abort(error: Error): void {
    if (this.failed) return;
    this.failed = error;
    this.rejectActive(error);
  }

  private fail(error: Error): void {
    if (this.failed) return;
    this.failed = error;
    this.rejectActive(error);
    try {
      this.handlers.onFailure(error);
    } catch (handlerError) {
      debug(`wire failure handler failed: ${failure(handlerError).message}`);
    }
  }
}

/** One Agent connection to the shared per-user Windows helper. */
class HelperConnection {
  private wire: NativeWire | null = null;
  private closed = false;
  private socket!: Socket;
  private child!: ChildProcessWithoutNullStreams;
  private onDead: (connection: HelperConnection) => void = () => undefined;

  private constructor() {}

  get dead(): boolean {
    return this.closed;
  }

  static async open(helperPath: string, onDead: (connection: HelperConnection) => void): Promise<HelperConnection> {
    const hash = createHash('sha256')
      .update(await readFile(helperPath))
      .digest('hex');
    const connection = new HelperConnection();
    connection.onDead = onDead;
    try {
      await connection.start(helperPath, hash);
      return connection;
    } catch (error) {
      await connection.close().catch(() => undefined);
      throw error;
    }
  }

  private async start(helperPath: string, runtimeKey: string) {
    const instanceId = randomUUID().replaceAll('-', '');
    debug(`spawn ${helperPath} instance=${instanceId}`);
    const child = spawn(
      helperPath,
      [
        '--serve',
        '--instance-id',
        instanceId,
        '--runtime-key',
        runtimeKey,
        '--connect-timeout-ms',
        String(CONNECT_TIMEOUT_MS),
        '--grace-ms',
        String(GRACE_MS),
        '--host-pid',
        String(process.pid),
      ],
      { cwd: process.cwd(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
    );
    this.child = child;
    debug(`helper pid=${String(child.pid)}`);
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-8192);
    });
    child.on('error', (error) =>
      this.fail(new CuaError('NATIVE_STARTUP', `Windows helper could not start: ${error.message}`, { cause: error })),
    );
    child.on('exit', (code, signal) => {
      debug(`helper exit code=${String(code)} signal=${String(signal)} stderr=${stderr.trim()}`);
      this.fail(
        new CuaError(
          'NATIVE_EXITED',
          `Windows helper stopped (${String(code)}, ${String(signal)})${stderr.trim() ? `: ${stderr.trim()}` : ''}`,
        ),
      );
    });
    const stdout = new LineReader(child.stdout, 8192, (error) => this.fail(error));
    const exited = new Promise<never>((_, reject) => {
      child.once('exit', (code, signal) => {
        reject(
          new CuaError(
            'NATIVE_EXITED',
            `Windows helper exited before readiness (${String(code)}, ${String(signal)}): ${stderr.trim() || 'no diagnostic output'}`,
          ),
        );
      });
      child.once('error', (error) =>
        reject(new CuaError('NATIVE_STARTUP', `Windows helper could not start: ${error.message}`, { cause: error })),
      );
    });
    exited.catch(() => undefined);
    const rawReady = await withTimeout(
      Promise.race([stdout.next(CONNECT_TIMEOUT_MS), exited]),
      CONNECT_TIMEOUT_MS,
      'Windows helper did not become ready',
    );
    debug('helper ready');
    const ready = rawReady as Record<string, unknown>;
    if (
      !ready ||
      ready.type !== 'ready' ||
      ready.protocol !== PROTOCOL_VERSION ||
      ready.runtimeKey !== runtimeKey ||
      ready.launcherId !== instanceId ||
      typeof ready.endpoint !== 'string' ||
      typeof ready.instanceId !== 'string'
    ) {
      throw new CuaError('NATIVE_PROTOCOL', 'Windows helper readiness has an invalid identity');
    }
    // Anything after the readiness line on stdout is a protocol violation.
    stdout.setHandler(() => this.fail(new CuaError('NATIVE_PROTOCOL', 'Windows helper wrote unexpected stdout data')));

    const socket = createConnection(ready.endpoint as string);
    this.socket = socket;
    const pipe = new LineReader(socket, MAX_RESPONSE_BYTES, (error) => this.fail(error));
    await withTimeout(
      new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('error', reject);
      }),
      CONNECT_TIMEOUT_MS,
      'Windows named pipe did not connect',
    );
    debug(`pipe connected ${ready.endpoint as string}`);
    const config = {
      maxRequestBytes: MAX_REQUEST_BYTES,
      maxResponseBytes: MAX_RESPONSE_BYTES,
      axTimeoutMs: 60_000,
      // Windows provider defaults: no delay between simulated Unicode key events.
      textEventIntervalMs: 0,
      screenshotTimeoutMs: SCREENSHOT_TIMEOUT_MS,
      timeoutMs: REQUEST_TIMEOUT_MS,
      graceMs: GRACE_MS,
      pollIntervalMs: 25,
      maxClickHoldMs: 5000,
      recentActivityWindowMs: 30_000,
      inputGap: {
        show: 'off',
        activate: { quietForMs: 1000, maxWaitMs: 4000, events: 'keyboard' },
        useSystemInput: { quietForMs: 500, maxWaitMs: 1000, events: 'all' },
      },
    };
    socket.write(`${JSON.stringify({ type: 'hello', protocol: PROTOCOL_VERSION, runtimeKey, config })}\n`);
    const rawAccepted = await withTimeout(
      pipe.next(CONNECT_TIMEOUT_MS),
      CONNECT_TIMEOUT_MS,
      'Windows helper did not accept the connection',
    );
    debug('pipe accepted');
    const accepted = rawAccepted as Record<string, unknown>;
    if (
      !accepted ||
      accepted.type !== 'ready' ||
      accepted.protocol !== PROTOCOL_VERSION ||
      accepted.runtimeKey !== runtimeKey ||
      accepted.instanceId !== ready.instanceId
    ) {
      throw new CuaError('NATIVE_PROTOCOL', 'Windows named pipe belongs to another helper instance');
    }
    this.wire = new NativeWire({
      send: (frame) => {
        socket.write(frame, (error) => {
          if (error) this.fail(new CuaError('NATIVE_IO', 'Writing to the Windows helper failed', { cause: error }));
        });
      },
      onFailure: (error) => this.fail(error),
    });
    socket.on('close', () => {
      this.fail(new CuaError('NATIVE_EOF', 'Windows helper connection closed; select applications again'));
    });
    pipe.setHandler((message) => {
      try {
        this.wire?.receive(message);
      } catch (error) {
        this.fail(new CuaError('NATIVE_PROTOCOL', 'Windows helper returned an invalid frame', { cause: error }));
      }
    });
  }

  request(method: string, params: NativeParams, options: NativeRequestOptions = {}): Promise<Json> {
    if (!this.wire) return Promise.reject(new CuaError('NATIVE_CLOSED', 'Helper is closed; select applications again'));
    return this.wire.request(method, params, options);
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.wire?.abort(error);
    try {
      this.socket?.destroy();
    } catch {
      // already closed
    }
    this.endChild();
    this.onDead(this);
  }

  private endChild(): void {
    const child = this.child;
    if (!child) return;
    try {
      child.stdin.end();
    } catch {
      // already closed
    }
    if (child.exitCode === null && child.signalCode === null) {
      const timer = setTimeout(() => {
        if (child.exitCode === null) child.kill();
      }, 1000);
      timer.unref?.();
      child.once('exit', () => clearTimeout(timer));
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.wire?.abort(new CuaError('NATIVE_CLOSED', 'Computer Use helper is closing'));
    try {
      // The helper acknowledges this frame and releases the connection's held inputs.
      this.socket?.write('{"type":"close"}\n');
    } catch {
      // best effort
    }
    try {
      this.socket?.end();
    } catch {
      // best effort
    }
    const child = this.child;
    if (child && child.exitCode === null && child.signalCode === null) {
      try {
        child.stdin.end();
      } catch {
        // best effort
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (child.exitCode === null) child.kill();
          resolve();
        }, 1000);
        timer.unref?.();
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }
}

/** Serialized, lazily connected access to one Windows CUA helper. */
export class WindowsCuaRuntime {
  private connection: HelperConnection | null = null;
  private connecting: Promise<HelperConnection> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(readonly helperPath: string) {}

  private async getConnection(): Promise<HelperConnection> {
    if (this.disposed) throw new CuaError('NATIVE_CLOSED', 'Computer Use is closed');
    if (this.connection && !this.connection.dead) return this.connection;
    if (!this.connecting) {
      this.connecting = HelperConnection.open(this.helperPath, (connection) => {
        if (this.connection === connection) this.connection = null;
      })
        .then((connection) => {
          this.connecting = null;
          if (this.disposed) {
            void connection.close();
            throw new CuaError('NATIVE_CLOSED', 'Computer Use is closed');
          }
          this.connection = connection;
          return connection;
        })
        .catch((error) => {
          this.connecting = null;
          throw error;
        });
    }
    return this.connecting;
  }

  /**
   * Queue one native request behind the previous request. Cancellation is checked again when the
   * queued request reaches the front, so a cancelled operation never reaches the helper.
   */
  request(method: string, params: NativeParams, options: NativeRequestOptions = {}): Promise<Json> {
    if (this.disposed) return Promise.reject(new CuaError('NATIVE_CLOSED', 'Computer Use is closed'));
    const { signal } = options;
    if (signal?.aborted)
      return Promise.reject(new CuaError('NATIVE_CANCELLED', 'Operation was cancelled before dispatch'));
    let started = false;
    const run = this.queue.then(async () => {
      started = true;
      if (signal?.aborted) throw new CuaError('NATIVE_CANCELLED', 'Operation was cancelled before dispatch');
      const connection = await this.getConnection();
      return connection.request(method, params, options);
    });
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    if (!signal) return run;
    return new Promise<Json>((resolve, reject) => {
      const onAbort = (): void => {
        if (!started) reject(new CuaError('NATIVE_CANCELLED', 'Operation was cancelled before dispatch'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      run.then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    const current = this.connection;
    const pending = this.connecting;
    this.connection = null;
    const connection = current ?? (pending ? await pending.catch(() => undefined) : undefined);
    await Promise.allSettled([this.queue, connection?.close()]);
  }
}
