#!/usr/bin/env node
// Generates build/icon.png (1024×1024, padded), build/icon-win.png (same mark, nearly full-bleed:
// Windows does not crop a margin) and build/icons/ (the Linux hicolor sizes).
// The background is build/icon-bg.jpg, clipped to a rounded square, with the white "Pi" wordmark
// over it. Drawing uses @napi-rs/canvas from the app's dependencies.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'build');
const BACKGROUND_FILE = path.join(OUT_DIR, 'icon-bg.jpg');
const SIZE = 1024;

const PADDED_INSET = 100; // transparent margin around the mark
const WIN_INSET = 24; // taskbar and title bar draw the icon edge to edge
const RADIUS = 185;
/** The sizes Linux icon themes index; 1024 is not in hicolor's index.theme, so it alone is invisible. */
const LINUX_ICONS = [16, 24, 32, 48, 64, 128, 256, 512];

const BACKGROUND_SHADE = 'rgba(2, 40, 80, 0.16)';
const WORDMARK = 'Pi';
const WORDMARK_INK = '#ffffff';
// The glyphs are authored at padded-inset size and scale with the body.
const WORDMARK_SIZE = 400;
const WORDMARK_FONT = '"Open Sans", "Noto Sans", "Segoe UI", "Helvetica Neue", "DejaVu Sans", sans-serif';
const WORDMARK_SHADOW = 'rgba(1, 28, 58, 0.55)';
const WORDMARK_SHADOW_BLUR = 30;
const WORDMARK_SHADOW_OFFSET_Y = 6;

function roundedRect(ctx, x, y, width, height, radius) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + width, y, x + width, y + height, radius);
  ctx.arcTo(x + width, y + height, x, y + height, radius);
  ctx.arcTo(x, y + height, x, y, radius);
  ctx.arcTo(x, y, x + width, y, radius);
  ctx.closePath();
}

/** Fill a square with the image without stretching it; anything off-side is centre-cropped. */
function drawCover(ctx, image, x, y, width, height) {
  const scale = Math.max(width / image.width, height / image.height);
  const sourceWidth = width / scale;
  const sourceHeight = height / scale;
  ctx.drawImage(
    image,
    (image.width - sourceWidth) / 2,
    (image.height - sourceHeight) / 2,
    sourceWidth,
    sourceHeight,
    x,
    y,
    width,
    height,
  );
}

function render(background, inset, size = SIZE) {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');
  const center = size / 2;
  const half = (size - inset * 2) / 2;
  // The body, text and shadow are authored at PADDED_INSET on a 1024 canvas.
  const k = half / ((SIZE - PADDED_INSET * 2) / 2);
  const radius = RADIUS * k;

  roundedRect(ctx, inset, inset, size - inset * 2, size - inset * 2, radius);
  ctx.clip();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  drawCover(ctx, background, inset, inset, size - inset * 2, size - inset * 2);
  ctx.fillStyle = BACKGROUND_SHADE;
  ctx.fillRect(inset, inset, size - inset * 2, size - inset * 2);

  ctx.font = `700 ${WORDMARK_SIZE * k}px ${WORDMARK_FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const metrics = ctx.measureText(WORDMARK);
  const baseline = center + (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;

  ctx.save();
  ctx.shadowColor = WORDMARK_SHADOW;
  ctx.shadowBlur = WORDMARK_SHADOW_BLUR * k;
  ctx.shadowOffsetY = WORDMARK_SHADOW_OFFSET_Y * k;
  ctx.fillStyle = WORDMARK_INK;
  ctx.fillText(WORDMARK, center, baseline);
  ctx.restore();
  ctx.fillStyle = WORDMARK_INK;
  ctx.fillText(WORDMARK, center, baseline);

  return canvas;
}

// ---------------------------------------------------------------- main
if (!fs.existsSync(BACKGROUND_FILE)) {
  throw new Error(`missing ${path.relative(ROOT, BACKGROUND_FILE)}`);
}
const background = await loadImage(BACKGROUND_FILE);
fs.mkdirSync(OUT_DIR, { recursive: true });

fs.writeFileSync(path.join(OUT_DIR, 'icon.png'), render(background, PADDED_INSET).toBuffer('image/png'));
console.log(`build/icon.png written (${SIZE}×${SIZE})`);
fs.writeFileSync(path.join(OUT_DIR, 'icon-win.png'), render(background, WIN_INSET).toBuffer('image/png'));
console.log('build/icon-win.png written');

// Linux launchers look the icon up by size; hicolor does not declare 1024x1024, so ship the sizes
// its index actually lists. electron-builder reads this directory and installs each file.
const iconsDir = path.join(OUT_DIR, 'icons');
fs.rmSync(iconsDir, { recursive: true, force: true });
fs.mkdirSync(iconsDir, { recursive: true });
for (const size of LINUX_ICONS) {
  const inset = Math.round((PADDED_INSET * size) / SIZE);
  fs.writeFileSync(path.join(iconsDir, `${size}x${size}.png`), render(background, inset, size).toBuffer('image/png'));
}
console.log(`build/icons/ written (${LINUX_ICONS.join(', ')})`);
