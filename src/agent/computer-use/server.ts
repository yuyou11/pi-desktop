/**
 * Built-in Windows Computer Use MCP server (stdio).
 * The skill/tool flow and protocol follow DeepSeek Harness's `@deepseek-ai/dsh-cua-mcp`,
 * `@deepseek-ai/dsh-cua`, `@deepseek-ai/dsh-cua-windows` and `@deepseek-ai/dsh-cua-animations`
 * packages (MIT, Copyright (c) 2026 DeepSeek).
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { Server, type CallToolResult, type Tool } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import {
  COMPUTER_USE_CALL_TOOL,
  COMPUTER_USE_MCP_NAME,
  COMPUTER_USE_REFERENCE_TOOL,
  COMPUTER_USE_RESET_TOOL,
} from '@shared/computer-use';
import { ANIMATOR_TIMEOUT_MS, Animator } from './animator';
import { CuaCoordinates } from './coordinates';
import { CuaError, WindowsCuaRuntime, type Json, type NativeParams, type NativePrepare } from './native';
import {
  CUA_METHODS,
  ComputerUseRequest,
  GET_HELD_INPUTS_METHOD,
  HeldInputsResult,
  NativeScreenshotResult,
  NativeWindowInfo,
  RELEASE_HELD_INPUTS_METHOD,
  type CuaRequest,
  type HeldInput,
  type WindowInfo,
} from './protocol';
import { COMPUTER_USE_API_REFERENCE, COMPUTER_USE_INSTRUCTIONS } from './reference';
import { prepareScreenshotImage, type PreparedScreenshot } from './screenshot-image';

const MAX_ELEMENTS = 2000;
const MAX_DEPTH = 25;
const MAX_APP_MATCHES = 20;
const MAX_CLIPBOARD_BYTES = 32 * 1024 * 1024;
// Windows paste does not wait for clipboard consumption; this is the Windows provider default.
const PASTE_READ_TIMEOUT_MS = 60_000;
const DRAG_DURATION_MS = 400;
const DRAG_STEPS = 20;

interface Session {
  runtime: WindowsCuaRuntime;
  coordinates: CuaCoordinates;
  /** DSH's border/pointer animator; null when the optional executable is not installed. */
  animator: Animator | null;
  /** Identifies this MCP connection's drawings to the animator (DSH uses the Session ID). */
  owner: string;
  /** A successful down may have left input held; query `getHeldInputs` after the next success. */
  heldInputsMayExist: boolean;
}

let session: Session | null = null;

function helperPath(): string {
  const value = process.env.PIDESK_CUA_HELPER?.trim();
  if (!value) throw new CuaError('NATIVE_STARTUP', 'The Windows Computer Use helper path is not configured');
  if (!existsSync(value))
    throw new CuaError('NATIVE_STARTUP', `The Windows Computer Use helper was not found at ${value}`);
  return value;
}

function animatorPath(): string | null {
  const value = process.env.PIDESK_CUA_ANIMATOR?.trim();
  if (!value || !existsSync(value)) return null;
  return value;
}

function getSession(): Session {
  if (!session) {
    const animator = animatorPath();
    session = {
      runtime: new WindowsCuaRuntime(helperPath()),
      coordinates: new CuaCoordinates(),
      animator: animator ? new Animator(animator) : null,
      owner: randomUUID(),
      heldInputsMayExist: false,
    };
  }
  return session;
}

function text(value: string): CallToolResult {
  return { content: [{ type: 'text', text: value }] };
}

function failure(value: string): CallToolResult {
  return { content: [{ type: 'text', text: value }], isError: true };
}

function json(value: unknown): string {
  return value === undefined ? 'null' : JSON.stringify(value);
}

function validationMessage(error: { issues: ReadonlyArray<{ path: PropertyKey[]; message: string }> }): string {
  return error.issues
    .slice(0, 12)
    .map((issue) => `${issue.path.map(String).join('.') || 'arguments'}: ${issue.message}`)
    .join('; ');
}

function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : {};
}

/** Animator failures affect only the visual feedback and must never turn an operation into an error. */
function reportAnimatorProblem(error: unknown): void {
  process.stderr.write(`[computer-use-animator] ${error instanceof Error ? error.message : String(error)}\n`);
}

/** DSH's held-input reminder text, adapted from `cua/src/held-inputs.ts`. */
function renderHeldInputs(inputs: HeldInput[], state: 'held' | 'released'): string {
  const rows = inputs.map((input) =>
    input.kind === 'key'
      ? `- Key ${JSON.stringify(input.key)}, appHandle ${JSON.stringify(input.appHandle)}${input.windowId === undefined ? '' : `, windowId ${JSON.stringify(input.windowId)}`} (${input.mode} input).`
      : `- Mouse ${input.button}, appHandle ${JSON.stringify(input.appHandle)}, windowId ${JSON.stringify(input.windowId)} (${input.mode} input).`,
  );
  const title = state === 'held' ? 'CUA inputs are still held:' : 'CUA inputs were released during cleanup:';
  return [
    '<system-reminder>',
    title,
    ...rows,
    state === 'held'
      ? "They remain pressed across calls and turns. To release them, call sendKeyEvent or toggleMouse on the same target with direction 'up' and the same input options as the down."
      : 'These inputs are no longer held.',
    '</system-reminder>',
  ].join('\n');
}

/**
 * Ask the helper which inputs it still holds for this connection. The query runs after a
 * successful operation only; its failure must not turn that operation into an error.
 */
async function heldInputsReminder(active: Session, signal?: AbortSignal): Promise<string | undefined> {
  try {
    const raw = await active.runtime.request(GET_HELD_INPUTS_METHOD, {}, { signal });
    const inputs = HeldInputsResult.parse(raw);
    if (inputs.length === 0) {
      active.heldInputsMayExist = false;
      return undefined;
    }
    return renderHeldInputs(inputs, 'held');
  } catch (error) {
    if (process.env.PIDESK_CUA_DEBUG === '1') {
      process.stderr.write(
        `[computer-use] held-input query failed: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
    return undefined;
  }
}

/** Strip the reported window id of `activate`, which DSH keeps only for event listeners. */
function withoutWindowId(value: Json): Json {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const { windowId: _windowId, ...action } = value as Record<string, Json>;
  return action;
}

/**
 * Validate a native window observation, refresh the coordinate cache with every record (including
 * host-only cached geometry), and return only discovered or explicitly selected windows.
 * Adapted from DSH's `observeNativeWindows`.
 */
function observeWindows(active: Session, appHandle: string, raw: unknown, selected?: string): WindowInfo[] {
  const windows = NativeWindowInfo.array().parse(raw);
  active.coordinates.observe(appHandle, windows, selected);
  return windows.flatMap(({ cacheOnly: _cacheOnly, ...window }) =>
    !_cacheOnly || window.windowId === selected ? [window] : [],
  );
}

/** DSH strips process ids from discovery rows because Windows accepts only application ids. */
function withoutProcessId(value: Json): Json {
  if (!Array.isArray(value)) return value;
  return value.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
    const { pid: _pid, ...record } = row as Record<string, Json>;
    return record;
  });
}

async function dispatch(active: Session, request: CuaRequest, signal?: AbortSignal): Promise<CallToolResult> {
  const { method } = request;
  const appHandle = 'appHandle' in request.params ? String(request.params.appHandle) : '';
  const windowId =
    'windowId' in request.params && request.params.windowId !== undefined ? String(request.params.windowId) : undefined;
  // Convert screenshot-pixel or relative coordinates before they cross the native boundary.
  let params: NativeParams = active.coordinates.parameters(
    request as { method: string; params: Record<string, unknown> },
  );

  if (method === 'findApps') params = { ...params, maxAppMatches: MAX_APP_MATCHES };
  else if (method === 'getState') {
    params = { maxElements: MAX_ELEMENTS, maxDepth: MAX_DEPTH, ...params };
  } else if (method === 'paste') {
    params = {
      ...params,
      maxClipboardBytes: MAX_CLIPBOARD_BYTES,
      pasteReadTimeoutMs: PASTE_READ_TIMEOUT_MS,
      maxElements: MAX_ELEMENTS,
      maxDepth: MAX_DEPTH,
    };
  } else if (method === 'drag') {
    params = { ...params, durationMs: DRAG_DURATION_MS, steps: DRAG_STEPS };
  }
  // DSH strips an explicit false from every method except mouseMove for older helpers that only
  // accept `useSystemInput: false` there.
  if (method !== 'mouseMove' && params.useSystemInput !== true) delete params.useSystemInput;

  try {
    if (method === 'getCapabilities') {
      const runtime = asRecord(await active.runtime.request('getCapabilities', {}, { signal }));
      return text(
        json({
          ...runtime,
          platform: 'windows',
          methods: [...CUA_METHODS],
          appLevelAccessibility: false,
          systemInput: true,
          keyboard: ['window'],
          browser: false,
          coordinateSpace: 'screenshot-pixels',
        }),
      );
    }

    if (method === 'getApp') {
      const selected = asRecord(await active.runtime.request('getApp', params, { signal }));
      const handle = String(selected.appHandle ?? '');
      const name = String(selected.name ?? '');
      if (!handle) throw new CuaError('NATIVE_PROTOCOL', 'Windows helper returned no appHandle');
      if (selected.running === true) return text(json({ appHandle: handle, name, running: true }));
      const launched = asRecord(await active.runtime.request('launchApp', { appHandle: handle }, { signal }));
      return text(
        json({
          appHandle: handle,
          name: String(launched.name ?? name),
          running: launched.running === true,
          launched: true,
          dispatched: launched.dispatched === true,
        }),
      );
    }

    const animator = active.animator;
    let reportedWindowId: string | undefined;
    // The helper sends a prepare frame only to requests that pass an observer. Its pointer target
    // plays through the animator before dispatch, and the helper waits for our dispatch frame.
    const observePrepare = animator
      ? async (prepare: NativePrepare): Promise<void> => {
          if (!prepare.pointer || windowId === undefined) return;
          try {
            await animator.request({
              method: 'point',
              owner: active.owner,
              window: windowId,
              pointer: prepare.pointer,
              timeoutMs: ANIMATOR_TIMEOUT_MS,
            });
          } catch (error) {
            reportAnimatorProblem(error);
          }
        }
      : undefined;
    let result: Json;
    try {
      result = await active.runtime.request(method, params, { signal, observePrepare });
      if (
        (method === 'activate' || method === 'show') &&
        result &&
        typeof result === 'object' &&
        !Array.isArray(result)
      ) {
        const reported = (result as Record<string, unknown>).windowId;
        if (typeof reported === 'string' && reported.length > 0) reportedWindowId = reported;
      }
    } finally {
      // The border lights for any finished window operation, even when the helper refused it.
      const settleWindowId = windowId ?? reportedWindowId;
      if (animator && settleWindowId !== undefined) {
        void animator
          .request({ method: 'settle', owner: active.owner, window: settleWindowId })
          .catch(reportAnimatorProblem);
      }
    }

    if (method === 'listWindows') {
      return text(json(observeWindows(active, appHandle, result)));
    }

    if (method === 'getState') {
      const state = asRecord(result);
      if (state.appHandle !== appHandle || state.windowId !== (windowId ?? null)) {
        throw new CuaError('NATIVE_PROTOCOL', 'Native observation belongs to another application or window');
      }
      if (Array.isArray(state.windows)) {
        state.windows = observeWindows(active, appHandle, state.windows, windowId);
      }
      return text(json(state));
    }

    if (method === 'screenshot') {
      const shot = NativeScreenshotResult.parse(result);
      if (shot.windowId !== windowId) {
        throw new CuaError('NATIVE_PROTOCOL', 'Native screenshot belongs to another window');
      }
      let prepared: PreparedScreenshot;
      try {
        prepared = await prepareScreenshotImage(shot.data, shot.pixelWidth, shot.pixelHeight);
      } catch (error) {
        if (error instanceof CuaError) throw error;
        throw new CuaError(
          'SCREENSHOT_IMAGE_FAILED',
          `Screenshot image preparation failed for window ${shot.windowId}: ${error instanceof Error ? error.message : String(error)}. ` +
            'No screenshot was delivered; capture fresh state before using image coordinates.',
          { cause: error },
        );
      }
      active.coordinates.screenshot(appHandle, shot.windowId, shot.bounds, {
        width: prepared.width,
        height: prepared.height,
      });
      return {
        content: [
          {
            type: 'text',
            text: json({
              mimeType: prepared.mimeType,
              pixelWidth: prepared.width,
              pixelHeight: prepared.height,
              windowId: shot.windowId,
              bounds: shot.bounds,
              coordinateSpace: 'screenshot-pixels',
            }),
          },
          { type: 'image', data: prepared.data, mimeType: prepared.mimeType },
        ],
      };
    }

    // Activate's window id belongs to the event listeners and settle, not to the model's result.
    if (method === 'activate') return text(json(withoutWindowId(result)));
    if (method === 'listApps' || method === 'findApps') return text(json(withoutProcessId(result)));
    return text(json(result));
  } catch (error) {
    if (error instanceof CuaError) throw error;
    if (error instanceof Error && error.name === 'ZodError')
      throw new CuaError('NATIVE_PROTOCOL', error.message, { cause: error });
    throw new CuaError('NATIVE_OPERATION', error instanceof Error ? error.message : String(error), { cause: error });
  }
}

async function callCua(args: Record<string, unknown>, signal?: AbortSignal): Promise<CallToolResult> {
  const parsed = ComputerUseRequest.safeParse(args);
  if (!parsed.success) return failure(`Invalid Computer Use request: ${validationMessage(parsed.error)}`);
  try {
    const active = getSession();
    // A down may reach the helper and leave input held even if this call later reports an error.
    if (parsed.data.method === 'sendKeyEvent' || parsed.data.method === 'toggleMouse') {
      if (parsed.data.params.direction === 'down') active.heldInputsMayExist = true;
    }
    const result = await dispatch(active, parsed.data as CuaRequest, signal);
    if (result.isError || !active.heldInputsMayExist) return result;
    const reminder = await heldInputsReminder(active, signal);
    if (!reminder) return result;
    return { ...result, content: [...result.content, { type: 'text', text: reminder }] };
  } catch (error) {
    if (error instanceof CuaError) {
      // The underlying Windows error message is already user-actionable. Keep the stable code.
      return failure(error.message);
    }
    return failure(error instanceof Error ? error.message : String(error));
  }
}

const tools: Tool[] = [
  {
    name: COMPUTER_USE_REFERENCE_TOOL,
    title: 'Computer Use API reference',
    description:
      'Return the complete Windows Computer Use API reference: application/window objects, methods, parameters and operating rules. ' +
      'Call this before the first cua call in a conversation and again if a method fails as unknown.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: COMPUTER_USE_CALL_TOOL,
    title: 'Windows Computer Use',
    description:
      'Inspect and operate native Windows applications and explicit windows through UI Automation, window screenshots and simulated mouse/keyboard input. ' +
      'Arguments are {method, params}; call cua_get_api_reference first. Respect the four disruption levels: prefer background accessibility operations, ' +
      'never use foreground/system input unless less disruptive routes cannot complete the task. dispatched is not proof of effect: read fresh state after every action.',
    inputSchema: {
      type: 'object',
      properties: {
        method: { type: 'string', enum: [...CUA_METHODS], description: 'Computer Use operation name.' },
        params: {
          type: 'object',
          additionalProperties: true,
          description: 'Operation parameters; see cua_get_api_reference.',
        },
      },
      required: ['method', 'params'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  {
    name: COMPUTER_USE_RESET_TOOL,
    title: 'Reset Computer Use connection',
    description:
      'Close the Windows Computer Use helper connection and release any held mouse buttons or keys. Application and window handles become invalid; ' +
      'the next cua call reconnects and requires selecting the application again.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

const server = new Server(
  { name: COMPUTER_USE_MCP_NAME, version: '0.1.0' },
  { capabilities: { tools: { listChanged: false } }, instructions: COMPUTER_USE_INSTRUCTIONS },
);

server.setRequestHandler('tools/list', () => ({ tools }));
server.setRequestHandler('tools/call', async (request, context) => {
  const name = request.params.name;
  const args = (request.params.arguments ?? {}) as Record<string, unknown>;
  if (name === COMPUTER_USE_REFERENCE_TOOL) return text(`## cua API reference\n\n${COMPUTER_USE_API_REFERENCE}`);
  if (name === COMPUTER_USE_CALL_TOOL) return callCua(args, context?.mcpReq?.signal);
  if (name === COMPUTER_USE_RESET_TOOL) {
    const old = session;
    session = null;
    try {
      if (old) {
        try {
          if (old.heldInputsMayExist) await old.runtime.request(RELEASE_HELD_INPUTS_METHOD, {});
        } catch (error) {
          // Disposal still sends the helper's close frame, which makes its own final release attempt.
          if (process.env.PIDESK_CUA_DEBUG === '1') {
            process.stderr.write(
              `[computer-use] held-input release failed: ${error instanceof Error ? error.message : String(error)}\n`,
            );
          }
        }
        await Promise.allSettled([old.runtime.dispose(), old.animator?.dispose()]);
      }
      return text(
        'Computer Use connection closed. Held inputs were released; select applications again with getApp on the next call.',
      );
    } catch (error) {
      return failure(`Computer Use reset failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return failure(`Unknown tool: ${name}`);
});

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  const active = session;
  session = null;
  await Promise.allSettled([active?.runtime.dispose(), active?.animator?.dispose()]);
  await server.close().catch(() => undefined);
}

process.stdin.on('end', () => void shutdown().finally(() => process.exit(0)));
process.stdin.on('close', () => void shutdown().finally(() => process.exit(0)));
process.on('SIGTERM', () => void shutdown().finally(() => process.exit(0)));
process.on('SIGINT', () => void shutdown().finally(() => process.exit(0)));
process.on('uncaughtException', (error) => {
  process.stderr.write(
    `[computer-use-mcp] ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  void shutdown().finally(() => process.exit(1));
});
process.on('unhandledRejection', (error) => {
  process.stderr.write(
    `[computer-use-mcp] unhandled rejection: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
});

void server.connect(new StdioServerTransport()).catch(async (error) => {
  process.stderr.write(
    `[computer-use-mcp] failed to start MCP server: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  await shutdown();
  process.exit(1);
});
