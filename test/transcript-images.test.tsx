// @vitest-environment jsdom
import { deferred, invoke } from './renderer-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { SessionMeta } from '@shared/protocol';
import { Transcript } from '@/components/thread/Transcript';
import { TooltipProvider } from '@/components/ui/tooltip';
import { emptySession, replay } from '@/store/transcript';

function renderReply(text: string) {
  const session = emptySession({ id: 'image-session', cwd: '/project', title: 'Preview', kind: 'code' } as SessionMeta);
  replay(session, [{ role: 'assistant', content: [{ type: 'text', text }] }], 'normal');
  return render(<Transcript s={session} />, { wrapper: TooltipProvider });
}

it('loads a relative image path from the conversation workspace', async () => {
  const src = 'data:image/png;base64,cHJldmlldw==';
  invoke.mockResolvedValue({ mimeType: 'image/png', src });
  renderReply('![Preview](test-results/%E6%80%9D%E8%80%83%20preview.png)');
  const image = await screen.findByRole('img', { name: 'Preview' });
  expect(invoke).toHaveBeenCalledWith('sessions:readImage', 'image-session', 'test-results/思考 preview.png');
  expect(image.getAttribute('src')).toBe(src);
  fireEvent.error(image);
  expect(screen.getByText('Image unavailable: Preview')).toBeTruthy();
});

it('shows a fallback if a local image cannot be read', async () => {
  invoke.mockRejectedValue(new Error('Not found'));
  renderReply('![Missing](test-results/missing.png)');
  expect(await screen.findByText('Image unavailable: Missing')).toBeTruthy();
  expect(screen.queryByRole('img', { name: 'Missing' })).toBeNull();
});

it('uses the path as the fallback label when an image has no alt text', async () => {
  invoke.mockResolvedValue(null);
  renderReply('![](test-results/missing.png)');
  expect(await screen.findByText('Image unavailable: test-results/missing.png')).toBeTruthy();
});

it.each(['success', 'failure'])('ignores a late image %s after the reply unmounts', async (result) => {
  const read = deferred<{ src: string; mimeType: string }>();
  invoke.mockReturnValue(read.promise);
  const reply = renderReply('![Waiting](test-results/waiting.png)');
  expect(invoke).toHaveBeenCalledWith('sessions:readImage', 'image-session', 'test-results/waiting.png');
  expect(screen.queryByRole('img', { name: 'Waiting' })).toBeNull();
  reply.unmount();

  await act(async () => {
    if (result === 'success') read.resolve({ mimeType: 'image/png', src: 'data:image/png;base64,cHJldmlldw==' });
    else read.reject(new Error('Not found'));
    await read.promise.catch(() => {});
  });
  expect(screen.queryByText('Image unavailable: Waiting')).toBeNull();
});

it('does not send an invalid UTF-8 path to the session file reader', () => {
  renderReply('![Invalid](test-results/%FF.png)');
  expect(screen.getByRole('img', { name: 'Invalid' })).toBeTruthy();
  expect(invoke.mock.calls.some(([channel]) => channel === 'sessions:readImage')).toBe(false);
});

it('does not send web URLs or file URLs to the session file reader', () => {
  renderReply('![Web](https://example.com/image.png) ![File](file:///tmp/image.png)');
  expect(screen.getByRole('img', { name: 'Web' }).getAttribute('src')).toBe('https://example.com/image.png');
  expect(screen.getByRole('img', { name: 'File' }).getAttribute('src')).toBeNull();
  expect(invoke.mock.calls.some(([channel]) => channel === 'sessions:readImage')).toBe(false);
});
