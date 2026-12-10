// @vitest-environment jsdom
import './renderer-dom';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { invoke } from './renderer-dom';
import type { SessionMeta } from '@shared/protocol';

const { Deliverables } = await import('@/components/thread/Deliverables');
const { addOutputs, emptySession } = await import('@/store/transcript');

const meta = {
  id: 'deliverables',
  kind: 'work',
  title: 'Deliverables',
  cwd: '/work',
  projectPath: '/work',
} as unknown as SessionMeta;

describe('deliverables card', () => {
  it('records declared files with their description and leaves plain outputs alone', () => {
    const s = emptySession(meta);
    addOutputs(s, [{ path: '/work/dist/App.AppImage', description: '安装包' }, '/work/src/a.ts']);
    expect(s.outputs.map((o) => ({ path: o.path, presented: !!o.presented, description: o.description }))).toEqual([
      { path: 'dist/App.AppImage', presented: true, description: '安装包' },
      { path: 'src/a.ts', presented: false, description: undefined },
    ]);
  });

  it('shows only declared files and opens their folder', async () => {
    const s = emptySession(meta);
    addOutputs(s, [{ path: '/work/dist/App.AppImage', description: '安装包' }, '/work/src/a.ts']);
    const r = render(<Deliverables s={s} />);
    expect(r.getByText('App.AppImage')).toBeTruthy();
    expect(r.getByText('安装包')).toBeTruthy();
    expect(r.queryByText('a.ts')).toBeNull();
    fireEvent.click(r.getByLabelText('Show in folder'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('app:openLocalPath', '/work/dist/App.AppImage', 'folder'));
    r.unmount();
  });
});
