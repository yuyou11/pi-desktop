import { createServer, type IncomingMessage, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { CustomOpenAiEngine } from '../src/agent/speech/engines/custom-openai';

let server: Server | undefined;

afterEach(async () => {
  if (!server) return;
  await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = undefined;
});

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

describe('custom OpenAI-compatible speech service', () => {
  it('posts a WAV file to /audio/transcriptions and reads the JSON text', async () => {
    let seen: { url?: string; method?: string; auth?: string; type?: string; body?: Buffer } = {};
    server = createServer(async (req, res) => {
      const body = await readBody(req);
      seen = {
        url: req.url,
        method: req.method,
        auth: req.headers.authorization,
        type: req.headers['content-type'],
        body,
      };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ text: '  custom local text  ' }));
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no test port');

    const engine = new CustomOpenAiEngine({
      baseUrl: `http://127.0.0.1:${address.port}/v1/`,
      model: 'whisper-local',
      apiKey: 'test-key',
      startCommand: '',
      stopCommand: '',
    });
    await engine.load();
    const text = await engine.transcribe(Float32Array.from([0, 0.5, -0.5]));
    expect(text).toBe('custom local text');
    expect(seen.url).toBe('/v1/audio/transcriptions');
    expect(seen.method).toBe('POST');
    expect(seen.auth).toBe('Bearer test-key');
    expect(seen.type).toContain('multipart/form-data');
    expect(seen.body?.includes(Buffer.from('RIFF'))).toBe(true);
    expect(seen.body?.includes(Buffer.from('WAVE'))).toBe(true);
    expect(seen.body?.includes(Buffer.from('whisper-local'))).toBe(true);
    expect(seen.body?.includes(Buffer.from('audio.wav'))).toBe(true);
  });

  it('accepts plain-text responses and omits Authorization without a key', async () => {
    let auth: string | undefined;
    server = createServer((req, res) => {
      auth = req.headers.authorization;
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('plain result');
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no test port');
    const engine = new CustomOpenAiEngine({
      baseUrl: `http://127.0.0.1:${address.port}/v1/audio/transcriptions`,
      model: 'm',
      apiKey: '',
      startCommand: '',
      stopCommand: '',
    });
    expect(await engine.transcribe(Float32Array.from([0.1]))).toBe('plain result');
    expect(auth).toBeUndefined();
  });
});
