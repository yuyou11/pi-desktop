// Draws one frame of a bundled sprite pack: the strip is a background image, and a rAF loop moves the
// background offset cell by cell, so a frame change never re-renders React.
import { useEffect, useRef, useState } from 'react';
import type { SheetPetDef } from '@shared/pets';
import {
  animDuration,
  cellOf,
  dragCropUnits,
  frameAt,
  idleBreak,
  poseAnim,
  stripRows,
  type PetActivity,
  type PetPose,
  type PetTap,
} from './anim';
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
  /** Off the floor: the pet plays its floating strip (cropped to the body's own bottom). */
  floating?: boolean;
  joy?: boolean;
  /** A one-shot poke reaction; `n` changes on every click so the same side replays. */
  tap?: PetTap;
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
  floating = false,
  joy = false,
  tap,
  sleeping = false,
  waking = false,
  facing = 1,
  size = 1,
  boxWidth,
}: SheetPetSpriteProps & { pack: LoadedPetPack }) {
  const idle = pack.animations[pack.states.idle?.[0] ?? 'idle'] ?? Object.values(pack.animations)[0];
  const [diversion, setDiversion] = useState<string | null>(null);

  // One scale for every strip of the pack: taller strips (a thought bubble, a spout) grow upwards
  // instead of shrinking the body to fit a fixed box. The pack's own display scale makes a skin whose
  // art reads small (whale-girl) stand taller than the standard 34px without touching the walker's box.
  const zoom = pack.displayScale ?? 1;
  const k = (SHEET_HEIGHT * size * zoom) / idle.frameH;
  const dragName = pack.animations[pack.reactions.drag] ? pack.reactions.drag : null;
  /** Floor shadow under the floating body: cropped off so the body, not the shadow, sits at the floor. */
  const crop = dragCropUnits(pack) * pack.scale * k;

  const pose: PetPose = { activity, walking, joy, tap: tap?.side, sleeping, waking };
  const name =
    floating && dragName
      ? dragName
      : diversion && activity === 'idle' && !walking && !joy && !tap && !sleeping && !waking
        ? diversion
        : poseAnim(pack, pose);
  const anim = pack.animations[name] ?? idle;
  const w = anim.frameW * k;
  /** One cell of the strip, before any crop: the background is laid out with this height. */
  const cellH = anim.frameH * k;
  // The floating strip is bottom-cropped by its shadow, so the body's own bottom stays on the floor.
  const h = cellH - (name === dragName ? crop : 0);
  /**
   * How far the cell bottom sits below the baseline the feet stand on: the breathing headroom a pack
   * keeps under the body. Drawing the sprite that much lower puts the standing pose on the composer's
   * edge instead of one pixel above it, and leaves the breathing frames dipping just under it. The
   * floating strip is already cropped to the body, so it is left alone.
   */
  const ground = pack.contentBox ? pack.contentBox.y + pack.contentBox.h - pack.anchor.baseline : 0;
  const sink = name === dragName ? 0 : ground * pack.scale * k;
  // The body's horizontal centre inside this strip, which is what the walker's position refers to.
  const unitPx = anim.frameW / anim.box.w;
  const anchorX = (pack.anchor.x - anim.box.x) * unitPx * k;
  const rows = stripRows(anim);
  const cellW = anim.cols * w;
  const stripH = rows * cellH;
  const sheet = useRef<HTMLDivElement>(null);
  /**
   * Replays the strip when the same poke side is clicked again (`anim` alone would not change). Other
   * strips restart on their own when the name changes, so they never use this key.
   */
  const pokeKey = name === pack.reactions.tapLeft || name === pack.reactions.tapRight ? (tap?.n ?? 0) : 0;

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
        el.style.backgroundPosition = `${-col * w}px ${-row * cellH}px`;
      }
      // A one-shot strip (waking, a tickle) stays on its last frame.
      if (!anim.loop && elapsed >= total) return;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [anim, w, cellH, pokeKey]);

  useEffect(() => {
    const standing = activity === 'idle' && !walking && !floating && !joy && !tap && !sleeping && !waking;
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
  }, [pack, activity, walking, floating, joy, tap, sleeping, waking]);

  return (
    <div className="clawd-sheet" style={{ width: boxWidth * size, height: SHEET_HEIGHT * size * zoom }}>
      <div
        ref={sheet}
        className="pet-sheet"
        style={{
          // The body's centre (anchorX inside the cell) sits on the middle of the walker's box, and the
          // cell's bottom edge sits on the floor, so taller strips grow upwards.
          left: (boxWidth * size) / 2 - anchorX,
          bottom: -sink,
          width: w,
          height: h,
          transform: `scaleX(${facing})`,
          transformOrigin: `${anchorX}px 100%`,
          backgroundImage: `url(${anim.src})`,
          backgroundSize: `${cellW}px ${stripH}px`,
        }}
      />
    </div>
  );
}
