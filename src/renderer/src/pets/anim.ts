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

export interface PetPose {
  activity: PetActivity;
  /** Strolling along the composer, so the pack's roam strip wins over the mood. */
  walking: boolean;
  held: boolean;
  /** Double-clicked: the pack's tickle reaction. */
  joy: boolean;
  sleeping: boolean;
  /** Just woke up: play the waking strip once before going back to the mood. */
  waking: boolean;
}

/** The strip to play right now. Anything a pack does not have falls back to `idle`. */
export function poseAnim(pack: PetPack, pose: PetPose): string {
  const wanted = pose.held
    ? pack.reactions.drag
    : pose.joy
      ? pack.reactions.tickle
      : pose.waking
        ? 'waking'
        : pose.sleeping
          ? 'sleeping'
          : pose.walking
            ? pack.roam.anim
            : ACTIVITY_ANIM[pose.activity];
  return pack.animations[wanted] ? wanted : 'idle';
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
