// Key-activated providers use their own `/models` endpoint for display names instead
// of relying only on pi's shipped or pi.dev catalog.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { HostEvent } from '@shared/protocol';
import { SessionHub } from '../src/agent/hub';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-desktop-official-names-'));
process.env.PI_OFFLINE = '1';
let server: http.Server;
let baseUrl: string;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'list',
          data: [{ id: 'official-model', name: 'Official Model Name' }],
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test server address');
  baseUrl = `http://127.0.0.1:${address.port}/v1`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function makeHub(agentDir: string, dataDir: string, events: HostEvent[] = []) {
  const hub = new SessionHub({ dataDir, agentDir, emit: (event) => events.push(event) });
  await hub.init();
  return hub;
}

it('syncs custom endpoint model names from its own /models endpoint', async () => {
  const agentDir = path.join(tmp, 'custom-agent');
  const dataDir = path.join(tmp, 'custom-data');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(
    path.join(agentDir, 'models.json'),
    JSON.stringify({
      providers: {
        'local-gw': {
          baseUrl,
          api: 'openai-completions',
          models: [
            { id: 'official-model', name: 'Old Name' },
            { id: 'unchanged-model', name: 'Stays Named' },
          ],
        },
      },
    }),
  );
  fs.writeFileSync(
    path.join(agentDir, 'auth.json'),
    JSON.stringify({ 'local-gw': { type: 'api_key', key: 'sk-test' } }),
    { mode: 0o600 },
  );
  const hub = await makeHub(agentDir, dataDir);
  try {
    await hub.refreshModels({ providers: ['local-gw'], allowNetwork: true });
    const models = await hub.listModels();
    expect(models.models.find((model) => model.provider === 'local-gw' && model.id === 'official-model')?.name).toBe(
      'Official Model Name',
    );
    expect(models.models.find((model) => model.provider === 'local-gw' && model.id === 'unchanged-model')?.name).toBe(
      'Stays Named',
    );
    const endpoint = (await hub.admin.catalog()).endpoints.find((item) => item.id === 'local-gw');
    expect(endpoint?.models.find((model) => model.id === 'official-model')?.name).toBe('Official Model Name');
    expect(hub.admin.providerModels('local-gw').models.find((model) => model.id === 'official-model')?.name).toBe(
      'Official Model Name',
    );
  } finally {
    await hub.shutdown();
  }
});

it('syncs a built-in API-key provider from its official endpoint', async () => {
  const agentDir = path.join(tmp, 'builtin-agent');
  const dataDir = path.join(tmp, 'builtin-data');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(
    path.join(agentDir, 'auth.json'),
    JSON.stringify({ deepseek: { type: 'api_key', key: 'sk-deepseek' } }),
    { mode: 0o600 },
  );
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  let seenAuth: string | null = null;
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (url === 'https://api.deepseek.com/v1/models') {
      seenAuth = new Headers(init?.headers).get('authorization');
      return new Response(JSON.stringify({ data: [{ id: 'deepseek-flash', name: 'Official DeepSeek Flash 1214' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(null, { status: 404 });
  }) as typeof fetch);
  const hub = await makeHub(agentDir, dataDir);
  try {
    await hub.refreshModels({ providers: ['deepseek'], allowNetwork: true });
    const models = await hub.listModels();
    expect(models.models.find((model) => model.provider === 'deepseek' && model.id === 'deepseek-flash')?.name).toBe(
      'Official DeepSeek Flash 1214',
    );
    expect(calls).toContain('https://api.deepseek.com/v1/models');
    expect(seenAuth).toBe('Bearer sk-deepseek');
  } finally {
    await hub.shutdown();
    vi.stubGlobal('fetch', originalFetch);
  }
});
