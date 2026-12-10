// Two adjustments to remark-math that fit how people actually write math in a chat box.
//
// `$$…$$` on one line is display math to the author, but remark-math reads it as inline math; a lone
// paragraph (or list item) holding it is promoted to a `math` node, which renders centered and scrollable.
//
// `$5 和 $10` is a pair of prices, not a formula, but the inline-math rule happily pairs the two `$`. When a
// formula opens on a digit and the closing `$` is followed by another digit, the source is put back as text.

interface Point {
  offset: number;
}

interface Positioned {
  position?: { start?: Point; end?: Point } | null;
}

interface Node extends Positioned {
  type?: string;
  value?: string;
  data?: unknown;
  children?: Node[];
}

const isDisplayDelimiter = (source: string, node: Positioned): boolean => {
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if (start === undefined || end === undefined) return false;
  return source.slice(start, start + 2) === '$$' && source.slice(end - 2, end) === '$$';
};

const isPrice = (source: string, node: Positioned): boolean => {
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if (start === undefined || end === undefined) return false;
  // `$5 … $10`: opens on a digit and closes right before one.
  return /^\d/.test(source.charAt(start + 1)) && /^\d/.test(source.charAt(end));
};

/** The `data` remark-math puts on a display formula; a converted paragraph has to match it exactly. */
const displayData = (value: string) => ({
  hName: 'pre',
  hChildren: [
    {
      type: 'element',
      tagName: 'code',
      properties: { className: ['language-math', 'math-display'] },
      children: [{ type: 'text', value }],
    },
  ],
});

export function remarkMathExtras() {
  return (tree: Node, file?: { value?: unknown } | string) => {
    const source = typeof file === 'string' ? file : String(file?.value ?? '');
    if (!source) return;

    const walk = (node: Node) => {
      const children = node.children;
      if (!Array.isArray(children)) return;
      for (let i = 0; i < children.length; i += 1) {
        const child = children[i];
        if (child.type === 'paragraph' && child.children?.length === 1) {
          const only = child.children[0];
          if (only.type === 'inlineMath' && isDisplayDelimiter(source, only)) {
            children[i] = {
              type: 'math',
              value: only.value,
              position: only.position,
              data: displayData(only.value ?? ''),
            };
            continue;
          }
        }
        if (child.type === 'inlineMath' && isPrice(source, child)) {
          const start = child.position!.start!.offset;
          const end = child.position!.end!.offset;
          children[i] = { type: 'text', value: source.slice(start, end) };
          continue;
        }
        walk(child);
      }
    };

    walk(tree);
  };
}
