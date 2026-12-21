import type { Tensor } from 'onnxruntime-node';

export interface TranscribeOptions {
  maxNewTokens?: number;
}

export interface SpeechEngine {
  load(): Promise<void>;
  /** Transcribe 16 kHz mono float samples in [-1, 1]. */
  transcribe(audio: Float32Array, opts?: TranscribeOptions): Promise<string>;
}

export function requireTensor(outputs: Record<string, unknown>, name: string): Tensor {
  const value = outputs[name];
  if (!value || typeof value !== 'object' || !('data' in value) || !('dims' in value)) {
    throw new Error(`ONNX output missing: ${name}`);
  }
  return value as Tensor;
}

export function floatData(tensor: Tensor): Float32Array {
  const data = tensor.data;
  if (!(data instanceof Float32Array)) throw new Error(`Expected float32 tensor, got ${typeof data}`);
  return data;
}

export function intArray(data: Float32Array): string {
  return data.length > 0 ? String(data[0]) : '';
}
