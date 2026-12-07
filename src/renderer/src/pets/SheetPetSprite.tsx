// Draws one frame of a bundled sprite pack: the strip is a background image, and a rAF loop moves the
// background offset cell by cell, so a frame change never re-renders React.
import { useEffect, useRef, useState } from 'react';
import type { SheetPetDef } from '@shared/pets';
import { animDuration, cellOf, frameAt, idleBreak, poseAnim, stripRows, type PetActivity, type PetPose } from './anim';
import { SHEET_PACKS, type LoadedPetPack } from './packs';

/** The vector skins stand 34px tall; sheet pets are drawn to the same height so both sit on the floor. */
export const SHEET_HEIGHT = 34;
/** How long a standing idle pet waits before it diverts itself (blows a spout, looks around). */
const IDLE_BREAK_MS = { min: 45_000, max: 120_000 } as const;

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export interface SheetPetSpriteProps {
  pet: SheetPetDef;
  activity: PetActivity;
  walking?: boolean;
  held?: boolean;
  joy?: boolean;
  sleeping?: boolean;
  waking?: boolean;
  facing?: 1 | -1;
  /** Scale multiplier, matching `PetSprite`'s `size`. */
  size?: number;
  /** Box width of the vector sprite at `size` 1, so the walker keeps the same grab area. */
  boxWidth: number;
}

export function SheetPetSprite(props: SheetPetSpriteProps) {
  const pack = SHEET_PACKS[props.pet.id];
  if (!pack) return null;
  return <SheetSprite pack={pack} {...props} />;
}

function SheetSprite({
  pack,
  activity,
  walking = false,
  held = false,
  joy = false,
  sleeping = false,
  waking = false,
  facing = 1,
  size = 1,
  boxWidth,
}: SheetPetSpriteProps & { pack: LoadedPetPack }) {
  const idle = pack.animations[pack.states.idle?.[0] ?? 'idle'] ?? Object.values(pack.animations)[0];
  const [diversion, setDiversion] = useState<string | null>(null);

  const pose: PetPose = { activity, walking, held, joy, sleeping, waking };
  const name =
    diversion && activity === 'idle' && !walking && !held && !joy && !sleeping && !waking
      ? diversion
      : poseAnim(pack, pose);
  const anim = pack.animations[name] ?? idle;

  // One scale for every strip of the pack: taller strips (a thought bubble, a spout) grow upwards
  // instead of shrinking the body to fit a fixed box.
  const k = (SHEET_HEIGHT * size) / idle.frameH;
  const w = anim.frameW * k;
  const h = anim.frameH * k;
  // The body's horizontal centre inside this strip, which is what the walker's position refers to.
  const unitPx = anim.frameW / anim.box.w;
  const anchorX = (pack.anchor.x - anim.box.x) * unitPx * k;
  const rows = stripRows(anim);
  const cellW = anim.cols * w;
  const cellH = rows * h;
  const sheet = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = sheet.current;
    if (!el || reducedMotion()) return;
    const total = animDuration(anim);
    const start = performance.now();
    let drawn = -1;
    let raf = 0;
    const tick = (now: number) => {
      const elapsed = now - start;
      const index = frameAt(anim, elapsed);
      if (index !== drawn) {
        drawn = index;
        const { col, row } = cellOf(anim, index);
        el.style.backgroundPosition = `${-col * w}px ${-row * h}px`;
      }
      // A one-shot strip (waking, a tickle) stays on its last frame.
      if (!anim.loop && elapsed >= total) return;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [anim, w, h]);

  useEffect(() => {
    const standing = activity === 'idle' && !walking && !held && !joy && !sleeping && !waking;
    if (!standing) {
      setDiversion(null);
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      timer = setTimeout(
        () => {
          const next = idleBreak(pack);
          if (!next) return;
          setDiversion(next);
          timer = setTimeout(() => {
            setDiversion(null);
            wait();
          }, animDuration(pack.animations[next]));
        },
        IDLE_BREAK_MS.min + Math.random() * (IDLE_BREAK_MS.max - IDLE_BREAK_MS.min),
      );
    };
    wait();
    return () => clearTimeout(timer);
  }, [pack, activity, walking, held, joy, sleeping, waking]);

  return (
    <div className="clawd-sheet" style={{ width: boxWidth * size, height: SHEET_HEIGHT * size }}>
      <div
        ref={sheet}
        className="pet-sheet"
        style={{
          // The body's centre (anchorX inside the cell) sits on the middle of the walker's box, and the
          // cell's bottom edge sits on the floor, so taller strips grow upwards.
          left: (boxWidth * size) / 2 - anchorX,
          bottom: 0,
          width: w,
          height: h,
          transform: `scaleX(${facing})`,
          transformOrigin: `${anchorX}px 100%`,
          backgroundImage: `url(${anim.src})`,
          backgroundSize: `${cellW}px ${cellH}px`,
        }}
      />
    </div>
  );
}
