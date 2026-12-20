/**
 * Prepares the native window PNG for the model-request image target DSH's `cua-mcp` profile uses:
 * at most a 2048-pixel long edge and 2 MiB of encoded bytes. Coordinates are always mapped against
 * the dimensions of the image actually delivered to the model (`PreparedScreenshot.width/height`).
 */
import { CuaError } from './native';

export const SCREENSHOT_LONG_EDGE = 2048;
export const SCREENSHOT_MAX_BYTES = 2 * 1024 * 1024;
/** Retry by shrinking when even a JPEG at quality 90 exceeds the byte budget. */
const SCREENSHOT_SHRINK = 0.8;
const SCREENSHOT_MAX_ATTEMPTS = 10;

export type PreparedScreenshotMime = 'image/png' | 'image/jpeg' | 'image/webp';

export interface PreparedScreenshot {
  /** Base64-encoded image bytes. */
  data: string;
  mimeType: PreparedScreenshotMime;
  /** Pixel dimensions of the delivered image; these define the coordinate space for pointer input. */
  width: number;
  height: number;
}

function fits(data: Buffer): boolean {
  return data.length <= SCREENSHOT_MAX_BYTES;
}

/**
 * Scale a screenshot to the request-image target and, when needed, re-encode it until it fits.
 * An image already inside both limits is returned byte-for-byte as the native PNG.
 */
export async function prepareScreenshotImage(data: string, width: number, height: number): Promise<PreparedScreenshot> {
  const original = Buffer.from(data, 'base64');
  if (Math.max(width, height) <= SCREENSHOT_LONG_EDGE && fits(original)) {
    return { data, mimeType: 'image/png', width, height };
  }
  const { loadImage, createCanvas } = await import('@napi-rs/canvas');
  const source = await loadImage(original);
  if (source.width !== width || source.height !== height) {
    throw new CuaError('NATIVE_PROTOCOL', 'Native screenshot dimensions disagree with its decoded image');
  }
  let scale = Math.min(1, SCREENSHOT_LONG_EDGE / Math.max(width, height));
  for (let attempt = 0; attempt < SCREENSHOT_MAX_ATTEMPTS; attempt++) {
    const scaledWidth = Math.max(1, Math.round(width * scale));
    const scaledHeight = Math.max(1, Math.round(height * scale));
    const canvas = createCanvas(scaledWidth, scaledHeight);
    const context = canvas.getContext('2d');
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, 0, 0, scaledWidth, scaledHeight);
    const png = await canvas.encode('png');
    if (fits(png)) {
      return { data: png.toString('base64'), mimeType: 'image/png', width: scaledWidth, height: scaledHeight };
    }
    const jpeg = await canvas.encode('jpeg', 90);
    if (fits(jpeg)) {
      return { data: jpeg.toString('base64'), mimeType: 'image/jpeg', width: scaledWidth, height: scaledHeight };
    }
    scale *= SCREENSHOT_SHRINK;
  }
  throw new CuaError(
    'SCREENSHOT_IMAGE_FAILED',
    `Screenshot could not be prepared within ${SCREENSHOT_LONG_EDGE}px and ${SCREENSHOT_MAX_BYTES} encoded bytes. ` +
      'No screenshot was delivered; capture fresh state before using image coordinates.',
  );
}
