// PR watcher scheduling: one watcher per live Code session, an occasional look at
// open PRs of closed sessions, and the timers that decide when to read GitHub again.
import fs from 'node:fs';
import { PrWatcher, type PrPending } from './pr-watch';
import type { PrBarSettings } from '@shared/pr-bar-settings';
import type { SessionMeta, PrStatus } from '@shared/protocol';
import * as git from './git';

export interface PrWatchEntry {
  watcher: PrWatcher;
  /** The PR this entry is watching: a different number means a different comment history. */
  num?: number;
  timer?: ReturnType<typeof setTimeout>;
  /** The `gh` call in flight: disposing has to wait for it, or Windows keeps the worktree locked. */
  read?: Promise<unknown>;
  /** A look is running; another request waits for it instead of reading the same snapshot twice. */
  busy?: boolean;
  again?: boolean;
}

export interface PrWatchHost {
  bar(): PrBarSettings;
  meta(id: string): SessionMeta;
  metas(): SessionMeta[];
  hasLive(id: string): boolean;
  shuttingDown(): boolean;
  syncBranch(m: SessionMeta): Promise<void>;
  publishPr(m: SessionMeta, status: PrStatus | null): void;
  deliverPrEvent(id: string, entry: PrWatchEntry, pending: PrPending): Promise<void>;
}

export class PrWatchController {
  private readonly watches = new Map<string, PrWatchEntry>();
  /** The slow look at open PRs of sessions that are not open, and the `gh` call it has in flight. */
  private idleTimer?: ReturnType<typeof setTimeout>;
  private idleRead?: { id: string; read: Promise<unknown> };
  private idleBusy = false;
  private watchEpoch = 0;
  private stopped = false;

  constructor(private readonly host: PrWatchHost) {}

  /** Re-read the host's settings after main saved them; display-only changes leave the watcher alone. */
  start(id: string) {
    const m = this.host.meta(id);
    if (m.kind !== 'code' || m.archived || !m.branch || !this.host.hasLive(id)) return;
    if (!this.watches.has(id)) this.watches.set(id, { watcher: new PrWatcher() });
    this.kick(id, 0);
  }

  private unwatch(id: string) {
    const entry = this.watches.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.watches.delete(id);
  }

  /** Look sooner than the schedule says, e.g. right after a turn that may have pushed. */
  kick(id: string, delay = 0) {
    if (!this.host.bar().enabled || this.stopped || this.host.shuttingDown()) return;
    const entry = this.watches.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => void this.prTick(id), delay);
    entry.timer.unref?.();
  }

  private async prTick(id: string) {
    if (!this.host.bar().enabled || this.stopped || this.host.shuttingDown()) return;
    const entry = this.watches.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    // Two overlapping looks could deliver the same event twice: the running one looks again instead.
    if (entry.busy) {
      entry.again = true;
      return;
    }
    entry.busy = true;
    try {
      await this.prLook(id, entry);
    } finally {
      entry.busy = false;
      if (
        entry.again &&
        this.watches.get(id) === entry &&
        this.host.bar().enabled &&
        !(this.stopped || this.host.shuttingDown())
      ) {
        entry.again = false;
        entry.timer = setTimeout(() => void this.prTick(id), 500);
        entry.timer.unref?.();
      }
    }
  }

  private async prLook(id: string, entry: PrWatchEntry) {
    const m = this.host.meta(id);
    const epoch = this.watchEpoch;
    await this.host.syncBranch(m);
    if (epoch !== this.watchEpoch || this.watches.get(id) !== entry || this.stopped || this.host.shuttingDown()) return;
    if (m.kind !== 'code' || m.archived || !m.branch || !this.host.hasLive(id)) return this.unwatch(id);
    entry.read = git.readPr(m.cwd, m.prBinding).catch(() => null);
    const snapshot = (await entry.read) as Awaited<ReturnType<typeof git.readPr>>;
    entry.read = undefined;
    // A look can outlive its session, or be overtaken by a newer one: drop the result then.
    if (epoch !== this.watchEpoch || this.watches.get(id) !== entry || this.stopped || this.host.shuttingDown()) return;
    // A different PR (the branch got a new one) has its own comment history: baseline it again.
    if (snapshot && snapshot.status.num !== entry.num) {
      entry.num = snapshot.status.num;
      entry.watcher.reset();
    }
    const result = entry.watcher.observe(snapshot, {
      autoFixCi: m.autoFixCi,
      autoMerge: m.autoMerge,
      done: m.prAutoDone,
      settings: this.host.bar(),
    });
    this.host.publishPr(m, result.status);
    if (result.pending) void this.host.deliverPrEvent(id, entry, result.pending);
    if (result.done) return;
    entry.timer = setTimeout(() => void this.prTick(id), result.after);
    entry.timer.unref?.();
  }

  scheduleIdle(delay: number) {
    clearTimeout(this.idleTimer);
    if (
      !this.host.bar().enabled ||
      !this.host.bar().watchInactive ||
      this.stopped ||
      this.host.shuttingDown() ||
      this.idleBusy
    )
      return;
    this.idleTimer = setTimeout(() => void this.lookIdlePrs(), delay);
    this.idleTimer.unref?.();
  }

  /**
   * A PR moves on while its session sits closed (merged, conflicting, new comments): read each open one
   * in turn, so the sidebar and the inbox are not left with what was true when it was last opened.
   * Live sessions are left to their own watch.
   */
  private async lookIdlePrs() {
    if (
      !this.host.bar().enabled ||
      !this.host.bar().watchInactive ||
      this.stopped ||
      this.host.shuttingDown() ||
      this.idleBusy
    )
      return;
    this.idleBusy = true;
    const epoch = this.watchEpoch;
    const idle = this.host
      .metas()
      .filter((m) => m.kind === 'code' && !m.archived && m.branch && m.pr?.state === 'open' && !this.watches.has(m.id));
    try {
      for (const { id } of idle) {
        const m = this.host.metas().find((x) => x.id === id);
        if (!m || m.archived || this.watches.has(id) || !fs.existsSync(m.cwd)) continue;
        await this.host.syncBranch(m);
        if (epoch !== this.watchEpoch || this.stopped || this.host.shuttingDown()) return;
        if (m.archived || this.watches.has(id) || !this.host.metas().includes(m)) continue;
        const read = git.readPr(m.cwd, m.prBinding).catch(() => null);
        this.idleRead = { id, read };
        const snapshot = await read;
        this.idleRead = undefined;
        if (epoch !== this.watchEpoch || this.stopped || this.host.shuttingDown()) return;
        // Opened, archived or removed meanwhile: its own watch, or nobody, has the say now.
        if (snapshot && this.host.metas().includes(m) && !m.archived && !this.watches.has(id))
          this.host.publishPr(m, snapshot.status);
      }
    } catch {
      // One unreadable repository must not end the looks for the rest.
    } finally {
      this.idleRead = undefined;
      this.idleBusy = false;
      this.scheduleIdle(this.host.bar().idleSeconds * 1000);
    }
  }

  get epoch(): number {
    return this.watchEpoch;
  }

  /** Settings changed: forget running looks, and reset watchers when the bar is turned off. */
  resetForSettings(enabled: boolean) {
    this.watchEpoch++;
    for (const entry of this.watches.values()) {
      clearTimeout(entry.timer);
      entry.again = false;
      if (!enabled) entry.watcher.reset();
    }
  }

  /** Stop watching a session and wait for any in-flight reads that would lock its worktree. */
  async release(id: string): Promise<void> {
    const entry = this.watches.get(id);
    this.unwatch(id);
    await entry?.read;
    if (this.idleRead?.id === id) await this.idleRead.read;
  }

  /** Shutdown: stop timers and ignore results still in flight. */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.idleTimer);
  }
}
