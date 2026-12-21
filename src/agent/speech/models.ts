import { join } from 'node:path';
import { DEFAULT_SPEECH_MODEL, type SpeechModelId } from '@shared/local-models';
import type { ModelSpec } from '../local-models/download';

const MODELSCOPE = (repo: string, path: string) =>
  `https://www.modelscope.cn/models/${repo}/resolve/master/${path}`;

const PARAFORMER_HF = 'csukuangfj/sherpa-onnx-streaming-paraformer-bilingual-zh-en';
const PARAFORMER_MODELSCOPE = 'pengzhendong/sherpa-onnx-streaming-paraformer-bilingual-zh-en';

const MIB = 1024 * 1024;
const KIB = 1024;

/** VAD used by the offline models to segment speech and produce previews. */
const VAD_URL = MODELSCOPE('deepghs/silero-vad-onnx', 'silero_vad.onnx');

function withRemote(map: Record<string, string>): ModelSpec['urlFor'] {
  return (_mirror, file) => {
    const url = map[file];
    if (!url) throw new Error(`No download URL for speech model file: ${file}`);
    return url;
  };
}

const paraformerSpec: ModelSpec = {
  files: ['tokens.txt', 'encoder.int8.onnx', 'decoder.int8.onnx'],
  mirrors: [
    `https://hf-mirror.com/${PARAFORMER_HF}/resolve/main/`,
    `https://huggingface.co/${PARAFORMER_HF}/resolve/main/`,
    MODELSCOPE(PARAFORMER_MODELSCOPE, ''),
  ],
  urlFor: (mirror, file) => `${mirror}${file}`,
  minBytes: (file) => (file.endsWith('.onnx') ? 50 * MIB : KIB),
};

const senseVoiceFiles = {
  'model.onnx': MODELSCOPE('manyeyes/sensevoice-small-onnx', 'model.onnx'),
  'tokens.txt': MODELSCOPE('manyeyes/sensevoice-small-onnx', 'tokens.txt'),
  'am.mvn': MODELSCOPE('manyeyes/sensevoice-small-onnx', 'am.mvn'),
  'silero_vad.onnx': VAD_URL,
};
const senseVoiceSpec: ModelSpec = {
  files: Object.keys(senseVoiceFiles),
  mirrors: ['modelscope'],
  urlFor: withRemote(senseVoiceFiles),
  minBytes: (file) => {
    if (file === 'model.onnx') return 100 * MIB;
    if (file === 'silero_vad.onnx') return 100 * KIB;
    if (file === 'tokens.txt') return KIB;
    return 100;
  },
};

const funAsrFiles = {
  'encoder_adaptor.onnx': MODELSCOPE('zengshuishui/FunASR-nano-onnx', 'encoder_adaptor.onnx'),
  'embedding.onnx': MODELSCOPE('zengshuishui/FunASR-nano-onnx', 'embedding.onnx'),
  'llm.fp32.onnx': MODELSCOPE('zengshuishui/FunASR-nano-onnx', 'llm_fp32/llm.fp32.onnx'),
  'llm.fp32.data': MODELSCOPE('zengshuishui/FunASR-nano-onnx', 'llm_fp32/llm.fp32.data'),
  'tokenizer/tokenizer.json': MODELSCOPE('zengshuishui/FunASR-nano-onnx', 'Qwen3-0.6B/tokenizer.json'),
  'tokenizer/tokenizer_config.json': MODELSCOPE(
    'zengshuishui/FunASR-nano-onnx',
    'Qwen3-0.6B/tokenizer_config.json',
  ),
  'silero_vad.onnx': VAD_URL,
};
const funAsrSpec: ModelSpec = {
  files: Object.keys(funAsrFiles),
  mirrors: ['modelscope'],
  urlFor: withRemote(funAsrFiles),
  minBytes: (file) => {
    if (file === 'encoder_adaptor.onnx' || file === 'embedding.onnx' || file === 'llm.fp32.data') {
      return 50 * MIB;
    }
    if (file === 'llm.fp32.onnx') return 100 * KIB;
    if (file === 'tokenizer/tokenizer.json') return MIB;
    if (file === 'silero_vad.onnx') return 100 * KIB;
    return KIB;
  },
};

const qwen3Files = {
  'conv_frontend.onnx': MODELSCOPE('zengshuishui/Qwen3-ASR-onnx', 'model_0.6B/conv_frontend.onnx'),
  'encoder.onnx': MODELSCOPE('zengshuishui/Qwen3-ASR-onnx', 'model_0.6B/encoder.onnx'),
  'encoder.onnx.data': MODELSCOPE('zengshuishui/Qwen3-ASR-onnx', 'model_0.6B/encoder.onnx.data'),
  'decoder.onnx': MODELSCOPE('zengshuishui/Qwen3-ASR-onnx', 'model_0.6B/decoder.onnx'),
  'decoder.onnx.data': MODELSCOPE('zengshuishui/Qwen3-ASR-onnx', 'model_0.6B/decoder.onnx.data'),
  'tokenizer/vocab.json': MODELSCOPE('zengshuishui/Qwen3-ASR-onnx', 'tokenizer/vocab.json'),
  'tokenizer/merges.txt': MODELSCOPE('zengshuishui/Qwen3-ASR-onnx', 'tokenizer/merges.txt'),
  'tokenizer/tokenizer_config.json': MODELSCOPE(
    'zengshuishui/Qwen3-ASR-onnx',
    'tokenizer/tokenizer_config.json',
  ),
  'tokenizer/config.json': MODELSCOPE('zengshuishui/Qwen3-ASR-onnx', 'tokenizer/config.json'),
  'tokenizer/preprocessor_config.json': MODELSCOPE(
    'zengshuishui/Qwen3-ASR-onnx',
    'tokenizer/preprocessor_config.json',
  ),
  'silero_vad.onnx': VAD_URL,
};
const qwen3Spec: ModelSpec = {
  files: Object.keys(qwen3Files),
  mirrors: ['modelscope'],
  urlFor: withRemote(qwen3Files),
  minBytes: (file) => {
    if (file.endsWith('.onnx.data')) return 50 * MIB;
    if (file === 'conv_frontend.onnx') return 10 * MIB;
    if (file === 'encoder.onnx') return MIB;
    if (file === 'decoder.onnx') return 100 * KIB;
    if (file === 'tokenizer/vocab.json' || file === 'tokenizer/merges.txt') return MIB;
    if (file === 'silero_vad.onnx') return 100 * KIB;
    return 100;
  },
};

export interface SpeechModelRuntime {
  /** Offline models segment with Silero VAD and re-transcribe the active segment for previews. */
  offline: boolean;
  partialInterval: number;
  minPartialSec: number;
  maxSegmentSec: number;
  maxNewTokens: number;
}

export interface SpeechModelSpec {
  download: ModelSpec;
  runtime: SpeechModelRuntime;
}

const customOpenAiSpec: ModelSpec = {
  files: ['silero_vad.onnx'],
  mirrors: ['modelscope'],
  urlFor: withRemote({ 'silero_vad.onnx': VAD_URL }),
  minBytes: () => 100 * KIB,
};

export const SPEECH_MODEL_SPECS: Record<SpeechModelId, SpeechModelSpec> = {
  'paraformer-zh-streaming': {
    download: paraformerSpec,
    runtime: {
      offline: false,
      partialInterval: 0,
      minPartialSec: 0,
      maxSegmentSec: 0,
      maxNewTokens: 0,
    },
  },
  'sensevoice-small': {
    download: senseVoiceSpec,
    runtime: {
      offline: true,
      partialInterval: 0.8,
      minPartialSec: 0.6,
      maxSegmentSec: 24,
      maxNewTokens: 0,
    },
  },
  'funasr-nano': {
    download: funAsrSpec,
    runtime: {
      offline: true,
      partialInterval: 1.8,
      minPartialSec: 0.9,
      maxSegmentSec: 16,
      maxNewTokens: 160,
    },
  },
  'qwen3-asr': {
    download: qwen3Spec,
    runtime: {
      offline: true,
      partialInterval: 2,
      minPartialSec: 1,
      maxSegmentSec: 20,
      maxNewTokens: 160,
    },
  },
  'custom-openai': {
    download: customOpenAiSpec,
    runtime: {
      offline: true,
      partialInterval: 1.5,
      minPartialSec: 1,
      maxSegmentSec: 20,
      maxNewTokens: 0,
    },
  },
};

/** `<dataDir>/speech/models/<model>`; weights stay outside the app package. */
export function speechModelDir(dataDir: string, modelId: SpeechModelId = DEFAULT_SPEECH_MODEL): string {
  return join(dataDir, 'speech', 'models', modelId);
}
