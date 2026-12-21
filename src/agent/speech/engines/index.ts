import type { CustomSpeechConfig, SpeechModelId } from '@shared/local-models';
import { CustomOpenAiEngine } from './custom-openai';
import { FunAsrEngine } from './funasr';
import { Qwen3AsrEngine } from './qwen3';
import { SenseVoiceEngine } from './sensevoice';
import type { SpeechEngine } from './types';

export type OfflineSpeechModelId = Exclude<SpeechModelId, 'paraformer-zh-streaming'>;

export function createSpeechEngine(
  modelId: OfflineSpeechModelId,
  modelDir: string,
  customConfig?: CustomSpeechConfig,
): SpeechEngine {
  switch (modelId) {
    case 'sensevoice-small':
      return new SenseVoiceEngine(modelDir);
    case 'funasr-nano':
      return new FunAsrEngine(modelDir);
    case 'qwen3-asr':
      return new Qwen3AsrEngine(modelDir);
    case 'custom-openai':
      if (!customConfig) throw new Error('Custom local service configuration is missing');
      return new CustomOpenAiEngine(customConfig);
  }
}
