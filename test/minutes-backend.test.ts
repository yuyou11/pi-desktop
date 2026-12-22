import {
  closeSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MinutesManager } from '../src/agent/minutes/manager';
import { serveMinutesAudio } from '../src/main/minutes-audio';
import type { MinutesRecording } from '../src/shared/minutes';

let roots: string[] = [];
const tempRoot = () => {
  const root = mkdtempSync(join(tmpdir(), 'pi-minutes-'));
  roots.push(root);
  return root;
};

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots = [];
});

function installFakeSpeechModel(root: string) {
  const dir = join(root, 'speech', 'models', 'paraformer-zh-streaming');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'tokens.txt'), 'x'.repeat(2048));
  for (const file of ['encoder.int8.onnx', 'decoder.int8.onnx']) {
    const fd = openSync(join(dir, file), 'w');
    ftruncateSync(fd, 51 * 1024 * 1024);
    closeSync(fd);
  }
}

function fakeWorker(root: string): string {
  const file = join(root, 'fake-speech-worker.mjs');
  writeFileSync(
    file,
    `
let text = '';
process.on('message', (msg) => {
  if (msg.type === 'start') process.send({ type: 'ready', id: msg.id });
  else if (msg.type === 'audio') {
    text += 'a';
    process.send({ type: 'result', id: msg.id, text });
  } else if (msg.type === 'finish') {
    process.send({ type: 'result', id: msg.id, text: text + '!', final: true });
  }
});
process.on('disconnect', () => process.exit(0));
`,
  );
  return file;
}

async function until(check: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('condition not met');
}

describe('minutes manager', () => {
  it('refuses to start before the speech model is downloaded', () => {
    const root = tempRoot();
    const manager = new MinutesManager(root, { update() {}, changed() {} });
    expect(() => manager.start()).toThrow(/not downloaded/);
  });

  it('writes a WAV, streams worker results, pauses/resumes and persists the saved record', async () => {
    const root = tempRoot();
    installFakeSpeechModel(root);
    const updates: MinutesRecording[] = [];
    let changed = 0;
    const manager = new MinutesManager(
      root,
      {
        update: (recording) => updates.push(recording),
        changed: () => (changed += 1),
      },
      fakeWorker(root),
    );
    const rec = manager.start();
    expect(rec.status).toBe('recording');
    const pcm = Buffer.alloc(19200, 0).toString('base64');
    manager.appendAudio(rec.id, pcm);
    await until(() => updates.some((item) => item.text === 'a'));
    expect(manager.pause(rec.id).status).toBe('paused');
    expect(manager.resume(rec.id).status).toBe('recording');
    const saved = await manager.stop(rec.id);
    expect(saved.status).toBe('saved');
    expect(saved.text).toBe('a!');
    expect(saved.endedAt).not.toBeNull();

    const wav = join(root, 'minutes', rec.id, 'audio.wav');
    const audio = readFileSync(wav);
    expect(audio.subarray(0, 4).toString()).toBe('RIFF');
    expect(audio.readUInt32LE(40)).toBe(19200);
    expect(statSync(wav).size).toBe(44 + 19200);
    expect(changed).toBeGreaterThan(0);

    const reopened = new MinutesManager(root, { update() {}, changed() {} });
    expect(reopened.list()[0]).toMatchObject({ id: rec.id, status: 'saved', text: 'a!' });
  });

  it('renames and removes saved recordings, and refuses to remove the active one', async () => {
    const root = tempRoot();
    installFakeSpeechModel(root);
    let changed = 0;
    const manager = new MinutesManager(
      root,
      {
        update() {},
        changed: () => (changed += 1),
      },
      fakeWorker(root),
    );
    const rec = manager.start();
    expect(() => manager.remove(rec.id)).toThrow(/Stop the recording/);
    expect(() => manager.rename(rec.id, '   ')).toThrow(/cannot be empty/);
    expect(manager.rename(rec.id, '  Weekly sync  ').title).toBe('Weekly sync');
    const saved = await manager.stop(rec.id);
    expect(saved.title).toBe('Weekly sync');

    const reopened = new MinutesManager(root, { update() {}, changed() {} });
    expect(reopened.list()[0]?.title).toBe('Weekly sync');

    const before = changed;
    manager.remove(rec.id);
    expect(manager.list()).toHaveLength(0);
    expect(existsSync(join(root, 'minutes', rec.id))).toBe(false);
    expect(changed).toBeGreaterThan(before);
  });

  it('edits the transcript of a saved recording and refuses unfinished ones', async () => {
    const root = tempRoot();
    installFakeSpeechModel(root);
    const manager = new MinutesManager(root, { update() {}, changed() {} }, fakeWorker(root));
    const rec = manager.start();
    expect(() => manager.updateText(rec.id, 'x')).toThrow(/Finish the recording/);
    expect(() => manager.setSummary(rec.id, 'summary')).toThrow(/Finish the recording/);
    await manager.stop(rec.id);
    const edited = manager.updateText(rec.id, 'Corrected transcript');
    expect(edited.text).toBe('Corrected transcript');
    const reopened = new MinutesManager(root, { update() {}, changed() {} });
    expect(reopened.list()[0]?.text).toBe('Corrected transcript');
  });

  it('stores an AI summary separately from the transcript and persists regenerated summaries', async () => {
    const root = tempRoot();
    installFakeSpeechModel(root);
    let changed = 0;
    const manager = new MinutesManager(root, { update() {}, changed: () => (changed += 1) }, fakeWorker(root));
    const rec = manager.start();
    await manager.stop(rec.id);
    const first = manager.setSummary(rec.id, '  First summary  ');
    expect(first.summary).toBe('First summary');
    expect(() => manager.setSummary(rec.id, '   ')).toThrow(/cannot be empty/);
    const edited = manager.updateText(rec.id, 'New source transcript');
    expect(edited.summary).toBe('First summary');
    expect(changed).toBeGreaterThan(0);

    const second = manager.setSummary(rec.id, 'Second summary');
    expect(second.summary).toBe('Second summary');
    const reopened = new MinutesManager(root, { update() {}, changed() {} });
    expect(reopened.get(rec.id)).toMatchObject({
      text: 'New source transcript',
      summary: 'Second summary',
    });
  });

  it('serves recorded WAV bytes with byte ranges', async () => {
    const root = tempRoot();
    const dir = join(root, 'minutes', 'min_test1');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'audio.wav'), Buffer.from('0123456789'));
    const response = await serveMinutesAudio(
      new Request('pidesk-minutes://min_test1/audio.wav', { headers: { range: 'bytes=2-5' } }),
      root,
    );
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 2-5/10');
    expect(await response.text()).toBe('2345');
    const missing = await serveMinutesAudio(new Request('pidesk-minutes://min_missing/audio.wav'), root);
    expect(missing.status).toBe(404);
  });
});
