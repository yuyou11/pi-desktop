// Model management end to end against the real pi SDK: provider catalog, custom
// endpoint discovery, models.dev alignment, auth.json credentials and logout.
// Network is disabled (PI_OFFLINE) and discovery talks to a local test server.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { HostEvent } from '@shared/protocol';
import { SessionHub } from '../src/agent/hub';
import { sessionHandlers } from '../src/agent/handlers';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-desktop-model-admin-'));
const agentDir = path.join(tmp, 'agent');
const dataDir = path.join(tmp, 'data');
process.env.PI_OFFLINE = '1';
process.env.PI_CODING_AGENT_DIR = agentDir;

let server: http.Server;
let baseUrl: string;
let hub: SessionHub;
const events: HostEvent[] = [];
const tiers: (string | undefined)[] = [];
let completionText = 'Done';

async function waitFor<T extends HostEvent['type']>(
  type: T,
  timeoutMs = 5_000,
): Promise<Extract<HostEvent, { type: T }>> {
  const started = Date.now();
  for (;;) {
    const hit = events.find((event) => event.type === type);
    if (hit) return hit as Extract<HostEvent, { type: T }>;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${type}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const authJson = () => JSON.parse(fs.readFileSync(path.join(agentDir, 'auth.json'), 'utf8'));
const modelsJson = () => JSON.parse(fs.readFileSync(path.join(agentDir, 'models.json'), 'utf8'));

beforeAll(async () => {
  fs.mkdirSync(path.join(dataDir, 'cache'), { recursive: true });
  // Seed the models.dev cache so alignment never reaches the network.
  fs.writeFileSync(
    path.join(dataDir, 'cache', 'models-dev.json'),
    JSON.stringify({
      fetchedAt: Date.now(),
      providers: {
        openai: [{ id: 'test-model', name: 'Test Model', context: 12345, output: 6789, cost: { input: 1, output: 2 } }],
      },
    }),
  );
  server = http.createServer((req, res) => {
    if (req.url?.endsWith('/v1/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'test-model' }, { id: 'mystery-model' }] }));
      return;
    }
    if (req.url?.endsWith('/v1/chat/completions')) {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const request = JSON.parse(body);
        tiers.push(request.service_tier);
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(
          `data: ${JSON.stringify({ id: 'completion', model: request.model, choices: [{ index: 0, delta: { content: completionText }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
        );
      });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test server address');
  baseUrl = `http://127.0.0.1:${address.port}/v1`;

  hub = new SessionHub({ dataDir, agentDir, emit: (event) => events.push(event) });
  await hub.init();
});

afterAll(async () => {
  await hub?.shutdown();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('SessionHub model admin', () => {
  it('lists providers and their auth methods', async () => {
    const catalog = await hub.admin.catalog();
    const ids = catalog.providers.map((provider) => provider.id);
    expect(ids).toContain('anthropic');
    expect(ids).toContain('openai');
    const anthropic = catalog.providers.find((provider) => provider.id === 'anthropic')!;
    expect(anthropic.oauth).toBe(true);
    expect(anthropic.apiKeyLogin).toBe(true);
    expect(anthropic.configured).toBe(false);
    expect(catalog.paths.auth).toBe(path.join(agentDir, 'auth.json'));
    expect(catalog.paths.models).toBe(path.join(agentDir, 'models.json'));
    expect(catalog.catalogAt).toBeGreaterThan(0);
  });

  it('discovers models from an endpoint and aligns their metadata', async () => {
    const result = await hub.admin.discover({ id: 'local-gw', baseUrl, api: 'openai-completions', models: [] });
    expect(result.error).toBeUndefined();
    expect(result.models.map((model) => model.id)).toEqual(['mystery-model', 'test-model']);
    expect(result.models.find((model) => model.id === 'test-model')).toMatchObject({
      name: 'Test Model',
      contextWindow: 12345,
      maxTokens: 6789,
      cost: { input: 1, output: 2 },
      source: 'models.dev',
    });
  });

  it('saves the endpoint, stores its key in auth.json and makes the models available', async () => {
    const discovered = await hub.admin.discover({ id: 'local-gw', baseUrl, api: 'openai-completions', models: [] });
    const catalog = await hub.admin.saveEndpoint({
      id: 'local-gw',
      name: 'Local Gateway',
      baseUrl,
      api: 'openai-completions',
      apiKey: 'secret-key',
      models: discovered.models,
    });
    const endpoint = catalog.endpoints.find((item) => item.id === 'local-gw')!;
    expect(endpoint).toMatchObject({ name: 'Local Gateway', builtin: false, keySet: true, api: 'openai-completions' });
    expect(endpoint.models).toHaveLength(2);
    // Key stays out of models.json and lands in pi's credential store.
    expect(modelsJson().providers['local-gw'].apiKey).toBeUndefined();
    expect(authJson()['local-gw']).toMatchObject({ type: 'api_key', key: 'secret-key' });
    const models = await hub.listModels();
    expect(models.models.map((model) => `${model.provider}/${model.id}`)).toContain('local-gw/test-model');
    const configured = (await hub.admin.catalog()).providers.find((provider) => provider.id === 'local-gw')!;
    expect(configured).toMatchObject({ configured: true, authType: 'api_key', credential: true, custom: true });
  });

  it('keeps the Composer empty when the prediction model abstains', async () => {
    await hub.admin.saveEndpoint({
      id: 'prediction-gateway',
      baseUrl,
      api: 'openai-completions',
      apiKey: 'test-key',
      models: [{ id: 'chat-model' }, { id: 'suggestion-model' }],
    });
    const own = 'prediction-gateway/chat-model';
    const modelId = 'prediction-gateway/suggestion-model';
    const session = await hub.create({ kind: 'work', projectPath: null, model: own, autoName: false });
    hub.update(session.id, { autoUpdateMetadata: false });
    events.length = 0;
    await hub.prompt(session.id, { text: 'Check the status', attachments: [] }, 'steer');
    await expect
      .poll(() => events.some((e) => e.type === 'pi' && e.sessionId === session.id && e.event.type === 'agent_settled'))
      .toBe(true);
    const requests = tiers.length;
    completionText = 'NONE';
    try {
      expect(await hub.suggest(session.id, { model: 'fixed', modelId })).toBeNull();
      expect(tiers).toHaveLength(requests + 1); // No retry on the session model and no generic fallback.
      completionText = 'Show me the validation results';
      expect(await hub.suggest(session.id, { model: 'fixed', modelId })).toEqual({ text: completionText });

      const complete = vi.spyOn(hub.models, 'completeSimple');
      try {
        const options = { model: 'fixed', modelId, context: 3 } as const;
        complete.mockRejectedValueOnce(new Error('Prediction provider unavailable'));
        expect(await hub.suggest(session.id, options)).toEqual({ text: completionText });
        expect(complete.mock.calls.map(([model]) => model.id)).toEqual(['suggestion-model', 'chat-model']);

        complete.mockClear().mockRejectedValueOnce(new Error('Offline')).mockRejectedValueOnce(new Error('Offline'));
        expect(await hub.suggest(session.id, options)).toBeNull();
        expect(complete).toHaveBeenCalledTimes(2);

        complete.mockClear().mockImplementationOnce(
          (_model, _context, options) =>
            new Promise((_, reject) => {
              options?.signal?.addEventListener('abort', () => reject(new Error('Prediction superseded')), {
                once: true,
              });
            }),
        );
        const superseded = hub.suggest(session.id, options);
        const current = hub.suggest(session.id, options);
        expect(await superseded).toBeNull();
        expect(await current).toEqual({ text: completionText });
        expect(complete).toHaveBeenCalledTimes(2); // The superseded request must not fall back.
      } finally {
        complete.mockRestore();
      }
    } finally {
      completionText = 'Done';
    }
  });

  it('persists custom Fast capability and sends the tier only for an opted-in session', async () => {
    const draft = {
      id: 'fast-gateway',
      baseUrl,
      api: 'openai-completions',
      models: [
        { id: 'gpt-99', supportsFast: true },
        { id: 'gpt-6.1-sol', supportsFast: false },
      ],
    };
    await hub.admin.saveEndpoint(draft);
    const catalog = await hub.admin.catalog();
    const endpoint = catalog.endpoints.find((item) => item.id === draft.id);
    expect(endpoint?.models).toMatchObject(draft.models);
    const models = (await hub.listModels()).models.filter((m) => m.provider === draft.id);
    expect(models).toEqual(expect.arrayContaining(draft.models.map((m) => expect.objectContaining(m))));

    const fast = 'fast-gateway/gpt-99';
    const disabled = 'fast-gateway/gpt-6.1-sol';
    const handlers = sessionHandlers(Promise.resolve(hub), () => null);
    const session = await hub.create({
      kind: 'work',
      projectPath: null,
      model: fast,
      fastModel: fast,
      autoName: false,
    });
    const unsupported = await hub.create({ kind: 'work', projectPath: null, model: disabled, fastModel: disabled });
    expect(unsupported.fastModel).toBeUndefined();
    expect(session.fastModel).toBe(fast);
    await hub.update(session.id, { autoUpdateMetadata: false });
    const ask = async () => {
      events.length = 0;
      await hub.prompt(session.id, { text: 'Hello', attachments: [] }, 'steer');
      await expect
        .poll(() =>
          events.some((e) => e.type === 'pi' && e.sessionId === session.id && e.event.type === 'agent_settled'),
        )
        .toBe(true);
    };
    tiers.length = 0;
    // A delayed toggle for a previous model must not clear the current model's Fast setting.
    await handlers['sessions:setFast'](session.id, disabled, false);
    expect((await hub.open(session.id)).meta.fastModel).toBe(fast);
    await ask();
    await handlers['sessions:setFast'](session.id, fast, false);
    expect((await hub.open(session.id)).meta.fastModel).toBeUndefined();
    await ask();
    await expect(handlers['sessions:setFast'](session.id, disabled, true)).rejects.toThrow(/Fast/);
    await handlers['sessions:setFast'](session.id, fast, true);
    expect((await hub.open(session.id)).meta.fastModel).toBe(fast);
    await hub.setModel(session.id, fast);
    expect((await hub.open(session.id)).meta.fastModel).toBe(fast);
    await ask();
    await hub.setModel(session.id, disabled);
    expect((await hub.open(session.id)).meta.fastModel).toBeUndefined();
    await expect(hub.setFast(session.id, disabled, true)).rejects.toThrow(/Fast/);
    await ask();
    expect(tiers).toEqual(['priority', undefined, 'priority', undefined]);

    await hub.admin.saveEndpoint({ ...draft, models: [{ id: 'gpt-99' }, draft.models[1]] });
    expect(hub.admin.fastCapability(fast)).toBeUndefined();
    expect(hub.admin.fastCapability(disabled)).toBe(false);
  });

  it('relogins through the pi prompt flow and removes the credential on logout', async () => {
    events.length = 0;
    const pending = hub.admin.login('local-gw', 'api_key');
    const prompt = await waitFor('auth_prompt');
    expect(prompt.prompt).toMatchObject({ type: 'secret' });
    hub.admin.respond(prompt.loginId, prompt.requestId, 'rotated-key');
    await pending;
    expect(authJson()['local-gw']).toMatchObject({ key: 'rotated-key' });

    await hub.admin.logout('local-gw');
    expect(authJson()['local-gw']).toBeUndefined();
    const endpoint = (await hub.admin.catalog()).endpoints.find((item) => item.id === 'local-gw')!;
    expect(endpoint.keySet).toBe(false);
  });

  it('uses the documented placeholder key for a keyless local endpoint', async () => {
    await hub.admin.saveEndpoint({
      id: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      api: 'openai-completions',
      models: [{ id: 'qwen2.5-coder:7b' }],
    });
    expect(modelsJson().providers.ollama.apiKey).toBe('local');
    const endpoint = (await hub.admin.catalog()).endpoints.find((item) => item.id === 'ollama')!;
    expect(endpoint.keySet).toBe(true);
    expect(endpoint.keySource).toBe('models.json');
  });

  it('loads manual overrides and recovers endpoints with old zero limits', async () => {
    await hub.admin.saveEndpoint({
      id: 'editable',
      baseUrl,
      api: 'openai-completions',
      models: [
        {
          id: 'test-model',
          name: 'My Model',
          contextWindow: 64000,
          maxTokens: 4000,
          reasoning: false,
          input: ['text'],
          cost: { input: 0, output: 0.25, cacheRead: 0, cacheWrite: 0 },
        },
      ],
    });
    const overridden = (await hub.admin.catalog()).endpoints.find((item) => item.id === 'editable')!.models[0];
    expect(overridden).toMatchObject({
      name: 'My Model',
      contextWindow: 64000,
      maxTokens: 4000,
      cost: { input: 0, output: 0.25 },
    });
    const data = modelsJson();
    data.providers.editable.models.push({ id: 'image-model', contextWindow: 0, maxTokens: 0 });
    fs.writeFileSync(path.join(agentDir, 'models.json'), JSON.stringify(data));
    const endpoint = (await hub.admin.catalog()).endpoints.find((item) => item.id === 'editable')!;
    const saved = await hub.admin.saveEndpoint(endpoint);
    expect(saved.errors).toEqual([]);
    expect(modelsJson().providers.editable.models[1]).toEqual({ id: 'image-model' });
    const available = (await hub.listModels()).models.find(
      (model) => model.provider === 'editable' && model.id === 'test-model',
    );
    expect(available).toBeDefined();
  });

  it('removes an endpoint and its credential', async () => {
    await hub.admin.saveEndpoint({
      id: 'gone',
      baseUrl,
      api: 'openai-completions',
      apiKey: 'x',
      models: [{ id: 'test-model' }],
    });
    expect(authJson().gone).toMatchObject({ key: 'x' });
    const catalog = await hub.admin.removeEndpoint('gone');
    expect(catalog.endpoints.some((item) => item.id === 'gone')).toBe(false);
    expect(modelsJson().providers.gone).toBeUndefined();
    expect(authJson().gone).toBeUndefined();
  });

  it('reports a built-in provider’s own models so the user can keep just the ones they want', async () => {
    const found = hub.admin.providerModels('openai');
    expect(found.baseUrl).toContain('openai');
    expect(found.models.length).toBeGreaterThan(0);
    expect(found.models[0]).toMatchObject({ id: expect.any(String), source: 'endpoint' });
    expect(() => hub.admin.providerModels('no-such-provider')).toThrow(/no-such-provider/);

    // What the chooser saves: a built-in override holding only the picked model.
    const kept = found.models[0];
    const saved = await hub.admin.saveEndpoint({ id: 'openai', baseUrl: found.baseUrl, api: '', models: [kept] });
    expect(saved.errors).toEqual([]);
    const override = saved.endpoints.find((item) => item.id === 'openai')!;
    expect(override.builtin).toBe(true);
    expect(override.models.map((model) => model.id)).toEqual([kept.id]);
    expect(modelsJson().providers.openai.models).toHaveLength(1);
  });
});
