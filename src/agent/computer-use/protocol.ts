/**
 * Computer Use request validation, adapted from DeepSeek Harness
 * `packages/computer-use/cua/src/protocol.ts` (MIT, Copyright (c) 2026 DeepSeek).
 * The wire shape stays the same as DSH's raw `cua` tool so the Windows helper can be reused.
 */
import { Buffer } from 'node:buffer';
import { z } from 'zod';

const windowId = z.string().min(1);
const pixelDimension = z
  .number()
  .int()
  .positive()
  .max(2 ** 32 - 1);
const point = z.number().nonnegative();
const relativePoint = z.number().int().min(0).max(999);
const traversalLimit = z.number().min(1).multipleOf(1);
const app = { appHandle: z.string().min(1) };
const pointer = {
  mouseButton: z.enum(['left', 'right', 'middle']).optional(),
  modifiers: z.array(z.enum(['command', 'control', 'ctrl', 'option', 'alt', 'shift', 'win', 'fn'])).optional(),
};
const click = {
  ...pointer,
  clickCount: z.union([z.literal(1), z.literal(2)]).optional(),
  holdMs: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Milliseconds between each mouse press and release; omitted for an ordinary click.'),
};
const window = { ...app, windowId };
const jsonValue = z.json();
/** Provider-issued element reference from an accessibility observation. */
export const elementId = z
  .string()
  .min(1)
  .describe('Opaque string defined by the platform provider, valid for at least the lifetime of one snapshot.');
const snapshot = { ...app, windowId: windowId.optional(), snapshotId: z.string().min(1), elementId };
const coordinate = { ...window, snapshotId: z.string().min(1).optional(), x: point, y: point };
const absoluteCoordinate = {
  ...coordinate,
  relative: z
    .literal(false)
    .optional()
    .describe('Omitted or false uses pixels in the latest screenshot returned by this tool.'),
};
const relativeCoordinate = {
  ...coordinate,
  relative: z.literal(true).describe('Use integer thousandths of the window width and height, from 0 to 999.'),
  x: relativePoint,
  y: relativePoint,
};
const bounds = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
});
const operation = <M extends string, S extends z.ZodRawShape>(method: M, params: S) =>
  z
    .object({
      method: z.literal(method),
      params: z.object(params).strict(),
    })
    .strict();
const imageBase64 = z
  .string()
  .min(1)
  .refine((value) => Buffer.from(value, 'base64').toString('base64') === value, {
    message: 'Expected canonical base64 image data',
  });

export const MouseMoveTargets = [
  z.object(snapshot).strict(),
  z.object(absoluteCoordinate).strict(),
  z.object(relativeCoordinate).strict(),
] as const;

const dragTargets = [
  z
    .object({
      ...window,
      ...pointer,
      snapshotId: z.string().min(1).optional(),
      relative: z.literal(false).optional(),
      fromX: point,
      fromY: point,
      toX: point,
      toY: point,
    })
    .strict(),
  z
    .object({
      ...window,
      ...pointer,
      relative: relativeCoordinate.relative,
      fromX: relativePoint,
      fromY: relativePoint,
      toX: relativePoint,
      toY: relativePoint,
    })
    .strict(),
] as const;

const systemInputOption = {
  useSystemInput: z
    .boolean()
    .optional()
    .describe(
      'True sends system keyboard or mouse input and presses any requested keyboard modifiers. Omitted or false uses the provider default.',
    ),
};

const toggle = z
  .object({
    ...window,
    mouseButton: pointer.mouseButton.unwrap(),
    direction: z.enum(['down', 'up']),
  })
  .strict();

function requestSchema<I extends z.ZodRawShape>(input: I) {
  return z.discriminatedUnion('method', [
    operation('getCapabilities', {}),
    operation('listApps', {}),
    operation('findApps', { query: z.string().nullable() }),
    operation('getApp', { selector: z.string().min(1) }),
    operation('launchApp', app),
    operation('activate', app),
    operation('show', { ...app, windowId: windowId.optional() }),
    operation('listWindows', app),
    operation('getState', {
      ...app,
      windowId: windowId.optional(),
      includeMenus: z
        .boolean()
        .optional()
        .describe('Expand menu contents; omitted or false shows menu-bar entries only.'),
      details: z.boolean().optional().describe('Include identifiers, global native bounds and complete action names.'),
      showDiff: z
        .boolean()
        .optional()
        .describe('Request changes since the previous comparable tree. Omit or pass false to request the full tree.'),
      maxElements: traversalLimit
        .optional()
        .describe('Maximum nodes to visit on this read. Omission uses the provider setting.'),
      maxDepth: traversalLimit
        .optional()
        .describe('Maximum depth to traverse on this read. Omission uses the provider setting.'),
    }),
    operation('listActions', snapshot),
    operation('getActionSchema', { action: z.string().min(1) }),
    operation('performAction', { ...snapshot, action: z.string().min(1), argument: jsonValue.optional() }),
    operation('invoke', snapshot),
    z.object({ method: z.literal('toggleMouse'), params: toggle.extend(input) }).strict(),
    z.object({
      method: z.literal('mouseMove'),
      params: z.union(MouseMoveTargets.map((target) => target.extend(input))),
    }),
    z
      .object({
        method: z.literal('click'),
        params: z.union([
          z.object({ ...snapshot, ...click, ...input }).strict(),
          z.object({ ...absoluteCoordinate, ...click, ...input }).strict(),
          z.object({ ...relativeCoordinate, ...click, ...input }).strict(),
        ]),
      })
      .strict(),
    operation('setValue', { ...snapshot, value: jsonValue }),
    operation('selectText', {
      ...snapshot,
      text: z.string().min(1),
      prefix: z.string().optional(),
      suffix: z.string().optional(),
      selectionType: z.enum(['text', 'cursor_before', 'cursor_after']).optional(),
    }),
    operation('typeText', { ...app, windowId: windowId.optional(), text: z.string() }),
    operation('paste', {
      ...app,
      windowId: windowId.optional(),
      text: z.string(),
      format: z.enum(['text', 'html']).optional(),
    }),
    operation('pressKey', {
      ...app,
      ...input,
      windowId: windowId.optional(),
      key: z.string().min(1),
      modifiers: z.array(z.string()).optional(),
    }),
    operation('sendKeyEvent', {
      ...app,
      ...input,
      windowId: windowId.optional(),
      key: z.string().min(1),
      direction: z.enum(['down', 'up']),
    }),
    z
      .object({
        method: z.literal('scroll'),
        params: z.union([
          z
            .object({
              ...absoluteCoordinate,
              deltaLinesX: z.number().int().min(-10).max(10),
              deltaLinesY: z.number().int().min(-10).max(10),
            })
            .strict(),
          z
            .object({
              ...relativeCoordinate,
              deltaLinesX: z.number().int().min(-10).max(10),
              deltaLinesY: z.number().int().min(-10).max(10),
            })
            .strict(),
        ]),
      })
      .strict(),
    z.object({ method: z.literal('drag'), params: z.union(dragTargets.map((target) => target.extend(input))) }),
    operation('screenshot', window),
  ]);
}

export const Request = requestSchema({});
/** Operations for providers supporting explicit system mouse input and keyboard modifiers. */
export const ComputerUseRequest = requestSchema(systemInputOption);
export type CuaRequest = z.infer<typeof ComputerUseRequest>;

export const NativeScreenshotResult = z.object({
  mimeType: z.literal('image/png'),
  data: imageBase64,
  pixelWidth: pixelDimension,
  pixelHeight: pixelDimension,
  windowId,
  bounds: bounds.extend({ width: z.number().positive(), height: z.number().positive() }),
  coordinateSpace: z.enum(['window-points', 'window-pixels']),
});

export const WindowInfo = z.object({
  windowId,
  appName: z.string(),
  title: z.string(),
  bounds,
  isOnScreen: z.boolean(),
  onCurrentSpace: z.boolean().nullable(),
});
export type WindowInfo = z.infer<typeof WindowInfo>;
/** A window record from a native observation, including the host-only cache flag. */
export const NativeWindowInfo = WindowInfo.extend({ cacheOnly: z.literal(true).optional() });

export const CUA_METHODS = [
  'getCapabilities',
  'listApps',
  'findApps',
  'getApp',
  'launchApp',
  'activate',
  'show',
  'listWindows',
  'getState',
  'listActions',
  'getActionSchema',
  'performAction',
  'invoke',
  'mouseMove',
  'toggleMouse',
  'click',
  'setValue',
  'selectText',
  'typeText',
  'paste',
  'pressKey',
  'sendKeyEvent',
  'scroll',
  'drag',
  'screenshot',
] as const;

/** Native-only helpers backing held-input reminders and cleanup; they are not model-facing methods. */
export const RELEASE_HELD_INPUTS_METHOD = 'releaseHeldInputs';
export const GET_HELD_INPUTS_METHOD = 'getHeldInputs';

const heldInput = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('key'),
      appHandle: z.string(),
      mode: z.enum(['application', 'window', 'system']),
      key: z.string(),
      windowId: z.string().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('mouse'),
      appHandle: z.string(),
      mode: z.enum(['application', 'window', 'system']),
      button: z.enum(['left', 'right', 'middle']),
      windowId: z.string(),
    })
    .strict(),
]);
/** Inputs the helper still holds for this connection, as reported by `getHeldInputs`/`releaseHeldInputs`. */
export const HeldInputsResult = z.array(heldInput);
export type HeldInput = z.infer<typeof HeldInputsResult>[number];

/**
 * The `prepare` frame DSH's Windows helper sends once a request has passed its checks and is
 * about to act, when the request asks for one. `pointer` is in the named window's physical pixels.
 */
export const CuaPointer = z
  .object({
    x: z.number(),
    y: z.number(),
    gesture: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('move') }).strict(),
      z
        .object({ kind: z.literal('click'), count: z.number().int().positive(), holdMs: z.number().nonnegative() })
        .strict(),
      z
        .object({ kind: z.literal('drag'), toX: z.number(), toY: z.number(), durationMs: z.number().nonnegative() })
        .strict(),
    ]),
  })
  .strict();
export type CuaPointer = z.infer<typeof CuaPointer>;

export const NativePrepareFrame = z
  .object({
    type: z.literal('prepare'),
    requestId: z.string().min(1),
    wait: z.boolean(),
    pointer: CuaPointer.optional(),
  })
  .strict();
export type NativePrepareFrame = z.infer<typeof NativePrepareFrame>;
