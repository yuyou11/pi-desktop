// Where a pet goes while the pointer holds it. Kept free of React and the DOM so the clamp can be
// tested without a renderer.

/** px above the composer's top edge the pet may be lifted; higher would cover the thread it belongs to. */
export const MAX_LIFT = 80;

/** The held pet follows only this fraction of the pointer's vertical travel, which keeps lifting it calm. */
export const DRAG_VERTICAL_RATIO = 0.5;

/**
 * Where a held pet wants to be after the pointer travelled `dx` / `dy` px from where it was grabbed.
 * `left` and `bottom` are the pet's own coordinates (px, bottom above the composer).
 */
export function dragTarget(startLeft: number, startBottom: number, dx: number, dy: number) {
  return { left: startLeft + dx, bottom: startBottom - dy * DRAG_VERTICAL_RATIO };
}

/**
 * The bottom offset (px above the composer) for a held pet: it follows the pointer, but never sinks into
 * the floor under it (a chip, the PR bar) and never rises past {@link MAX_LIFT}. A floor taller than the
 * cap wins, so the pet always rests on something instead of being pulled through it.
 */
export function heldBottom(ground: number, wanted: number): number {
  return Math.max(ground, Math.min(MAX_LIFT, wanted));
}
