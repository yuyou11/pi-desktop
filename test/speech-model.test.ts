import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SPEECH_MODEL_APPROX_BYTES, SPEECH_MODEL_FILES } from '../src/shared/local-models';
import { SPEECH_MODEL_MIRRORS, SPEECH_MODEL_SPEC, SpeechModelManager, speechModelDir } from '../src/agent/speech/model';

describe('speech model provisioning', () => {
  it('builds download URLs for hf-mirror, Hugging Face and ModelScope', () => {
    expect(SPEECH_MODEL_MIRRORS[0]).toContain('hf-mirror.com');
    expect(SPEECH_MODEL_MIRRORS[1]).toContain('huggingface.co');
    expect(SPEECH_MODEL_MIRRORS[2]).toContain('modelscope.cn');
    expect(SPEECH_MODEL_SPEC.urlFor(SPEECH_MODEL_MIRRORS[0], 'tokens.txt')).toBe(
      'https://hf-mirror.com/csukuangfj/sherpa-onnx-streaming-paraformer-bilingual-zh-en/resolve/main/tokens.txt',
    );
    expect(SPEECH_MODEL_SPEC.urlFor(SPEECH_MODEL_MIRRORS[2], 'decoder.int8.onnx')).toBe(
      'https://www.modelscope.cn/models/pengzhendong/sherpa-onnx-streaming-paraformer-bilingual-zh-en/resolve/master/decoder.int8.onnx',
    );
  });

  it('reports every speech model file as missing before the first download', () => {
    const root = mkdtempSync(join(tmpdir(), 'pi-speech-model-'));
    try {
      const manager = new SpeechModelManager(root, { progress() {}, changed() {} });
      const status = manager.status();
      expect(status.id).toBe('speech');
      expect(status.ready).toBe(false);
      expect(status.missing).toEqual([...SPEECH_MODEL_FILES]);
      expect(status.totalBytes).toBe(SPEECH_MODEL_APPROX_BYTES);
      expect(status.dir).toBe(speechModelDir(root));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
