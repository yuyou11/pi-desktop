// A real pi AgentSession with the app extension: compression must change only what the provider
// receives. The session's transcript, tool calls and pi's own session projection stay untouched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { createContextCompressionExtension } from '../src/agent/context-compression/extension';
import { CONTEXT_COMPRESSION_ENTRY_TYPE } from '../src/agent/context-compression/outbound';
import type { ContextCompressionHandle } from '../src/agent/context-compression/controller';
import { normalizeContextCompression, type ContextCompressionSettings } from '../src/shared/context-compression';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-compression-'));

interface CapturedContext {
  messages: any[];
}

function textOf(message: any): string {
  if (typeof message?.content === 'string') return message.content;
  if (Array.isArray(message?.content)) {
    return message.content
      .filter((block: any) => block?.type === 'text' && typeof block.text === 'string')
      .map((block: any) => block.text)
      .join('\n');
  }
  return '';
}

function conversation(context: CapturedContext): any[] {
  return context.messages.filter((message) => message.role !== 'system');
}

function visibleMessages(session: any): any[] {
  return session.messages.filter((message: any) => message.role !== 'system' && message.role !== 'custom');
}

function snapshot(messages: any[]): string[] {
  return messages.map((message) => `${message.role}:${message.timestamp}:${textOf(message).slice(0, 120)}`);
}

function stateEntries(session: any): any[] {
  return session.sessionManager
    .getEntries()
    .filter((entry: any) => entry.type === 'custom' && entry.customType === CONTEXT_COMPRESSION_ENTRY_TYPE);
}

function rewrittenSessionEntries(session: any): any[] {
  return session.sessionManager
    .getEntries()
    .filter((entry: any) => entry.type === 'compaction' || entry.type === 'context_edit');
}

function lastAssistantUsage(session: any): any {
  for (let index = session.messages.length - 1; index >= 0; index -= 1) {
    const message = session.messages[index];
    if (message.role === 'assistant' && message.usage) return message.usage;
  }
  return undefined;
}

function capture(contexts: CapturedContext[]) {
  return (context: any) => {
    contexts.push({ messages: structuredClone(context.messages) });
    return fauxAssistantMessage('ok');
  };
}

async function makeSession(overrides: Partial<ContextCompressionSettings> = {}, options: { extraUser?: string } = {}) {
  const cwd = fs.mkdtempSync(path.join(tmp, 'session-'));
  const agentDir = path.join(tmp, 'agent');
  fs.mkdirSync(agentDir, { recursive: true });
  const models = await ModelRuntime.create({
    authPath: path.join(agentDir, 'auth.json'),
    modelsPath: path.join(agentDir, 'models.json'),
    refreshOnCreate: false,
  });
  const faux = fauxProvider({
    provider: 'scripted',
    models: [{ id: 'm', name: 'Scripted', contextWindow: 100_000, maxTokens: 4_000 }],
    tokensPerSecond: 10_000,
  });
  models.registerNativeProvider(faux.provider);

  const settingsManager = SettingsManager.create(cwd, agentDir);
  settingsManager.applyOverrides({ cacheWarming: 'off' });
  const config = normalizeContextCompression({
    thresholdRatio: 0.9,
    retainRatio: 0.001,
    roundInterval: 0,
    modelSwitch: 'off',
    maxItems: 20,
    maxItemChars: 400,
    ...overrides,
  });
  let controller: ContextCompressionHandle | undefined;
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    extensionFactories: [
      createContextCompressionExtension({
        getConfig: () => config,
        settingsManager,
        onReady: (handle) => {
          controller = handle;
        },
      }),
    ],
  });
  await resourceLoader.reload();

  const sessionManager = SessionManager.inMemory(cwd);
  sessionManager.appendMessage({ role: 'user', content: '修复登录重定向 bug', timestamp: 1 } as never);
  sessionManager.appendMessage({
    role: 'assistant',
    content: [
      { type: 'toolCall', id: 'c1', name: 'write', arguments: { path: 'src/auth/login.ts', content: 'x' } },
      { type: 'toolCall', id: 'c2', name: 'bash', arguments: { command: 'npm test' } },
    ],
    timestamp: 2,
  } as never);
  sessionManager.appendMessage({
    role: 'toolResult',
    toolCallId: 'c1',
    toolName: 'write',
    isError: false,
    content: [{ type: 'text', text: 'ok' }],
    timestamp: 3,
  } as never);
  sessionManager.appendMessage({
    role: 'toolResult',
    toolCallId: 'c2',
    toolName: 'bash',
    isError: true,
    content: [{ type: 'text', text: `FAIL src/auth.test.ts\nError: expected 302\n${'日志'.repeat(400)}` }],
    timestamp: 4,
  } as never);
  sessionManager.appendMessage({
    role: 'assistant',
    content: [{ type: 'text', text: '待办：补充回归测试' }],
    timestamp: 5,
  } as never);
  sessionManager.appendMessage({
    role: 'user',
    content: `补充背景：${'更多细节 '.repeat(600)}`,
    timestamp: 6,
  } as never);
  if (options.extraUser) {
    sessionManager.appendMessage({ role: 'user', content: options.extraUser, timestamp: 7 } as never);
  }

  const { session } = await createAgentSession({
    cwd,
    agentDir,
    modelRuntime: models,
    model: models.getModel('scripted', 'm')!,
    resourceLoader,
    settingsManager,
    sessionManager,
  });
  await session.bindExtensions({});
  return { session, faux, controller };
}

describe('context compression extension', () => {
  it('manual compression changes only the provider request, never the transcript', async () => {
    const { session, faux, controller } = await makeSession({ auto: false });
    const before = visibleMessages(session);
    const beforeSnapshot = snapshot(before);
    const providerCalls = faux.state.callCount;
    expect(controller).toBeDefined();
    expect(session.settingsManager.getCompactionSettings(session.model).enabled).toBe(false);

    const result = controller!.compactNow();
    expect(result.changed).toBe(true);
    expect(result.contextWindow).toBe(100_000);
    expect(faux.state.callCount).toBe(providerCalls);
    expect(rewrittenSessionEntries(session)).toEqual([]);
    expect(stateEntries(session)).toHaveLength(1);
    expect(snapshot(visibleMessages(session))).toEqual(beforeSnapshot);

    const contexts: CapturedContext[] = [];
    faux.setResponses([capture(contexts)]);
    await session.prompt('继续');

    expect(faux.state.callCount).toBe(providerCalls + 1);
    expect(contexts).toHaveLength(1);
    const messages = conversation(contexts[0]);
    expect(messages[0]?.role).toBe('user');
    expect(textOf(messages[0])).toContain(
      'The conversation history before this point was compacted into the following summary:',
    );
    expect(textOf(messages[0])).toContain('修复登录重定向 bug');
    expect(textOf(messages[0])).toContain('src/auth/login.ts');
    expect(rewrittenSessionEntries(session)).toEqual([]);
    expect(snapshot(visibleMessages(session)).slice(0, beforeSnapshot.length)).toEqual(beforeSnapshot);
  });

  it('automatic pressure compression leaves the session history intact', async () => {
    const { session, faux } = await makeSession(
      { thresholdRatio: 0.05, auto: true },
      { extraUser: 'x'.repeat(40_000) },
    );
    const beforeSnapshot = snapshot(visibleMessages(session));
    const contexts: CapturedContext[] = [];
    faux.setResponses([capture(contexts)]);
    await session.prompt('继续');

    expect(contexts).toHaveLength(1);
    expect(textOf(conversation(contexts[0])[0])).toContain('compacted into the following summary');
    expect(rewrittenSessionEntries(session)).toEqual([]);
    expect(stateEntries(session).length).toBeGreaterThan(0);
    expect(snapshot(visibleMessages(session)).slice(0, beforeSnapshot.length)).toEqual(beforeSnapshot);
  });

  it('keeps the compressed prefix stable so the second request hits the prompt cache', async () => {
    const { session, faux, controller } = await makeSession({ auto: false });
    controller!.compactNow();
    const contexts: CapturedContext[] = [];
    faux.setResponses([capture(contexts), capture(contexts)]);
    await session.prompt('第一问');
    const firstUsage = lastAssistantUsage(session);
    await session.prompt('第二问');
    const secondUsage = lastAssistantUsage(session);

    expect(contexts).toHaveLength(2);
    const first = conversation(contexts[0]);
    const second = conversation(contexts[1]);
    expect(second.slice(0, first.length)).toEqual(first);
    expect(secondUsage.cacheRead).toBeGreaterThan(0);
    expect(firstUsage.cacheWrite).toBeGreaterThan(0);
  });

  it('the round-interval trigger compresses on the next request, not in the transcript', async () => {
    const { session, faux } = await makeSession({ thresholdRatio: 0.99, auto: true, roundInterval: 1 });
    const contexts: CapturedContext[] = [];
    faux.setResponses([capture(contexts), capture(contexts)]);
    await session.prompt('第一问');
    await session.prompt('第二问');

    expect(contexts).toHaveLength(2);
    expect(textOf(conversation(contexts[0])[0])).not.toContain('compacted into the following summary');
    expect(textOf(conversation(contexts[1])[0])).toContain('compacted into the following summary');
    expect(rewrittenSessionEntries(session)).toEqual([]);
  });

  it('retries one context-overflow failure with a request-only compression', async () => {
    const { session, faux } = await makeSession({ auto: true, thresholdRatio: 0.99 });
    const contexts: CapturedContext[] = [];
    faux.setResponses([
      (context: any) => {
        contexts.push({ messages: structuredClone(context.messages) });
        return fauxAssistantMessage('', {
          stopReason: 'error',
          errorMessage: 'context_length_exceeded',
        });
      },
      (context: any) => {
        contexts.push({ messages: structuredClone(context.messages) });
        return fauxAssistantMessage('recovered');
      },
    ]);
    await session.prompt('继续');

    expect(contexts).toHaveLength(2);
    expect(textOf(conversation(contexts[1])[0])).toContain('compacted into the following summary');
    const retry = conversation(contexts[1]);
    expect(retry.at(-1)?.role).toBe('user');
    expect(textOf(retry.at(-1))).toBe('继续');
    expect(rewrittenSessionEntries(session)).toEqual([]);
    expect(
      visibleMessages(session).some(
        (message: any) =>
          message.role === 'assistant' &&
          message.stopReason === 'error' &&
          message.errorMessage === 'context_length_exceeded',
      ),
    ).toBe(true);
  });
});
