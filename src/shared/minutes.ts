/** Chat-side meeting minutes: recorded audio plus live streaming transcription. */

export const MINUTES_AUDIO_SCHEME = 'pidesk-minutes';
export const MINUTES_RECORDING_ID = /^min_[A-Za-z0-9_-]+$/;
export const MINUTES_SAMPLE_RATE = 16000;
/** 600 ms of 16 kHz mono PCM16 sent to the recognizer at a time. */
export const MINUTES_CHUNK_SAMPLES = 9600;
export const MINUTES_TITLE_MAX_LENGTH = 120;

export type MinutesStatus = 'recording' | 'paused' | 'saved';

export interface MinutesRecording {
  id: string;
  title?: string;
  createdAt: number;
  updatedAt: number;
  endedAt: number | null;
  durationMs: number;
  status: MinutesStatus;
  text: string;
  /** AI summary of `text`; generated on demand and always derived from the transcript. */
  summary?: string | null;
  error?: string | null;
}

export function minutesAudioUrl(id: string, version?: number): string {
  return `${MINUTES_AUDIO_SCHEME}://${id}/audio.wav${version ? `?v=${version}` : ''}`;
}

export function formatMinutesDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function formatMinutesTime(ts: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ts));
}
