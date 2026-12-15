import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { ModelsRefreshOptions, ModelsRefreshResult } from '@earendil-works/pi-ai';
import type { HostEvent } from '@shared/protocol';
import { SessionHub } from '../src/agent/hub';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-desktop-startup-refresh-'));
process.env.PI_OFFLINE = '1';
process.env.PI_CODING_AGENT_DIR = path.join(tmp, 'agent');

afterEach(() => vi.restoreAllMocks());
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function makeHub(events: HostEvent[]) {
  const hub = new SessionHub({
    dataDir: path.join(tmp, 'data'),
    agentDir: path.join(tmp, 'agent'),
    emit: (event) => events.push(event),
  });
  await hub.init();
  return hub;
}

const modelEvents = (events: HostEvent[]) =>
  events.filter((event) => event.type === 'changed' && event.resource === 'models');

it('force-refreshes every provider catalog in the background on startup and announces the result', async () => {
  const events: HostEvent[] = [];
  let settle!: (result: ModelsRefreshResult) => void;
  const pending = new Promise<ModelsRefreshResult>((resolve) => {
    settle = resolve;
  });
  const original = ModelRuntime.prototype.refresh;
  const calls: (ModelsRefreshOptions | undefined)[] = [];
  vi.spyOn(ModelRuntime.prototype, 'refresh').mockImplementation(function (this: ModelRuntime, options) {
    calls.push(options);
    if (options?.force) return pending;
    return original.call(this, options);
  });
  const hub = await makeHub(events);
  try {
    await expect.poll(() => calls.some((options) => options?.force === true)).toBe(true);
    expect(calls.find((options) => options?.force === true)?.providers).toBeUndefined();
    expect(modelEvents(events)).toHaveLength(0);
    settle({ aborted: false, errors: new Map([['openrouter', new Error('offline')]]) });
    await expect.poll(() => modelEvents(events).length).toBe(1);
  } finally {
    await hub.shutdown();
  }
});

it('keeps startup refresh failures silent', async () => {
  const events: HostEvent[] = [];
  const original = ModelRuntime.prototype.refresh;
  vi.spyOn(ModelRuntime.prototype, 'refresh').mockImplementation(function (this: ModelRuntime, options) {
    if (options?.force) return Promise.reject(new Error('offline'));
    return original.call(this, options);
  });
  const hub = await makeHub(events);
  try {
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(modelEvents(events)).toHaveLength(0);
  } finally {
    await hub.shutdown();
  }
});
