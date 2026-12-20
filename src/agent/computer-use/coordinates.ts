/**
 * Maps coordinates from the latest screenshot to the window geometry the helper expects.
 * Adapted from DeepSeek Harness `packages/computer-use/cua/src/coordinates.ts`
 * (MIT, Copyright (c) 2026 DeepSeek).
 */
import { z } from 'zod';
import { CuaError, type NativeParams } from './native';

interface Frame {
  width: number;
  height: number;
  image?: { width: number; height: number };
}

interface WindowGeometry {
  windowId: string;
  bounds: { x: number; y: number; width: number; height: number };
}

interface OperationLike {
  method: string;
  params: Record<string, unknown>;
}

export class CuaCoordinates {
  private readonly applications = new Map<string, Map<string, Frame>>();

  /** Keep native window sizes for each selected application. */
  observe(appHandle: string, windows: readonly WindowGeometry[], windowId?: string): void {
    const previous = this.applications.get(appHandle);
    const current = new Map<string, Frame>(windowId === undefined ? [] : previous);
    if (windowId !== undefined && !windows.some((window) => window.windowId === windowId)) current.delete(windowId);
    for (const window of windows) {
      const { width, height } = window.bounds;
      const old = previous?.get(window.windowId);
      current.set(window.windowId, old?.width === width && old.height === height ? old : { width, height });
    }
    this.applications.set(appHandle, current);
  }

  /** Remember the exact pixel dimensions of the screenshot delivered to the model. */
  screenshot(
    appHandle: string,
    windowId: string,
    bounds: { width: number; height: number },
    image: { width: number; height: number },
  ): void {
    let frames = this.applications.get(appHandle);
    if (!frames) {
      frames = new Map();
      this.applications.set(appHandle, frames);
    }
    frames.set(windowId, {
      width: bounds.width,
      height: bounds.height,
      image: { width: image.width, height: image.height },
    });
  }

  /** Convert screenshot pixels or 0..999 relative coordinates once, before native dispatch. */
  parameters(request: OperationLike): NativeParams {
    const params = request.params;
    const native = z.record(z.string(), z.json()).parse(params) as NativeParams;
    if (!('x' in params) && !('fromX' in params)) return native;
    const appHandle = String(params.appHandle ?? '');
    const windowId = String(params.windowId ?? '');
    const frame = this.applications.get(appHandle)?.get(windowId);
    if (!frame || frame.width <= 0 || frame.height <= 0) {
      throw new CuaError('STALE_SNAPSHOT', 'Read fresh window state before coordinate input');
    }
    const relative = params.relative === true;
    if (!relative && !frame.image) {
      throw new CuaError('SCREENSHOT_REQUIRED', 'Take a fresh screenshot before using absolute pixel coordinates');
    }
    const convert = (value: number, axis: 'width' | 'height'): number => {
      const pixels = frame.image?.[axis] ?? frame[axis];
      if (relative) return Math.min((value / 1000) * frame[axis], Math.max(0, frame[axis] - 1));
      if (value >= pixels) throw new CuaError('INVALID_ARGUMENT', 'Coordinate is outside the latest screenshot');
      return (value * frame[axis]) / pixels;
    };
    delete native.relative;
    if ('x' in params) {
      native.x = convert(Number(params.x), 'width');
      native.y = convert(Number(params.y), 'height');
    } else {
      native.fromX = convert(Number(params.fromX), 'width');
      native.fromY = convert(Number(params.fromY), 'height');
      native.toX = convert(Number(params.toX), 'width');
      native.toY = convert(Number(params.toY), 'height');
    }
    return native;
  }
}
