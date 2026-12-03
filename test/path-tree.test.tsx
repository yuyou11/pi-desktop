// @vitest-environment jsdom
import { invoke } from './renderer-dom';
import { render } from '@testing-library/react';
import type { FileTree as TreeModel } from '@pierre/trees';
import type { SessionMeta } from '@shared/protocol';
import { beforeEach, expect, it, vi } from 'vitest';

// Keep the real tree model; only the virtualized shadow DOM view needs a browser layout.
let tree: TreeModel;
vi.mock('@pierre/trees/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@pierre/trees/react')>()),
  FileTree: ({ model }: { model: TreeModel }) => {
    tree = model;
    return null;
  },
}));

const { PathTree } = await import('../src/renderer/src/components/workspace/PathTree');
const meta = { id: 'tree', kind: 'code', cwd: '/project' } as SessionMeta;
const onOpen = vi.fn<(path: string) => void>();

beforeEach(() => {
  invoke.mockImplementation(async (channel) => {
    if (channel === 'app:openTargets') return [];
    throw new Error(`Unexpected host call: ${channel}`);
  });
});

const panel = (paths: string[], options: { expandAll?: boolean; flat?: boolean } = {}) => (
  <PathTree {...options} meta={meta} label="Project files" paths={paths} onOpen={onOpen} />
);
const expanded = (path: string) => {
  const item = tree.getItem(path);
  return item && 'isExpanded' in item ? item.isExpanded() : undefined;
};

it('keeps open and closed directories while files are added and removed', () => {
  const view = render(panel(['src/ui/old.ts', 'src/main.ts', 'tests/old.ts', 'gone/file.ts']));
  const original = tree;
  const ui = tree.getItem('src/ui/');
  if (ui && 'expand' in ui) ui.expand();
  expect(expanded('src/ui/')).toBe(true);
  expect(expanded('tests/')).toBe(false);

  view.rerender(panel(['src/ui/new.ts', 'src/main.ts', 'tests/new.ts', 'docs/guide.md']));
  expect(tree).toBe(original);
  expect(expanded('src/')).toBe(true);
  expect(expanded('src/ui/')).toBe(true);
  expect(expanded('tests/')).toBe(false);
  expect(expanded('docs/')).toBe(false);
  expect(tree.getItem('src/ui/new.ts')).not.toBeNull();
  expect(tree.getItem('src/ui/old.ts')).toBeNull();
  expect(tree.getItem('gone/')).toBeNull();
});

it('reapplies an active search without losing the expansion state underneath it', () => {
  const view = render(panel(['src/ui/old.ts', 'src/main.ts', 'tests/old.ts'], { expandAll: true }));
  const src = tree.getItem('src/');
  if (src && 'collapse' in src) src.collapse();
  tree.setSearch('match');
  view.rerender(panel(['src/ui/match.ts', 'src/main.ts', 'tests/new.ts'], { expandAll: true }));
  expect(tree.getSearchValue()).toBe('match');
  expect(tree.getVisibleRows(0, tree.getVisibleCount()).some((row) => row.path === 'src/ui/match.ts')).toBe(true);

  tree.closeSearch();
  expect(expanded('src/')).toBe(false);
  expect(expanded('src/ui/')).toBe(true);
  expect(expanded('tests/')).toBe(true);
});

it('replaces paths in the flat list without introducing directories', () => {
  const view = render(panel(['src/old.ts'], { flat: true }));
  view.rerender(panel(['src/new.ts'], { flat: true }));
  expect(tree.getVisibleRows(0, tree.getVisibleCount()).map((row) => row.path)).toEqual(['src∕new.ts']);
});
