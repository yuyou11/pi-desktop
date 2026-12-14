import { useSyncExternalStore } from 'react';
import { t } from './i18n';

const RELATIVE_TIME_REFRESH_MS = 30_000;

export const fname = (p: string) => String(p).split(/[\\/]/).pop() || '';
export const fdir = (p: string) => String(p).split(/[\\/]/).slice(0, -1).join('/');

/** "5m" / "5 minutes ago" in the app's language. */
export function ago(at: number, long = false) {
  const m = Math.round((Date.now() - at) / 60000);
  if (m < 1) return t('ago.justNow');
  if (m < 60) return long ? t(m === 1 ? 'ago.minOne' : 'ago.minOther', { n: m }) : t('ago.minShort', { n: m });
  if (m < 1440) {
    const h = Math.round(m / 60);
    return long ? t(h === 1 ? 'ago.hourOne' : 'ago.hourOther', { n: h }) : t('ago.hourShort', { n: h });
  }
  const d = Math.round(m / 1440);
  return long ? t(d === 1 ? 'ago.dayOne' : 'ago.dayOther', { n: d }) : t('ago.dayShort', { n: d });
}

// Every relative timestamp on the page shares one clock: the first subscriber
// starts the interval, the last one stops it. Publishing pauses while hidden.
const agoListeners = new Set<() => void>();
let agoNow = Date.now();
let agoTimer: number | null = null;

function refreshAgo() {
  if (typeof document !== 'undefined' && document.hidden) return;
  agoNow = Date.now();
  for (const listener of agoListeners) listener();
}

function subscribeAgo(listener: () => void) {
  agoListeners.add(listener);
  if (agoListeners.size === 1) {
    agoNow = Date.now();
    agoTimer = window.setInterval(refreshAgo, RELATIVE_TIME_REFRESH_MS);
  }
  return () => {
    agoListeners.delete(listener);
    if (agoListeners.size > 0) return;
    if (agoTimer !== null) {
      window.clearInterval(agoTimer);
      agoTimer = null;
    }
  };
}

const readAgoNow = () => agoNow;

/** Keep a relative timestamp current while its component stays mounted. */
export function useAgo(at: number, long = false) {
  useSyncExternalStore(subscribeAgo, readAgoNow, readAgoNow);
  return ago(at, long);
}

export function fmtDur(ms: number) {
  const t = Math.round(ms / 1000);
  if (t < 60) return `${t}s`;
  if (t < 3600) return `${Math.floor(t / 60)}m ${t % 60}s`;
  return `${Math.floor(t / 3600)}h ${Math.floor((t % 3600) / 60)}m`;
}

export const fmtTok = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** Format a streaming output rate as whole tokens per second. */
export function fmtTokPerSec(tokens: number, ms: number) {
  return tokens > 0 && ms > 0 ? String(Math.round((tokens * 1000) / ms)) : '0';
}

/** A nested tool call's duration: "84ms" / "1.2s". */
export const fmtMs = (ms: number) => (ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`);

/** A model call's or a session's cost: cents for normal amounts, two significant digits below one cent. */
export function fmtCost(cost: number) {
  if (cost >= 0.01) return `$${cost.toFixed(2)}`;
  return `$${cost > 0 ? cost.toPrecision(2) : '0.00'}`;
}

export const sizeLabel = (n: number) =>
  n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;

/** A tool path relative to the session folder (tools may report absolute paths). */
export function relPath(cwd: string, p: string) {
  const root = cwd.replace(/\\/g, '/');
  const q = String(p).replace(/\\/g, '/');
  return q.startsWith(root + '/') ? q.slice(root.length + 1) : q.replace(/^\.\//, '');
}
