import {
  DEFAULT_SPEECH_MODEL,
  isCustomSpeechConfigured,
  speechModelOption,
} from '@shared/local-models';
import { MINUTES_CHUNK_SAMPLES, MINUTES_SAMPLE_RATE, type MinutesRecording } from '@shared/minutes';
import { tr } from '@shared/i18n/runtime';
import { call, errText } from '@/lib/api';
import { getApp } from '@/store/app';
import { getMinutes, setMinutesScreen, setSelectedMinutes, upsertMinutes, useMinutes } from '@/store/minutes';

let activeId: string | null = null;
let stream: MediaStream | null = null;
let context: AudioContext | null = null;
let source: MediaStreamAudioSourceNode | null = null;
let processor: ScriptProcessorNode | null = null;
let sink: GainNode | null = null;
let capturePaused = false;
let pending: Float32Array = new Float32Array(0);
let sendQueue: Promise<void> = Promise.resolve();

function resample(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return input.slice();
  const ratio = fromRate / toRate;
  const length = Math.max(0, Math.floor(input.length / ratio));
  const output = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const position = i * ratio;
    const index = Math.floor(position);
    const fraction = position - index;
    const a = input[index] ?? 0;
    const b = input[Math.min(index + 1, input.length - 1)] ?? a;
    output[i] = a + (b - a) * fraction;
  }
  return output;
}

function encodePcm16(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i += 1) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, value < 0 ? value * 0x8000 : value * 0x7fff, true);
  }
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function sendChunk(samples: Float32Array) {
  const id = activeId;
  if (!id || samples.length === 0) return;
  const pcm = encodePcm16(samples);
  sendQueue = sendQueue
    .then(() => call('minutes:audio', id, pcm))
    .then(
      () => undefined,
      (err) => {
        useMinutes.setState({ error: tr('minutes.operationFailed', { message: errText(err) }) });
      },
    );
}

function appendPending(samples: Float32Array) {
  const merged = new Float32Array(pending.length + samples.length);
  merged.set(pending);
  merged.set(samples, pending.length);
  pending = merged;
  while (pending.length >= MINUTES_CHUNK_SAMPLES) {
    sendChunk(pending.slice(0, MINUTES_CHUNK_SAMPLES));
    pending = pending.slice(MINUTES_CHUNK_SAMPLES);
  }
}

async function flushPending() {
  if (pending.length > 0) {
    sendChunk(pending);
    pending = new Float32Array(0);
  }
  await sendQueue;
}

function stopCapture() {
  if (processor) {
    processor.onaudioprocess = null;
    try {
      processor.disconnect();
    } catch {
      // Already disconnected.
    }
    processor = null;
  }
  if (source) {
    try {
      source.disconnect();
    } catch {
      // Already disconnected.
    }
    source = null;
  }
  if (sink) {
    try {
      sink.disconnect();
    } catch {
      // Already disconnected.
    }
    sink = null;
  }
  if (stream) {
    for (const track of stream.getTracks()) track.stop();
    stream = null;
  }
  if (context) {
    void context.close().catch(() => {});
    context = null;
  }
  useMinutes.setState({ level: 0 });
}

export async function startMinutesRecording(): Promise<void> {
  const state = getMinutes();
  if (activeId || state.starting) return;
  const appSettings = getApp().settings;
  const speechModel = appSettings.speechModel ?? DEFAULT_SPEECH_MODEL;
  const speechOption = speechModelOption(speechModel);
  if (!speechOption.available) {
    useMinutes.setState({ error: tr('minutes.modelUnsupported', { name: speechOption.name }) });
    return;
  }
  if (speechModel === 'custom-openai' && !isCustomSpeechConfigured(appSettings.customSpeech)) {
    useMinutes.setState({ error: tr('minutes.modelConfigMissing') });
    return;
  }
  if (state.modelReady !== true) {
    useMinutes.setState({ error: tr('minutes.modelMissing') });
    return;
  }
  useMinutes.setState({ starting: true, error: null });
  let recording: MinutesRecording | null = null;
  if (!navigator.mediaDevices?.getUserMedia) {
    useMinutes.setState({
      starting: false,
      error: tr('minutes.micError', { message: 'no microphone access' }),
    });
    return;
  }
  try {
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          sampleRate: MINUTES_SAMPLE_RATE,
        },
      });
    } catch (err) {
      useMinutes.setState({ starting: false, error: tr('minutes.micError', { message: errText(err) }) });
      return;
    }
    recording =
      speechModel === 'custom-openai'
        ? await call('minutes:start', speechModel, appSettings.customSpeech)
        : await call('minutes:start', speechModel);
    activeId = recording.id;
    capturePaused = false;
    pending = new Float32Array(0);
    sendQueue = Promise.resolve();
    upsertMinutes(recording);
    setSelectedMinutes(recording.id);
    setMinutesScreen('recorder');
    stream = media;
    const AudioCtor =
      window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    let ctx: AudioContext;
    try {
      ctx = new AudioCtor({ sampleRate: MINUTES_SAMPLE_RATE });
    } catch {
      ctx = new AudioCtor();
    }
    context = ctx;
    await ctx.resume();
    source = ctx.createMediaStreamSource(media);
    const node = ctx.createScriptProcessor(4096, 1, 1);
    processor = node;
    sink = ctx.createGain();
    sink.gain.value = 0;
    source.connect(node);
    node.connect(sink);
    sink.connect(ctx.destination);
    node.onaudioprocess = (event) => {
      if (!activeId || capturePaused) return;
      const input = event.inputBuffer.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < input.length; i += 1) sum += input[i] * input[i];
      const level = Math.min(1, Math.sqrt(sum / input.length) * 6);
      if (Math.abs(useMinutes.getState().level - level) > 0.02) useMinutes.setState({ level });
      const samples =
        ctx.sampleRate === MINUTES_SAMPLE_RATE ? input.slice() : resample(input, ctx.sampleRate, MINUTES_SAMPLE_RATE);
      appendPending(samples);
    };
    useMinutes.setState({ starting: false });
  } catch (err) {
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
      stream = null;
    }
    if (recording) {
      await call('minutes:stop', recording.id).catch(() => undefined);
    }
    activeId = null;
    stopCapture();
    useMinutes.setState({
      starting: false,
      error: tr('minutes.startFailed', { message: errText(err) }),
    });
  }
}

export async function pauseMinutesRecording(): Promise<void> {
  const id = activeId;
  if (!id) return;
  const recording = getMinutes().recordings.find((r) => r.id === id);
  if (!recording || recording.status !== 'recording') return;
  capturePaused = true;
  await flushPending();
  try {
    const updated = await call('minutes:pause', id);
    upsertMinutes(updated);
  } catch (err) {
    useMinutes.setState({ error: tr('minutes.operationFailed', { message: errText(err) }) });
  }
  useMinutes.setState({ level: 0 });
}

export async function resumeMinutesRecording(): Promise<void> {
  const id = activeId;
  if (!id) return;
  const recording = getMinutes().recordings.find((r) => r.id === id);
  if (!recording || recording.status !== 'paused') return;
  try {
    const updated = await call('minutes:resume', id);
    upsertMinutes(updated);
    capturePaused = false;
    pending = new Float32Array(0);
  } catch (err) {
    useMinutes.setState({ error: tr('minutes.operationFailed', { message: errText(err) }) });
  }
}

export async function stopMinutesRecording(): Promise<void> {
  const id = activeId;
  if (!id) return;
  if (getMinutes().stopping) return;
  useMinutes.setState({ stopping: true });
  capturePaused = true;
  await flushPending();
  stopCapture();
  try {
    const saved = await call('minutes:stop', id);
    activeId = null;
    upsertMinutes(saved);
    setSelectedMinutes(saved.id);
    setMinutesScreen('detail');
  } catch (err) {
    useMinutes.setState({ error: tr('minutes.saveFailed', { message: errText(err) }) });
  } finally {
    activeId = null;
    stopCapture();
    useMinutes.setState({ stopping: false, level: 0 });
  }
}
