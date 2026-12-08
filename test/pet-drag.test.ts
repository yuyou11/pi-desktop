// The held pet follows the pointer horizontally, at half speed vertically, within the floor under it
// and the lift cap.
import { describe, expect, it } from 'vitest';
import { dragTarget, heldBottom, MAX_LIFT } from '../src/renderer/src/pets/drag';

describe('dragTarget', () => {
  it('follows horizontal travel directly and vertical travel at half speed', () => {
    expect(dragTarget(10, 40, 30, -20)).toEqual({ left: 40, bottom: 50 });
    expect(dragTarget(10, 40, -5, 20)).toEqual({ left: 5, bottom: 30 });
  });

  it('caps the lift at 80px', () => {
    expect(MAX_LIFT).toBe(80);
  });
});

describe('heldBottom', () => {
  it('follows the pointer between the floor and the cap', () => {
    expect(heldBottom(0, 40)).toBe(40);
    expect(heldBottom(0, MAX_LIFT)).toBe(MAX_LIFT);
  });

  it('never sinks through the floor it is over', () => {
    expect(heldBottom(0, -30)).toBe(0);
    // A chip or the PR bar raises the floor.
    expect(heldBottom(30, 12)).toBe(30);
  });

  it('never rises past the lift cap', () => {
    expect(heldBottom(0, 5000)).toBe(MAX_LIFT);
  });

  it('keeps resting on a floor taller than the cap', () => {
    expect(heldBottom(MAX_LIFT + 40, 10)).toBe(MAX_LIFT + 40);
  });
});
