/** Local models the app downloads on first use instead of bundling their weights. */

export const LOCAL_MODEL_IDS = ['embedding', 'speech'] as const;
export type LocalModelId = (typeof LOCAL_MODEL_IDS)[number];

/** The streaming Paraformer ONNX model used for local speech recognition. */
export const SPEECH_MODEL_NAME = 'Paraformer-zh-streaming';
/** Files needed by sherpa-onnx; the int8 encoder/decoder keep the download small. */
export const SPEECH_MODEL_FILES = ['tokens.txt', 'encoder.int8.onnx', 'decoder.int8.onnx'] as const;
export const SPEECH_MODEL_APPROX_BYTES = 226 * 1024 * 1024;

export interface LocalModelStatus {
  id: LocalModelId;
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
  file: string;
  done: number;
  total: number;
  bytesPerSecond: number;
  connections: number;
  phase: 'downloading' | 'assembling';
}
