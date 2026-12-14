// Mapping a sprite pack onto the composer's moods, and stepping through one of its strips. Kept free
// of React and of the DOM so both can be tested without a renderer.
import type { PetAnim, PetPack } from './packs';

/** What the composer reports the agent is doing; `Clawd`'s `Mood` is exactly this. */
export type PetActivity =
  | 'idle'
  | 'thinking'
  | 'typing'
  | 'running'
  | 'reading'
  | 'talking'
  | 'waiting'
  | 'done'
  | 'error';

/**
 * The strip each mood plays. The packs have no read pose, so reading borrows the "looking around" idle;
 * command runs get the conducting pose, and a reply that is streaming is the one that makes noise.
 */
export const ACTIVITY_ANIM: Record<PetActivity, string> = {
  idle: 'idle',
  thinking: 'thinking',
  typing: 'typing',
  running: 'conducting',
  reading: 'idle-look',
  talking: 'music',
  waiting: 'notification',
  done: 'happy',
  error: 'error',
};

/** Which half of the body was clicked; the pack plays its `tapLeft` / `tapRight` reaction once. */
export type TapSide = 'left' | 'right';

/** A one-shot poke; `n` changes on every click so clicking the same side again replays the strip. */
export interface PetTap {
  side: TapSide;
  n: number;
}

export interface PetPose {
  activity: PetActivity;
  /** Strolling along the composer, so the pack's roam strip wins over the mood. */
  walking: boolean;
  /** Double-clicked: the pack's tickle reaction. */
  joy: boolean;
  /** Clicked on one half of the body: the pack's poke reaction for that side, played once. */
  tap?: TapSide;
  sleeping: boolean;
  /** Just woke up: play the waking strip once before going back to the mood. */
  waking: boolean;
}

/**
 * The strip to play right now. Anything a pack does not have falls back to `idle`.
 * A pack's drag reaction is never used: those strips draw the pet lifted over a floor shadow, which
 * would move it on screen as soon as it leaves the floor. Off the floor the pet keeps its pose and
 * follows the pointer; the held state is purely positional.
 */
export function poseAnim(pack: PetPack, pose: PetPose): string {
  const wanted = pose.joy
    ? pack.reactions.tickle
    : pose.waking
      ? 'waking'
      : pose.tap === 'left'
        ? pack.reactions.tapLeft
        : pose.tap === 'right'
          ? pack.reactions.tapRight
          : pose.sleeping
            ? 'sleeping'
            : pose.walking
              ? pack.roam.anim
              : ACTIVITY_ANIM[pose.activity];
  return pack.animations[wanted] ? wanted : 'idle';
}

/**
 * How much of a pack's drag strip sits below the body (floor shadow), in canvas units. The strip is
 * cropped by this much while floating, so the body's own bottom — not the shadow — lands on the pet's
 * position, and switching to the floating pose does not move it.
 */
export function dragCropUnits(pack: PetPack): number {
  const anim = pack.animations[pack.reactions.drag];
  if (!anim) return 0;
  // Per-strip body box when the pack provides one; otherwise the pack baseline is the floor the body
  // stands on (whale-girl only defines hit boxes for her swim strip).
  const body = pack.hitBoxes?.byAnim?.[pack.reactions.drag];
  const bodyBottom = body ? body.y + body.h : pack.anchor.baseline;
  return Math.max(0, anim.box.y + anim.box.h - bodyBottom);
}

/** The strip's frame index `elapsed` ms in; non-looping strips hold their last frame. */
export function frameAt(anim: PetAnim, elapsed: number): number {
  if (!anim.frames.length) return 0;
  let t = Math.max(0, elapsed);
  const total = anim.frames.reduce((sum, f) => sum + f.ms, 0);
  if (anim.loop && total > 0) t %= total;
  let end = 0;
  for (const frame of anim.frames) {
    end += frame.ms;
    if (t < end) return frame.i;
  }
  return anim.frames.at(-1)!.i;
}

/** How long one pass through the strip takes, for callers that need to know when a one-shot ends. */
export const animDuration = (anim: PetAnim) => anim.frames.reduce((sum, f) => sum + f.ms, 0);

/**
 * Milliseconds until `frameAt` would return a different frame, or null when a one-shot has finished.
 * The sprite preview uses this to schedule one timer per frame instead of rendering every animation frame.
 */
export function nextFrameIn(anim: PetAnim, elapsed: number): number | null {
  if (!anim.frames.length) return null;
  const total = animDuration(anim);
  let t = Math.max(0, elapsed);
  if (anim.loop) {
    if (total <= 0) return null;
    t %= total;
  } else if (t >= total) {
    return null;
  }
  let end = 0;
  for (const frame of anim.frames) {
    end += frame.ms;
    if (t < end) return Math.max(0, end - t);
  }
  return null;
}

/** Which cell of the strip a frame index points at. */
export function cellOf(anim: PetAnim, index: number) {
  return { col: index % anim.cols, row: Math.floor(index / anim.cols) };
}

/** How many rows the strip has, so the scaled background can be sized once. */
export function stripRows(anim: PetAnim): number {
  const last = anim.frames.length ? Math.max(...anim.frames.map((f) => f.i)) : 0;
  return Math.ceil((last + 1) / anim.cols);
}

/** A random idle diversion (blowing a spout, looking around) the pack offers, if it has one. */
export function idleBreak(pack: PetPack): string | undefined {
  const pool = pack.idlePool?.anims ?? [];
  if (!pool.length) return undefined;
  return pool[Math.floor(Math.random() * pool.length)].anim;
}
