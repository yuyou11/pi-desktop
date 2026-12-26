// Agent host: an Electron utilityProcess that runs every pi session in-process
// through the SDK. The main process talks to it over the parent port with
// id-correlated calls; session events flow back as a single event stream.
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { BrowserTaskCommand } from '@shared/browser-task';
import { setActiveLocale } from '@shared/i18n/runtime';
import type { HostMethod, HostToMain, MainToHost } from '@shared/protocol';
import { importAttachments } from './attachments';
import * as git from './git';
import { sessionHandlers } from './handlers';
import { ChannelService } from './channels/service';
import { applyChildPath } from './env';
import { SessionHub } from './hub';
import { isTransferMethod } from '@shared/remote';
import { workspaceCall } from './remote/workspace';
import { transferCall } from './remote/transfer';
import { Scheduler } from './scheduler';
import { Store } from './store';
import { configureNetwork } from './network';

interface ParentPort {
  on(event: 'message', listener: (e: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}
// SAFETY: Electron utilityProcess adds parentPort to process; its presence is checked below.
const port = (process as unknown as { parentPort?: ParentPort }).parentPort;
if (!port) throw new Error('The agent host must run as an Electron utilityProcess');

applyChildPath();
configureNetwork();

function send(message: HostToMain) {
  try {
    port!.postMessage(message);
  } catch {
    // Something in an event was not structured-cloneable: fall back to plain data.
    port!.postMessage(JSON.parse(JSON.stringify(message)));
  }
}

const browserCalls = new Map<string, (reply: Extract<MainToHost, { kind: 'browser-result' }>) => void>();
function runBrowser(sid: string, command: BrowserTaskCommand, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const id = randomUUID();
  return new Promise<unknown>((resolve, reject) => {
    const abort = () => {
      browserCalls.delete(id);
      send({ kind: 'browser-abort', id });
      reject(new Error('Browser task cancelled.'));
    };
    browserCalls.set(id, (reply) => {
      signal?.removeEventListener('abort', abort);
      if (reply.ok) resolve(reply.value);
      else reject(new Error(reply.error));
    });
    signal?.addEventListener('abort', abort, { once: true });
    send({ kind: 'browser-command', id, sid, command });
  });
}

let dataDir = '';
let hub: SessionHub | null = null;
let scheduler: Scheduler | null = null;
let channels: ChannelService | null = null;
let resolveReady!: (hub: SessionHub) => void;
const ready = new Promise<SessionHub>((resolve) => (resolveReady = resolve));

type Handler = (...args: any[]) => unknown;
const withHub =
  (fn: (hub: SessionHub, ...args: any[]) => unknown): Handler =>
  async (...args) =>
    fn(await ready, ...args);

const handlers: Record<HostMethod, Handler> = {
  'host:locale': (locale) => setActiveLocale(locale),
  'host:prBarChanged': withHub((h) => h.refreshPrBarSettings()),
  'host:compactionSettingsChanged': withHub((h) => h.refreshCompactionSettings()),
  'host:init': async (options) => {
    const { agentDir, demo, locale } = options;
    dataDir = options.dataDir;
    setActiveLocale(locale);
    if (hub) return;
    hub = new SessionHub({
      dataDir,
      agentDir,
      demoModel: demo,
      browser: runBrowser,
      emit: (event) => {
        // The IM bridge reads turns from the same stream the window does.
        channels?.observe(event);
        send({ kind: 'event', event });
      },
    });
    {
      const created = hub;
      try {
        await created.init();
        // The scheduler writes the task list; the pages showing it read it again (see HOST_RESOURCES).
        scheduler = new Scheduler(new Store(dataDir), created, () =>
          send({ kind: 'event', event: { type: 'changed', resource: 'tasks' } }),
        );
        created.scheduler = scheduler;
        scheduler.start();
        // IM channels: a chat app drives the same sessions the window does. Optional network work, so it
        // starts in the background and reports failures through its own state.
        channels = new ChannelService(created, new Store(path.join(dataDir, 'channels')));
        void channels.init().catch(() => undefined);
        resolveReady(created);
      } catch (err) {
        // A half-initialized host must not linger with a permanently pending
        // ready promise. Clean up everything and exit so the next main-process call retries.
        hub = null;
        scheduler?.stop();
        scheduler = null;
        await channels?.shutdown().catch(() => undefined);
        channels = null;
        await created.shutdown().catch(() => undefined);
        setTimeout(() => process.exit(1), 0);
        throw err;
      }
    }
  },
  'host:cancelLogins': withHub((h) => h.admin.cancelAll()),
  'host:meta': withHub((h, id) => ({ ...h.meta(id) })),
  'host:sessionPath': withHub((h, id, rel) => h.resolvePath(id, rel)),
  'host:importAttachments': (sources) => importAttachments(sources),
  'host:transfer': (method, args) => {
    if (!isTransferMethod(method)) throw new Error(`Unknown transfer: ${method}`);
    return transferCall(dataDir, method, args);
  },
  'host:workspace': withHub((h, method, args) => workspaceCall(h.projects, method, args)),
  'host:worktree': (dir) => git.worktreeInfo(dir),
  // A desktop plugin's page asked for something: its own host entry answers (see `PluginHosts`).
  'host:pluginCall': withHub((h, plugin, method, args) => h.pluginHosts.call(plugin, method, args)),
  'host:shutdown': async () => {
    scheduler?.stop();
    await channels?.shutdown();
    await hub?.shutdown();
  },

  ...sessionHandlers(
    ready,
    () => scheduler,
    () => channels,
  ),
};

port.on('message', async ({ data }) => {
  const msg = data as MainToHost;
  if (msg?.kind === 'browser-result') {
    const settle = browserCalls.get(msg.id);
    browserCalls.delete(msg.id);
    settle?.(msg);
    return;
  }
  if (msg?.kind !== 'call') return;
  const handler = handlers[msg.method];
  try {
    if (!handler) throw new Error(`Unknown agent host method: ${msg.method}`);
    const value = await handler(...msg.args);
    send({ kind: 'result', id: msg.id, ok: true, value });
  } catch (err) {
    send({ kind: 'result', id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

// A stray rejection inside a tool or extension must not take every session down.
process.on('unhandledRejection', (reason) => {
  console.error('[agent host] unhandled rejection:', reason);
});
