# Windows Computer Use helper and animator

`win-x64/` holds two unmodified, Authenticode-signed Windows x64 payloads copied from the
official DeepSeek Harness installation (`dsh` 0.3.0-rc.4):

- `dsh-cua-windows.exe` and its dependencies — from
  [`@deepseek-ai/dsh-cua-windows`](https://www.npmjs.com/package/@deepseek-ai/dsh-cua-windows).
  Package metadata is kept in `upstream-package.json`.
- `dsh-cua-animator.exe` and its dependencies — from
  [`@deepseek-ai/dsh-cua-animations`](https://www.npmjs.com/package/@deepseek-ai/dsh-cua-animations).
  Package metadata is kept in `upstream-package-animator.json`.

Both packages' MIT license is in [LICENSE](LICENSE) (Copyright (c) 2026 DeepSeek).

The helper is launched by the built-in Computer Use MCP server. The animator is launched by the same
MCP server on demand and draws the operated window's cobalt border plus the pointer, click and drag
feedback that plays before pointer input is posted; the server only sends its
`configure` / `point` / `settle` / `clear` instructions. `.pdb` debug symbols are omitted from this
copy. The TypeScript host code under `src/agent/computer-use/` was adapted from the same
MIT-licensed DSH packages; see [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
