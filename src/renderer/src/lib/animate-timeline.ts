/** Longest (ms) a freshly streamed character may wait before its fade-in starts. */
export const ANIMATE_BACKLOG_MS = 320;

export interface AnimateSchedule {
  /** CSS delay (ms) for the first new character in this batch. */
  baseDelay: number;
  /** Effective stagger (ms) between new characters; smaller under load. */
  step: number;
}

export interface AnimateTimeline {
  beginPass: (now: number) => void;
  commitPass: () => void;
  mark: () => number;
  now: () => number;
  rewind: (mark: number) => void;
  take: (count: number, stagger: number, now: number) => AnimateSchedule;
}

const clock = () => (typeof performance === 'undefined' ? Date.now() : performance.now());

/**
 * The wall-clock timeline behind streamdown's character animation, capped so a new chunk never
 * stays invisible for seconds. Without a timeline, a freshly mounted 1000-character block schedules
 * its last character 12s out, and `animation-fill-mode: both` hides it until then. A large batch
 * still gets a left-to-right wave, it just compresses its stagger into ANIMATE_BACKLOG_MS.
 *
 * The plugin calls `take()` on each rehype pass and uses `mark()`/`rewind()` so a discarded StrictMode
 * render does not consume the schedule. The host does not drive beginPass/commitPass, so `take()`
 * also clamps against the current pass time.
 */
export function createAnimateTimeline(maxBacklogMs = ANIMATE_BACKLOG_MS): AnimateTimeline {
  const backlog = Math.max(0, maxBacklogMs);
  const now = clock;
  let committed = 0;
  let cursor = 0;

  return {
    now,
    beginPass(at) {
      cursor = Math.min(Math.max(committed, at), at + backlog);
    },
    commitPass() {
      committed = cursor;
    },
    mark() {
      return cursor;
    },
    rewind(mark) {
      cursor = mark;
    },
    take(count, stagger, at) {
      const requested = Math.max(0, stagger);
      if (count <= 0) return { baseDelay: 0, step: requested };
      let start = Math.max(cursor, at);
      if (start > at + backlog) start = at + backlog;
      const room = at + backlog - start;
      let step = requested;
      if (count > 1 && (count - 1) * step > room) step = Math.max(0, room / (count - 1));
      const baseDelay = Math.max(0, Math.round(start - at));
      cursor = start + count * step;
      return { baseDelay, step };
    },
  };
}
