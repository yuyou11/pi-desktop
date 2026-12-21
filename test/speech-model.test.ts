import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SPEECH_MODEL_IDS, speechModelOption } from '../src/shared/local-models';
import { SpeechModelManager } from '../src/agent/speech/model';
import { SPEECH_MODEL_SPECS, speechModelDir } from '../src/agent/speech/models';

describe('speech model provisioning', () => {
  it('builds download URLs for the original Paraformer mirrors', () => {
    const spec = SPEECH_MODEL_SPECS['paraformer-zh-streaming'].download;
    expect(spec.mirrors[0]).toContain('hf-mirror.com');
    expect(spec.mirrors[1]).toContain('huggingface.co');
    expect(spec.mirrors[2]).toContain('modelscope.cn');
    expect(spec.urlFor(spec.mirrors[0], 'tokens.txt')).toBe(
      'https://hf-mirror.com/csukuangfj/sherpa-onnx-streaming-paraformer-bilingual-zh-en/resolve/main/tokens.txt',
    );
    expect(spec.urlFor(spec.mirrors[2], 'decoder.int8.onnx')).toBe(
      'https://www.modelscope.cn/models/pengzhendong/sherpa-onnx-streaming-paraformer-bilingual-zh-en/resolve/master/decoder.int8.onnx',
    );
  });

  it('defines model files and download URLs for all speech models', () => {
    expect(SPEECH_MODEL_IDS).toHaveLength(5);
    expect(SPEECH_MODEL_SPECS['sensevoice-small'].download.files).toEqual(
      expect.arrayContaining(['model.onnx', 'tokens.txt', 'am.mvn', 'silero_vad.onnx']),
    );
    expect(SPEECH_MODEL_SPECS['funasr-nano'].download.files).toEqual(
      expect.arrayContaining(['encoder_adaptor.onnx', 'embedding.onnx', 'llm.fp32.onnx', 'llm.fp32.data']),
    );
    expect(SPEECH_MODEL_SPECS['qwen3-asr'].download.files).toEqual(
      expect.arrayContaining(['conv_frontend.onnx', 'encoder.onnx', 'decoder.onnx', 'decoder.onnx.data']),
    );
    const qwen = SPEECH_MODEL_SPECS['qwen3-asr'].download;
    expect(qwen.urlFor(qwen.mirrors[0], 'decoder.onnx.data')).toContain('model_0.6B/decoder.onnx.data');
    const funasr = SPEECH_MODEL_SPECS['funasr-nano'].download;
    expect(funasr.urlFor(funasr.mirrors[0], 'llm.fp32.data')).toContain('llm_fp32/llm.fp32.data');
    const custom = SPEECH_MODEL_SPECS['custom-openai'].download;
    expect(custom.files).toEqual(['silero_vad.onnx']);
    expect(custom.urlFor(custom.mirrors[0], 'silero_vad.onnx')).toContain('silero_vad.onnx');
  });

  it('reports every speech model file as missing before the first download', () => {
    const root = mkdtempSync(join(tmpdir(), 'pi-speech-model-'));
    try {
      const manager = new SpeechModelManager(root, { progress() {}, changed() {} });
      for (const id of SPEECH_MODEL_IDS) {
        const status = manager.status(id);
        expect(status.id).toBe('speech');
        expect(status.speechModel).toBe(id);
        expect(status.ready).toBe(false);
        expect(status.missing).toEqual(SPEECH_MODEL_SPECS[id].download.files);
        expect(status.totalBytes).toBe(speechModelOption(id).approxBytes);
        expect(status.dir).toBe(speechModelDir(root, id));
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('deletes the downloaded files of one model and notifies listeners', () => {
    const root = mkdtempSync(join(tmpdir(), 'pi-speech-model-'));
    try {
      let changed = 0;
      const manager = new SpeechModelManager(root, { progress() {}, changed: () => (changed += 1) });
      const dir = speechModelDir(root, 'sensevoice-small');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'tokens.txt'), 'tokens');
      manager.delete('sensevoice-small');
      expect(existsSync(dir)).toBe(false);
      expect(changed).toBe(1);
      expect(manager.status('sensevoice-small').missing).toEqual(
        SPEECH_MODEL_SPECS['sensevoice-small'].download.files,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
