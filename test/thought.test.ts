// The collapsed thinking row labels a finished thought with the thought's own last words, all of
// them when there are fewer than three (`思考 · 文件的内容`).
import { describe, expect, it } from 'vitest';
import { thoughtTail } from '../src/renderer/src/lib/thought';

describe('thoughtTail', () => {
  it('keeps the last three words of a spaced thought', () => {
    expect(thoughtTail('Let me check the file')).toBe('check the file');
    expect(thoughtTail('Review the result')).toBe('Review the result');
    expect(thoughtTail('Partial thought')).toBe('Partial thought');
  });

  it('joins CJK words without spaces', () => {
    expect(thoughtTail('让我看看这个文件的内容')).toBe('文件的内容');
  });

  it('drops punctuation and copes with empty text', () => {
    expect(thoughtTail('One thought that can wrap on narrow screens.')).toBe('on narrow screens');
    expect(thoughtTail('   ')).toBe('');
    expect(thoughtTail('')).toBe('');
    expect(thoughtTail('……')).toBe('');
  });
});
