/**
 * Audio front end shared by the offline speech engines.
 *
 * The Kaldi-compatible 80-bin fbank (Slaney-style mel edges are NOT used;
 * this matches kaldi_native_fbank's KaldiMelBanks path) plus LFR/CMVN is the
 * same processing meeting-asr-lab used for SenseVoice and Fun-ASR.
 */
import { readFileSync } from 'node:fs';

const SAMPLE_RATE = 16000;
const FRAME_LENGTH = 400;
const FRAME_SHIFT = 160;
const FFT_SIZE = 512;
const NUM_BINS = 80;
const LOW_FREQ = 20;
const PREEMPHASIS = 0.97;
const POWER_FLOOR = 1e-10;
const SAMPLE_SCALE = 32768;

export const LFR_WINDOW = 7;
export const LFR_SHIFT = 6;

export interface FbankOptions {
  snipEdges: boolean;
  windowType?: 'hamming' | 'povey';
}

export interface FbankResult {
  data: Float32Array;
  frames: number;
  bins: number;
}

function melScale(freq: number): number {
  return 1127 * Math.log(1 + freq / 700);
}

function buildMelBanks(): Float32Array[] {
  const fftBinWidth = SAMPLE_RATE / FFT_SIZE;
  const numFftBins = FFT_SIZE / 2;
  const nyquist = SAMPLE_RATE / 2;
  const melLow = melScale(LOW_FREQ);
  const melHigh = melScale(nyquist);
  const delta = (melHigh - melLow) / (NUM_BINS + 1);
  const banks: Float32Array[] = [];
  for (let b = 0; b < NUM_BINS; b += 1) {
    const left = melLow + b * delta;
    const center = melLow + (b + 1) * delta;
    const right = melLow + (b + 2) * delta;
    const weights = new Float32Array(numFftBins);
    for (let i = 0; i < numFftBins; i += 1) {
      const mel = melScale(i * fftBinWidth);
      let weight = 0;
      if (mel > left && mel < right) {
        weight = mel <= center ? (mel - left) / (center - left) : (right - mel) / (right - center);
      }
      weights[i] = weight;
    }
    banks.push(weights);
  }
  return banks;
}

function buildWindow(type: 'hamming' | 'povey'): Float32Array {
  const window = new Float32Array(FRAME_LENGTH);
  for (let n = 0; n < FRAME_LENGTH; n += 1) {
    const angle = (2 * Math.PI * n) / (FRAME_LENGTH - 1);
    window[n] =
      type === 'hamming'
        ? 0.54 - 0.46 * Math.cos(angle)
        : Math.pow(0.5 - 0.5 * Math.cos(angle), 0.85);
  }
  return window;
}

/** In-place radix-2 complex FFT. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    const wRe = Math.cos(angle);
    const wIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let curRe = 1;
      let curIm = 0;
      for (let j = 0; j < len / 2; j += 1) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + len / 2] * curRe - im[i + j + len / 2] * curIm;
        const vIm = re[i + j + len / 2] * curIm + im[i + j + len / 2] * curRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + len / 2] = uRe - vRe;
        im[i + j + len / 2] = uIm - vIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
}

const melBanks = buildMelBanks();
const windows = { hamming: buildWindow('hamming'), povey: buildWindow('povey') };

export function computeFbank(samples: Float32Array, opts: FbankOptions): FbankResult {
  const { snipEdges, windowType = 'hamming' } = opts;
  const n = samples.length;
  const frames = snipEdges
    ? n >= FRAME_LENGTH
      ? 1 + Math.floor((n - FRAME_LENGTH) / FRAME_SHIFT)
      : 0
    : Math.floor((n + Math.floor(FRAME_SHIFT / 2)) / FRAME_SHIFT);
  const window = windows[windowType];
  const out = new Float32Array(frames * NUM_BINS);
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const frame = new Float64Array(FRAME_LENGTH);

  for (let f = 0; f < frames; f += 1) {
    if (snipEdges) {
      const start = f * FRAME_SHIFT;
      for (let j = 0; j < FRAME_LENGTH; j += 1) frame[j] = samples[start + j] * SAMPLE_SCALE;
    } else {
      const midpoint = f * FRAME_SHIFT + Math.floor(FRAME_SHIFT / 2);
      const begin = midpoint - Math.floor(FRAME_LENGTH / 2);
      for (let j = 0; j < FRAME_LENGTH; j += 1) {
        let index = begin + j;
        while (index < 0 || index >= n) {
          if (index < 0) index = -index - 1;
          if (index >= n) index = 2 * n - 1 - index;
        }
        frame[j] = samples[index] * SAMPLE_SCALE;
      }
    }
    let mean = 0;
    for (let j = 0; j < FRAME_LENGTH; j += 1) mean += frame[j];
    mean /= FRAME_LENGTH;
    for (let j = 0; j < FRAME_LENGTH; j += 1) frame[j] -= mean;
    for (let j = FRAME_LENGTH - 1; j > 0; j -= 1) frame[j] -= PREEMPHASIS * frame[j - 1];
    frame[0] -= PREEMPHASIS * frame[0];

    re.fill(0);
    im.fill(0);
    for (let j = 0; j < FRAME_LENGTH; j += 1) re[j] = frame[j] * window[j];
    fft(re, im);
    for (let b = 0; b < NUM_BINS; b += 1) {
      const bank = melBanks[b];
      let energy = 0;
      for (let i = 0; i < FFT_SIZE / 2; i += 1) {
        energy += (re[i] * re[i] + im[i] * im[i]) * bank[i];
      }
      out[f * NUM_BINS + b] = Math.log(Math.max(energy, POWER_FLOOR));
    }
  }
  return { data: out, frames, bins: NUM_BINS };
}

export interface LfrResult {
  data: Float32Array;
  rows: number;
  dim: number;
}

/**
 * Low Frame Rate stacking. `padStart` mirrors FunASR's left/repeat padding
 * (used by SenseVoice); otherwise only complete windows are emitted (Fun-ASR).
 */
export function applyLfr(
  feats: Float32Array,
  frames: number,
  bins: number,
  lfrWindow: number,
  lfrShift: number,
  padStart: boolean,
): LfrResult {
  const dim = bins * lfrWindow;
  if (frames === 0) return { data: new Float32Array(0), rows: 0, dim };
  const rows = padStart
    ? Math.ceil(frames / lfrShift)
    : Math.floor((frames - lfrWindow) / lfrShift) + 1;
  if (rows <= 0) return { data: new Float32Array(0), rows: 0, dim };
  const out = new Float32Array(rows * dim);
  const leftPad = padStart ? Math.floor((lfrWindow - 1) / 2) : 0;
  const frameAt = (index: number): number => {
    let i = index - leftPad;
    if (i < 0) i = 0;
    if (i >= frames) i = frames - 1;
    return i;
  };
  for (let r = 0; r < rows; r += 1) {
    const base = r * dim;
    for (let k = 0; k < lfrWindow; k += 1) {
      const src = frameAt(r * lfrShift + k);
      out.set(feats.subarray(src * bins, src * bins + bins), base + k * bins);
    }
  }
  return { data: out, rows, dim };
}

export interface CmvnStats {
  means: Float32Array;
  scales: Float32Array;
}

function parseVectorLine(line: string): Float32Array {
  const tokens = line.trim().split(/\s+/);
  // `<LearnRateCoef> 0 [ ... ]` — values sit between `[` and `]`.
  return Float32Array.from(tokens.slice(3, -1), Number);
}

/** Parse FunASR's `am.mvn` `<AddShift>` / `<Rescale>` vectors. */
export function parseCmvn(path: string): CmvnStats {
  const rawLines = readFileSync(path, 'utf8').split(/\r?\n/);
  let means: Float32Array | null = null;
  let scales: Float32Array | null = null;
  for (let i = 0; i < rawLines.length; i += 1) {
    const parts = rawLines[i].trim().split(/\s+/);
    if (!parts[0]) continue;
    const next = (rawLines[i + 1] ?? '').trim();
    if (!next.startsWith('<LearnRateCoef>')) continue;
    if (parts[0] === '<AddShift>') means = parseVectorLine(next);
    else if (parts[0] === '<Rescale>') scales = parseVectorLine(next);
  }
  if (!means || !scales) throw new Error(`Could not parse CMVN file: ${path}`);
  return { means, scales };
}

/** SenseVoice tokens file is `token<TAB>score`; the token is the first column. */
export function loadSenseVoiceTokens(path: string): string[] {
  const lines = readFileSync(path, 'utf8').split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.map((line) => {
    const tab = line.lastIndexOf('\t');
    return tab >= 0 ? line.slice(0, tab) : line;
  });
}
