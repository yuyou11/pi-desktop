/**
 * Speech-recognition child process.
 *
 * sherpa-onnx wraps its own onnxruntime; forked with ELECTRON_RUN_AS_NODE=1 it
 * gets a plain Node address space like the embedding worker. One process serves
 * one recording stream and reports the cumulative recognized text after chunks.
 */
import { join } from 'node:path';
import type { SpeechWorkerReply, SpeechWorkerRequest } from './worker-protocol';

interface State {
  id: string;
  recognizer: any;
  stream: any;
  sampleRate: number;
  lastText: string;
}

let state: State | null = null;

function send(message: SpeechWorkerReply) {
  process.send?.(message);
}

function createRecognizer(modelDir: string, sampleRate: number) {
  const sherpa: any = require('sherpa-onnx-node');
  return new sherpa.OnlineRecognizer({
    featConfig: { sampleRate, featureDim: 80 },
    modelConfig: {
      paraformer: {
        encoder: join(modelDir, 'encoder.int8.onnx'),
        decoder: join(modelDir, 'decoder.int8.onnx'),
      },
      tokens: join(modelDir, 'tokens.txt'),
      numThreads: 2,
      provider: 'cpu',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    enableEndpoint: 0,
  });
}

function resultText(recognizer: any, stream: any): string {
  while (recognizer.isReady(stream)) recognizer.decode(stream);
  return String(recognizer.getResult(stream).text ?? '');
}

function handle(message: SpeechWorkerRequest) {
  if (message.type === 'start') {
    try {
      const recognizer = createRecognizer(message.modelDir, message.sampleRate);
      const stream = recognizer.createStream();
      state = { id: message.id, recognizer, stream, sampleRate: message.sampleRate, lastText: '' };
      send({ type: 'ready', id: message.id });
    } catch (err) {
      send({ type: 'error', id: message.id, message: err instanceof Error ? err.message : String(err) });
    }
    return;
  }
  if (!state || state.id !== message.id) return;
  if (message.type === 'audio') {
    try {
      state.stream.acceptWaveform({ samples: message.samples, sampleRate: state.sampleRate });
      const text = resultText(state.recognizer, state.stream);
      if (text !== state.lastText) {
        state.lastText = text;
        send({ type: 'result', id: state.id, text });
      }
    } catch (err) {
      send({ type: 'error', id: state.id, message: err instanceof Error ? err.message : String(err) });
    }
    return;
  }
  if (message.type === 'finish') {
    try {
      state.stream.acceptWaveform({ samples: new Float32Array(0), sampleRate: state.sampleRate });
      state.stream.inputFinished();
      const text = resultText(state.recognizer, state.stream);
      send({ type: 'result', id: state.id, text, final: true });
    } catch (err) {
      send({ type: 'error', id: state.id, message: err instanceof Error ? err.message : String(err) });
    }
  }
}

process.on('message', (message: SpeechWorkerRequest) => handle(message));
process.on('disconnect', () => process.exit(0));
process.on('unhandledRejection', (err) => {
  process.stderr.write(`speech worker: ${err instanceof Error ? err.stack : String(err)}\n`);
});
