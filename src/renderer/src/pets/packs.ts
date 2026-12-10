// The pixel-art sprite packs that ship with the app (deepy-whale, whale-girl — the DSH-TUI mascots,
// taken from dsh-go's `app/assets/pets`). Each pack is a `pack.json` describing its animation strips
// plus one PNG per strip, cropped frame by frame. The PNGs are inlined as data URLs so the packaged
// renderer never has to resolve a second file path.
import { isSheetPet, type PetSkin, type SheetPetDef } from '@shared/pets';

export interface PetFrame {
  /** Frame index inside the strip, counted left to right, top to bottom. */
  i: number;
  ms: number;
}
export interface PetAnim {
  /** File name inside the pack folder; `src` is filled in below. */
  sheet: string;
  /** Size of one cell in the strip, in sheet pixels. */
  frameW: number;
  frameH: number;
  cols: number;
  /** Where this strip's drawing sits in the pack's canvas, in canvas units (needed for the anchor). */
  box: { x: number; y: number; w: number; h: number };
  loop: boolean;
  ms: number;
  frames: PetFrame[];
  /** Data URL of the whole strip; set here, not read from pack.json. */
  src: string;
}
export interface PetPack {
  id: string;
  name: string;
  pixelArt: boolean;
  /** Sheet pixels per canvas unit. */
  scale: number;
  /**
   * How much taller than the standard 34px sprite this pack is drawn, for art that reads smaller than
   * the others at the shared height (whale-girl is drawn at 1.5x the height). Absent means 1.
   */
  displayScale?: number;
  canvas: { w: number; h: number };
  /** The point of the canvas that stays put: horizontal centre of the body, and the baseline it stands on. */
  anchor: { x: number; baseline: number };
  /**
   * Where the visible body sits in the pack canvas. A strip is exported cell by cell, and a cell's
   * bottom is not always the feet: a pack that lets the body breathe downward keeps a row of empty
   * space under them, which is exactly how far the cell bottom sits below the baseline.
   */
  contentBox?: { x: number; y: number; w: number; h: number };
  animations: Record<string, PetAnim>;
  /** Where the visible body sits in the pack canvas, in canvas units; `byAnim` overrides it per strip. */
  hitBoxes?: {
    default?: { x: number; y: number; w: number; h: number };
    byAnim?: Record<string, { x: number; y: number; w: number; h: number }>;
  };
  /** Agent states the pack knows how to show, in the pack's own vocabulary. */
  states: Record<string, string[]>;
  idlePool: { everyMs: { mean: number; min: number; max: number }; anims: { anim: string; ms: number }[] };
  reactions: { tapLeft: string; tapRight: string; tickle: string; drag: string };
  roam: { anim: string; faces: 'left' | 'front' };
}

/** A pack as the renderer stores it: `animations` already carry their strip URLs. */
export interface LoadedPetPack extends PetPack {
  /** Folder name under `assets/pets/`. */
  dir: string;
}

const sheetUrls = import.meta.glob('../assets/pets/*/*.png', {
  eager: true,
  query: '?inline',
  import: 'default',
}) as Record<string, string>;

const rawPacks = import.meta.glob('../assets/pets/*/pack.json', { eager: true, import: 'default' }) as Record<
  string,
  PetPack
>;

function load(): Record<string, LoadedPetPack> {
  const out: Record<string, LoadedPetPack> = {};
  for (const [path, raw] of Object.entries(rawPacks)) {
    const dir = path.split('/').at(-2)!;
    const animations: Record<string, PetAnim> = {};
    for (const [name, anim] of Object.entries(raw.animations)) {
      const src = sheetUrls[`../assets/pets/${dir}/${anim.sheet}`];
      // A strip that did not make it into the bundle is dropped, so `poseAnim` can fall back instead
      // of drawing a blank box.
      if (src) animations[name] = { ...anim, src };
    }
    out[raw.id] = { ...raw, animations, dir };
  }
  return out;
}

/** Every bundled pack, keyed by pet id. */
export const SHEET_PACKS: Readonly<Record<string, LoadedPetPack>> = load();

/** The bundled sheet skins, for code that only has a `SheetPetDef` in hand. */
export function sheetPack(pet: SheetPetDef): LoadedPetPack | undefined {
  return SHEET_PACKS[pet.id];
}

/** How much taller than the standard 34px sprite a skin is drawn (1 for the vector skins). */
export function petDisplayScale(pet: PetSkin): number {
  return isSheetPet(pet) ? (SHEET_PACKS[pet.id]?.displayScale ?? 1) : 1;
}
