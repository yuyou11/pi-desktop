import { join } from 'node:path';
import {
  SPEECH_MODEL_APPROX_BYTES,
  SPEECH_MODEL_FILES,
  type LocalModelProgress,
  type LocalModelStatus,
} from '@shared/local-models';
import { ensureModel, modelStatus, type DownloadProgress, type ModelSpec } from '../local-models/download';

const HF_MODEL_ID = 'csukuangfj/sherpa-onnx-streaming-paraformer-bilingual-zh-en';
/** ModelScope mirrors the same checkpoint under its uploader's account. */
const MODELSCOPE_MODEL_ID = 'pengzhendong/sherpa-onnx-streaming-paraformer-bilingual-zh-en';

/** Mirrors tried in order; hf-mirror first, then Hugging Face, then ModelScope. */
export const SPEECH_MODEL_MIRRORS = [
  `https://hf-mirror.com/${HF_MODEL_ID}/resolve/main/{file}`,
  `https://huggingface.co/${HF_MODEL_ID}/resolve/main/{file}`,
  `https://www.modelscope.cn/models/${MODELSCOPE_MODEL_ID}/resolve/master/{file}`,
] as const;

export const SPEECH_MODEL_SPEC: ModelSpec = {
  files: SPEECH_MODEL_FILES,
  mirrors: SPEECH_MODEL_MIRRORS,
  urlFor: (mirror, file) => mirror.replace('{file}', file),
  minBytes: (file) => (file.endsWith('.onnx') ? 50 * 1024 * 1024 : 1024),
};

/** `<dataDir>/speech/models/<model>`; weights stay outside the app package. */
export function speechModelDir(dataDir: string): string {
  return join(dataDir, 'speech', 'models', 'paraformer-zh-streaming');
}

export interface SpeechModelEvents {
  progress(update: LocalModelProgress): void;
  changed(): void;
}

/** Owns the on-demand download of the local speech recognition model. */
export class SpeechModelManager {
  private downloading: Promise<LocalModelStatus> | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly events: SpeechModelEvents,
  ) {}

  status(): LocalModelStatus {
    const raw = modelStatus(speechModelDir(this.dataDir), SPEECH_MODEL_SPEC);
    return {
      id: 'speech',
      ready: raw.ready,
      downloading: raw.downloading || this.downloading !== null,
      bytes: raw.bytes,
      totalBytes: SPEECH_MODEL_APPROX_BYTES,
      dir: raw.dir,
      missing: raw.missing,
    };
  }

  async download(): Promise<LocalModelStatus> {
    if (this.downloading) return this.downloading;
    this.downloading = this.runDownload().finally(() => {
      this.downloading = null;
    });
    return this.downloading;
  }

  private async runDownload(): Promise<LocalModelStatus> {
    const dir = speechModelDir(this.dataDir);
    await ensureModel(dir, SPEECH_MODEL_SPEC, {
      onProgress: (progress: DownloadProgress) => {
        this.events.progress({ id: 'speech', ...progress });
      },
    });
    this.events.changed();
    return this.status();
  }
}
