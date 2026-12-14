/** How long a one-shot flash may stay on its element, including when reduced motion stops the animation. */
const FLASH_FALLBACK_MS = 2200;

const clears = new WeakMap<HTMLElement, () => void>();

/**
 * Replay one element's `[data-flash]` animation and clear it afterwards. Only the element's own
 * animation ends the flash: descendants' animations bubble `animationend` too, and a spinner or a
 * streamed character finishing would otherwise remove the highlight right away. The timeout covers
 * reduced motion (no animation) and a missing `animationend`.
 */
export function flashElement(el: HTMLElement, animationName: string, fallbackMs = FLASH_FALLBACK_MS) {
  clears.get(el)?.();
  el.removeAttribute('data-flash');
  void el.offsetWidth;
  el.setAttribute('data-flash', '1');
  const onEnd = (event: AnimationEvent) => {
    if (event.target === el && event.animationName === animationName) clear();
  };
  const timer = window.setTimeout(() => clear(), fallbackMs);
  function clear() {
    el.removeEventListener('animationend', onEnd);
    window.clearTimeout(timer);
    el.removeAttribute('data-flash');
    clears.delete(el);
  }
  el.addEventListener('animationend', onEnd);
  clears.set(el, clear);
}
