/**
 * Client for DeepSeek Harness's Windows animator (`dsh-cua-animator`): the click-through cobalt
 * border around the window being operated, plus the pointer, click and drag feedback that plays
 * before each pointer operation is posted.
 *
 * The instruction protocol and process lifecycle follow `@deepseek-ai/dsh-cua-animations`
 * `src/animator.ts` (MIT, Copyright (c) 2026 DeepSeek). App-cast preview watches are omitted
 * because Pi Desktop has no app-cast surface; `configure`, `point`, `settle` and `clear` are the
 * instructions the animation plugin sends for Computer Use itself.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { dirname } from 'node:path';
import { z } from 'zod';
import { CuaError } from './native';
import type { CuaPointer } from './protocol';

/** Longest time in milliseconds one pointer animation may hold back its operation's input. */
export const ANIMATOR_TIMEOUT_MS = 10_000;
/** Termination budget for an animator process that stopped answering. */
const ANIMATOR_GRACE_MS = 10_000;

/**
 * One instruction to the animator. `owner` names whose drawings a later `clear` removes, and
 * `window` is the provider-issued window identifier.
 *
 * - `configure` switches the animator's forced static reduced-motion presentation. The operating
 *   system's own reduced-motion setting is applied by the animator on top of this flag.
 * - `point` moves the pointer of `window` to the given physical-pixel position and plays the
 *   gesture. The animator answers when the input it stands for should be posted, at most
 *   `timeoutMs` after it received the instruction.
 * - `settle` reports that the owner's operation on `window` finished: its border and pointers stay
 *   visible for their own expiry (60 s / 30 s) and then fade out.
 * - `clear` ends the owner's time on every border and pointer.
 */
export type AnimatorMessage =
  | { method: 'configure'; reducedMotion: boolean }
  | { method: 'point'; owner: string; window: string; pointer: CuaPointer; timeoutMs: number }
  | { method: 'settle'; owner: string; window: string }
  | { method: 'clear'; owner: string };

/** The animator answers every instruction with its numeric id, plus a refusal message when rejected. */
const Reply = z.union([
  z.object({ id: z.number().int(), error: z.string().optional() }).strict(),
  // Pointer preview for app-cast subscribers. Pi Desktop never watches, so these are ignored.
  z.object({ event: z.literal('cursor') }).passthrough(),
]);

type Reply = z.infer<typeof Reply>;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface Running {
  readonly child: ChildProcessWithoutNullStreams;
  readonly pending: Map<number, Deferred<void>>;
  readonly exited: Promise<void>;
  stopping?: Promise<void>;
}

// Recognized native warnings are reported once per process; the remaining stderr is kept as an
// exit diagnostic tail. Both bounds mirror DSH's animator observer.
const KNOWN_DIAGNOSTICS = new Set([
  'NATIVE_TRACKING_SYMBOLS',
  'NATIVE_TRACKING_SUBSCRIBE',
  'NATIVE_TRACKING_SELECT',
  'NATIVE_TRACKING_HOOK',
  'NATIVE_BORDER',
  'NATIVE_BORDER_WINDOW',
  'NATIVE_FEEDBACK_CAPTURE',
  'NATIVE_FEEDBACK_POINTER',
  'NATIVE_FEEDBACK_BORDER',
  'NATIVE_FEEDBACK_INPUT',
  'CUA border',
]);
const STDERR_TAIL_BYTES = 65_536;
const STDERR_MAX_LINE = 256;

/** Forward each known native warning once per process and keep the last 64 KiB for exit diagnostics. */
function observeDiagnostics(stderr: NodeJS.ReadableStream, report: (error: unknown) => void): () => string {
  const unseen = new Set(KNOWN_DIAGNOSTICS);
  let tail = Buffer.alloc(0);
  let partial = '';
  stderr.on('error', report);
  stderr.on('data', (raw: Buffer | string) => {
    const chunk = typeof raw === 'string' ? Buffer.from(raw) : raw;
    const drop = Math.max(0, tail.length + chunk.length - STDERR_TAIL_BYTES);
    tail = Buffer.concat([tail.subarray(drop), chunk.subarray(Math.max(0, chunk.length - STDERR_TAIL_BYTES))]);
    // Native diagnostics are short ASCII lines. Bound unterminated platform output independently
    // of the exit tail so a chatty process cannot grow this buffer without limit.
    const text = partial + chunk.toString('utf8');
    const complete = text.lastIndexOf('\n') + 1;
    partial = text.slice(complete, complete + STDERR_MAX_LINE + 1);
    for (const line of text.slice(0, complete).split('\n')) {
      const separator = line.indexOf(': ');
      if (separator < 0 || line.length > STDERR_MAX_LINE || !unseen.delete(line.slice(0, separator))) continue;
      report(new CuaError('CUA_ANIMATOR_DIAGNOSTIC', line.trimEnd()));
    }
  });
  return () => tail.toString('utf8');
}

/**
 * Starts the animator on the first instruction and again after it exits. Each instruction is one
 * JSON line with a numeric `id` on standard input; replies arrive on stdout. Closing stdin removes
 * all overlays and ends the process.
 */
export interface AnimatorOptions {
  /** Termination grace after the animator stops answering. */
  graceMs?: number;
  /** Receives native diagnostics, unexpected exits and failed stops. */
  report?: (error: unknown) => void;
  /** Extra arguments for the executable. Tests use this to run a scripted fake animator. */
  args?: string[];
}

export class Animator {
  private current: Running | undefined;
  private readonly stops = new Set<Promise<void>>();
  private disposed = false;
  private sequence = 0;
  private readonly report: (error: unknown) => void;
  private readonly graceMs: number;
  private readonly args: string[];

  /**
   * @param executable Absolute path to `dsh-cua-animator.exe`.
   * @param options.graceMs Termination grace after the animator stops answering.
   * @param options.report Receives native diagnostics, unexpected exits and failed stops.
   * @param options.args Extra executable arguments (test seam).
   */
  constructor(
    readonly executable: string,
    options: AnimatorOptions = {},
  ) {
    this.args = options.args ?? [];
    this.graceMs = options.graceMs ?? ANIMATOR_GRACE_MS;
    this.report =
      options.report ??
      ((error) => {
        process.stderr.write(`[computer-use-animator] ${error instanceof Error ? error.message : String(error)}\n`);
      });
  }

  /** Whether an animator process is running. */
  get running(): boolean {
    return this.current !== undefined;
  }

  /** Whether this client was disposed; later instructions are rejected. */
  get closed(): boolean {
    return this.disposed;
  }

  /**
   * Send one instruction, starting the animator when none is running.
   * @returns Completion when the animator answers. Rejects when the animator cannot start, reports a
   *   failure, exits first, or is stopped as overdue.
   */
  request(message: AnimatorMessage): Promise<void> {
    if (this.disposed) return Promise.reject(new CuaError('CUA_ANIMATOR_CLOSED', 'The animator is closed.'));
    if (!this.current) this.current = this.start();
    const running = this.current;
    const id = ++this.sequence;
    const reply = deferred<void>();
    running.pending.set(id, reply);
    const line = `${JSON.stringify({ id, ...message })}\n`;
    try {
      running.child.stdin.write(line, (error?: Error | null) => {
        if (!error) return;
        const waiting = running.pending.get(id);
        if (!waiting) return;
        running.pending.delete(id);
        waiting.reject(
          new CuaError('CUA_ANIMATOR_IO', `Writing an animator instruction failed: ${error.message}`, { cause: error }),
        );
      });
    } catch (error) {
      running.pending.delete(id);
      const wrapped = new CuaError('CUA_ANIMATOR_IO', 'Writing an animator instruction failed', { cause: error });
      void this.stop(running);
      return Promise.reject(wrapped);
    }
    if (message.method !== 'point') return reply.promise;
    // An animator that is twice overdue is stopped, which rejects what it left unanswered.
    const overdue = setTimeout(() => {
      void this.stop(running);
    }, 2 * message.timeoutMs);
    overdue.unref?.();
    return reply.promise.finally(() => {
      clearTimeout(overdue);
    });
  }

  /** Clear the owner's border and pointer. Does not start an animator that is not running. */
  async clear(owner: string): Promise<void> {
    if (!this.current) return;
    await this.request({ method: 'clear', owner });
  }

  /**
   * Reject later instructions and stop the animator.
   * @returns Completion after the animator process has exited (or its grace budget elapsed).
   */
  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.current) void this.stop(this.current);
    await Promise.all(this.stops);
  }

  private start(): Running {
    const child = spawn(this.executable, this.args, {
      cwd: dirname(this.executable),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const pending = new Map<number, Deferred<void>>();
    const stderrTail = observeDiagnostics(child.stderr, this.report);
    const { promise: exited, resolve: resolveExited } = deferred<void>();
    let ended = false;
    let running!: Running;
    const gone = (): void => {
      if (this.current !== running) return;
      this.current = undefined;
      for (const reply of pending.values()) reply.reject(new CuaError('CUA_ANIMATOR_EXITED', 'The animator exited.'));
      pending.clear();
    };
    const finish = (code: number | null, signal: NodeJS.Signals | null, error?: Error): void => {
      if (ended) return;
      ended = true;
      if (!running.stopping) {
        if (error)
          this.report(
            new CuaError('CUA_ANIMATOR_STARTUP', `The animator could not start: ${error.message}`, { cause: error }),
          );
        else if (code !== 0 || signal !== null) {
          this.report(
            new CuaError(
              'CUA_ANIMATOR_EXITED',
              `The animator exited (${String(code)}, ${String(signal)}): ${stderrTail()}`,
            ),
          );
        }
      }
      gone();
      resolveExited();
    };
    child.once('close', (code, signal) => finish(code, signal));
    child.once('error', (error) => finish(null, null, error));
    running = { child, pending, exited, stopping: undefined };
    // A write to an animator that has exited fails; its exit already rejects what was pending.
    child.stdin.on('error', () => {});

    const answered = (line: string): void => {
      let reply: Reply;
      try {
        reply = Reply.parse(JSON.parse(line));
      } catch {
        // An unreadable answer leaves every pending instruction without one; stop the animator so
        // its pending requests reject and the next instruction starts a fresh process.
        void this.stop(running);
        return;
      }
      if ('event' in reply) return;
      const waiting = pending.get(reply.id);
      if (!waiting) return;
      pending.delete(reply.id);
      if (reply.error === undefined) waiting.resolve();
      else waiting.reject(new CuaError('CUA_ANIMATOR_FAILED', reply.error));
    };
    // A chunk may end inside an answer; the rest of that line arrives with a later chunk.
    let partial = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      const text = partial + chunk;
      const complete = text.lastIndexOf('\n') + 1;
      partial = text.slice(complete);
      text.slice(0, complete).split('\n').slice(0, -1).forEach(answered);
    });
    return running;
  }

  /** Reject what the animator left unanswered, end its input, terminate it and wait for its exit. */
  private stop(running: Running): Promise<void> {
    if (running.stopping) return running.stopping;
    const stopping = (async () => {
      if (this.current === running) this.current = undefined;
      for (const reply of running.pending.values())
        reply.reject(new CuaError('CUA_ANIMATOR_EXITED', 'The animator exited.'));
      running.pending.clear();
      try {
        running.child.stdin.destroy();
      } catch {
        // already closed
      }
      try {
        running.child.kill();
      } catch {
        // already exited
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        running.exited,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, this.graceMs);
          timer.unref?.();
        }),
      ]);
      if (timer) clearTimeout(timer);
    })()
      .catch(this.report)
      .finally(() => {
        this.stops.delete(stopping);
      });
    running.stopping = stopping;
    this.stops.add(stopping);
    return stopping;
  }
}
