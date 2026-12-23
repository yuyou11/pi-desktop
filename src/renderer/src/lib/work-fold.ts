import type { Item, ToolGroupItem, WorkFoldItem } from '@/store/types';

/**
 * A display layer sitting above one round of work. Everything that the model thought, ran or read
 * before an assistant text block belongs to that text's fold; the transcript never stores the fold
 * itself, it is rebuilt from the transcript items.
 */

export interface WorkFoldCounts {
  thoughts: number;
  commands: number;
  readFiles: number;
}

export type WorkFoldCache = Map<string, WorkFoldItem>;

/** Counts shown in the summary row. Empty thoughts are ignored, matching what GroupItem renders. */
export function workFoldCounts(groups: readonly ToolGroupItem[]): WorkFoldCounts {
  let thoughts = 0;
  let commands = 0;
  const files = new Set<string>();
  for (const group of groups) {
    thoughts += group.thoughts.filter((step) => step.text || !step.done).length;
    for (const tool of group.tools) {
      if (tool.kind === 'bash') commands += 1;
      else if (tool.kind === 'read') files.add(tool.path ?? '');
    }
  }
  return { thoughts, commands, readFiles: files.size };
}

const visibleWork = (groups: readonly ToolGroupItem[]) =>
  groups.some((group) => group.tools.length > 0 || group.thoughts.some((step) => step.text || !step.done));

function sameGroups(cached: WorkFoldItem, groups: readonly ToolGroupItem[]) {
  return cached.groups.length === groups.length && cached.groups.every((group, index) => group === groups[index]);
}

/**
 * Replace each run of tool groups followed by assistant text with one display-only fold.
 *
 * The fold keys and nested group references are cached by the text item, so streaming deltas and
 * unrelated transcript rows do not remount existing folds. The cache is updated in place; callers
 * keep one map per transcript.
 */
export function foldWorkItems(
  items: readonly Item[],
  expandedByDefault: boolean,
  cache: WorkFoldCache = new Map(),
): Item[] {
  const result: Item[] = [];
  const used = new Set<string>();
  let groups: ToolGroupItem[] = [];

  const flushGroups = () => {
    if (!groups.length) return;
    result.push(...groups);
    groups = [];
  };

  for (const item of items) {
    if (item.kind === 'group') {
      groups.push(item);
      continue;
    }
    if (item.kind === 'text' && item.text && groups.length && visibleWork(groups)) {
      const folded = groups;
      const key = `workFold:${item.key}`;
      const open = item.workOpen ?? expandedByDefault;
      const cached = cache.get(key);
      const fold: WorkFoldItem =
        cached && sameGroups(cached, folded) && cached.open === open
          ? cached
          : {
              kind: 'workFold',
              key,
              textKey: item.key,
              groups: folded,
              open,
              ...workFoldCounts(folded),
            };
      cache.set(key, fold);
      used.add(key);
      result.push(fold, item);
      groups = [];
      continue;
    }
    flushGroups();
    result.push(item);
  }
  flushGroups();

  for (const key of cache.keys()) if (!used.has(key)) cache.delete(key);
  return result;
}
