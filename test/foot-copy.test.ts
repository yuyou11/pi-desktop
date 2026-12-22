import { describe, expect, it } from 'vitest';
import { footCopyTexts } from '../src/renderer/src/components/thread/foot-copy';
import type { Item } from '../src/renderer/src/store/types';

const user = (key: string, text: string): Item => ({ kind: 'user', key, text, attachments: [] }) as Item;
const prose = (key: string, text: string): Item => ({ kind: 'text', key, text, live: false }) as Item;
const foot = (key: string): Item => ({ kind: 'foot', key, t: 0 }) as Item;
const group = (key: string): Item => ({ kind: 'group', key, thoughts: [], tools: [], open: false }) as Item;
const task = (key: string): Item =>
  ({ kind: 'taskEvent', key, text: 'Task finished', task: { title: 'Build', state: 'done' } }) as Item;

describe('foot copy text', () => {
  it('collects all model prose since the previous user message, without thinking or tool rows', () => {
    const items: Item[] = [
      user('u1', 'Question'),
      prose('a', '  First paragraph.\n'),
      group('g1'),
      task('t1'),
      prose('b', 'Second paragraph.'),
      prose('blank', '   '),
      prose('c', 'Third paragraph.'),
      foot('f1'),
    ];
    expect(footCopyTexts(items).get('f1')).toBe('First paragraph.\n\nSecond paragraph.\n\nThird paragraph.');
  });

  it('snapshots each foot and resets after the next user message', () => {
    const items: Item[] = [
      user('u1', 'First question'),
      prose('a', 'First answer.'),
      foot('f1'),
      prose('b', 'Follow-up answer.'),
      foot('f2'),
      user('u2', 'Second question'),
      prose('c', 'Second answer.'),
      foot('f3'),
    ];
    const copies = footCopyTexts(items);
    expect(copies.get('f1')).toBe('First answer.');
    expect(copies.get('f2')).toBe('First answer.\n\nFollow-up answer.');
    expect(copies.get('f3')).toBe('Second answer.');
  });
});
