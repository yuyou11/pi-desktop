import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// The pi-remote extension is one self-contained ES module: the session hub, the remote server and the
// document extractors it reaches are bundled in; what pi supplies to every extension (its own SDK and
// typebox) stays external. splitted chunks would land in `assets/`, which the published package does not carry.
const root = resolve(__dirname, '..');
export default defineConfig({
  root,
  resolve: { alias: { '@shared': resolve(root, 'src/shared') } },
  ssr: {
    noExternal: true,
    external: [
      '@earendil-works/pi-coding-agent',
      '@earendil-works/pi-ai',
      '@earendil-works/pi-agent-core',
      '@earendil-works/pi-tui',
      'typebox',
      // The knowledge backend reaches these; they are plain npm packages the
      // published plugin declares, and native binaries must not be bundled.
      '@huggingface/transformers',
      '@napi-rs/canvas',
      'mammoth',
      'pdf-parse',
      'turndown',
    ],
  },
  build: {
    ssr: resolve(root, 'src/agent/remote/plugin.ts'),
    outDir: resolve(__dirname, 'pi-remote'),
    emptyOutDir: false,
    minify: false,
    rolldownOptions: { output: { format: 'es', entryFileNames: 'index.js', codeSplitting: false } },
  },
});
