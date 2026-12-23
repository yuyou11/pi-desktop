import { useEffect } from 'react';
import type { SettingsPayload } from '@shared/protocol';
import {
  CONTENT_FONT_SIZE_DEFAULT,
  DEFAULT_PALETTE,
  UI_DENSITY_LINE_SCALE,
  UI_DENSITY_SCALE,
  UI_FONT_SIZE_DEFAULT,
  type UiDensity,
} from '@shared/protocol';
import { bridge } from './api';

/** A font setting as a CSS family list: a single name is quoted, a list the user wrote is kept as is. */
export const fontFamilyCss = (font: string) => (/[,"']/.test(font) ? font : `"${font}"`);

/** The custom font (if any) leading `fallback`, a CSS font list. */
export const fontStack = (font: string | null | undefined, fallback: string) =>
  font?.trim() ? `${fontFamilyCss(font.trim())}, ${fallback}` : fallback;

function applyFont(name: string, font: string | null | undefined, system: string) {
  const style = document.documentElement.style;
  if (font?.trim()) style.setProperty(name, fontStack(font, `var(${system})`));
  else style.removeProperty(name);
}

/** Settings own the theme; the main process resolves "system" for us. */
export function applyTheme(settings: Partial<SettingsPayload> | undefined) {
  // theme-boot.js sets these two inline for the splash; the stylesheet owns them from here on.
  document.documentElement.style.removeProperty('--background');
  document.documentElement.style.removeProperty('--primary');
  applyFont('--app-font-sans', settings?.uiFont, '--system-font-sans');
  applyFont('--app-font-mono', settings?.codeFont, '--system-font-mono');
  const dark = (settings?.resolvedTheme ?? 'light') === 'dark';
  const density: UiDensity = settings?.density === 'comfortable' ? 'comfortable' : 'compact';
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.dataset.palette = settings?.palette ?? DEFAULT_PALETTE;
  document.documentElement.dataset.density = density;
  const fontSize =
    typeof settings?.fontSize === 'number' && Number.isFinite(settings.fontSize)
      ? settings.fontSize
      : UI_FONT_SIZE_DEFAULT;
  document.documentElement.style.setProperty('--ui-font-size', `${fontSize}px`);
  document.documentElement.style.setProperty('--font-scale', String(fontSize / UI_FONT_SIZE_DEFAULT));
  const contentFontSize =
    typeof settings?.contentFontSize === 'number' && Number.isFinite(settings.contentFontSize)
      ? settings.contentFontSize
      : CONTENT_FONT_SIZE_DEFAULT;
  document.documentElement.style.setProperty('--content-font-size', `${contentFontSize}px`);
  document.documentElement.style.setProperty(
    '--content-font-scale',
    String(contentFontSize / CONTENT_FONT_SIZE_DEFAULT),
  );
  document.documentElement.style.setProperty('--density-scale', String(UI_DENSITY_SCALE[density]));
  document.documentElement.style.setProperty('--density-line-scale', String(UI_DENSITY_LINE_SCALE[density]));
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
}

// First paint already uses the boot settings (read synchronously by the preload).
applyTheme(bridge?.boot?.settings);

export function useTheme() {
  useEffect(() => bridge.on('settings:changed', applyTheme), []);
}

export const resolvedTheme = () => (document.documentElement.classList.contains('dark') ? 'dark' : 'light');
