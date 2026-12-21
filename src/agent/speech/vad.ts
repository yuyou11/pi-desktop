/**
 * Silero VAD v5 + streaming segmenter ported from meeting-asr-lab.
 *
 * The offline speech models are not streaming; the recorder feeds PCM frames
 * through this segmenter, transcribes the active segment for previews and
 * commits a final transcript when a pause or the segment limit is reached.
 */
import * as ort from 'onnxruntime-node';
import type { Tensor } from 'onnxruntime-node';

const SAMPLE_RATE = 16000;
const VAD_FRAME = 512;
const VAD_CONTEXT = 64;
const VAD_STATE_SIZE = 2 * 1 * 128;
const VAD_THRESHOLD = 0.5;
const MIN_SPEECH_MS = 192;
const MIN_SILENCE_MS = 480;
const PRE_ROLL_MS = 320;
const TRAILING_SILENCE_MS = 128;

export interface StartEvent {
  kind: 'start';
  segmentId: number;
  start: number;
}

export interface FinalEvent {
  kind: 'final';
  segmentId: number;
  audio: Float32Array;
  start: number;
  end: number;
  reason: string;
}

export type SegmentEvent = StartEvent | FinalEvent;

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function concat(parts: readonly Float32Array[]): Float32Array {
  if (parts.length === 0) return new Float32Array(0);
  if (parts.length === 1) return parts[0];
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export class SileroVad {
  private readonly state = new Float32Array(VAD_STATE_SIZE);
  private readonly context = new Float32Array(VAD_CONTEXT);

  private constructor(private readonly session: ort.InferenceSession) {}

  static async create(modelPath: string): Promise<SileroVad> {
    const session = await ort.InferenceSession.create(modelPath, { executionProviders: ['cpu'] });
    return new SileroVad(session);
  }

  reset(): void {
    this.state.fill(0);
    this.context.fill(0);
  }

  async prob(frame: Float32Array): Promise<number> {
    if (frame.length !== VAD_FRAME) {
      throw new Error(`VAD frame must be ${VAD_FRAME} samples, got ${frame.length}`);
    }
    const input = new Float32Array(VAD_CONTEXT + VAD_FRAME);
    input.set(this.context, 0);
    input.set(frame, VAD_CONTEXT);
    const outputs = await this.session.run({
      input: new ort.Tensor('float32', input, [1, input.length]),
      state: new ort.Tensor('float32', this.state, [2, 1, 128]),
      sr: new ort.Tensor('int64', BigInt64Array.from([BigInt(SAMPLE_RATE)]), []),
    });
    const output = outputs.output as Tensor;
    const nextState = outputs.stateN as Tensor;
    this.state.set(nextState.data as Float32Array);
    this.context.set(input.subarray(input.length - VAD_CONTEXT));
    return (output.data as Float32Array)[0];
  }
}

export interface SegmenterOptions {
  maxSegmentSec: number;
  threshold?: number;
  minSpeechMs?: number;
  minSilenceMs?: number;
  preRollMs?: number;
  trailingSilenceMs?: number;
}

export class StreamingSegmenter {
  private readonly threshold: number;
  private readonly minSpeechFrames: number;
  private readonly minSilenceFrames: number;
  private readonly preRollFrames: number;
  private readonly trailingFrames: number;
  private readonly maxFrames: number;
  private pending = new Float32Array(0);
  private preRoll: Float32Array[] = [];
  private current: Float32Array[] = [];
  private onset: Float32Array[] = [];
  private processed = 0;
  private inSpeech = false;
  private speechRun = 0;
  private silenceRun = 0;
  private lastVoiced = -1;
  private segStartSample = 0;
  private segId = 0;
  private onsetStartSample = 0;

  constructor(
    private readonly vad: SileroVad,
    options: SegmenterOptions,
  ) {
    this.threshold = options.threshold ?? VAD_THRESHOLD;
    const toFrames = (ms: number) => Math.max(1, Math.floor(((ms / 1000) * SAMPLE_RATE) / VAD_FRAME));
    this.minSpeechFrames = toFrames(options.minSpeechMs ?? MIN_SPEECH_MS);
    this.minSilenceFrames = toFrames(options.minSilenceMs ?? MIN_SILENCE_MS);
    this.preRollFrames = toFrames(options.preRollMs ?? PRE_ROLL_MS);
    this.trailingFrames = toFrames(options.trailingSilenceMs ?? TRAILING_SILENCE_MS);
    this.maxFrames = Math.max(1, Math.floor((options.maxSegmentSec * SAMPLE_RATE) / VAD_FRAME));
  }

  get isInSpeech(): boolean {
    return this.inSpeech;
  }

  get activeDuration(): number {
    return (this.current.length * VAD_FRAME) / SAMPLE_RATE;
  }

  activeAudio(): Float32Array | null {
    if (!this.inSpeech || this.current.length === 0) return null;
    return concat(this.current);
  }

  private trimmedCurrent(): Float32Array {
    if (this.current.length === 0) return new Float32Array(0);
    const end = Math.max(Math.min(this.current.length, this.lastVoiced + 1 + this.trailingFrames), 1);
    return concat(this.current.slice(0, end));
  }

  private finalize(reason: string, carryTail: boolean): FinalEvent {
    const audio = this.trimmedCurrent();
    const start = this.segStartSample / SAMPLE_RATE;
    const end = start + audio.length / SAMPLE_RATE;
    const event: FinalEvent = {
      kind: 'final',
      segmentId: this.segId,
      audio,
      start: round3(start),
      end: round3(end),
      reason,
    };
    if (carryTail) {
      this.preRoll = this.current.slice(-this.preRollFrames).map((frame) => new Float32Array(frame));
    } else {
      this.preRoll = [];
    }
    this.current = [];
    this.onset = [];
    this.inSpeech = false;
    this.speechRun = 0;
    this.silenceRun = 0;
    this.lastVoiced = -1;
    return event;
  }

  async feed(audio: Float32Array): Promise<SegmentEvent[]> {
    if (audio.length > 0) {
      this.pending = this.pending.length ? new Float32Array(concat([this.pending, audio])) : new Float32Array(audio);
    }
    const events: SegmentEvent[] = [];
    while (this.pending.length >= VAD_FRAME) {
      const frame = this.pending.slice(0, VAD_FRAME);
      this.pending = this.pending.slice(VAD_FRAME);
      const probability = await this.vad.prob(frame);
      const isSpeech = probability >= this.threshold;
      const frameStart = this.processed;
      this.processed += VAD_FRAME;

      if (!this.inSpeech) {
        if (isSpeech) {
          if (this.speechRun === 0) {
            this.onset = [];
            this.onsetStartSample = frameStart;
          }
          this.onset.push(frame);
          this.speechRun += 1;
          if (this.speechRun >= this.minSpeechFrames) {
            const pre = [...this.preRoll];
            this.current = [...pre, ...this.onset];
            this.segId += 1;
            this.segStartSample = Math.max(0, this.onsetStartSample - pre.length * VAD_FRAME);
            this.lastVoiced = this.current.length - 1;
            this.inSpeech = true;
            this.silenceRun = 0;
            this.speechRun = 0;
            this.onset = [];
            this.preRoll = [];
            events.push({ kind: 'start', segmentId: this.segId, start: round3(this.segStartSample / SAMPLE_RATE) });
          }
        } else {
          this.speechRun = 0;
          this.onset = [];
          this.preRoll.push(frame);
          while (this.preRoll.length > this.preRollFrames) this.preRoll.shift();
        }
        continue;
      }

      this.current.push(frame);
      if (isSpeech) {
        this.silenceRun = 0;
        this.lastVoiced = this.current.length - 1;
      } else {
        this.silenceRun += 1;
      }
      if (this.silenceRun >= this.minSilenceFrames) {
        events.push(this.finalize('silence', false));
        this.vad.reset();
        continue;
      }
      if (this.current.length >= this.maxFrames) {
        events.push(this.finalize('max_length', true));
        this.vad.reset();
      }
    }
    return events;
  }

  flush(): FinalEvent | null {
    if (!this.inSpeech || this.current.length === 0) {
      this.pending = new Float32Array(0);
      return null;
    }
    const event = this.finalize('stop', false);
    this.pending = new Float32Array(0);
    return event;
  }
}
