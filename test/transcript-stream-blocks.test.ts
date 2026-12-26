import { describe, expect, it } from 'vitest';
import type { AgentMessage, PiEvent, SessionMeta } from '../src/shared/protocol';
import { applyPiEvent, emptySession, replay, resumeStream } from '../src/renderer/src/store/transcript';
import type { ToolState } from '../src/renderer/src/lib/tools';

const meta = {
  id: 'stream-blocks',
  kind: 'code',
  cwd: '/repo',
  title: 'Stream',
  updatedAt: 0,
} as unknown as SessionMeta;

const update = (assistantMessageEvent: Record<string, unknown>): PiEvent => ({
  type: 'message_update',
  assistantMessageEvent,
});

describe('streaming assistant messages', () => {
  it('reconciles only the last text block, so an earlier block is not repeated', () => {
    const s = emptySession(meta);
    const apply = (event: PiEvent) => applyPiEvent(s, event, 'normal');
    apply({ type: 'message_start', message: { role: 'assistant', content: [] } });
    apply(update({ type: 'text_start' }));
    apply(update({ type: 'text_delta', delta: 'First paragraph.' }));
    apply(update({ type: 'text_end', content: 'First paragraph.' }));
    apply(update({ type: 'thinking_start' }));
    apply(update({ type: 'thinking_delta', delta: 'Thinking in between.' }));
    apply(update({ type: 'thinking_end', content: 'Thinking in between.' }));
    apply(update({ type: 'text_start' }));
    apply(update({ type: 'text_delta', delta: 'Second paragraph.' }));
    apply(update({ type: 'text_end', content: 'Second paragraph.' }));
    apply({
      type: 'message_end',
      message: {
        role: 'assistant',
        timestamp: 7,
        stopReason: 'stop',
        content: [
          { type: 'text', text: 'First paragraph.' },
          { type: 'thinking', thinking: 'Thinking in between.' },
          { type: 'text', text: 'Second paragraph.' },
        ],
      },
    });

    const texts = s.items.filter((item) => item.kind === 'text').map((item) => item.text);
    expect(texts).toEqual(['First paragraph.', 'Second paragraph.']);
  });

  it('replays a live reply without an early footer and resumes its partial blocks', () => {
    const s = emptySession(meta);
    const messages = [
      { role: 'user', content: 'Check the files.', timestamp: 1 },
      {
        role: 'assistant',
        timestamp: 2,
        stopReason: 'toolUse',
        content: [
          { type: 'text', text: 'I will look.' },
          { type: 'toolCall', id: 'call-1', name: 'read' },
        ],
      },
    ] as unknown as AgentMessage[];
    replay(s, messages, 'normal', true);
    expect(s.items.some((item) => item.kind === 'foot')).toBe(false);

    resumeStream(
      s,
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Considering the next step.' },
          { type: 'text', text: 'Still writing' },
        ],
      },
      'normal',
    );
    const live = s.items.findLast((item) => item.kind === 'text');
    expect(live?.kind === 'text' && live.live).toBe(true);
    expect(live?.kind === 'text' && live.text).toBe('Still writing');

    applyPiEvent(s, update({ type: 'text_delta', delta: ' this.' }), 'normal');
    const texts = s.items.filter((item) => item.kind === 'text').map((item) => item.text);
    expect(texts.at(-1)).toBe('Still writing this.');
    expect(s.items.at(-1)?.kind).not.toBe('foot');
  });

  it('does not fold a tool group the user expanded when the next thinking block starts', () => {
    const s = emptySession(meta);
    s.items.push({
      kind: 'group',
      key: 'g1',
      thoughts: [{ text: 'Earlier thought', done: true, t0: 0 }],
      tools: [{ id: 't1', name: 'read', status: 'done', args: {} } as unknown as ToolState],
      open: true,
      userToggled: true,
    });
    applyPiEvent(s, update({ type: 'thinking_start' }), 'normal');
    const group = s.items.find((item) => item.kind === 'group' && item.key === 'g1');
    expect(group?.kind === 'group' && group.open).toBe(true);
  });
});
