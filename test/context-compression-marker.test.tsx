// @vitest-environment jsdom
import './renderer-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AgentSession, type ExtensionContext, SessionManager } from '@earendil-works/pi-coding-agent';
import type { AgentMessage, SessionMeta } from '../src/shared/protocol';
import {
  CONTEXT_COMPRESSION_MARKER_TYPE,
  normalizeContextCompression,
  type ContextCompressionMarker,
  type ContextCompressionSettings,
} from '../src/shared/context-compression';
import { CONTEXT_COMPRESSION_ENTRY_TYPE } from '../src/agent/context-compression/outbound';
import { OutboundCompressionController } from '../src/agent/context-compression/controller';
import { SessionHub } from '../src/agent/hub';
import { TooltipProvider } from '../src/renderer/src/components/ui/tooltip';
import { emptySession, replay } from '../src/renderer/src/store/transcript';

const { Transcript } = await import('../src/renderer/src/components/thread/Transcript');
const { getApp, setApp } = await import('../src/renderer/src/store/app');
const { openWorkspaceTabs } = await import('../src/renderer/src/store/layout');
const { handleHostEvent } = await import('../src/renderer/src/store/actions');

const config = (overrides: Partial<ContextCompressionSettings> = {}) =>
  normalizeContextCompression({
    auto: true,
    thresholdRatio: 0.05,
    retainRatio: 0,
    roundInterval: 0,
    ...overrides,
  });

function contextFor(manager: SessionManager, usage = { tokens: 1000, contextWindow: 10_000, percent: 10 }) {
  return {
    model: { provider: 'p', id: 'm', contextWindow: 10_000, maxTokens: 4_000 },
    sessionManager: manager,
    getContextUsage: () => usage,
    ui: { notify: () => {} },
  } as unknown as ExtensionContext;
}

describe('context compression markers', () => {
  it('records and reports one marker when automatic compression creates a checkpoint', () => {
    const manager = SessionManager.inMemory('/p');
    manager.appendMessage({ role: 'user', content: 'older request', timestamp: 1 } as never);
    manager.appendMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'older answer' }],
      timestamp: 2,
    } as never);
    const entries: { type: string; data?: unknown }[] = [];
    const markers: ContextCompressionMarker[] = [];
    const controller = new OutboundCompressionController({
      getConfig: () => config(),
      appendEntry: (type, data) => entries.push({ type, data }),
      onCompressed: (marker) => markers.push(marker),
    });
    const ctx = contextFor(manager);
    controller.onSessionStart(ctx);
    const base = manager
      .buildSessionProjection()
      .messages.filter((message) => message.role !== 'system') as unknown as never[];
    controller.onContext({ type: 'context', messages: base }, ctx);

    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({ summary: expect.any(String), messages: 1, at: expect.any(Number) });
    expect(markers[0].tokens).toBeGreaterThan(0);
    expect(entries.some((entry) => entry.type === CONTEXT_COMPRESSION_ENTRY_TYPE)).toBe(true);
    expect(entries.some((entry) => entry.type === CONTEXT_COMPRESSION_MARKER_TYPE)).toBe(true);
  });

  it('reports a manual compression and does not notify again when nothing changes', () => {
    const manager = SessionManager.inMemory('/p');
    manager.appendMessage({ role: 'user', content: 'older request', timestamp: 1 } as never);
    manager.appendMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'older answer' }],
      timestamp: 2,
    } as never);
    const markers: ContextCompressionMarker[] = [];
    const controller = new OutboundCompressionController({
      getConfig: () => config({ auto: false }),
      appendEntry: (type, data) => manager.appendCustomEntry(type, data),
      onCompressed: (marker) => markers.push(marker),
    });
    const ctx = contextFor(manager);
    controller.onSessionStart(ctx);
    const first = controller.compactNow();
    const second = controller.compactNow();

    expect(first.changed).toBe(true);
    expect(first.marker).toEqual(markers[0]);
    expect(markers).toHaveLength(1);
    expect(second.changed).toBe(false);
  });
});

describe('context compression markers in the transcript', () => {
  const meta = { id: 's1', cwd: '/p', title: 'Main', kind: 'code' } as SessionMeta;
  const marker: ContextCompressionMarker = {
    summary: '## Primary Request and Intent\n- keep this summary',
    messages: 2,
    tokens: 1200,
    at: 10,
  };
  const markerMessage = {
    role: 'custom',
    customType: CONTEXT_COMPRESSION_MARKER_TYPE,
    display: true,
    content: '',
    details: marker,
    timestamp: 10,
  } as AgentMessage;

  it('replays a saved marker as one line and keeps every message around it', () => {
    const s = emptySession(meta);
    replay(
      s,
      [
        { role: 'user', content: 'first question', timestamp: 1, entryId: 'u1' },
        markerMessage,
        { role: 'user', content: 'second question', timestamp: 11, entryId: 'u2' },
      ] as AgentMessage[],
      'normal',
    );
    expect(s.items.map((item) => item.kind)).toEqual(['user', 'compression', 'user']);
    const line = s.items.find((item) => item.kind === 'compression');
    expect(line).toMatchObject({ summary: marker.summary, messages: 2, tokens: 1200 });
  });

  it('renders the one-line notice and opens the summary in the right-side detail panel', () => {
    const s = emptySession(meta);
    replay(
      s,
      [{ role: 'user', content: 'first question', timestamp: 1, entryId: 'u1' }, markerMessage] as AgentMessage[],
      'normal',
    );
    setApp((st) => {
      st.current = meta.id;
      st.sessions[meta.id] = s;
    });
    render(
      <>
        <Transcript s={s} />
      </>,
      { wrapper: TooltipProvider },
    );
    const line = screen.getByRole('button', { name: /上下文已压缩|Context compacted/ });
    expect(line.textContent).toMatch(/已压缩 2 条历史记录|2 history records/);
    fireEvent.click(line);
    const item = s.items.find((i) => i.kind === 'compression');
    expect(getApp().sessions[meta.id].detail).toEqual({ type: 'compression', key: item?.key });
    expect(openWorkspaceTabs(getApp().sessions[meta.id], false)).toContain('detail');
  });

  it('puts a saved marker between the messages that preceded it on open', () => {
    const manager = SessionManager.inMemory('/p');
    manager.appendMessage({ role: 'user', content: 'before', timestamp: 1 } as never);
    manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'answer' }], timestamp: 2 } as never);
    manager.appendCustomEntry(CONTEXT_COMPRESSION_MARKER_TYPE, marker);
    manager.appendMessage({ role: 'user', content: 'after', timestamp: 3 } as never);
    const fake = { sessionManager: manager } as unknown as AgentSession;
    const messages = (
      SessionHub.prototype as unknown as {
        messagesWithIds(session: AgentSession, meta: SessionMeta): AgentMessage[];
      }
    ).messagesWithIds.call({}, fake, meta);

    expect(messages.map((message) => message.role)).toEqual(['user', 'assistant', 'custom', 'user']);
    expect(messages[2]).toMatchObject({
      customType: CONTEXT_COMPRESSION_MARKER_TYPE,
      display: true,
      details: marker,
    });
  });

  it('adds the line when the host reports a live compression', async () => {
    const s = emptySession(meta);
    setApp((st) => {
      st.sessions[meta.id] = s;
    });
    await act(async () => {
      handleHostEvent({ type: 'context_compressed', sessionId: meta.id, ...marker });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const items = getApp().sessions[meta.id].items;
    expect(items.at(-1)).toMatchObject({
      kind: 'compression',
      summary: marker.summary,
      messages: marker.messages,
      tokens: marker.tokens,
    });
  });

  it('lets a chat session show only the requested compression summary on the right', () => {
    const chat = emptySession({ ...meta, kind: 'chat' });
    chat.detail = { type: 'plan', key: 'p' };
    expect(openWorkspaceTabs(chat, false)).toEqual([]);
    chat.detail = { type: 'compression', key: 'c' };
    expect(openWorkspaceTabs(chat, false)).toEqual(['detail']);
  });
});
