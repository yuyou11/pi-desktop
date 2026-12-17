import { describe, expect, it } from 'vitest';
import { referencePrompt } from '../src/shared/context-reference';
import { encodePeerMessage } from '../src/shared/peer-message';
import { encodeTaskMessage } from '../src/shared/task-message';
import {
  buildTurnNavItem,
  buildTurnNavPreview,
  createTurnNavSelector,
  resolveTurnNavActiveKey,
  resolveTurnNavBarVisualState,
  TURN_NAV_MAX_PREVIEW_CHARS,
  turnNavQueryText,
} from '../src/renderer/src/lib/turn-nav';
import type { Item, ItemOf } from '../src/renderer/src/store/types';

const user = (key: string, text: string, extra: Partial<ItemOf<'user'>> = {}) =>
  ({ kind: 'user', key, text, attachments: [], ...extra }) as ItemOf<'user'>;
const reply = (key: string, text: string) => ({ kind: 'text', key, text, live: false }) as ItemOf<'text'>;
const labels = {
  assistantEmpty: 'No reply yet',
  assistantRunning: 'Reply in progress…',
  userFallback: 'User message',
};
const visibleOf = (items: readonly Item[]) => new Map(items.map((item, index) => [item.key, index]));

describe('turn navigator previews', () => {
  it('collapses whitespace, keeps blank-line paragraphs and truncates', () => {
    expect(buildTurnNavPreview(['hello   world\n\nsecond\n\nthird'], 'fallback')).toBe('hello world\nsecond');
    expect(buildTurnNavPreview(['a\n\nb'], 'fallback', 20, 1)).toBe('a');
    expect(buildTurnNavPreview(['   \n\n '], 'fallback')).toBe('fallback');
    expect(buildTurnNavPreview(['abcdefghijklmnop'], '', 10)).toBe('abcdefghi…');
  });

  it('reads the user text without transport wrappers', () => {
    expect(turnNavQueryText(user('u1', 'plain question'))).toBe('plain question');
    expect(turnNavQueryText(user('u2', '<skill name="demo" location="/tmp/demo">\nbody\n</skill>\n\nargs'))).toBe(
      '/skill:demo args',
    );
    expect(turnNavQueryText(user('u3', encodePeerMessage({ id: 'p1', title: 'Peer' }, 'from a peer')))).toBe(
      'from a peer',
    );
    expect(turnNavQueryText(user('u4', encodeTaskMessage('T', 'task prompt')))).toBe('task prompt');
    const withReference = referencePrompt('look here', [
      { id: 'r1', kind: 'path', path: 'src/a.ts', startLine: 1, endLine: 2 },
    ]);
    expect(turnNavQueryText(user('u5', withReference))).toBe('look here');
  });

  it('uses the turn assistant text, then the running or empty fallback', () => {
    const assistant = buildTurnNavItem(user('u1', 'question'), [reply('a1', 'the answer')], false, labels);
    expect(assistant).toMatchObject({
      key: 'u1',
      userPreview: 'question',
      assistantPreview: 'the answer',
      assistantPreviewKind: 'text',
      isRunning: false,
    });

    expect(buildTurnNavItem(user('u2', ''), [], true, labels)).toMatchObject({
      userPreview: 'User message',
      assistantPreview: 'Reply in progress…',
      assistantPreviewKind: 'running',
      isRunning: true,
    });
    expect(buildTurnNavItem(user('u3', 'question'), [], false, labels)).toMatchObject({
      assistantPreview: 'No reply yet',
      assistantPreviewKind: 'empty',
      isRunning: false,
    });
  });
});

describe('turn navigator selector', () => {
  it('builds one entry per visible user message, skipping hidden history', () => {
    const items: Item[] = [
      user('u1', 'first'),
      reply('a1', 'one'),
      user('u2', 'hidden'),
      reply('a2', 'two'),
      user('u3', 'third'),
      reply('a3', 'three'),
    ];
    const selector = createTurnNavSelector();
    const entries = selector(
      items,
      visibleOf(items.filter((item) => item.key !== 'u2' && item.key !== 'a2')),
      false,
      labels,
    );
    expect(entries.map((entry) => entry.key)).toEqual(['u1', 'u3']);
    expect(entries[0]?.assistantPreview).toBe('one');
    expect(entries[1]?.assistantPreview).toBe('three');
  });

  it('marks only the last delivered visible query as running', () => {
    const items: Item[] = [user('u1', 'first'), reply('a1', 'one'), user('u2', 'queued', { queued: true })];
    const entries = createTurnNavSelector()(items, visibleOf(items), true, labels);
    expect(entries.map((entry) => entry.isRunning)).toEqual([true, false]);
    expect(entries[1]?.assistantPreview).toBe('No reply yet');
  });

  it('reuses unchanged turns while a reply streams and keeps the array identity when nothing visible changes', () => {
    const selector = createTurnNavSelector();
    const longReply = 'start' + 'x'.repeat(TURN_NAV_MAX_PREVIEW_CHARS);
    const first = [user('u1', 'first'), reply('a1', 'one'), user('u2', 'second'), reply('a2', longReply)];
    const one = selector(first, visibleOf(first), true, labels);
    expect(selector(first, visibleOf(first), true, labels)).toBe(one);

    // The tail reply keeps streaming after the preview budget: nothing visible changes.
    const grown = [...first.slice(0, 3), reply('a2', `${longReply}yyyyyyyy`)];
    const two = selector(grown, visibleOf(grown), true, labels);
    expect(two[0]).toBe(one[0]);
    expect(two[1]?.assistantPreview).toBe(one[1]?.assistantPreview);
    expect(two).toBe(one);

    // A visible change updates only the turn it belongs to.
    const changed = [...grown.slice(0, 3), reply('a2', 'rewritten answer')];
    const three = selector(changed, visibleOf(changed), true, labels);
    expect(three).not.toBe(two);
    expect(three[0]).toBe(one[0]);
    expect(three[1]?.assistantPreview).toBe('rewritten answer');
  });
});

describe('turn navigator active query', () => {
  const positions = [
    { key: 'u1', start: 0, end: 100 },
    { key: 'u2', start: 300, end: 400 },
    { key: 'u3', start: 700, end: 800 },
  ];

  it('picks the visible query nearest the viewport top', () => {
    expect(resolveTurnNavActiveKey({ positions, scrollOffsetPx: 250, viewportHeightPx: 200 })).toBe('u2');
    expect(resolveTurnNavActiveKey({ positions, scrollOffsetPx: 150, viewportHeightPx: 200 })).toBe('u2');
  });

  it('falls back to the query above, then the one below', () => {
    expect(resolveTurnNavActiveKey({ positions, scrollOffsetPx: 500, viewportHeightPx: 100 })).toBe('u2');
    expect(resolveTurnNavActiveKey({ positions, scrollOffsetPx: 0, viewportHeightPx: 50 })).toBe('u1');
    expect(
      resolveTurnNavActiveKey({
        positions: [{ key: 'u4', start: 400, end: 500 }],
        scrollOffsetPx: 0,
        viewportHeightPx: 100,
      }),
    ).toBe('u4');
  });

  it('has no answer for an empty rail and breaks equal starts by key', () => {
    expect(resolveTurnNavActiveKey({ positions: [], scrollOffsetPx: 0, viewportHeightPx: 100 })).toBeUndefined();
    expect(
      resolveTurnNavActiveKey({
        positions: [
          { key: 'b', start: 100, end: 200 },
          { key: 'a', start: 100, end: 200 },
        ],
        scrollOffsetPx: 100,
        viewportHeightPx: 100,
      }),
    ).toBe('a');
  });
});

describe('turn navigator bar visuals', () => {
  it('grows only the focused bar, leaving the others at their original width', () => {
    expect(resolveTurnNavBarVisualState(true)).toEqual({ colorTone: 'focus', opacity: 1, scaleX: 3 });
    expect(resolveTurnNavBarVisualState(false)).toEqual({ colorTone: 'muted', opacity: 0.58, scaleX: 1 });
  });
});
