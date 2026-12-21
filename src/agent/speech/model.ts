import {
  DEFAULT_SPEECH_MODEL,
  speechModelOption,
  type LocalModelProgress,
  type LocalModelStatus,
  type SpeechModelId,
} from '@shared/local-models';
import { clearModel, ensureModel, modelStatus, type DownloadProgress } from '../local-models/download';
import { SPEECH_MODEL_SPECS, speechModelDir } from './models';

export interface SpeechModelEvents {
  progress(update: LocalModelProgress): void;
  changed(): void;
}

/** Owns the on-demand download and removal of the local speech models. */
export class SpeechModelManager {
  private readonly downloading = new Map<SpeechModelId, Promise<LocalModelStatus>>();

  constructor(
    private readonly dataDir: string,
    private readonly events: SpeechModelEvents,
  ) {}

  status(modelId: SpeechModelId = DEFAULT_SPEECH_MODEL): LocalModelStatus {
    const raw = modelStatus(speechModelDir(this.dataDir, modelId), SPEECH_MODEL_SPECS[modelId].download);
    return {
      id: 'speech',
      speechModel: modelId,
      ready: raw.ready,
      downloading: raw.downloading || this.downloading.has(modelId),
      bytes: raw.bytes,
      totalBytes: speechModelOption(modelId).approxBytes,
      dir: raw.dir,
      missing: raw.missing,
    };
  }

  delete(modelId: SpeechModelId = DEFAULT_SPEECH_MODEL): void {
    if (this.downloading.has(modelId)) throw new Error('Speech model is still downloading');
    clearModel(speechModelDir(this.dataDir, modelId));
    this.events.changed();
  }

  download(modelId: SpeechModelId = DEFAULT_SPEECH_MODEL): Promise<LocalModelStatus> {
    const running = this.downloading.get(modelId);
    if (running) return running;
    let task: Promise<LocalModelStatus>;
    task = this.runDownload(modelId).finally(() => {
      if (this.downloading.get(modelId) === task) this.downloading.delete(modelId);
    });
    this.downloading.set(modelId, task);
    return task;
  }

  private async runDownload(modelId: SpeechModelId): Promise<LocalModelStatus> {
    const dir = speechModelDir(this.dataDir, modelId);
    await ensureModel(dir, SPEECH_MODEL_SPECS[modelId].download, {
      onProgress: (progress: DownloadProgress) => {
        this.events.progress({ id: 'speech', speechModel: modelId, ...progress });
      },
    });
    this.events.changed();
    return this.status(modelId);
  }
}
