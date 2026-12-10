/**
 * The boot splash lives in index.html so it paints before the bundle runs; this lifts it again
 * once the first screen has its data. `#boot-splash` in index.html holds the markup and the fade.
 */

/** A hung call must not leave the splash up forever: past this the app shows what it has. */
export const BOOT_SPLASH_MAX_MS = 15_000;
/** Keep in step with the `#boot-splash` transition in index.html. */
const BOOT_SPLASH_FADE_MS = 300;
const SPLASH_ID = 'boot-splash';

let lifted = false;

/** Fade the splash out and drop it; a second call (a React remount, say) does nothing. */
export function liftBootSplash() {
  if (lifted) return;
  lifted = true;
  const splash = document.getElementById(SPLASH_ID);
  if (!splash) return;
  splash.dataset.hidden = '';
  window.setTimeout(() => splash.remove(), BOOT_SPLASH_FADE_MS);
}
