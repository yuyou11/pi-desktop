import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ort from 'onnxruntime-node';
import { WhisperFeatureExtractor } from '@huggingface/transformers';
import { QwenTokenizer } from '../qwen-tokenizer';
import { floatData, requireTensor, type SpeechEngine } from './types';

const SAMPLE_RATE = 16000;
const NUM_LAYERS = 28;
const KV_HEADS = 8;
const HEAD_DIM = 128;
const MAX_TOTAL_LEN = 512;
const AUDIO_CHUNK_SIZE = 100;
const DEFAULT_MAX_NEW_TOKENS = 160;
const STOP_IDS = new Set([151643, 151645]);

interface FeatureExtractorLike {
  _extract_fbank_features(audio: Float32Array): Promise<{ data: Float32Array; dims: number[] }>;
}

function featToAudioTokensLen(featLen: number): number {
  const conv3x = (n: number): number => {
    let x = Math.floor((n + 1) / 2);
    x = Math.floor((x + 1) / 2);
    return Math.floor((x + 1) / 2);
  };
  const afterCnn = (x: number): number => {
    let y = Math.floor((x - 1) / 2) + 1;
    y = Math.floor((y - 1) / 2) + 1;
    return Math.floor((y - 1) / 2) + 1;
  };
  const full = Math.floor(featLen / AUDIO_CHUNK_SIZE);
  const remainder = featLen % AUDIO_CHUNK_SIZE;
  return Math.max(0, full * conv3x(AUDIO_CHUNK_SIZE) + afterCnn(remainder));
}

function argmax(logits: ort.Tensor, offset: number, vocab: number, ban?: Set<number>): number {
  const data = floatData(logits);
  let best = -1;
  let bestValue = -Infinity;
  for (let i = 0; i < vocab; i += 1) {
    if (ban?.has(i)) continue;
    const value = data[offset + i];
    if (value > bestValue) {
      bestValue = value;
      best = i;
    }
  }
  return best;
}

export class Qwen3AsrEngine implements SpeechEngine {
  private tokenizer: QwenTokenizer | null = null;
  private extractor: FeatureExtractorLike | null = null;
  private conv: ort.InferenceSession | null = null;
  private encoder: ort.InferenceSession | null = null;
  private decoder: ort.InferenceSession | null = null;

  constructor(private readonly modelDir: string) {}

  async load(): Promise<void> {
    const tokenizerDir = join(this.modelDir, 'tokenizer');
    this.tokenizer = new QwenTokenizer(tokenizerDir);
    const config = JSON.parse(readFileSync(join(tokenizerDir, 'preprocessor_config.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    this.extractor = new WhisperFeatureExtractor({
      ...config,
      sampling_rate: SAMPLE_RATE,
    } as unknown as ConstructorParameters<typeof WhisperFeatureExtractor>[0]) as unknown as FeatureExtractorLike;
    this.conv = await ort.InferenceSession.create(join(this.modelDir, 'conv_frontend.onnx'), {
      executionProviders: ['cpu'],
    });
    this.encoder = await ort.InferenceSession.create(join(this.modelDir, 'encoder.onnx'), {
      executionProviders: ['cpu'],
    });
    this.decoder = await ort.InferenceSession.create(join(this.modelDir, 'decoder.onnx'), {
      executionProviders: ['cpu'],
    });
  }

  private promptIds(audioLength: number): number[] {
    const tokenizer = this.tokenizer;
    if (!tokenizer) throw new Error('Qwen3 tokenizer is not loaded');
    const ids: number[] = [];
    ids.push(tokenizer.tokenId('<|im_start|>'));
    ids.push(...tokenizer.encode('system\n'));
    ids.push(tokenizer.tokenId('<|im_end|>'));
    ids.push(...tokenizer.encode('\n'));
    ids.push(tokenizer.tokenId('<|im_start|>'));
    ids.push(...tokenizer.encode('user\n'));
    ids.push(tokenizer.tokenId('<|audio_start|>'));
    for (let i = 0; i < audioLength; i += 1) ids.push(tokenizer.tokenId('<|audio_pad|>'));
    ids.push(tokenizer.tokenId('<|audio_end|>'));
    ids.push(tokenizer.tokenId('<|im_end|>'));
    ids.push(...tokenizer.encode('\n'));
    ids.push(tokenizer.tokenId('<|im_start|>'));
    ids.push(...tokenizer.encode('assistant\n'));
    return ids;
  }

  async transcribe(audio: Float32Array, opts: { maxNewTokens?: number } = {}): Promise<string> {
    if (!this.tokenizer || !this.extractor || !this.conv || !this.encoder || !this.decoder) {
      throw new Error('Qwen3-ASR model is not loaded');
    }
    const features = await this.extractor._extract_fbank_features(audio);
    const frames = features.dims[1];
    const channels = features.dims[0];
    if (frames <= 0) return '';
    // Feature tensor arrives channel-major [channels, frames]; conv_frontend wants [1, frames, channels].
    const inputFeatures = new Float32Array(frames * channels);
    for (let c = 0; c < channels; c += 1) {
      const base = c * frames;
      for (let f = 0; f < frames; f += 1) inputFeatures[f * channels + c] = features.data[base + f];
    }
    const convOut = await this.conv.run({
      input_features: new ort.Tensor('float32', inputFeatures, [1, frames, channels]),
    });
    const conv = requireTensor(convOut, 'conv_output');
    const convTokens = conv.dims[1];
    const audioLength = featToAudioTokensLen(frames);
    const mask = new Uint8Array(convTokens);
    for (let i = 0; i < convTokens; i += 1) mask[i] = i < audioLength ? 1 : 0;
    const encOutputs = await this.encoder.run({
      input_features: conv,
      feature_attention_mask: new ort.Tensor('bool', mask, [1, convTokens]),
    });
    const encoderOut = requireTensor(encOutputs, 'audio_features');
    const encodedData = floatData(encoderOut);
    const encodedLength = encoderOut.dims[1];
    const encodedDim = encoderOut.dims[2];
    let audioFeatures: ort.Tensor = encoderOut;
    let audioLen = encodedLength;
    if (audioLength > 0 && audioLength <= encodedLength) {
      audioLen = audioLength;
      const trimmed = new Float32Array(audioLength * encodedDim);
      trimmed.set(encodedData.subarray(0, audioLength * encodedDim));
      audioFeatures = new ort.Tensor('float32', trimmed, [1, audioLength, encodedDim]);
    }

    const prompt = this.promptIds(audioLen);
    const promptLen = prompt.length;
    const maxNew = Math.max(1, Math.min(opts.maxNewTokens ?? DEFAULT_MAX_NEW_TOKENS, MAX_TOTAL_LEN - promptLen));
    const cacheSize = MAX_TOTAL_LEN * KV_HEADS * HEAD_DIM;
    const caches: Float32Array[] = [];
    for (let i = 0; i < NUM_LAYERS; i += 1) caches.push(new Float32Array(cacheSize), new Float32Array(cacheSize));

    const decoder = this.decoder;
    const runDecoder = async (ids: number[], pastLen: number): Promise<ort.Tensor> => {
      const seqLen = ids.length;
      const feed: Record<string, ort.Tensor> = {
        input_ids: new ort.Tensor(
          'int64',
          BigInt64Array.from(ids, (id) => BigInt(id)),
          [1, seqLen],
        ),
        audio_features: audioFeatures,
        attention_mask: new ort.Tensor('int64', new BigInt64Array(seqLen).fill(1n), [1, seqLen]),
        cache_position: new ort.Tensor(
          'int64',
          BigInt64Array.from({ length: seqLen }, (_, index) => BigInt(pastLen + index)),
          [seqLen],
        ),
      };
      for (let i = 0; i < NUM_LAYERS; i += 1) {
        feed[`cache_key_${i}`] = new ort.Tensor('float32', caches[2 * i], [1, MAX_TOTAL_LEN, KV_HEADS, HEAD_DIM]);
        feed[`cache_value_${i}`] = new ort.Tensor('float32', caches[2 * i + 1], [1, MAX_TOTAL_LEN, KV_HEADS, HEAD_DIM]);
      }
      const outputs = await decoder.run(feed);
      const cacheOffset = pastLen * KV_HEADS * HEAD_DIM;
      for (let i = 0; i < NUM_LAYERS; i += 1) {
        caches[2 * i].set(floatData(requireTensor(outputs, `key_delta_${i}`)), cacheOffset);
        caches[2 * i + 1].set(floatData(requireTensor(outputs, `value_delta_${i}`)), cacheOffset);
      }
      return requireTensor(outputs, 'logits');
    };

    const stopIds = new Set(STOP_IDS);
    for (const token of ['<|im_end|>', '<|endoftext|>']) {
      const id = this.tokenizer.tokenId(token);
      if (id >= 0) stopIds.add(id);
    }
    let logits = await runDecoder(prompt, 0);
    const vocab = logits.dims[logits.dims.length - 1];
    let nextOffset = (logits.dims[1] - 1) * vocab;
    let pastLen = promptLen;
    const generated: number[] = [];
    for (let step = 0; step < maxNew; step += 1) {
      const token = argmax(logits, nextOffset, vocab, step === 0 ? stopIds : undefined);
      if (token < 0 || stopIds.has(token)) break;
      generated.push(token);
      if (pastLen + 1 >= MAX_TOTAL_LEN || generated.length >= maxNew) break;
      logits = await runDecoder([token], pastLen);
      pastLen += 1;
      nextOffset = 0;
    }
    const raw = this.tokenizer.decode(generated);
    return this.parseOutput(raw).text;
  }

  private parseOutput(raw: string): { text: string; language: string } {
    let language = '';
    let text = raw || '';
    const marker = '<asr_text>';
    const index = text.indexOf(marker);
    if (index >= 0) {
      const before = text.slice(0, index);
      text = text.slice(index + marker.length);
      const languageIndex = before.indexOf('language');
      if (languageIndex >= 0) {
        const value = before
          .slice(languageIndex + 'language'.length)
          .trim()
          .split(/\s+/)[0];
        if (value) language = value;
      }
    }
    for (const special of ['<|im_end|>', '<|endoftext|>', '<|im_start|>', '<|audio_end|>']) {
      text = text.split(special).join('');
    }
    text = text
      .replace(/\ufffd/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return { text, language };
  }
}
