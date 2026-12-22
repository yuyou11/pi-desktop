import type { Item } from '@/store/types';

/**
 * The text each foot's copy button puts on the clipboard: every model prose block
 * since the previous user message, in order. Thinking, tool/command output and
 * task notifications are not part of it.
 */
export function footCopyTexts(items: Item[]): Map<string, string> {
  const copies = new Map<string, string>();
  let parts: string[] = [];
  for (const item of items) {
    if (item.kind === 'user') {
      parts = [];
    } else if (item.kind === 'text') {
      const text = item.text.trim();
      if (text) parts.push(text);
    } else if (item.kind === 'foot') {
      copies.set(item.key, parts.join('\n\n'));
    }
  }
  return copies;
}
