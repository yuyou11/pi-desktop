import { describe, expect, it } from 'vitest';
import { SessionManager, SettingsManager, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import {
  DEFAULT_CONTEXT_COMPRESSION,
  normalizeContextCompression,
  type ContextCompressionSettings,
} from '../src/shared/context-compression';
import {
  estimateMessageTokens,
  estimateTextTokens,
  summarizeDeterministically,
  type CompressionMessage,
} from '../src/agent/context-compression/summarizer';
import {
  applyPruneReplacements,
  collectPruneReplacements,
  PRUNED_DUP_MARKER,
  PRUNED_ERR_SUFFIX,
} from '../src/agent/context-compression/pruner';
import {
  anchorOf,
  CONTEXT_COMPRESSION_STATE_VERSION,
  filterOmittedMessages,
  findCutIndex,
  normalizeStoredState,
  renderOutboundMessages,
  stateMatchesBase,
  type StoredCompressionState,
} from '../src/agent/context-compression/outbound';
import { applyCompactionSettings } from '../src/agent/context-compression/settings';
import { OutboundCompressionController } from '../src/agent/context-compression/controller';
import { PEER_HINTS_CUSTOM_TYPE } from '../src/shared/peer-hints';
import { CONTEXT_COMPRESSION_ENTRY_TYPE, CONTEXT_CONTINUATION_TYPE } from '../src/agent/context-compression/outbound';

const config = (overrides: Partial<ContextCompressionSettings> = {}) =>
  normalizeContextCompression({ ...DEFAULT_CONTEXT_COMPRESSION, ...overrides });

function call(id: string, name: string, args: Record<string, unknown>) {
  return { type: 'toolCall', id, name, arguments: args };
}

function messages(): CompressionMessage[] {
  const longError = `FAIL src/auth.test.ts\nError: expected 302 but got 200\n${'x'.repeat(600)}`;
  return [
    { role: 'user', content: `背景信息 ${'细节 '.repeat(400)}`, timestamp: 0 },
    { role: 'user', content: '修复登录重定向 bug', timestamp: 1 },
    {
      role: 'assistant',
      content: [
        call('c1', 'write', { path: 'src/auth/login.ts', content: 'export const x = 1;' }),
        call('c2', 'bash', { command: 'npm test' }),
      ],
      timestamp: 2,
    },
    {
      role: 'toolResult',
      toolCallId: 'c1',
      toolName: 'write',
      isError: false,
      content: [{ type: 'text', text: 'ok' }],
      timestamp: 3,
    },
    {
      role: 'toolResult',
      toolCallId: 'c2',
      toolName: 'bash',
      isError: true,
      content: [{ type: 'text', text: longError }],
      nestedCalls: {
        complete: true,
        calls: [
          { name: 'read', arguments: { path: 'src/auth/session.ts' }, status: 'ok' },
          { name: 'bash', arguments: { command: 'npm run lint' }, status: 'ok' },
        ],
      },
      timestamp: 4,
    },
    { role: 'assistant', content: [{ type: 'text', text: '待办：补充回归测试' }], timestamp: 5 },
    { role: 'assistant', content: [call('c3', 'bash', { command: 'npm test' })], timestamp: 6 },
    {
      role: 'toolResult',
      toolCallId: 'c3',
      toolName: 'bash',
      isError: false,
      content: [{ type: 'text', text: 'all pass' }],
      timestamp: 7,
    },
  ];
}

function storedState(overrides: Partial<StoredCompressionState> = {}): StoredCompressionState {
  return {
    version: CONTEXT_COMPRESSION_STATE_VERSION,
    prefixCount: 2,
    summary: '## Primary Request and Intent\n- old work',
    summaryTimestamp: 1_700_000_000_000,
    assistantCount: 1,
    prunes: [],
    omissions: [],
    prefixAnchor: anchorOf({ role: 'user', content: 'keep', timestamp: 2 }),
    ...overrides,
  };
}

describe('context compression settings', () => {
  it('fills defaults and keeps retained history shorter than the trigger point', () => {
    expect(normalizeContextCompression(undefined)).toEqual(DEFAULT_CONTEXT_COMPRESSION);
    const tight = normalizeContextCompression({ thresholdRatio: 0.2, retainRatio: 0.9, maxItems: -1 });
    expect(tight.thresholdRatio).toBe(0.2);
    expect(tight.retainRatio).toBe(0.19);
    expect(tight.maxItems).toBe(1);
  });

  it('accepts only known enum values and cleans list values', () => {
    const cleaned = normalizeContextCompression({
      language: 'fr',
      tokenEstimate: 'weird',
      modelSwitch: 'sometimes',
      protectedTools: [' write ', '', 'write', 'mcp__*'],
      protectedFilePatterns: ['**/AGENTS.md', '**/AGENTS.md', ''],
    });
    expect(cleaned.language).toBe(DEFAULT_CONTEXT_COMPRESSION.language);
    expect(cleaned.tokenEstimate).toBe(DEFAULT_CONTEXT_COMPRESSION.tokenEstimate);
    expect(cleaned.modelSwitch).toBe(DEFAULT_CONTEXT_COMPRESSION.modelSwitch);
    expect(cleaned.protectedTools).toEqual(['write', 'mcp__*']);
    expect(cleaned.protectedFilePatterns).toEqual(['**/AGENTS.md']);
  });

  it('disables pi session compaction without touching pi settings files', () => {
    const manager = SettingsManager.inMemory();
    applyCompactionSettings(manager);
    expect(manager.getCompactionSettings({ provider: 'p', id: 'm' }).enabled).toBe(false);
    expect(manager.getGlobalSettings().compaction).toBeUndefined();
  });

  it('keeps pi compaction disabled when pi has a stale per-model override', () => {
    const manager = SettingsManager.inMemory({
      compaction: { modelOverrides: { 'p/m': { reserveTokens: 5, keepRecentTokens: 5 } } },
    });
    applyCompactionSettings(manager);
    expect(manager.getCompactionSettings({ provider: 'p', id: 'm' }).enabled).toBe(false);
  });
});

describe('deterministic checkpoint', () => {
  it('keeps requests, files, commands, errors and todos without a model call', () => {
    const summary = summarizeDeterministically({ messages: messages() }, { ...config(), language: 'en' });
    expect(summary).toContain('## Primary Request and Intent');
    expect(summary).toContain('- 修复登录重定向 bug');
    expect(summary).toContain('src/auth/login.ts — W×1');
    expect(summary).toContain('src/auth/session.ts — R×1');
    expect(summary).toContain('npm run lint');
    expect(summary).toContain('## Pending Jobs');
    expect(summary).toContain('补充回归测试');
    expect(summary).toContain('bash: Error: expected 302 but got 200');
    expect(summary).toContain('Recent commands: npm run lint | npm test');
    expect(summary).toContain('bash(npm test) ran 2x');
    expect(summary).toContain('no LLM summarization call');
  });

  it('is stable for the same input and carries prior sections forward', () => {
    const cfg = config();
    const first = summarizeDeterministically({ messages: messages() }, { ...cfg, language: 'zh' });
    const second = summarizeDeterministically({ messages: messages() }, { ...cfg, language: 'zh' });
    expect(second).toBe(first);
    expect(first).toContain('## Primary Request and Intent');
    expect(first).toContain('确定性压缩了');
    const next = summarizeDeterministically(
      {
        messages: [{ role: 'user', content: '继续完成测试' }],
        previousSummary: first,
      },
      { ...cfg, language: 'zh' },
    );
    expect(next).toContain('修复登录重定向 bug');
    expect(next).toContain('继续完成测试');
  });

  it('honors the summary token budget with a tight cap', () => {
    const many = Array.from({ length: 40 }, (_, index) => ({
      role: 'user',
      content: `用户请求 ${index}: ${'很长的中文内容'.repeat(20)}`,
    })) satisfies CompressionMessage[];
    const summary = summarizeDeterministically(
      { messages: many },
      { ...config({ maxSummaryTokens: 256, maxItems: 50, maxItemChars: 2000 }), language: 'zh' },
    );
    expect(estimateTextTokens(summary, 'cjk')).toBeLessThanOrEqual(256);
  });

  it('carries facts from a prior pi compaction or branch summary', () => {
    const summary = summarizeDeterministically(
      {
        messages: [
          {
            role: 'compactionSummary',
            summary:
              '## Goal\nShip the login fix\n\n## Progress\n- redirect fixed\n\n## Next Steps\n1. add regression test',
            timestamp: 1,
          },
          { role: 'user', content: 'continue', timestamp: 2 },
          { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(6000) }], timestamp: 3 },
        ],
      },
      { ...config(), language: 'en' },
    );
    expect(summary).toContain('Ship the login fix');
    expect(summary).toContain('redirect fixed');
  });

  it('keeps hidden custom context and bash execution facts', () => {
    const summary = summarizeDeterministically(
      {
        messages: [
          { role: 'user', content: 'fix the bug', timestamp: 1 },
          {
            role: 'custom',
            customType: 'pi-desktop-plan-mode',
            display: false,
            content: 'PLAN MODE: read only',
            timestamp: 2,
          },
          {
            role: 'bashExecution',
            command: 'npm run build',
            output: 'FAIL build\nError: missing module',
            exitCode: 1,
            timestamp: 3,
          },
          { role: 'user', content: 'please continue', timestamp: 4 },
          { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(6000) }], timestamp: 5 },
        ],
      },
      { ...config(), language: 'en' },
    );
    expect(summary).toContain('PLAN MODE: read only');
    expect(summary).toContain('npm run build');
    expect(summary).toContain('bash: Error: missing module (exit 1)');
  });
});

describe('outbound pruning', () => {
  function duplicateMessages(): CompressionMessage[] {
    return [
      { role: 'user', content: 'run tests', timestamp: 1 },
      { role: 'assistant', content: [call('a1', 'read', { path: 'src/auth.test.ts' })], timestamp: 2 },
      {
        role: 'toolResult',
        toolCallId: 'a1',
        toolName: 'read',
        isError: false,
        content: [{ type: 'text', text: 'x'.repeat(600) }],
        timestamp: 3,
      },
      { role: 'assistant', content: [call('a2', 'read', { path: 'src/auth.test.ts' })], timestamp: 4 },
      {
        role: 'toolResult',
        toolCallId: 'a2',
        toolName: 'read',
        isError: false,
        content: [{ type: 'text', text: 'x'.repeat(600) }],
        timestamp: 5,
      },
    ];
  }

  it('replaces the older duplicate in the request and keeps the newest one', () => {
    const list = duplicateMessages();
    const result = collectPruneReplacements(list, config(), 'en');
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      index: 2,
      kind: 'dup',
      content: [{ type: 'text', text: PRUNED_DUP_MARKER }],
    });
    expect(result[0].index).not.toBe(4);
    expect((list[2].content as { text: string }[])[0].text).toBe('x'.repeat(600));
  });

  it('applies replacements only to a derived request, leaving the source untouched', () => {
    const list = duplicateMessages();
    const result = collectPruneReplacements(list, config(), 'en');
    const output = applyPruneReplacements(list, result, 0);
    const texts = (items: CompressionMessage[]) =>
      items
        .filter((message) => message.role === 'toolResult')
        .map((message) =>
          (message.content as { type: string; text?: string }[])
            .filter((block) => block.type === 'text')
            .map((block) => block.text ?? '')
            .join('\n'),
        );
    expect(texts(output)).toEqual([PRUNED_DUP_MARKER, 'x'.repeat(600)]);
    expect(texts(list)).toEqual(['x'.repeat(600), 'x'.repeat(600)]);
  });

  it('skips protected tools and protected files', () => {
    const list = duplicateMessages();
    expect(collectPruneReplacements(list, config({ protectedTools: ['read'] }), 'en')).toHaveLength(0);
    expect(collectPruneReplacements(list, config({ protectedFilePatterns: ['*.test.ts'] }), 'en')).toHaveLength(0);
  });

  it('prunes a stale verbose error down to its key line', () => {
    const list: CompressionMessage[] = [
      { role: 'user', content: 'run tests', timestamp: 1 },
      { role: 'assistant', content: [call('e1', 'bash', { command: 'npm test' })], timestamp: 2 },
      {
        role: 'toolResult',
        toolCallId: 'e1',
        toolName: 'bash',
        isError: true,
        content: [{ type: 'text', text: `FAIL ${'detail '.repeat(100)}\nError: expected 302` }],
        timestamp: 3,
      },
    ];
    const result = collectPruneReplacements(list, config({ purgeErrorTurns: 0 }), 'en');
    expect(result).toHaveLength(1);
    expect(result[0].index).toBe(2);
    expect(result[0].content).toEqual([{ type: 'text', text: `Error: expected 302${PRUNED_ERR_SUFFIX}` }]);
  });

  it('leaves a fresh error alone when it has not reached the age gate', () => {
    const list: CompressionMessage[] = [
      { role: 'assistant', content: [call('e1', 'bash', { command: 'npm test' })], timestamp: 1 },
      {
        role: 'toolResult',
        toolCallId: 'e1',
        toolName: 'bash',
        isError: true,
        content: [{ type: 'text', text: `Error: ${'detail '.repeat(100)}` }],
        timestamp: 2,
      },
    ];
    const result = collectPruneReplacements(list, config({ purgeErrorTurns: 1 }), 'en');
    expect(result).toHaveLength(0);
  });
});

describe('outbound message window', () => {
  it('never starts the kept suffix at a tool result', () => {
    const withPair: CompressionMessage[] = [
      { role: 'user', content: 'read the file', timestamp: 1 },
      { role: 'assistant', content: [call('a1', 'read', { path: 'a.ts' })], timestamp: 2 },
      {
        role: 'toolResult',
        toolCallId: 'a1',
        toolName: 'read',
        isError: false,
        content: [{ type: 'text', text: 'x'.repeat(400) }],
        timestamp: 3,
      },
    ];
    const cut = findCutIndex(withPair, 0, 1, 'ascii');
    expect(withPair[cut].role).not.toBe('toolResult');
    expect(cut).toBe(1);
  });

  it('keeps the recent tail stable when new messages are appended', () => {
    const base: CompressionMessage[] = [
      { role: 'user', content: 'old request', timestamp: 1 },
      { role: 'assistant', content: [{ type: 'text', text: 'old answer' }], timestamp: 2 },
      { role: 'user', content: 'keep this', timestamp: 3 },
      { role: 'assistant', content: [{ type: 'text', text: 'keep that' }], timestamp: 4 },
    ];
    const state = storedState({ prefixCount: 2, prefixAnchor: anchorOf(base[1]) });
    const first = renderOutboundMessages(base, state);
    const second = renderOutboundMessages(base, state);
    expect(second).toEqual(first);
    const extended = [...base, { role: 'user', content: 'new message', timestamp: 5 }];
    const next = renderOutboundMessages(extended, state);
    expect(next.slice(0, first.length)).toEqual(first);
  });

  it('renders stored prune replacements without mutating the session messages', () => {
    const base: CompressionMessage[] = [
      { role: 'user', content: 'run', timestamp: 1 },
      { role: 'toolResult', content: [{ type: 'text', text: 'original output' }], timestamp: 2, toolName: 'read' },
    ];
    const state: StoredCompressionState = {
      version: CONTEXT_COMPRESSION_STATE_VERSION,
      prefixCount: 0,
      assistantCount: 0,
      prunes: [{ index: 1, content: [{ type: 'text', text: 'pruned' }] }],
      omissions: [],
    };
    const output = renderOutboundMessages(base, state);
    expect((output[1] as unknown as CompressionMessage).content).toEqual([{ type: 'text', text: 'pruned' }]);
    expect((base[1].content as { text: string }[])[0].text).toBe('original output');
  });

  it('filters failed attempts by their stable anchor', () => {
    const failed = {
      role: 'assistant',
      content: [],
      stopReason: 'error',
      errorMessage: 'context_length_exceeded',
      timestamp: 10,
    } satisfies CompressionMessage;
    const filtered = filterOmittedMessages(
      [failed, { role: 'user', content: 'next', timestamp: 11 }],
      [anchorOf(failed)],
    );
    expect(filtered).toHaveLength(1);
    expect(filtered[0].role).toBe('user');
  });

  it('detects a stale prefix and normalizes persisted state defensively', () => {
    const base: CompressionMessage[] = [
      { role: 'user', content: 'old request', timestamp: 1 },
      { role: 'user', content: 'keep this', timestamp: 2 },
    ];
    const state = storedState({ prefixCount: 1, prefixAnchor: anchorOf(base[0]) });
    expect(stateMatchesBase(state, base)).toBe(true);
    expect(normalizeStoredState(state)).toEqual(state);
    const changed = [{ ...base[0], content: 'changed' }, base[1]];
    expect(stateMatchesBase(state, changed)).toBe(false);
    expect(normalizeStoredState({ ...state, summary: undefined, prefixCount: 0 })).toBeUndefined();
  });

  it('estimates a tool-call assistant more fully than a plain text message', () => {
    const withCalls: CompressionMessage = {
      role: 'assistant',
      content: [call('a1', 'bash', { command: 'npm test -- --run' })],
    };
    const plain: CompressionMessage = { role: 'assistant', content: [{ type: 'text', text: 'done' }] };
    expect(estimateMessageTokens(withCalls, 'ascii')).toBeGreaterThan(0);
    expect(estimateMessageTokens(withCalls, 'ascii')).toBeGreaterThan(estimateMessageTokens(plain, 'ascii'));
  });
});

describe('checkpoint restore', () => {
  it('loads a saved checkpoint from the session branch and strips the hidden continuation marker', () => {
    const manager = SessionManager.inMemory('/p');
    manager.appendMessage({ role: 'user', content: 'first request', timestamp: 1 } as never);
    manager.appendMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'first answer' }],
      timestamp: 2,
    } as never);
    const initialBase = manager
      .buildSessionProjection()
      .messages.filter((message) => message.role !== 'system') as CompressionMessage[];
    const saved: StoredCompressionState = {
      version: CONTEXT_COMPRESSION_STATE_VERSION,
      prefixCount: 1,
      summary: 'saved checkpoint',
      summaryTimestamp: 123,
      assistantCount: 1,
      prunes: [],
      omissions: [],
      prefixAnchor: anchorOf(initialBase[0]),
    };
    manager.appendCustomEntry(CONTEXT_COMPRESSION_ENTRY_TYPE, saved);
    manager.appendCustomMessageEntry(CONTEXT_CONTINUATION_TYPE, '', false);

    const ctx = {
      model: { provider: 'p', id: 'm', contextWindow: 100_000, maxTokens: 4_000 },
      sessionManager: manager,
      getContextUsage: () => ({ tokens: 1_000, contextWindow: 100_000, percent: 1 }),
      ui: { notify: () => {} },
    } as unknown as ExtensionContext;
    const controller = new OutboundCompressionController({
      getConfig: () => config({ auto: false }),
      appendEntry: () => {},
    });
    controller.onSessionStart(ctx);
    const base = manager
      .buildSessionProjection()
      .messages.filter((message) => message.role !== 'system') as unknown as CompressionMessage[];
    const result = controller.onContext({ type: 'context', messages: base as never }, ctx);
    const messages = (result.messages ?? []) as unknown as CompressionMessage[];
    expect((messages[0] as { role: string }).role).toBe('compactionSummary');
    expect((messages[0] as { summary: string }).summary).toBe('saved checkpoint');
    expect(messages.some((message) => message.role === 'custom')).toBe(false);
  });

  it('ignores a checkpoint that a later context edit invalidated', () => {
    const manager = SessionManager.inMemory('/p');
    const first = manager.appendMessage({ role: 'user', content: 'first request', timestamp: 1 } as never);
    manager.appendMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'first answer' }],
      timestamp: 2,
    } as never);
    const initialBase = manager
      .buildSessionProjection()
      .messages.filter((message) => message.role !== 'system') as CompressionMessage[];
    manager.appendCustomEntry(CONTEXT_COMPRESSION_ENTRY_TYPE, {
      version: CONTEXT_COMPRESSION_STATE_VERSION,
      prefixCount: 1,
      summary: 'saved checkpoint',
      summaryTimestamp: 123,
      assistantCount: 1,
      prunes: [],
      omissions: [],
      prefixAnchor: anchorOf(initialBase[0]),
    } satisfies StoredCompressionState);
    manager.appendContextEdit(first, null);

    const ctx = {
      model: { provider: 'p', id: 'm', contextWindow: 100_000, maxTokens: 4_000 },
      sessionManager: manager,
      getContextUsage: () => ({ tokens: 1_000, contextWindow: 100_000, percent: 1 }),
      ui: { notify: () => {} },
    } as unknown as ExtensionContext;
    const controller = new OutboundCompressionController({
      getConfig: () => config({ auto: false }),
      appendEntry: () => {},
    });
    controller.onSessionStart(ctx);
    const base = manager
      .buildSessionProjection()
      .messages.filter((message) => message.role !== 'system') as unknown as CompressionMessage[];
    const result = controller.onContext({ type: 'context', messages: base as never }, ctx);
    const messages = (result.messages ?? []) as unknown as CompressionMessage[];
    expect(messages.some((message) => message.role === 'compactionSummary')).toBe(false);
    expect(messages.some((message) => message.role === 'assistant')).toBe(true);
  });
});
describe('transient peer hints', () => {
  it('keeps transient peer hints out of the checkpoint and puts them back before the last user', () => {
    const manager = SessionManager.inMemory('/p');
    manager.appendMessage({ role: 'user', content: 'old request', timestamp: 1 } as never);
    manager.appendMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'x'.repeat(6000) }],
      timestamp: 2,
    } as never);
    manager.appendMessage({ role: 'user', content: 'current request', timestamp: 4 } as never);
    const projected = manager
      .buildSessionProjection()
      .messages.filter((message) => message.role !== 'system') as unknown as CompressionMessage[];
    const withHint = [
      ...projected.slice(0, 2),
      {
        role: 'custom',
        customType: PEER_HINTS_CUSTOM_TYPE,
        display: false,
        content: 'PEER_HINT_UNIQUE_ABC',
        timestamp: 3,
      },
      ...projected.slice(2),
    ];

    const appended: unknown[] = [];
    const ctx = {
      model: { provider: 'p', id: 'm', contextWindow: 1_000, maxTokens: 100 },
      sessionManager: manager,
      getContextUsage: () => ({ tokens: 900, contextWindow: 1_000, percent: 90 }),
      ui: { notify: () => {} },
    } as unknown as ExtensionContext;
    const controller = new OutboundCompressionController({
      getConfig: () =>
        config({
          auto: true,
          thresholdRatio: 0.05,
          retainRatio: 0.001,
          roundInterval: 0,
          modelSwitch: 'off',
          maxItems: 20,
          maxItemChars: 400,
        }),
      appendEntry: (_type, data) => appended.push(data),
    });
    controller.onSessionStart(ctx);
    const result = controller.onContext({ type: 'context', messages: withHint as never }, ctx);
    const messages = (result.messages ?? []) as unknown as CompressionMessage[];
    const summary = messages.find((message) => message.role === 'compactionSummary') as
      | { summary?: string }
      | undefined;
    expect(summary?.summary).toBeTruthy();
    expect(summary?.summary).not.toContain('PEER_HINT_UNIQUE_ABC');
    expect(appended.length).toBeGreaterThan(0);
    expect(JSON.stringify(appended)).not.toContain('PEER_HINT_UNIQUE_ABC');
    expect(messages.filter((message) => message.customType === PEER_HINTS_CUSTOM_TYPE)).toHaveLength(1);
    expect(messages.at(-1)?.role).toBe('user');
    expect(messages.at(-1)?.content).toBe('current request');
    expect(messages.some((message) => message.customType === PEER_HINTS_CUSTOM_TYPE) === true).toBe(true);
  });
});
