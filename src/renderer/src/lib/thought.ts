// The tail of a thought for its collapsed row (`思考 · 文件的内容`): the thought's own last words, all
// of them when it is shorter. `Intl.Segmenter` splits both spaced and unspaced (CJK) text into words.

/** A CJK character: words are written without spaces between them. */
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;

function words(text: string): string[] {
  if (typeof Intl.Segmenter !== 'function') return text.split(/\s+/).filter(Boolean);
  return [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)]
    .filter((part) => part.isWordLike)
    .map((part) => part.segment);
}

/** The last `count` words of `text`, joined the way the text's language writes them. */
export function thoughtTail(text: string, count = 3): string {
  const tail = words(text).slice(-count);
  return tail.join(CJK.test(tail.join('')) ? '' : ' ');
}
