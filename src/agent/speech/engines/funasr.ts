import { join } from 'node:path';
import * as ort from 'onnxruntime-node';
import { AutoTokenizer } from '@huggingface/transformers';
import { LFR_SHIFT, LFR_WINDOW, applyLfr, computeFbank } from '../features';
import { floatData, requireTensor, type SpeechEngine } from './types';

const ENCODER_FEATURE_DIM = 560;
const HIDDEN_DIM = 1024;
const MAX_TOTAL_LEN = 512;
const KV_HEADS = 8;
const HEAD_DIM = 128;
const NUM_LAYERS = 28;
const STOP_IDS = new Set([151643, 151645]);
const SYSTEM_PROMPT = 'You are a helpful assistant.';
const USER_PROMPT = '语音转写：';
const PREFIX_TEXT = `<|im_start|>system\n${SYSTEM_PROMPT}<|im_end|>\n<|im_start|>user\n${USER_PROMPT}`;
const SUFFIX_TEXT = '<|im_end|>\n<|im_start|>assistant\n';
const DEFAULT_MAX_NEW_TOKENS = 160;
const NON_FINITE_VALUE = -1e30;

interface FunAsrTokenizer {
  encode(text: string, options: { add_special_tokens: boolean }): ArrayLike<number>;
  decode(ids: number[], options: { skip_special_tokens: boolean }): string;
}

function argmax(logits: ort.Tensor, offset: number, vocab: number, ban?: Set<number>): number {
  const data = floatData(logits);
  let best = -1;
  let bestValue = -Infinity;
  for (let i = 0; i < vocab; i += 1) {
    if (ban?.has(i)) continue;
    const raw = data[offset + i];
    const value = Number.isFinite(raw) ? raw : NON_FINITE_VALUE;
    if (value > bestValue) {
      bestValue = value;
      best = i;
    }
  }
  return best;
}

function cacheStart(pastLen: number): number {
  return pastLen * KV_HEADS * HEAD_DIM;
}

export class FunAsrEngine implements SpeechEngine {
  private tokenizer: FunAsrTokenizer | null = null;
  private encoder: ort.InferenceSession | null = null;
  private embedding: ort.InferenceSession | null = null;
  private llm: ort.InferenceSession | null = null;

  constructor(private readonly modelDir: string) {}

  async load(): Promise<void> {
    this.tokenizer = (await AutoTokenizer.from_pretrained(join(this.modelDir, 'tokenizer'), {
      local_files_only: true,
    })) as unknown as FunAsrTokenizer;
    this.encoder = await ort.InferenceSession.create(join(this.modelDir, 'encoder_adaptor.onnx'), {
      executionProviders: ['cpu'],
    });
    this.embedding = await ort.InferenceSession.create(join(this.modelDir, 'embedding.onnx'), {
      executionProviders: ['cpu'],
    });
    this.llm = await ort.InferenceSession.create(join(this.modelDir, 'llm.fp32.onnx'), {
      executionProviders: ['cpu'],
    });
  }

  private encode(text: string): number[] {
    if (!this.tokenizer) throw new Error('FunASR tokenizer is not loaded');
    return Array.from(this.tokenizer.encode(text, { add_special_tokens: false }));
  }

  async transcribe(audio: Float32Array, opts: { maxNewTokens?: number } = {}): Promise<string> {
    if (!this.tokenizer || !this.encoder || !this.embedding || !this.llm) {
      throw new Error('Fun-ASR model is not loaded');
    }
    const fbank = computeFbank(audio, { snipEdges: false, windowType: 'hamming' });
    const lfr = applyLfr(fbank.data, fbank.frames, fbank.bins, LFR_WINDOW, LFR_SHIFT, false);
    if (lfr.rows === 0) return '';
    const encoded = await this.encoder.run({
      x: new ort.Tensor('float32', lfr.data, [1, lfr.rows, ENCODER_FEATURE_DIM]),
    });
    const encoderOut = requireTensor(encoded, 'encoder_out');
    const encoderData = floatData(encoderOut);
    const audioLen = encoderOut.dims[1];
    if (audioLen <= 0) return '';

    const prefixIds = this.encode(PREFIX_TEXT);
    const suffixIds = this.encode(SUFFIX_TEXT);
    const sourceIds = [...prefixIds, ...Array.from({ length: audioLen }, () => 0), ...suffixIds];
    const fbankBegin = prefixIds.length;
    const promptLen = sourceIds.length;
    if (promptLen >= MAX_TOTAL_LEN) throw new Error(`Fun-ASR input too long: ${promptLen} >= ${MAX_TOTAL_LEN}`);

    const embedded = await this.embedding.run({
      input_ids: new ort.Tensor('int64', BigInt64Array.from(sourceIds, (id) => BigInt(id)), [1, promptLen]),
    });
    const sourceEmbeds = floatData(requireTensor(embedded, 'embeddings'));
    const inputsEmbeds = new Float32Array(sourceEmbeds);
    for (let t = 0; t < audioLen; t += 1) {
      inputsEmbeds.set(
        encoderData.subarray(t * HIDDEN_DIM, (t + 1) * HIDDEN_DIM),
        (fbankBegin + t) * HIDDEN_DIM,
      );
    }

    const cacheSize = MAX_TOTAL_LEN * KV_HEADS * HEAD_DIM;
    const caches: Float32Array[] = [];
    for (let i = 0; i < NUM_LAYERS; i += 1) {
      caches.push(new Float32Array(cacheSize), new Float32Array(cacheSize));
    }
    const llm = this.llm;
    const runLlm = async (embeds: Float32Array, seqLen: number, pastLen: number): Promise<ort.Tensor> => {
      const feed: Record<string, ort.Tensor> = {
        inputs_embeds: new ort.Tensor('float32', embeds, [1, seqLen, HIDDEN_DIM]),
        attention_mask: new ort.Tensor(
          'int64',
          new BigInt64Array(pastLen + seqLen).fill(1n),
          [1, pastLen + seqLen],
        ),
        cache_position: new ort.Tensor(
          'int64',
          BigInt64Array.from({ length: seqLen }, (_, index) => BigInt(pastLen + index)),
          [seqLen],
        ),
      };
      for (let i = 0; i < NUM_LAYERS; i += 1) {
        feed[`cache_key_${i}`] = new ort.Tensor('float32', caches[2 * i], [1, MAX_TOTAL_LEN, KV_HEADS, HEAD_DIM]);
        feed[`cache_value_${i}`] = new ort.Tensor('float32', caches[2 * i + 1], [
          1,
          MAX_TOTAL_LEN,
          KV_HEADS,
          HEAD_DIM,
        ]);
      }
      const outputs = await llm.run(feed);
      for (let i = 0; i < NUM_LAYERS; i += 1) {
        const keyDelta = requireTensor(outputs, `key_delta_${i}`);
        const valueDelta = requireTensor(outputs, `value_delta_${i}`);
        const start = cacheStart(pastLen);
        caches[2 * i].set(floatData(keyDelta), start);
        caches[2 * i + 1].set(floatData(valueDelta), start);
      }
      return requireTensor(outputs, 'logits');
    };

    const maxNew = Math.max(1, Math.min(opts.maxNewTokens ?? DEFAULT_MAX_NEW_TOKENS, MAX_TOTAL_LEN - promptLen));
    let logits = await runLlm(inputsEmbeds, promptLen, 0);
    const vocab = logits.dims[logits.dims.length - 1];
    let nextOffset = (logits.dims[1] - 1) * vocab;
    let pastLen = promptLen;
    const generated: number[] = [];
    for (let step = 0; step < maxNew; step += 1) {
      let token: number;
      if (step === 0) {
        token = argmax(logits, nextOffset, vocab, STOP_IDS);
      } else {
        token = argmax(logits, nextOffset, vocab);
        if (STOP_IDS.has(token)) break;
      }
      if (token < 0) break;
      generated.push(token);
      if (step + 1 >= maxNew || pastLen + 1 > MAX_TOTAL_LEN - 1) break;
      const tokenOutput = await this.embedding.run({
        input_ids: new ort.Tensor('int64', BigInt64Array.from([BigInt(token)]), [1, 1]),
      });
      const tokenEmbed = new Float32Array(floatData(requireTensor(tokenOutput, 'embeddings')));
      logits = await runLlm(tokenEmbed, 1, pastLen);
      pastLen += 1;
      nextOffset = 0;
    }
    return this.tokenizer
      .decode(generated, { skip_special_tokens: true })
      .replace(/▁/g, ' ')
      .replace(/<\|im_end\|>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
}
