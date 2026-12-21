import { join } from 'node:path';
import * as ort from 'onnxruntime-node';
import {
  LFR_SHIFT,
  LFR_WINDOW,
  applyLfr,
  computeFbank,
  loadSenseVoiceTokens,
  parseCmvn,
} from '../features';
import { floatData, requireTensor, type SpeechEngine } from './types';

const LANGUAGE_IDS: Record<string, number> = { auto: 0, zh: 3, en: 4, yue: 7, ja: 11, ko: 12 };
const TEXT_NORM_ITN = 14;
const FEATURE_DIM = 560;
const CTC_BLANK = 0;

export class SenseVoiceEngine implements SpeechEngine {
  private session: ort.InferenceSession | null = null;
  private tokens: string[] = [];
  private cmvn: { means: Float32Array; scales: Float32Array } | null = null;

  constructor(private readonly modelDir: string) {}

  async load(): Promise<void> {
    this.session = await ort.InferenceSession.create(join(this.modelDir, 'model.onnx'), {
      executionProviders: ['cpu'],
    });
    this.tokens = loadSenseVoiceTokens(join(this.modelDir, 'tokens.txt'));
    this.cmvn = parseCmvn(join(this.modelDir, 'am.mvn'));
  }

  async transcribe(audio: Float32Array): Promise<string> {
    if (!this.session || !this.cmvn) throw new Error('SenseVoice model is not loaded');
    const fbank = computeFbank(audio, { snipEdges: true, windowType: 'hamming' });
    const lfr = applyLfr(fbank.data, fbank.frames, fbank.bins, LFR_WINDOW, LFR_SHIFT, true);
    if (lfr.rows === 0) return '';
    const { means, scales } = this.cmvn;
    const dim = Math.min(lfr.dim, means.length);
    for (let row = 0; row < lfr.rows; row += 1) {
      const base = row * lfr.dim;
      for (let d = 0; d < dim; d += 1) {
        lfr.data[base + d] = (lfr.data[base + d] + means[d]) * scales[d];
      }
    }
    const outputs = await this.session.run({
      speech: new ort.Tensor('float32', lfr.data, [1, lfr.rows, FEATURE_DIM]),
      speech_lengths: new ort.Tensor('int32', Int32Array.from([lfr.rows]), [1]),
      language: new ort.Tensor('int32', Int32Array.from([LANGUAGE_IDS.auto ?? 0]), [1]),
      textnorm: new ort.Tensor('int32', Int32Array.from([TEXT_NORM_ITN]), [1]),
    });
    const logits = requireTensor(outputs, 'ctc_logits');
    const [, frames, vocab] = logits.dims;
    const data = floatData(logits);
    const pieces: string[] = [];
    let previous = -1;
    for (let t = 0; t < frames; t += 1) {
      let best = 0;
      let bestValue = -Infinity;
      const offset = t * vocab;
      for (let v = 0; v < vocab; v += 1) {
        const value = data[offset + v];
        if (value > bestValue) {
          bestValue = value;
          best = v;
        }
      }
      if (best === previous) continue;
      previous = best;
      if (best === CTC_BLANK) continue;
      const token = this.tokens[best];
      if (!token || token === '<s>' || token === '</s>' || token === '<unk>' || token === '<blank>') continue;
      if ((token.startsWith('<|') && token.endsWith('|>')) || (token.startsWith('<') && token.endsWith('>'))) continue;
      pieces.push(token);
    }
    return pieces
      .join('')
      .replace(/▁/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
}
