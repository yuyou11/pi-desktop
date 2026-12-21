/** Local models the app downloads on first use instead of bundling their weights. */

export const LOCAL_MODEL_IDS = ['embedding', 'speech'] as const;
export type LocalModelId = (typeof LOCAL_MODEL_IDS)[number];

/** Speech models shown in Settings → Local models for the Minutes recorder. */
export const SPEECH_MODEL_IDS = [
  'paraformer-zh-streaming',
  'sensevoice-small',
  'funasr-nano',
  'qwen3-asr',
  'custom-openai',
] as const;
export type SpeechModelId = (typeof SPEECH_MODEL_IDS)[number];

export interface SpeechModelOption {
  id: SpeechModelId;
  name: string;
  /** Approximate download size of the files the recorder needs, including VAD. */
  approxBytes: number;
  /** Whether the Minutes recorder can run this model in the current build. */
  available: boolean;
}

export const DEFAULT_SPEECH_MODEL: SpeechModelId = 'paraformer-zh-streaming';
export const SPEECH_MODEL_OPTIONS: readonly SpeechModelOption[] = [
  {
    id: 'paraformer-zh-streaming',
    name: 'Paraformer-zh-streaming',
    approxBytes: 226 * 1024 * 1024,
    available: true,
  },
  {
    id: 'sensevoice-small',
    name: 'SenseVoice-Small',
    approxBytes: 939_484_073,
    available: true,
  },
  {
    id: 'funasr-nano',
    name: 'Fun-ASR-Nano-2512',
    approxBytes: 3_948_982_005,
    available: true,
  },
  {
    id: 'qwen3-asr',
    name: 'Qwen3-ASR-0.6B',
    approxBytes: 3_765_249_982,
    available: true,
  },
  {
    id: 'custom-openai',
    name: 'Custom local service',
    approxBytes: 2_327_524,
    available: true,
  },
];

/** User-configured local OpenAI-compatible transcription endpoint. */
export interface CustomSpeechConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
  /** Optional shell command the app runs before recording to bring the service up. */
  startCommand: string;
  /** Optional shell command the app runs after recording stops (and on exit). */
  stopCommand: string;
}

export const DEFAULT_CUSTOM_SPEECH: CustomSpeechConfig = {
  baseUrl: '',
  model: '',
  apiKey: '',
  startCommand: '',
  stopCommand: '',
};

export function normalizeCustomSpeechConfig(value: unknown): CustomSpeechConfig {
  const raw = value && typeof value === 'object' ? (value as Partial<Record<keyof CustomSpeechConfig, unknown>>) : {};
  return {
    baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : '',
    model: typeof raw.model === 'string' ? raw.model.trim() : '',
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
    startCommand: typeof raw.startCommand === 'string' ? raw.startCommand.trim() : '',
    stopCommand: typeof raw.stopCommand === 'string' ? raw.stopCommand.trim() : '',
  };
}

export function isCustomSpeechConfigured(value: unknown): boolean {
  const config = normalizeCustomSpeechConfig(value);
  return /^https?:\/\//i.test(config.baseUrl) && config.model.length > 0;
}

export function isSpeechModelId(value: unknown): value is SpeechModelId {
  return typeof value === 'string' && (SPEECH_MODEL_IDS as readonly string[]).includes(value);
}

export function speechModelOption(id: SpeechModelId): SpeechModelOption {
  return SPEECH_MODEL_OPTIONS.find((option) => option.id === id) ?? SPEECH_MODEL_OPTIONS[0];
}

/** The streaming Paraformer ONNX model used for local speech recognition. */
export const SPEECH_MODEL_NAME = 'Paraformer-zh-streaming';
/** Files needed by sherpa-onnx; the int8 encoder/decoder keep the download small. */
export const SPEECH_MODEL_FILES = ['tokens.txt', 'encoder.int8.onnx', 'decoder.int8.onnx'] as const;
export const SPEECH_MODEL_APPROX_BYTES = 226 * 1024 * 1024;

export interface LocalModelStatus {
  id: LocalModelId;
  /** Which speech model this status describes (only for `speech`). */
  speechModel?: SpeechModelId;
  ready: boolean;
  downloading: boolean;
  /** Bytes actually present on disk. */
  bytes: number;
  /** Approximate full download size, shown before the files are on disk. */
  totalBytes: number;
  dir: string;
  missing: string[];
}

/** Model-download progress for the Settings → Local models cards. */
export interface LocalModelProgress {
  id: LocalModelId;
  /** Which speech model is downloading (only for `speech`). */
  speechModel?: SpeechModelId;
  file: string;
  done: number;
  total: number;
  bytesPerSecond: number;
  connections: number;
  phase: 'downloading' | 'assembling';
}
