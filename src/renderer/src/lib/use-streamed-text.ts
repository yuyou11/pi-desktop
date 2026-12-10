import { useCallback, useEffect, useRef, useState } from 'react';

/** How often a live reply's text is re-rendered while tokens are arriving. */
export const STREAM_RENDER_MS = 100;

/**
 * A live reply changes on every animation frame, and re-parsing it at that rate is what makes long
 * answers stutter. Return the text coalesced to one update per `STREAM_RENDER_MS`, and always the exact
 * final text as soon as `live` turns false, so the settled transcript never misses a character.
 */
export function useStreamedText(text: string, live: boolean): string {
  const [shown, setShown] = useState(text);
  const shownRef = useRef(text);
  const latest = useRef(text);
  const timer = useRef<number | undefined>(undefined);
  latest.current = text;

  const show = useCallback((value: string) => {
    if (shownRef.current === value) return;
    shownRef.current = value;
    setShown(value);
  }, []);

  useEffect(() => {
    if (!live) {
      if (timer.current !== undefined) {
        window.clearTimeout(timer.current);
        timer.current = undefined;
      }
      show(text);
      return;
    }
    if (shownRef.current === text) return;
    // The first chunk of a fresh reply appears at once; after that, updates are coalesced.
    if (!shownRef.current) {
      show(text);
      return;
    }
    if (timer.current !== undefined) return;
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      show(latest.current);
    }, STREAM_RENDER_MS);
  }, [text, live, show]);

  useEffect(
    () => () => {
      if (timer.current !== undefined) window.clearTimeout(timer.current);
    },
    [],
  );

  return live ? shown : text;
}
