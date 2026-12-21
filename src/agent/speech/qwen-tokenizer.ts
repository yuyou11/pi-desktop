/**
 * Minimal Qwen2 byte-level BPE tokenizer for Qwen3-ASR's prompt and output.
 *
 * The exported tokenizer directory ships vocab.json + merges.txt (no
 * tokenizer.json), which transformers.js cannot load directly, so we implement
 * the small byte-level BPE used by the Qwen2 tokenizer here.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SPECIAL_TOKEN_PATTERN = /^\|?<\|.*\|>$/;
const PRETOKENIZE =
  /'s|'t|'re|'ve|'m|'ll|'d| ?\p{L}+| ?\p{N}+| ?[^\s\p{L}\p{N}]+|\s+(?!\S)|\s+/gu;

function buildByteMaps(): { encode: Map<number, string>; decode: Map<string, number> } {
  const bytes: number[] = [];
  const chars: number[] = [];
  for (let b = 33; b <= 126; b += 1) {
    bytes.push(b);
    chars.push(b);
  }
  for (let b = 161; b <= 172; b += 1) {
    bytes.push(b);
    chars.push(b);
  }
  for (let b = 174; b <= 255; b += 1) {
    bytes.push(b);
    chars.push(b);
  }
  const seen = new Set(bytes);
  let extra = 0;
  for (let b = 0; b < 256; b += 1) {
    if (!seen.has(b)) {
      bytes.push(b);
      chars.push(256 + extra);
      extra += 1;
    }
  }
  const encode = new Map<number, string>();
  const decode = new Map<string, number>();
  for (let i = 0; i < bytes.length; i += 1) {
    const ch = String.fromCharCode(chars[i]);
    encode.set(bytes[i], ch);
    decode.set(ch, bytes[i]);
  }
  return { encode, decode };
}

const BYTE_MAPS = buildByteMaps();

interface AddedToken {
  content: string;
}

interface TokenizerConfig {
  added_tokens_decoder?: Record<string, AddedToken>;
}

export class QwenTokenizer {
  private readonly vocab: Record<string, number>;
  private readonly idToToken = new Map<number, string>();
  private readonly merges = new Map<string, number>();

  constructor(dir: string) {
    this.vocab = JSON.parse(readFileSync(join(dir, 'vocab.json'), 'utf8')) as Record<string, number>;
    for (const [token, id] of Object.entries(this.vocab)) this.idToToken.set(id, token);
    const config = JSON.parse(readFileSync(join(dir, 'tokenizer_config.json'), 'utf8')) as TokenizerConfig;
    for (const [idString, item] of Object.entries(config.added_tokens_decoder ?? {})) {
      const id = Number(idString);
      if (item && typeof item.content === 'string') {
        this.vocab[item.content] = id;
        this.idToToken.set(id, item.content);
      }
    }
    let rank = 0;
    for (const line of readFileSync(join(dir, 'merges.txt'), 'utf8').split(/\r?\n/)) {
      if (!line || line.startsWith('#')) continue;
      const parts = line.split(' ');
      if (parts.length !== 2) continue;
      this.merges.set(`${parts[0]}\u0000${parts[1]}`, rank);
      rank += 1;
    }
  }

  private bpe(piece: string): string[] {
    let word = [...piece];
    while (word.length > 1) {
      let bestRank = Infinity;
      let bestIndex = -1;
      for (let i = 0; i < word.length - 1; i += 1) {
        const rank = this.merges.get(`${word[i]}\u0000${word[i + 1]}`);
        if (rank !== undefined && rank < bestRank) {
          bestRank = rank;
          bestIndex = i;
        }
      }
      if (bestIndex < 0) break;
      const first = word[bestIndex];
      const second = word[bestIndex + 1];
      const merged = first + second;
      const out: string[] = [];
      for (let i = 0; i < word.length; ) {
        if (i < word.length - 1 && word[i] === first && word[i + 1] === second) {
          out.push(merged);
          i += 2;
        } else {
          out.push(word[i]);
          i += 1;
        }
      }
      word = out;
    }
    return word;
  }

  encode(text: string): number[] {
    const ids: number[] = [];
    for (const match of text.matchAll(PRETOKENIZE)) {
      const piece = match[0];
      let tokens = '';
      for (const byte of Buffer.from(piece, 'utf8')) tokens += BYTE_MAPS.encode.get(byte);
      for (const token of this.bpe(tokens)) {
        const id = this.vocab[token];
        if (id === undefined) throw new Error(`Unknown token piece: ${JSON.stringify(token)}`);
        ids.push(id);
      }
    }
    return ids;
  }

  decode(ids: readonly number[]): string {
    const bytes: number[] = [];
    for (const id of ids) {
      const token = this.idToToken.get(id);
      if (token === undefined) continue;
      if (token.startsWith('<|') && token.endsWith('|>')) continue;
      for (const ch of token) {
        const byte = BYTE_MAPS.decode.get(ch);
        if (byte !== undefined) bytes.push(byte);
      }
    }
    return new TextDecoder('utf-8').decode(Uint8Array.from(bytes));
  }

  tokenId(token: string): number {
    const id = this.vocab[token];
    return id === undefined ? -1 : id;
  }
}

export function isSpecialToken(token: string): boolean {
  return SPECIAL_TOKEN_PATTERN.test(token);
}
