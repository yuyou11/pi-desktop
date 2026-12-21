/**
 * Speech-recognition child process.
 *
 * Paraformer uses sherpa-onnx's streaming recognizer; SenseVoice, Fun-ASR and
 * Qwen3-ASR are offline ONNX models so the worker runs Silero VAD, re-transcribes
 * the active segment for previews and commits each segment when it ends.
 * Forked with ELECTRON_RUN_AS_NODE=1 so onnxruntime stays out of the host.
 */
import { join } from 'node:path';
import { createSpeechEngine, type OfflineSpeechModelId } from './engines';
import type { SpeechEngine } from './engines/types';
import { SPEECH_MODEL_SPECS } from './models';
import { SileroVad, StreamingSegmenter, type FinalEvent } from './vad';
import type { SpeechWorkerReply, SpeechWorkerRequest } from './worker-protocol';

const MIN_PREVIEW_SEC = 0.4;
const PARTIAL_MIN_FACTOR = 0.6;

interface OnlineState {
  kind: 'online';
  id: string;
  recognizer: any;
  stream: any;
  sampleRate: number;
  lastText: string;
}

interface OfflineState {
  kind: 'offline';
  id: string;
  modelId: OfflineSpeechModelId;
  engine: SpeechEngine;
  segmenter: StreamingSegmenter;
  committed: string[];
  partial: string;
  openSegmentId: number | null;
  lastPartialAt: number;
  lastSent: string;
}

type WorkerState = OnlineState | OfflineState | null;

let state: WorkerState = null;
let chain: Promise<void> = Promise.resolve();
let currentId: string | null = null;

function send(message: SpeechWorkerReply): void {
  process.send?.(message);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function createRecognizer(modelDir: string, sampleRate: number) {
  const sherpa: any = require('sherpa-onnx-node');
  return new sherpa.OnlineRecognizer({
    featConfig: { sampleRate, featureDim: 80 },
    modelConfig: {
      paraformer: {
        encoder: join(modelDir, 'encoder.int8.onnx'),
        decoder: join(modelDir, 'decoder.int8.onnx'),
      },
      tokens: join(modelDir, 'tokens.txt'),
      numThreads: 2,
      provider: 'cpu',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    enableEndpoint: 0,
  });
}

function onlineResultText(recognizer: any, stream: any): string {
  while (recognizer.isReady(stream)) recognizer.decode(stream);
  return String(recognizer.getResult(stream).text ?? '');
}

function combineParts(parts: readonly string[]): string {
  let out = '';
  for (const raw of parts) {
    const part = raw.trim();
    if (!part) continue;
    if (out && /[A-Za-z0-9]$/.test(out) && /^[A-Za-z0-9]/.test(part)) out += ' ';
    out += part;
  }
  return out;
}

function sendText(offline: OfflineState, final: boolean): void {
  const text = combineParts(offline.partial ? [...offline.committed, offline.partial] : offline.committed);
  if (!final && text === offline.lastSent) return;
  offline.lastSent = text;
  send({ type: 'result', id: offline.id, text, ...(final ? { final: true } : {}) });
}

async function startOnline(message: Extract<SpeechWorkerRequest, { type: 'start' }>): Promise<void> {
  const recognizer = createRecognizer(message.modelDir, message.sampleRate);
  const stream = recognizer.createStream();
  state = {
    kind: 'online',
    id: message.id,
    recognizer,
    stream,
    sampleRate: message.sampleRate,
    lastText: '',
  };
  send({ type: 'ready', id: message.id });
}

async function startOffline(message: Extract<SpeechWorkerRequest, { type: 'start' }>): Promise<void> {
  const modelId = message.modelId as OfflineSpeechModelId;
  const spec = SPEECH_MODEL_SPECS[modelId];
  const engine = createSpeechEngine(modelId, message.modelDir, message.custom);
  const vad = await SileroVad.create(join(message.modelDir, 'silero_vad.onnx'));
  await engine.load();
  const segmenter = new StreamingSegmenter(vad, { maxSegmentSec: spec.runtime.maxSegmentSec });
  state = {
    kind: 'offline',
    id: message.id,
    modelId,
    engine,
    segmenter,
    committed: [],
    partial: '',
    openSegmentId: null,
    lastPartialAt: 0,
    lastSent: '',
  };
  send({ type: 'ready', id: message.id });
}

async function handleStart(message: Extract<SpeechWorkerRequest, { type: 'start' }>): Promise<void> {
  currentId = message.id;
  if (message.modelId === 'paraformer-zh-streaming') await startOnline(message);
  else await startOffline(message);
}

function handleOnlineAudio(online: OnlineState, samples: Float32Array): void {
  online.stream.acceptWaveform({ samples, sampleRate: online.sampleRate });
  const text = onlineResultText(online.recognizer, online.stream);
  if (text !== online.lastText) {
    online.lastText = text;
    send({ type: 'result', id: online.id, text });
  }
}

async function transcribeFinal(offline: OfflineState, event: FinalEvent): Promise<void> {
  if (event.audio.length === 0) return;
  const spec = SPEECH_MODEL_SPECS[offline.modelId];
  const text = await offline.engine.transcribe(event.audio, { maxNewTokens: spec.runtime.maxNewTokens });
  if (text.trim()) offline.committed.push(text);
  offline.partial = '';
  offline.openSegmentId = null;
  sendText(offline, false);
}

async function handleOfflineAudio(offline: OfflineState, samples: Float32Array): Promise<void> {
  const spec = SPEECH_MODEL_SPECS[offline.modelId];
  const events = await offline.segmenter.feed(samples);
  let finalized = false;
  for (const event of events) {
    if (event.kind === 'start') {
      offline.openSegmentId = event.segmentId;
      offline.lastPartialAt = 0;
      offline.partial = '';
    } else {
      finalized = true;
      await transcribeFinal(offline, event);
    }
  }
  if (finalized || !offline.segmenter.isInSpeech || offline.openSegmentId === null) return;
  const now = Date.now() / 1000;
  const active = offline.segmenter.activeDuration;
  const intervalReady =
    offline.lastPartialAt > 0 &&
    now - offline.lastPartialAt >= spec.runtime.partialInterval &&
    active >= Math.max(MIN_PREVIEW_SEC, spec.runtime.minPartialSec * PARTIAL_MIN_FACTOR);
  const firstReady = offline.lastPartialAt === 0 && active >= spec.runtime.minPartialSec;
  if (!firstReady && !intervalReady) return;
  const audio = offline.segmenter.activeAudio();
  if (!audio || audio.length < MIN_PREVIEW_SEC * 16000) return;
  offline.lastPartialAt = now;
  try {
    const text = await offline.engine.transcribe(audio, { maxNewTokens: spec.runtime.maxNewTokens });
    if (offline.openSegmentId !== null) {
      offline.partial = text;
      sendText(offline, false);
    }
  } catch (err) {
    process.stderr.write(`speech worker preview failed: ${errorMessage(err)}\n`);
  } finally {
    // Measure the next preview gap from when this decode finished so a slow
    // CPU model does not immediately start another preview on the next chunk.
    offline.lastPartialAt = Date.now() / 1000;
  }
}

async function handleFinish(): Promise<void> {
  if (!state) return;
  if (state.kind === 'online') {
    state.stream.acceptWaveform({ samples: new Float32Array(0), sampleRate: state.sampleRate });
    state.stream.inputFinished();
    const text = onlineResultText(state.recognizer, state.stream);
    send({ type: 'result', id: state.id, text, final: true });
    return;
  }
  const offline = state;
  const tail = offline.segmenter.flush();
  if (tail && tail.audio.length > 0) await transcribeFinal(offline, tail);
  offline.partial = '';
  sendText(offline, true);
}

function enqueue(task: () => Promise<void> | void): void {
  chain = chain.then(task).catch((err) => {
    if (currentId) send({ type: 'error', id: currentId, message: errorMessage(err) });
  });
}

process.on('message', (message: SpeechWorkerRequest) => {
  if (message.type === 'start') {
    enqueue(() => handleStart(message));
    return;
  }
  enqueue(async () => {
    if (!state || state.id !== message.id) return;
    if (message.type === 'audio') {
      if (state.kind === 'online') handleOnlineAudio(state, message.samples);
      else await handleOfflineAudio(state, message.samples);
      return;
    }
    await handleFinish();
  });
});

process.on('disconnect', () => process.exit(0));
process.on('unhandledRejection', (err) => {
  process.stderr.write(`speech worker: ${err instanceof Error ? err.stack : String(err)}\n`);
});
