// The main process side of the agent host: forks the utilityProcess, correlates
// calls with results, and relays its event stream. A crashed host is restarted
// (and re-initialised) by the next call, so one bad tool run cannot wedge the app.
import { utilityProcess, type UtilityProcess } from 'electron';
import type { HostEvent, HostInitOptions, HostMethod, HostToMain, MainToHost } from '@shared/protocol';

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

export class AgentClient {
  private child: UtilityProcess | null = null;
  private ready: Promise<void> | null = null;
  private pending = new Map<number, Pending>();
  private seq = 0;
  private stderr = '';
  private stopping = false;
  private spawnError: Error | null = null;

  constructor(
    private readonly modulePath: string,
    private readonly init: () => HostInitOptions,
    private readonly onEvent: (event: HostEvent) => void,
    private readonly browser?: {
      run(message: Extract<HostToMain, { kind: 'browser-command' }>): Promise<unknown>;
      abort(id: string): void;
    },
    private readonly forkProcess: typeof utilityProcess.fork = (...args) => utilityProcess.fork(...args),
  ) {}

  private spawn() {
    let child: UtilityProcess;
    try {
      child = this.forkProcess(this.modulePath, [], { serviceName: 'Pi Agent Host', stdio: 'pipe' });
    } catch (err) {
      // fork() may throw synchronously (missing executable, bad options). Keep
      // start()/call() promise-based so main can still create the window.
      this.child = null;
      this.spawnError = err instanceof Error ? err : new Error(String(err));
      this.ready = Promise.resolve();
      return;
    }
    this.child = child;
    this.spawnError = null;
    this.stderr = '';
    child.stdout?.on('data', (d: Buffer) => process.stdout.write(d));
    child.stderr?.on('data', (d: Buffer) => {
      this.stderr = (this.stderr + d.toString()).slice(-20000);
      process.stderr.write(d);
    });
    child.on('message', (msg: HostToMain) => {
      if (this.child !== child) return;
      if (msg.kind === 'event') return this.onEvent(msg.event);
      if (msg.kind === 'browser-abort') return this.browser?.abort(msg.id);
      if (msg.kind === 'browser-command') {
        const reply = (message: MainToHost) => {
          if (this.child === child) child.postMessage(message);
        };
        void Promise.resolve()
          .then(() => {
            if (!this.browser) throw new Error('Browser is not available.');
            return this.browser.run(msg);
          })
          .then(
            (value) => reply({ kind: 'browser-result', id: msg.id, ok: true, value }),
            (error) =>
              reply({
                kind: 'browser-result',
                id: msg.id,
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              }),
          )
          .catch(() => {});
        return;
      }
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.value);
      else p.reject(new Error(msg.error));
    });
    child.on('exit', (code) => {
      if (this.child !== child) return;
      this.child = null;
      this.ready = null;
      for (const p of this.pending.values()) p.reject(new Error(`The agent host exited (${code})`));
      this.pending.clear();
      if (!this.stopping) this.onEvent({ type: 'host_exit', code, stderr: this.stderr.slice(-4000) });
    });
    this.ready = this.send('host:init', [this.init()]).then(() => {});
  }

  private send(method: HostMethod, args: unknown[]): Promise<unknown> {
    const child = this.child;
    if (!child) return Promise.reject(new Error('The agent host is not running'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        child.postMessage({ kind: 'call', id, method, args } satisfies MainToHost);
      } catch (err) {
        this.pending.delete(id);
        reject(err as Error);
      }
    });
  }

  async start() {
    if (!this.child) this.spawn();
    if (this.spawnError) throw this.spawnError;
    await this.ready;
  }

  async call<T = unknown>(method: HostMethod, ...args: unknown[]): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      if (!this.child) this.spawn();
      if (this.spawnError) throw this.spawnError;
      await this.ready;
      // The host may exit between ready resolving and send reading the child. Nothing was sent,
      // so start a fresh host and try once more instead of failing the user's action.
      if (!this.child) {
        if (attempt === 0) continue;
        throw new Error('The agent host is not running');
      }
      try {
        return (await this.send(method, args)) as T;
      } catch (err) {
        if (attempt === 0 && !this.child && (err as Error).message === 'The agent host is not running') continue;
        throw err;
      }
    }
  }

  /** Orderly shutdown: dispose sessions, then end the process. */
  async stop() {
    if (!this.child) return;
    this.stopping = true;
    const child = this.child;
    await Promise.race([this.send('host:shutdown', []).catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
    child.kill();
  }
}
