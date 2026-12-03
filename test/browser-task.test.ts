import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { expect, it, vi } from 'vitest';
import { BrowserTasks } from '../src/main/browser-task';
import { browserTaskPartition, browserTaskUrl } from '../src/shared/browser-task';

const sid = 'session';
const url = 'http://127.0.0.1:4188/test';

function scenario() {
  const guest = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    getURL: () => url,
    executeJavaScriptInIsolatedWorld: vi.fn<() => Promise<{ controls: unknown[] }>>(async () => ({ controls: [] })),
    close: vi.fn<() => void>(),
  });
  const tasks = new BrowserTasks(vi.fn<() => void>(), () => true);
  tasks.select(sid);
  return { guest, tasks };
}

it('limits approval to explicit localhost development origins', async () => {
  const { tasks } = scenario();
  for (const address of [
    'https://example.com/',
    'http://192.168.1.1:3000/',
    'http://localhost/',
    'http://localhost.example.org:3000/',
    'http://person:secret@127.0.0.1:4188/',
  ]) {
    expect(browserTaskUrl(address)).toBeNull();
    await expect(tasks.run(sid, 'open', { action: 'open', url: address })).rejects.toThrow('local development URL');
  }
  await expect(tasks.run('other', 'open', { action: 'open', url })).rejects.toThrow('owning local session');
});

it('needs approval, freezes while the human owns the same page and invalidates old references', async () => {
  const { guest, tasks } = scenario();
  const open = tasks.run(sid, 'open', { action: 'open', url });
  const tab = tasks.view(sid)!.id;
  const part = browserTaskPartition(tab);
  expect(tasks.opening(part, url)).toBeNull();
  expect(tasks.attach(tab, guest as unknown as WebContents)).toBe(false);
  tasks.decide(sid, tab, 'approve');
  expect(tasks.opening(part, url)?.id).toBe(tab);
  expect(tasks.attach(tab, guest as unknown as WebContents)).toBe(true);
  tasks.visible(sid, tab, true);
  guest.emit('did-finish-load');
  await expect(open).resolves.toMatchObject({ tab });
  expect(await tasks.run(sid, 'snapshot', { action: 'snapshot', tab })).toMatchObject({ page: { controls: [] } });
  const paused = tasks.run(sid, 'handoff', { action: 'handoff', tab, instructions: 'Human step' });
  expect(tasks.view(sid)?.phase).toBe('paused');
  await expect(tasks.run(sid, 'snapshot-2', { action: 'snapshot', tab })).rejects.toThrow('handoff');
  expect(guest.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(1);
  tasks.visible(sid, tab, false);
  tasks.decide(sid, tab, 'resume');
  expect(tasks.view(sid)?.phase).toBe('paused');
  tasks.visible(sid, tab, true);
  tasks.decide(sid, tab, 'resume');
  await expect(paused).resolves.toMatchObject({ tab });
  await expect(tasks.run(sid, 'click', { action: 'click', tab, ref: 'old:1' })).rejects.toThrow('fresh');
  expect(guest.close).not.toHaveBeenCalled();
  tasks.select(null);
  expect(guest.close).toHaveBeenCalledOnce();
});

it('cancels pending requests without opening or reusing a tab', async () => {
  const { tasks } = scenario();
  const open = tasks.run(sid, 'open', { action: 'open', url });
  const tab = tasks.view(sid)!.id;
  tasks.abort('open');
  await expect(open).rejects.toThrow('cancelled');
  expect(tasks.view(sid)).toBeNull();
  expect(tasks.opening(browserTaskPartition(tab), url)).toBeNull();
});
