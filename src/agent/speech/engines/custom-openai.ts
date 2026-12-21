import type { CustomSpeechConfig } from '@shared/local-models';
import type { SpeechEngine } from './types';

const SAMPLE_RATE = 16000;
const WAV_HEADER_BYTES = 44;
const PCM_BITS = 16;
const REQUEST_TIMEOUT_MS = 60_000;
const TRANSCRIPTIONS_PATH = '/audio/transcriptions';

function encodeWav(samples: Float32Array): Uint8Array {
  const dataBytes = samples.length * 2;
  const buffer = new ArrayBuffer(WAV_HEADER_BYTES + dataBytes);
  const view = new DataView(buffer);
  const writeText = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeText(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeText(8, 'WAVE');
  writeText(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, PCM_BITS, true);
  writeText(36, 'data');
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < samples.length; i += 1) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(WAV_HEADER_BYTES + i * 2, value < 0 ? value * 0x8000 : value * 0x7fff, true);
  }
  return new Uint8Array(buffer);
}

function endpointFor(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '');
  return base.endsWith(TRANSCRIPTIONS_PATH) ? base : `${base}${TRANSCRIPTIONS_PATH}`;
}

function parseTranscript(body: string): string {
  const trimmed = body.trim();
  if (!trimmed) return '';
  try {
    const parsed = JSON.parse(trimmed) as { text?: unknown };
    if (parsed && typeof parsed.text === 'string') return parsed.text.trim();
  } catch {
    // Plain-text responses are accepted too.
  }
  return trimmed;
}

/** Calls the user's OpenAI-compatible `/audio/transcriptions` endpoint. */
export class CustomOpenAiEngine implements SpeechEngine {
  constructor(private readonly config: CustomSpeechConfig) {}

  async load(): Promise<void> {
    // Nothing to load; the user's service owns the model.
  }

  async transcribe(audio: Float32Array): Promise<string> {
    const form = new FormData();
    const wav = encodeWav(audio);
    form.append('file', new Blob([wav.buffer as ArrayBuffer], { type: 'audio/wav' }), 'audio.wav');
    form.append('model', this.config.model);
    form.append('response_format', 'json');
    const headers: Record<string, string> = {};
    if (this.config.apiKey) headers.Authorization = `Bearer ${this.config.apiKey}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(endpointFor(this.config.baseUrl), {
        method: 'POST',
        headers,
        body: form,
        signal: controller.signal,
      });
      const body = await response.text();
      if (!response.ok) {
        const detail = body.trim().slice(0, 200);
        throw new Error(`Local speech service returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
      }
      return parseTranscript(body);
    } finally {
      clearTimeout(timer);
    }
  }
}
