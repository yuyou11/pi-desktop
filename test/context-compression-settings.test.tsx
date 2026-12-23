// @vitest-environment jsdom
import { invoke } from './renderer-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { normalizeContextCompression, type ContextCompressionSettings } from '../src/shared/context-compression';

const { SettingsApp } = await import('../src/renderer/src/settings/SettingsApp');
const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip');

it('edits automatic compression, trigger ratio, pruning and protected tools as partial patches', async () => {
  const url = location.href;
  history.replaceState(null, '', '#compaction');
  let config = normalizeContextCompression(undefined);
  invoke.mockImplementation(async (channel, patch) => {
    if (channel === 'settings:get') return { locale: 'en', contextCompression: config };
    if (channel === 'settings:set') {
      const change = (patch as { contextCompression?: Partial<ContextCompressionSettings> }).contextCompression;
      config = normalizeContextCompression({ ...config, ...change });
      return { locale: 'en', contextCompression: config };
    }
    if (channel === 'app:info') return null;
    return [];
  });
  const { unmount } = render(
    <TooltipProvider>
      <SettingsApp />
    </TooltipProvider>,
  );
  try {
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Context compression' })).toBeTruthy());
    const auto = screen.getByRole('switch', { name: 'Automatic compression' });
    expect(auto.getAttribute('aria-checked')).toBe('true');

    const threshold = screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Trigger at' });
    fireEvent.change(threshold, { target: { value: '80' } });
    fireEvent.keyDown(threshold, { key: 'Enter' });
    await waitFor(() => expect(config.thresholdRatio).toBe(0.8));
    expect(invoke).toHaveBeenLastCalledWith('settings:set', { contextCompression: { thresholdRatio: 0.8 } });

    const dedup = screen.getByRole('switch', { name: 'Duplicate tool calls' });
    fireEvent.click(dedup);
    await waitFor(() => expect(dedup.getAttribute('aria-checked')).toBe('false'));
    expect(invoke).toHaveBeenLastCalledWith('settings:set', { contextCompression: { dedup: false } });

    const protectedTools = screen.getByRole('textbox', { name: 'Protected tools' });
    fireEvent.change(protectedTools, { target: { value: 'mcp__*' } });
    fireEvent.keyDown(protectedTools, { key: 'Enter' });
    await waitFor(() => expect(config.protectedTools).toContain('mcp__*'));
    expect(invoke).toHaveBeenLastCalledWith('settings:set', {
      contextCompression: { protectedTools: ['write', 'edit', 'apply_patch', 'mcp__*'] },
    });

    fireEvent.click(auto);
    await waitFor(() => expect(auto.getAttribute('aria-checked')).toBe('false'));
    expect(invoke).toHaveBeenLastCalledWith('settings:set', { contextCompression: { auto: false } });
    expect(screen.queryByRole('spinbutton', { name: 'Trigger at' })).toBeNull();
    // Manual compression also uses the pruning toggle, so it stays available with auto off.
    expect(screen.getByRole('switch', { name: 'Prune before compressing' })).toBeTruthy();
    // A model-switch auto action downgrades to a notice, so the switch policy remains editable.
    expect(screen.getByText('On model switch')).toBeTruthy();
  } finally {
    unmount();
    history.replaceState(null, '', url);
  }
});
