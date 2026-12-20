import { createCanvas, loadImage } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import {
  prepareScreenshotImage,
  SCREENSHOT_LONG_EDGE,
  SCREENSHOT_MAX_BYTES,
} from '../src/agent/computer-use/screenshot-image';

function png(width: number, height: number, noisy = false): string {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#1e293b';
  context.fillRect(0, 0, width, height);
  if (noisy) {
    const image = context.createImageData(width, height);
    let seed = 0x12345678;
    for (let i = 0; i < image.data.length; i += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      image.data[i] = seed & 0xff;
      image.data[i + 1] = (seed >>> 8) & 0xff;
      image.data[i + 2] = (seed >>> 16) & 0xff;
      image.data[i + 3] = 255;
    }
    context.putImageData(image, 0, 0);
  } else {
    context.fillStyle = '#e2e8f0';
    context.fillRect(20, 20, width - 40, Math.max(1, height - 40));
  }
  return canvas.toBuffer('image/png').toString('base64');
}

describe('Computer Use screenshot preparation', () => {
  it('returns a native PNG unchanged when it is already inside both limits', async () => {
    const data = png(640, 360);
    await expect(prepareScreenshotImage(data, 640, 360)).resolves.toEqual({
      data,
      mimeType: 'image/png',
      width: 640,
      height: 360,
    });
  });

  it('scales a too-wide screenshot down to the 2048-pixel long edge', async () => {
    const data = png(3200, 1800);
    const prepared = await prepareScreenshotImage(data, 3200, 1800);
    expect(Math.max(prepared.width, prepared.height)).toBe(SCREENSHOT_LONG_EDGE);
    expect(prepared.width).toBe(2048);
    expect(prepared.height).toBe(1152);
    expect(['image/png', 'image/jpeg']).toContain(prepared.mimeType);
    const bytes = Buffer.from(prepared.data, 'base64');
    expect(bytes.length).toBeLessThanOrEqual(SCREENSHOT_MAX_BYTES);
    const decoded = await loadImage(bytes);
    expect(decoded.width).toBe(prepared.width);
    expect(decoded.height).toBe(prepared.height);
  });

  it('shrinks a noisy screenshot until the encoded bytes fit the 2 MiB budget', async () => {
    const data = png(2200, 1600, true);
    const prepared = await prepareScreenshotImage(data, 2200, 1600);
    expect(Math.max(prepared.width, prepared.height)).toBeLessThanOrEqual(SCREENSHOT_LONG_EDGE);
    const bytes = Buffer.from(prepared.data, 'base64');
    expect(bytes.length).toBeLessThanOrEqual(SCREENSHOT_MAX_BYTES);
    const decoded = await loadImage(bytes);
    expect(decoded.width).toBe(prepared.width);
    expect(decoded.height).toBe(prepared.height);
    expect(prepared.width / prepared.height).toBeCloseTo(2200 / 1600, 1);
  });

  it('rejects native dimensions that disagree with the decoded PNG', async () => {
    const data = png(32, 32);
    await expect(prepareScreenshotImage(data, 4096, 4096)).rejects.toMatchObject({ code: 'NATIVE_PROTOCOL' });
  });
});
