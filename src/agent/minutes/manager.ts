import { randomUUID } from 'node:crypto';
import { fork, type ChildProcess } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_SPEECH_MODEL,
  isCustomSpeechConfigured,
  normalizeCustomSpeechConfig,
  speechModelOption,
  type CustomSpeechConfig,
  type SpeechModelId,
} from '@shared/local-models';
import { MINUTES_SAMPLE_RATE, MINUTES_TITLE_MAX_LENGTH, type MinutesRecording } from '@shared/minutes';
import { modelStatus } from '../local-models/download';
import { SPEECH_MODEL_SPECS, speechModelDir } from '../speech/models';
import type { SpeechWorkerReply, SpeechWorkerRequest } from '../speech/worker-protocol';

const REGISTRY_FILE = 'recordings.json';
const WAV_HEADER_BYTES = 44;
const FINISH_TIMEOUT_MS = 30_000;

function wavHeader(dataBytes: number): Buffer {
  const header = Buffer.alloc(WAV_HEADER_BYTES);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(MINUTES_SAMPLE_RATE, 24);
  header.writeUInt32LE(MINUTES_SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

function clone(recording: MinutesRecording): MinutesRecording {
  return { ...recording };
}

export interface MinutesEvents {
  update(recording: MinutesRecording): void;
  changed(): void;
}

/**
 * Owns meeting-minutes recordings: the registry, WAV files and the streaming
 * speech worker. The renderer supplies microphone PCM; this manager persists it
 * and forwards it to sherpa-onnx for live transcription.
 */
export class MinutesManager {
  private readonly root: string;
  private recordings: MinutesRecording[];
  private activeId: string | null = null;
  private stoppingId: string | null = null;
  private audioFd: number | null = null;
  private samples = 0;
  private worker: ChildProcess | null = null;
  private workerId: string | null = null;
  private finalWaiter: ((text: string | null) => void) | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly events: MinutesEvents,
    private readonly workerPath?: string,
  ) {
    this.root = join(dataDir, 'minutes');
    this.recordings = this.load();
  }

  private load(): MinutesRecording[] {
    mkdirSync(this.root, { recursive: true });
    let stored: MinutesRecording[] = [];
    try {
      const parsed = JSON.parse(readFileSync(join(this.root, REGISTRY_FILE), 'utf8'));
      if (Array.isArray(parsed)) stored = parsed as MinutesRecording[];
    } catch {
      stored = [];
    }
    let changed = false;
    for (const rec of stored) {
      if (rec.status === 'saved') continue;
      const wav = join(this.root, rec.id, 'audio.wav');
      if (existsSync(wav)) {
        const dataBytes = Math.max(0, statSync(wav).size - WAV_HEADER_BYTES);
        try {
          const fd = openSync(wav, 'r+');
          writeSync(fd, wavHeader(dataBytes), 0, WAV_HEADER_BYTES, 0);
          closeSync(fd);
        } catch {
          // Keep going with the metadata below.
        }
        rec.durationMs = Math.round((dataBytes / 2 / MINUTES_SAMPLE_RATE) * 1000);
      }
      rec.endedAt = rec.endedAt ?? rec.updatedAt ?? rec.createdAt;
      rec.status = 'saved';
      changed = true;
    }
    if (changed) this.persist();
    return stored.sort((a, b) => b.createdAt - a.createdAt);
  }

  list(): MinutesRecording[] {
    return this.recordings.map(clone);
  }

  get(id: string): MinutesRecording {
    const recording = this.recordings.find((r) => r.id === id);
    if (!recording) throw new Error(`Unknown minutes recording: ${id}`);
    return clone(recording);
  }

  start(modelId: SpeechModelId = DEFAULT_SPEECH_MODEL, customConfig?: CustomSpeechConfig): MinutesRecording {
    if (this.activeId) {
      const active = this.recordings.find((r) => r.id === this.activeId);
      if (active) throw new Error('A minutes recording is already in progress');
    }
    const spec = SPEECH_MODEL_SPECS[modelId];
    if (!spec) throw new Error(`Unknown speech model: ${modelId}`);
    const custom = modelId === 'custom-openai' ? normalizeCustomSpeechConfig(customConfig) : undefined;
    if (modelId === 'custom-openai' && !isCustomSpeechConfigured(custom)) {
      throw new Error('Configure the local OpenAI-compatible service URL and model first');
    }
    const modelDir = speechModelDir(this.dataDir, modelId);
    if (!modelStatus(modelDir, spec.download).ready) {
      throw new Error(`Speech recognition model is not downloaded: ${speechModelOption(modelId).name}`);
    }
    const now = Date.now();
    const id = `min_${randomUUID().slice(0, 8)}`;
    const dir = join(this.root, id);
    mkdirSync(dir, { recursive: true });
    const wav = join(dir, 'audio.wav');
    this.audioFd = openSync(wav, 'w+');
    writeSync(this.audioFd, wavHeader(0), 0, WAV_HEADER_BYTES, 0);
    this.samples = 0;
    const recording: MinutesRecording = {
      id,
      createdAt: now,
      updatedAt: now,
      endedAt: null,
      durationMs: 0,
      status: 'recording',
      text: '',
      error: null,
    };
    this.recordings.unshift(recording);
    this.activeId = id;
    this.stoppingId = null;
    this.spawnWorker(id, modelDir, modelId, custom);
    this.persist();
    this.events.changed();
    this.events.update(clone(recording));
    return clone(recording);
  }

  appendAudio(id: string, pcmBase64: string): void {
    const recording = this.recordings.find((r) => r.id === id);
    if (!recording || id !== this.activeId || id === this.stoppingId) return;
    if (recording.status !== 'recording' || this.audioFd === null) return;
    const buffer = Buffer.from(pcmBase64, 'base64');
    if (buffer.length < 2) return;
    const bytes = buffer.length - (buffer.length % 2);
    writeSync(this.audioFd, buffer, 0, bytes, WAV_HEADER_BYTES + this.samples * 2);
    const frames = bytes / 2;
    this.samples += frames;
    recording.durationMs = Math.round((this.samples / MINUTES_SAMPLE_RATE) * 1000);
    recording.updatedAt = Date.now();
    const samples = new Float32Array(frames);
    for (let i = 0; i < frames; i += 1) samples[i] = buffer.readInt16LE(i * 2) / 32768;
    this.sendWorker({ type: 'audio', id, samples });
    this.events.update(clone(recording));
  }

  pause(id: string): MinutesRecording {
    const recording = this.requireActive(id);
    if (recording.status === 'recording') {
      recording.status = 'paused';
      recording.updatedAt = Date.now();
      this.persist();
      this.events.update(clone(recording));
      this.events.changed();
    }
    return clone(recording);
  }

  resume(id: string): MinutesRecording {
    const recording = this.requireActive(id);
    if (recording.status === 'paused') {
      recording.status = 'recording';
      recording.updatedAt = Date.now();
      this.persist();
      this.events.update(clone(recording));
      this.events.changed();
    }
    return clone(recording);
  }

  async stop(id: string): Promise<MinutesRecording> {
    const recording = this.recordings.find((r) => r.id === id);
    if (!recording) throw new Error(`Unknown minutes recording: ${id}`);
    if (recording.status === 'saved') return clone(recording);
    if (id !== this.activeId) throw new Error('This recording is not active');
    this.stoppingId = id;
    const finalText = await this.finishWorker(id);
    if (finalText !== null) recording.text = finalText;
    this.finalizeFile();
    recording.durationMs = Math.max(recording.durationMs, Math.round((this.samples / MINUTES_SAMPLE_RATE) * 1000));
    recording.endedAt = Date.now();
    recording.updatedAt = recording.endedAt;
    recording.status = 'saved';
    this.activeId = null;
    this.stoppingId = null;
    this.killWorker();
    this.persist();
    this.events.changed();
    this.events.update(clone(recording));
    return clone(recording);
  }

  rename(id: string, title: string): MinutesRecording {
    const recording = this.recordings.find((r) => r.id === id);
    if (!recording) throw new Error(`Unknown minutes recording: ${id}`);
    const trimmed = title.trim();
    if (!trimmed) throw new Error('Minutes title cannot be empty');
    recording.title = trimmed.slice(0, MINUTES_TITLE_MAX_LENGTH);
    recording.updatedAt = Date.now();
    this.persist();
    this.events.update(clone(recording));
    this.events.changed();
    return clone(recording);
  }

  remove(id: string): void {
    const index = this.recordings.findIndex((r) => r.id === id);
    if (index === -1) throw new Error(`Unknown minutes recording: ${id}`);
    if (id === this.activeId) throw new Error('Stop the recording before deleting it');
    rmSync(join(this.root, id), { recursive: true, force: true });
    this.recordings.splice(index, 1);
    this.persist();
    this.events.changed();
  }

  updateText(id: string, text: string): MinutesRecording {
    const recording = this.recordings.find((r) => r.id === id);
    if (!recording) throw new Error(`Unknown minutes recording: ${id}`);
    if (recording.status !== 'saved') throw new Error('Finish the recording before editing its text');
    if (recording.text !== text) {
      recording.text = text;
      recording.updatedAt = Date.now();
      this.persist();
      this.events.update(clone(recording));
      this.events.changed();
    }
    return clone(recording);
  }

  setSummary(id: string, summary: string): MinutesRecording {
    const recording = this.recordings.find((r) => r.id === id);
    if (!recording) throw new Error(`Unknown minutes recording: ${id}`);
    if (recording.status !== 'saved') throw new Error('Finish the recording before summarizing its text');
    const trimmed = summary.trim();
    if (!trimmed) throw new Error('AI summary cannot be empty');
    recording.summary = trimmed;
    recording.updatedAt = Date.now();
    this.persist();
    this.events.update(clone(recording));
    this.events.changed();
    return clone(recording);
  }

  dispose(): void {
    if (this.activeId) {
      const recording = this.recordings.find((r) => r.id === this.activeId);
      if (recording) {
        this.finalizeFile();
        recording.durationMs = Math.max(recording.durationMs, Math.round((this.samples / MINUTES_SAMPLE_RATE) * 1000));
        recording.endedAt = Date.now();
        recording.updatedAt = recording.endedAt;
        recording.status = 'saved';
        this.persist();
      }
      this.activeId = null;
    }
    this.finalizeFile();
    this.killWorker();
  }

  private requireActive(id: string): MinutesRecording {
    if (id !== this.activeId) throw new Error('This recording is not active');
    const recording = this.recordings.find((r) => r.id === id);
    if (!recording || recording.status === 'saved') throw new Error('This recording is not active');
    return recording;
  }

  private finalizeFile(): void {
    if (this.audioFd !== null) {
      try {
        writeSync(this.audioFd, wavHeader(this.samples * 2), 0, WAV_HEADER_BYTES, 0);
      } finally {
        closeSync(this.audioFd);
        this.audioFd = null;
      }
    }
  }

  private spawnWorker(id: string, modelDir: string, modelId: SpeechModelId, custom?: CustomSpeechConfig): void {
    this.killWorker();
    const workerPath = this.workerPath ?? fileURLToPath(new URL('./speech-worker.mjs', import.meta.url));
    if (!existsSync(workerPath)) {
      this.setError(id, `Speech worker not found at ${workerPath}`);
      return;
    }
    try {
      const child = fork(workerPath, [], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        serialization: 'advanced',
      });
      this.worker = child;
      this.workerId = id;
      let stderr = '';
      child.stdout?.resume();
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-2000);
      });
      child.on('message', (message: SpeechWorkerReply) => {
        if (this.worker !== child) return;
        if (message.id !== this.workerId) return;
        if (message.type === 'result') {
          const recording = this.recordings.find((r) => r.id === message.id);
          if (recording && message.text !== recording.text) {
            recording.text = message.text;
            recording.updatedAt = Date.now();
            this.events.update(clone(recording));
            if (!message.final) this.persist();
          }
          if (message.final) this.finishFinal(message.text);
        } else if (message.type === 'error') {
          this.setError(message.id, message.message);
          this.finishFinal(null);
        }
      });
      child.on('error', (err) => {
        if (this.worker !== child) return;
        this.setError(id, err.message);
        this.finishFinal(null);
      });
      child.on('exit', (code) => {
        if (this.worker !== child) return;
        this.worker = null;
        const detail = stderr.trim() ? `: ${stderr.trim()}` : '';
        if (this.activeId === id && this.stoppingId !== id) {
          this.setError(id, `Speech worker exited (${code ?? 'signal'})${detail}`);
        }
        this.finishFinal(null);
      });
      child.send({
        type: 'start',
        id,
        modelId,
        modelDir,
        sampleRate: MINUTES_SAMPLE_RATE,
        ...(custom ? { custom } : {}),
      } satisfies SpeechWorkerRequest);
    } catch (err) {
      this.setError(id, err instanceof Error ? err.message : String(err));
    }
  }

  private setError(id: string, message: string): void {
    const recording = this.recordings.find((r) => r.id === id);
    if (!recording) return;
    recording.error = message;
    recording.updatedAt = Date.now();
    this.events.update(clone(recording));
  }

  private sendWorker(message: SpeechWorkerRequest): void {
    if (!this.worker?.connected) return;
    try {
      this.worker.send(message);
    } catch {
      // The exit handler records the failure.
    }
  }

  private finishWorker(id: string): Promise<string | null> {
    return new Promise((resolve) => {
      if (!this.worker?.connected) {
        resolve(null);
        return;
      }
      let done = false;
      const finish = (text: string | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.finalWaiter = null;
        resolve(text);
      };
      const timer = setTimeout(() => finish(null), FINISH_TIMEOUT_MS);
      this.finalWaiter = finish;
      this.sendWorker({ type: 'finish', id });
    });
  }

  private finishFinal(text: string | null): void {
    const waiter = this.finalWaiter;
    this.finalWaiter = null;
    waiter?.(text);
  }

  private killWorker(): void {
    const child = this.worker;
    this.worker = null;
    this.workerId = null;
    if (!child) return;
    try {
      child.kill();
    } catch {
      // Already gone.
    }
  }

  private persist(): void {
    mkdirSync(this.root, { recursive: true });
    writeFileSync(join(this.root, REGISTRY_FILE), JSON.stringify(this.recordings, null, 2));
  }
}
