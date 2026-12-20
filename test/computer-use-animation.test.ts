import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { Animator, type AnimatorMessage } from '../src/agent/computer-use/animator';
import { CuaError, NativeWire, type Json } from '../src/agent/computer-use/native';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-cua-animator-'));
const fakeAnimatorPath = path.join(root, 'fake-animator.cjs');
// A scripted stand-in for dsh-cua-animator.exe. argv: mode, log file.
const fakeSource = [
  "'use strict';",
  "const fs = require('node:fs');",
  'const mode = process.argv[2];',
  'const log = process.argv[3];',
  "let partial = '';",
  "process.stdin.setEncoding('utf8');",
  "process.stdin.on('data', (chunk) => {",
  '  partial += chunk;',
  '  let newline;',
  "  while ((newline = partial.indexOf('\\n')) >= 0) {",
  '    const line = partial.slice(0, newline);',
  '    partial = partial.slice(newline + 1);',
  '    if (!line) continue;',
  '    fs.appendFileSync(log, line + "\\n");',
  '    let message;',
  '    try { message = JSON.parse(line); } catch { continue; }',
  "    if (mode === 'malformed') { process.stdout.write('not json\\n'); continue; }",
  "    if (mode === 'exit') process.exit(3);",
  "    if (mode === 'diagnostic') process.stderr.write('NATIVE_BORDER: test warning\\n');",
  "    if (mode === 'hang-point' && message.method === 'point') continue;",
  "    if (mode === 'error' && message.method === 'settle') {",
  "      process.stdout.write(JSON.stringify({ id: message.id, error: 'refused for test' }) + '\\n');",
  '      continue;',
  '    }',
  "    setTimeout(() => process.stdout.write(JSON.stringify({ id: message.id }) + '\\n'), mode === 'delayed' ? 60 : 0);",
  '  }',
  '});',
  "process.stdin.on('end', () => process.exit(0));",
].join('\n');
fs.writeFileSync(fakeAnimatorPath, fakeSource);

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

let sequence = 0;
function fakeAnimator(mode: string) {
  const log = path.join(root, `log-${mode}-${++sequence}.jsonl`);
  const errors: Error[] = [];
  const animator = new Animator(process.execPath, {
    args: [fakeAnimatorPath, mode, log],
    graceMs: 500,
    report: (error) => {
      errors.push(error instanceof Error ? error : new Error(String(error)));
    },
  });
  return { animator, log, errors };
}

function messages(log: string): Array<Record<string, any>> {
  if (!fs.existsSync(log)) return [];
  return fs
    .readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

describe('Computer Use animator client', () => {
  it('starts lazily and sends the DSH configure/point/settle/clear instructions in order', async () => {
    const { animator, log } = fakeAnimator('normal');
    expect(animator.running).toBe(false);
    await animator.request({ method: 'configure', reducedMotion: true });
    expect(animator.running).toBe(true);
    const pointer = { x: 10.5, y: 20, gesture: { kind: 'click' as const, count: 1, holdMs: 80 } };
    await animator.request({ method: 'point', owner: 'owner', window: '7', pointer, timeoutMs: 5000 });
    await animator.request({ method: 'settle', owner: 'owner', window: '7' });
    await animator.clear('owner');
    const sent = messages(log);
    expect(sent.map((message) => message.method)).toEqual(['configure', 'point', 'settle', 'clear']);
    expect(sent.map((message) => message.id)).toEqual([1, 2, 3, 4]);
    expect(sent[0]).toEqual({ id: 1, method: 'configure', reducedMotion: true });
    expect(sent[1]).toEqual({ id: 2, method: 'point', owner: 'owner', window: '7', pointer, timeoutMs: 5000 });
    expect(sent[2]).toEqual({ id: 3, method: 'settle', owner: 'owner', window: '7' });
    expect(sent[3]).toEqual({ id: 4, method: 'clear', owner: 'owner' });
    await animator.dispose();
    expect(animator.running).toBe(false);
    expect(animator.closed).toBe(true);
    await expect(animator.request({ method: 'clear', owner: 'owner' })).rejects.toMatchObject({
      code: 'CUA_ANIMATOR_CLOSED',
    });
  });

  it('clear does not start an animator that is not running', async () => {
    const { animator, log } = fakeAnimator('normal');
    await animator.clear('owner');
    expect(animator.running).toBe(false);
    expect(fs.existsSync(log)).toBe(false);
    await animator.dispose();
  });

  it('rejects a refused instruction but keeps the animator usable', async () => {
    const { animator } = fakeAnimator('error');
    await expect(animator.request({ method: 'settle', owner: 'owner', window: '7' })).rejects.toMatchObject({
      code: 'CUA_ANIMATOR_FAILED',
    });
    expect(animator.running).toBe(true);
    await animator.request({ method: 'clear', owner: 'owner' });
    await animator.dispose();
  });

  it('reports a known native diagnostic once per process', async () => {
    const { animator, errors } = fakeAnimator('diagnostic');
    await animator.request({ method: 'configure', reducedMotion: false });
    expect(errors.some((error) => (error as CuaError).code === 'CUA_ANIMATOR_DIAGNOSTIC')).toBe(true);
    await animator.dispose();
  });

  it('stops the process and rejects pending work on an unreadable reply', async () => {
    const { animator } = fakeAnimator('malformed');
    const pending = animator.request({ method: 'configure', reducedMotion: true });
    await expect(pending).rejects.toMatchObject({ code: 'CUA_ANIMATOR_EXITED' });
    expect(animator.running).toBe(false);
    await animator.dispose();
  });

  it('rejects pending work and reports an unexpected exit', async () => {
    const { animator, errors } = fakeAnimator('exit');
    const pending = animator.request({ method: 'configure', reducedMotion: true });
    await expect(pending).rejects.toMatchObject({ code: 'CUA_ANIMATOR_EXITED' });
    expect(errors.some((error) => (error as CuaError).code === 'CUA_ANIMATOR_EXITED')).toBe(true);
    expect(animator.running).toBe(false);
    await animator.dispose();
  });

  it('stops an animator that answers a point later than twice its timeout', async () => {
    const { animator } = fakeAnimator('hang-point');
    const started = Date.now();
    const pointer = { x: 1, y: 2, gesture: { kind: 'move' as const } };
    await expect(
      animator.request({ method: 'point', owner: 'owner', window: '7', pointer, timeoutMs: 40 }),
    ).rejects.toMatchObject({ code: 'CUA_ANIMATOR_EXITED' });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(animator.running).toBe(false);
    await animator.dispose();
  });
});

function makeWire(
  options: { timeoutMs?: number; screenshotTimeoutMs?: number; graceMs?: number; maxRequestBytes?: number } = {},
) {
  const sent: Array<Record<string, any>> = [];
  const failures: Error[] = [];
  const wire = new NativeWire(
    {
      send: (frame) => {
        sent.push(JSON.parse(frame.trim()) as Record<string, any>);
      },
      onFailure: (error) => {
        failures.push(error);
      },
    },
    options,
  );
  return { wire, sent, failures };
}

const clickParams = { appHandle: 'app', windowId: '7', x: 10, y: 20 };
const clickPointer = { x: 5, y: 6, gesture: { kind: 'click', count: 1, holdMs: 120 } };

afterEach(() => {
  vi.useRealTimers();
});

describe('NativeWire prepare and dispatch protocol', () => {
  it('requests a prepare frame, plays the pointer and waits for the observer before dispatching', async () => {
    const { wire, sent, failures } = makeWire();
    const seen: unknown[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const result = wire.request('click', clickParams, {
      observePrepare: async (prepare) => {
        seen.push(prepare);
        await gate;
      },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: 'click', params: clickParams, prepare: true });
    const id = String(sent[0].id);
    wire.receive({ type: 'prepare', requestId: id, wait: true, pointer: clickPointer });
    expect(seen).toEqual([{ pointer: clickPointer }]);
    await Promise.resolve();
    await Promise.resolve();
    expect(sent).toHaveLength(1);
    release();
    await gate;
    await Promise.resolve();
    await Promise.resolve();
    expect(sent[1]).toEqual({ type: 'dispatch', id });
    wire.receive({ id, result: { dispatched: true } });
    await expect(result).resolves.toEqual({ dispatched: true });
    expect(failures).toEqual([]);
  });

  it('still plays the pointer for wait:false but never sends dispatch', async () => {
    const { wire, sent } = makeWire();
    const seen: unknown[] = [];
    const result = wire.request('mouseMove', clickParams, {
      observePrepare: (prepare) => {
        seen.push(prepare);
        return Promise.resolve();
      },
    });
    const id = String(sent[0].id);
    wire.receive({ type: 'prepare', requestId: id, wait: false, pointer: clickPointer });
    wire.receive({ id, result: { dispatched: true } });
    await expect(result).resolves.toEqual({ dispatched: true });
    expect(seen).toEqual([{ pointer: clickPointer }]);
    expect(sent.some((frame) => frame.type === 'dispatch')).toBe(false);
  });

  it('omits prepare for a request without an observer and fails on an unsolicited prepare frame', async () => {
    const { wire, sent, failures } = makeWire();
    const result = wire.request('listWindows', { appHandle: 'app' });
    expect(sent[0].prepare).toBeUndefined();
    wire.receive({ type: 'prepare', requestId: String(sent[0].id), wait: true });
    await expect(result).rejects.toMatchObject({ code: 'NATIVE_PROTOCOL' });
    expect(failures).toHaveLength(1);
    expect(wire.closed).toBe(true);
  });

  it('rejects invalid prepare frames and mismatched replies', async () => {
    const first = makeWire();
    const pending = first.wire.request('click', clickParams, { observePrepare: () => Promise.resolve() });
    first.wire.receive({
      type: 'prepare',
      requestId: String(first.sent[0].id),
      wait: true,
      pointer: { x: 'no', y: 1 },
    });
    await expect(pending).rejects.toMatchObject({ code: 'NATIVE_PROTOCOL' });

    const second = makeWire();
    const other = second.wire.request('listWindows', { appHandle: 'app' });
    second.wire.receive({ id: 'someone-else', result: [] });
    await expect(other).rejects.toMatchObject({ code: 'NATIVE_PROTOCOL' });
  });

  it('keeps an error reply as a native refusal and allows the next request', async () => {
    const { wire, sent, failures } = makeWire();
    const first = wire.request('click', clickParams);
    wire.receive({ id: String(sent[0].id), error: { code: 'WINDOW_CHANGED', message: 'The window changed' } });
    await expect(first).rejects.toMatchObject({ code: 'WINDOW_CHANGED' });
    expect(failures).toEqual([]);
    const second = wire.request('listWindows', { appHandle: 'app' });
    expect(sent).toHaveLength(2);
    wire.receive({ id: String(sent[1].id), result: [] });
    await expect(second).resolves.toEqual([]);
    expect(wire.closed).toBe(false);
  });

  it('rejects concurrent requests as NATIVE_BUSY and enforces the request byte limit', async () => {
    const { wire, sent } = makeWire({ maxRequestBytes: 512 });
    const first = wire.request('listWindows', { appHandle: 'app' });
    await expect(wire.request('listWindows', { appHandle: 'app' })).rejects.toMatchObject({ code: 'NATIVE_BUSY' });
    wire.receive({ id: String(sent[0].id), result: [] });
    await expect(first).resolves.toEqual([]);

    const huge = makeWire({ maxRequestBytes: 64 });
    await expect(huge.wire.request('typeText', { appHandle: 'app', text: 'x'.repeat(200) })).rejects.toMatchObject({
      code: 'NATIVE_REQUEST_LIMIT',
    });
    expect(huge.sent).toHaveLength(0);
  });

  it('sends cancel on the deadline, keeps the connection when acknowledged, and rejects with NATIVE_TIMEOUT', async () => {
    vi.useFakeTimers();
    const { wire, sent, failures } = makeWire({ timeoutMs: 1000, graceMs: 5000 });
    const pending = wire.request('listWindows', { appHandle: 'app' });
    const rejection = pending.then(
      () => {
        throw new Error('request unexpectedly resolved');
      },
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(1001);
    const id = String(sent[0].id);
    expect(sent[1]).toEqual({ type: 'cancel', id });
    wire.receive({ id, error: { code: 'NATIVE_CANCELLED', message: 'cancelled' } });
    expect(await rejection).toMatchObject({ code: 'NATIVE_TIMEOUT' });
    expect(failures).toEqual([]);
    const next = wire.request('listWindows', { appHandle: 'app' });
    expect(sent.filter((frame) => frame.method === 'listWindows')).toHaveLength(2);
    wire.receive({ id: String(sent.at(-1)!.id), result: [] });
    await expect(next).resolves.toEqual([]);
  });

  it('invalidates the connection when cancellation is not acknowledged within the grace period', async () => {
    vi.useFakeTimers();
    const { wire, sent, failures } = makeWire({ timeoutMs: 1000, graceMs: 5000 });
    const pending = wire.request('listWindows', { appHandle: 'app' });
    const rejection = pending.then(
      () => {
        throw new Error('request unexpectedly resolved');
      },
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(1001);
    expect(sent[1]).toEqual({ type: 'cancel', id: String(sent[0].id) });
    await vi.advanceTimersByTimeAsync(5001);
    expect(await rejection).toMatchObject({ code: 'NATIVE_CLEANUP' });
    expect(failures[0]).toMatchObject({ code: 'NATIVE_CLEANUP' });
    expect(wire.closed).toBe(true);
    await expect(wire.request('listWindows', { appHandle: 'app' })).rejects.toMatchObject({ code: 'NATIVE_CLEANUP' });
    expect(sent).toHaveLength(2);
  });

  it('cancels an in-flight request on AbortSignal and never sends an already-aborted one', async () => {
    const { wire, sent, failures } = makeWire();
    const controller = new AbortController();
    const pending = wire.request('listWindows', { appHandle: 'app' }, { signal: controller.signal });
    controller.abort();
    expect(sent[1]).toEqual({ type: 'cancel', id: String(sent[0].id) });
    wire.receive({ id: String(sent[0].id), error: { code: 'NATIVE_CANCELLED', message: 'cancelled' } });
    await expect(pending).rejects.toMatchObject({ code: 'NATIVE_CANCELLED' });
    expect(failures).toEqual([]);

    const before = sent.length;
    await expect(
      wire.request('listWindows', { appHandle: 'app' }, { signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ code: 'NATIVE_CANCELLED' });
    expect(sent).toHaveLength(before);
  });

  it('uses the screenshot deadline for screenshot requests', async () => {
    vi.useFakeTimers();
    const { wire, sent } = makeWire({ timeoutMs: 60_000, screenshotTimeoutMs: 100, graceMs: 5000 });
    const pending = wire.request('screenshot', { appHandle: 'app', windowId: '7' });
    const rejection = pending.then(
      () => {
        throw new Error('request unexpectedly resolved');
      },
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(101);
    expect(sent[1]).toEqual({ type: 'cancel', id: String(sent[0].id) });
    wire.receive({ id: String(sent[0].id), error: { code: 'NATIVE_CANCELLED', message: 'cancelled' } });
    expect(await rejection).toMatchObject({ code: 'NATIVE_TIMEOUT' });
  });

  it('treats a NATIVE_RESPONSE_LIMIT reply as a connection failure', async () => {
    const { wire, sent, failures } = makeWire();
    const pending = wire.request('listWindows', { appHandle: 'app' });
    wire.receive({ id: String(sent[0].id), error: { code: 'NATIVE_RESPONSE_LIMIT', message: 'too large' } });
    await expect(pending).rejects.toMatchObject({ code: 'NATIVE_RESPONSE_LIMIT' });
    expect(failures).toHaveLength(1);
    expect(wire.closed).toBe(true);
  });
});

describe('Animator message type surface', () => {
  it('accepts every DSH animator message variant', () => {
    const messages: AnimatorMessage[] = [
      { method: 'configure', reducedMotion: false },
      { method: 'point', owner: 'o', window: '1', pointer: { x: 0, y: 0, gesture: { kind: 'move' } }, timeoutMs: 10 },
      { method: 'settle', owner: 'o', window: '1' },
      { method: 'clear', owner: 'o' },
    ];
    expect(messages).toHaveLength(4);
    const result: Json = { id: 1 };
    expect(result).toEqual({ id: 1 });
  });
});
