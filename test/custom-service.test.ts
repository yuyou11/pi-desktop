import { describe, expect, it } from 'vitest';
import { CustomSpeechService } from '../src/agent/speech/custom-service';

describe('custom speech service lifecycle', () => {
  it('reports a failing start command instead of waiting for the service', async () => {
    const service = new CustomSpeechService();
    const command = `${JSON.stringify(process.execPath)} -e "process.exit(7)"`;
    await expect(
      service.prepare({
        baseUrl: 'http://127.0.0.1:9/v1',
        model: 'test-model',
        apiKey: '',
        startCommand: command,
        stopCommand: '',
      }),
    ).rejects.toThrow(/exited with code 7/);
  });

  it('keeps a tracked configuration when no start command is set and stops cleanly', async () => {
    const service = new CustomSpeechService();
    await expect(
      service.prepare({
        baseUrl: 'http://127.0.0.1:9/v1',
        model: 'test-model',
        apiKey: '',
        startCommand: '',
        stopCommand: '',
      }),
    ).resolves.toBeUndefined();
    await expect(service.stop()).resolves.toBeUndefined();
  });
});
