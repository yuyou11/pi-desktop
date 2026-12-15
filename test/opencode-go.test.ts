// OpenCode Go: the gateway catalog mapping, the route-key normalisation and the
// request header that keeps a conversation's prompt cache warm.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAssistantMessageEventStream, InMemoryModelsStore, type AssistantMessage } from '@earendil-works/pi-ai';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { opencodeGoProvider } from '../src/agent/opencode-go-catalog';
import { opencodeSessionValue } from '../src/agent/request-hook/opencode';
import { recordRequests } from '../src/agent/request-hook/hook';
import { RequestLog } from '../src/agent/request-hook/log';
import { withOrigin } from '../src/agent/request-hook/origin';
import {
  isOpencodeCatalog,
  isOpencodeGoUrl,
  OPENCODE_GO_BASE_URL,
  OPENCODE_SESSION_HEADER,
  parseOpencodeCatalog,
} from '../src/shared/opencode-go';

/** The shape the Go gateway's `/models` answers with, trimmed to what matters here. */
const catalog = {
  object: 'list',
  data: [
    {
      id: 'deepseek-v4.1-flash',
      object: 'model',
      name: 'DeepSeek V4.1 Flash',
      type: 'chat',
      owned_by: 'opencode',
      modalities: { input: ['text', 'image/png', 'image/jpeg'], output: ['text'] },
      capabilities: { tools: { supported: true }, reasoning: { supported: true, effort: ['low', 'high'] } },
      limit: { context: 1000000, output: 384000 },
      cost: {
        text: {
          input: { price: 0.15, cache: { read: 0.003 } },
          output: { price: 0.6 },
        },
      },
      api: { 'chat-completions': { base_url: 'https://opencode.ai/inference/go/openai/v1' } },
      recommended_api: 'chat-completions',
    },
    {
      id: 'image-only',
      type: 'image',
      limit: { context: 1000, output: 100 },
    },
    {
      id: 'kimi-k2',
      type: 'chat',
      name: 'Kimi K2',
      limit: { context: 200000, output: 32000 },
      api: { 'chat-completions': {} },
    },
  ],
};

describe('OpenCode Go catalog', () => {
  it('recognises the gateway payload, not a plain OpenAI list', () => {
    expect(isOpencodeCatalog(catalog)).toBe(true);
    expect(isOpencodeCatalog({ data: [{ id: 'gpt-4o', object: 'model' }] })).toBe(false);
    expect(isOpencodeCatalog(null)).toBe(false);
  });

  it('maps limits, prices, modalities and reasoning', () => {
    const [flash, kimi] = parseOpencodeCatalog(catalog);
    expect(flash).toEqual({
      id: 'deepseek-v4.1-flash',
      api: 'openai-completions',
      baseUrl: 'https://opencode.ai/inference/go/openai/v1',
      name: 'DeepSeek V4.1 Flash',
      contextWindow: 1000000,
      maxTokens: 384000,
      reasoning: true,
      thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
      input: ['text', 'image'],
      cost: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 },
      source: 'endpoint',
    });
    // A model without pricing keeps the metadata it has and no invented cost; without a declared
    // endpoint it falls back to the gateway path for its protocol.
    expect(kimi).toMatchObject({ id: 'kimi-k2', contextWindow: 200000, maxTokens: 32000 });
    expect(kimi.api).toBe('openai-completions');
    expect(kimi.cost).toBeUndefined();
    expect(kimi.reasoning).toBeUndefined();
  });

  it('gives each model the protocol its row declares', () => {
    const rows = {
      data: [
        {
          id: 'claude-x',
          type: 'chat',
          api: { messages: { base_url: 'https://opencode.ai/inference/go/anthropic/v1' } },
        },
        { id: 'gpt-x', type: 'chat', api: { responses: {} }, recommended_api: 'responses' },
        {
          id: 'gemini-x',
          type: 'chat',
          api: { interactions: {}, 'generate-content': {} },
          recommended_api: 'interactions',
        },
      ],
    };
    expect(parseOpencodeCatalog(rows)).toMatchObject([
      { id: 'claude-x', api: 'anthropic-messages' },
      { id: 'gemini-x', api: 'google-generative-ai', baseUrl: 'https://opencode.ai/inference/go/google/v1beta' },
      { id: 'gpt-x', api: 'openai-responses', baseUrl: 'https://opencode.ai/inference/go/openai/v1' },
    ]);
    // A row with no protocol pi can speak is skipped rather than saved as an unusable model.
    expect(parseOpencodeCatalog({ data: [{ id: 'weird', type: 'chat', api: { interactions: {} } }] })).toEqual([]);
  });

  it('skips non-chat rows, duplicates and rows without an id', () => {
    const models = parseOpencodeCatalog(catalog);
    expect(models.map((m) => m.id)).toEqual(['deepseek-v4.1-flash', 'kimi-k2']);
    expect(parseOpencodeCatalog({ data: [{ type: 'chat' }, null, 3] })).toEqual([]);
    expect(parseOpencodeCatalog('nope')).toEqual([]);
  });

  it('knows the gateway base URLs', () => {
    const gateways = [
      OPENCODE_GO_BASE_URL,
      'https://opencode.ai/inference/go/v1',
      'https://opencode.ai/inference/v1',
      'https://opencode.ai/inference/go/anthropic/v1',
    ];
    expect(gateways.map(isOpencodeGoUrl)).toEqual([true, true, true, true]);
    const others = ['https://api.openai.com/v1', 'https://opencode.ai/', 'not a url', undefined];
    expect(others.map(isOpencodeGoUrl)).toEqual([false, false, false, false]);
  });
});

describe('live OpenCode Go catalog refresh', () => {
  const payload = {
    object: 'list',
    data: [
      {
        id: 'deepseek-v4.1-flash',
        name: 'DeepSeek V4.1 Flash 1214',
        type: 'chat',
        owned_by: 'opencode',
        canonical_id: 'deepseek/deepseek-v4.1-flash-1214',
        family: 'deepseek-flash',
        modalities: { input: ['text', 'image/png'], output: ['text'] },
        capabilities: { tools: { supported: true }, reasoning: { supported: true, effort: ['low', 'high', 'max'] } },
        limit: { context: 1_000_000, output: 384_000 },
        cost: { text: { input: { price: 0.15, cache: { read: 0.003 } }, output: { price: 0.6 } } },
        api: {
          'chat-completions': {
            base_url: 'https://opencode.ai/inference/go/openai/v1',
            compatibility: { reasoning_field: 'reasoning_content' },
          },
        },
        recommended_api: 'chat-completions',
      },
      {
        id: 'minimax-m4',
        name: 'MiniMax M4',
        type: 'chat',
        owned_by: 'opencode',
        canonical_id: 'minimax/MiniMax-M4',
        family: 'minimax-m',
        modalities: { input: ['text', 'image/png'], output: ['text'] },
        capabilities: { reasoning: { supported: true, effort: ['low', 'medium', 'high', 'xhigh', 'max'] } },
        limit: { context: 1_000_000, output: 262_144 },
        cost: { text: { input: { price: 0.8, cache: { read: 0.05 } }, output: { price: 3.1 } } },
        api: { 'chat-completions': { base_url: 'https://opencode.ai/inference/go/openai/v1' } },
        recommended_api: 'chat-completions',
      },
    ],
  };

  it('replaces the bundled revision with the live catalog and keeps prior data on failure', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocgo-live-'));
    const authPath = path.join(dir, 'auth.json');
    fs.writeFileSync(authPath, JSON.stringify({ 'opencode-go': { type: 'api_key', key: 'sk-test' } }));
    const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
    const runtime = await ModelRuntime.create({
      authPath,
      modelsPath: path.join(dir, 'models.json'),
      modelsStore: new InMemoryModelsStore(),
      refreshOnCreate: false,
    });
    let seenAuth: string | null = null;
    let fail = false;
    const fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenAuth = new Headers(init?.headers).get('authorization');
      if (fail) return new Response('unavailable', { status: 503 });
      return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;
    runtime.registerNativeProvider(opencodeGoProvider({ catalogUrl: 'https://opencode.test/models', fetch }));
    await new Promise((resolve) => setTimeout(resolve, 10));

    const first = await runtime.refresh({ providers: ['opencode-go'], allowNetwork: true, force: true });
    expect(first.errors.size).toBe(0);
    expect(seenAuth).toBe('Bearer sk-test');
    expect(runtime.getModel('opencode-go', 'deepseek-v4.1-flash')).toMatchObject({
      name: 'DeepSeek V4.1 Flash 1214',
      compat: { thinkingFormat: 'deepseek', requiresReasoningContentOnAssistantMessages: true },
      thinkingLevelMap: { off: null, low: 'low', high: 'high', max: 'max' },
    });
    expect(runtime.getModel('opencode-go', 'minimax-m4')).toMatchObject({
      name: 'MiniMax M4',
      contextWindow: 1_000_000,
      maxTokens: 262_144,
      reasoning: true,
      thinkingLevelMap: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
    });
    // A bundled model the live catalog no longer names keeps working.
    expect(runtime.getModel('opencode-go', 'deepseek-v4-pro')).toBeDefined();

    fail = true;
    const second = await runtime.refresh({ providers: ['opencode-go'], allowNetwork: true, force: true });
    expect(second.errors.has('opencode-go')).toBe(true);
    expect(runtime.getModel('opencode-go', 'deepseek-v4.1-flash')?.name).toBe('DeepSeek V4.1 Flash 1214');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('opencodeSessionValue', () => {
  it('passes a printable id through unchanged', () => {
    expect(opencodeSessionValue('session-01HABCDEF')).toBe('session-01HABCDEF');
  });

  it('hashes ids that are not printable ASCII, deterministically', () => {
    const hashed = opencodeSessionValue('会话 1');
    expect(hashed).toMatch(/^pr_[A-Za-z0-9_-]+$/);
    expect(hashed).not.toContain('会话');
    expect(opencodeSessionValue('会话 1')).toBe(hashed);
    expect(opencodeSessionValue('line\nbreak')).toMatch(/^pr_/);
  });

  it('falls back to a fresh id when there is no session', () => {
    const a = opencodeSessionValue(undefined);
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(opencodeSessionValue(undefined)).not.toBe(a);
  });
});

describe('x-opencode-session on the wire', () => {
  let dir: string;
  beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocgo-'))));
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const message = (): AssistantMessage =>
    ({
      role: 'assistant',
      content: [],
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
      stopReason: 'stop',
      durationMs: 1,
    }) as unknown as AssistantMessage;

  /** A runtime that records the options each request was made with. */
  function fakeRuntime(seen: any[]) {
    const models = {
      streamSimple(_model: unknown, _ctx: unknown, options: any) {
        seen.push(options);
        const stream = createAssistantMessageEventStream();
        void (async () => {
          await options?.onPayload?.({ messages: [] }, _model);
          stream.push({ type: 'done', reason: 'stop', message: message() } as never);
          stream.end(message());
        })();
        return stream;
      },
    };
    return models as unknown as ModelRuntime;
  }

  const goModel = { provider: 'opencode-go', id: 'deepseek-v4.1-flash', baseUrl: OPENCODE_GO_BASE_URL } as never;
  const otherModel = { provider: 'openai', id: 'gpt-5', baseUrl: 'https://api.openai.com/v1' } as never;

  it('routes a Go request by its session id', async () => {
    const seen: any[] = [];
    const models = fakeRuntime(seen);
    recordRequests(models, new RequestLog(dir));
    await models.streamSimple(goModel, { messages: [] }, { sessionId: 's-123' }).result();
    expect(seen[0].headers[OPENCODE_SESSION_HEADER]).toBe('s-123');
  });

  it('falls back to the app session when pi passes no id, and keeps caller headers', async () => {
    const seen: any[] = [];
    const models = fakeRuntime(seen);
    recordRequests(models, new RequestLog(dir));
    withOrigin({ origin: 'code', session: 'app-session' }, () =>
      models.streamSimple(goModel, { messages: [] }, { headers: { 'x-trace': '1' } }).result(),
    );
    expect(seen[0].headers).toEqual({ 'x-trace': '1', [OPENCODE_SESSION_HEADER]: 'app-session' });
  });

  it('leaves other providers untouched', async () => {
    const seen: any[] = [];
    const models = fakeRuntime(seen);
    recordRequests(models, new RequestLog(dir));
    await models.streamSimple(otherModel, { messages: [] }, { sessionId: 's-123' }).result();
    expect(seen[0].headers).toBeUndefined();
  });
});

describe('the header reaches the wire', () => {
  it('serialises x-opencode-session on a real chat-completions request', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocgo-wire-'));
    const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
    fs.writeFileSync(
      path.join(dir, 'models.json'),
      JSON.stringify({
        providers: {
          'opencode-go': {
            name: 'OpenCode Go',
            baseUrl: OPENCODE_GO_BASE_URL,
            api: 'openai-completions',
            models: [{ id: 'deepseek-v4.1-flash', contextWindow: 1_000_000, maxTokens: 384_000 }],
          },
        },
      }),
    );
    const runtime = await ModelRuntime.create({
      authPath: path.join(dir, 'auth.json'),
      modelsPath: path.join(dir, 'models.json'),
      refreshOnCreate: false,
    });
    const model = runtime.getModel('opencode-go', 'deepseek-v4.1-flash');
    expect(model).toBeDefined();
    let sent: Request | undefined;
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      sent = new Request(input, init);
      const chunk = {
        id: 'completion',
        model: 'deepseek-v4.1-flash',
        choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: 'stop' }],
      };
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      });
    }) as unknown as typeof globalThis.fetch;
    recordRequests(runtime, new RequestLog(dir));
    const result = await runtime
      .streamSimple(model!, { messages: [{ role: 'user', content: 'Hello', timestamp: 1 }] }, {
        apiKey: 'sk-test',
        sessionId: 'conv-7',
        fetch,
        maxRetries: 0,
      } as never)
      .result();
    fs.rmSync(dir, { recursive: true, force: true });
    expect(result.stopReason).toBe('stop');
    expect(sent?.headers.get(OPENCODE_SESSION_HEADER)).toBe('conv-7');
  });

  it("also routes pi's own built-in OpenCode Go models", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocgo-builtin-'));
    const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
    const runtime = await ModelRuntime.create({
      authPath: path.join(dir, 'auth.json'),
      modelsPath: path.join(dir, 'models.json'),
      refreshOnCreate: false,
    });
    // The provider ships with pi; the desktop adds nothing to models.json for it.
    const model = runtime.getModel('opencode-go', 'deepseek-v4.1-flash');
    expect(model).toBeDefined();
    let sent: Request | undefined;
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      sent = new Request(input, init);
      const chunk = {
        id: 'completion',
        model: 'deepseek-v4.1-flash',
        choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: 'stop' }],
      };
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      });
    }) as unknown as typeof globalThis.fetch;
    recordRequests(runtime, new RequestLog(dir));
    const result = await runtime
      .streamSimple(model!, { messages: [{ role: 'user', content: 'Hello', timestamp: 1 }] }, {
        apiKey: 'sk-test',
        sessionId: 'conv-builtin',
        fetch,
        maxRetries: 0,
      } as never)
      .result();
    fs.rmSync(dir, { recursive: true, force: true });
    expect(result.stopReason).toBe('stop');
    expect(sent?.headers.get(OPENCODE_SESSION_HEADER)).toBe('conv-builtin');
  });
});
