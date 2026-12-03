// @vitest-environment jsdom
import './renderer-dom';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { CodeViewItem } from '@pierre/diffs/react';
import { expect, it, vi } from 'vitest';

vi.mock('@pierre/diffs/react', () => ({
  WorkerPoolContextProvider: ({ children }: { children: ReactNode }) => children,
  CodeView: ({ items }: { items: CodeViewItem<unknown>[] }) => (
    <div>
      {items.map((item) => (
        <span key={item.id} data-testid={item.id}>
          {item.version}
        </span>
      ))}
    </div>
  ),
}));

const { ReviewCodeView } = await import('../src/renderer/src/components/common/ReviewCodeView');

it('advances the viewer version for equal-length file edits and newly added files', () => {
  const items = (text: string) =>
    [
      { id: 'file', kind: 'file', path: 'file.ts', text },
      { id: 'added', kind: 'diff', path: 'added.ts', before: null, after: text, ready: true },
    ] as const;
  const view = render(<ReviewCodeView items={[...items('first')]} />);
  const versions = () => ['file', 'added'].map((id) => screen.getByTestId(id).textContent);
  expect(versions()).toEqual(['1', '1']);
  view.rerender(<ReviewCodeView items={[...items('later')]} />);
  expect(versions()).toEqual(['2', '2']);
  view.rerender(<ReviewCodeView items={[...items('later')]} />);
  expect(versions()).toEqual(['2', '2']);
});
