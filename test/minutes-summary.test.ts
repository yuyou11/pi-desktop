import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { SessionHub } from '../src/agent/hub';
import type { MinutesRecording } from '../src/shared/minutes';
import { setActiveLocale } from '../src/shared/i18n/runtime';

setActiveLocale('zh');

describe('minutes AI summary', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-minutes-summary-'));
  const dataDir = path.join(root, 'data');
  let hub: SessionHub;
  const recording: MinutesRecording = {
    id: 'min_test',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_005_000,
    endedAt: 1_700_000_005_000,
    durationMs: 5000,
    status: 'saved',
    text: '源文本：会议讨论了发布时间和负责人。',
  };

  beforeAll(async () => {
    fs.mkdirSync(path.join(dataDir, 'minutes'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'minutes', 'recordings.json'), JSON.stringify([recording]));
    hub = new SessionHub({
      dataDir,
      agentDir: path.join(root, 'agent'),
      demoModel: true,
      emit: () => {},
    });
    await hub.init();
  });

  afterAll(async () => {
    await hub.shutdown();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('summarizes the source transcript and always regenerates from it instead of the prior summary', async () => {
    const provider = 'minutes-summary-test';
    const faux = fauxProvider({ provider, models: [{ id: 'm' }] });
    hub.models.registerNativeProvider(faux.provider);
    await vi.waitFor(() =>
      expect(hub.models.getAvailableSnapshot().some((m) => m.provider === provider && m.id === 'm')).toBe(true),
    );
    const complete = vi.spyOn(hub.models, 'completeSimple');
    faux.setResponses([fauxAssistantMessage('第一版总结'), fauxAssistantMessage('第二版总结')]);

    const first = await hub.summarizeMinutes(recording.id);
    expect(first.summary).toBe('第一版总结');
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete.mock.calls[0][1].messages).toEqual([
      expect.objectContaining({ role: 'user', content: recording.text }),
    ]);

    const second = await hub.summarizeMinutes(recording.id);
    expect(second.summary).toBe('第二版总结');
    expect(complete).toHaveBeenCalledTimes(2);
    expect(complete.mock.calls[1][1].messages).toEqual([
      expect.objectContaining({ role: 'user', content: recording.text }),
    ]);
    expect(JSON.stringify(complete.mock.calls[1][1].messages)).not.toContain('第一版总结');
  });

  it('uses a chosen summary model when one is given, and rejects the offline demo model', async () => {
    const provider = 'minutes-summary-choice';
    const faux = fauxProvider({ provider, models: [{ id: 'choice' }] });
    hub.models.registerNativeProvider(faux.provider);
    await vi.waitFor(() =>
      expect(hub.models.getAvailableSnapshot().some((m) => m.provider === provider && m.id === 'choice')).toBe(true),
    );
    const complete = vi.spyOn(hub.models, 'completeSimple');
    faux.setResponses([fauxAssistantMessage('指定模型的总结')]);
    const result = await hub.summarizeMinutes(recording.id, `${provider}/choice`);
    expect(result.summary).toBe('指定模型的总结');
    expect(complete.mock.calls.at(-1)?.[0]).toMatchObject({ provider, id: 'choice' });
    await expect(hub.summarizeMinutes(recording.id, 'demo/demo-coder')).rejects.toThrow(/不可用/);
  });
});
