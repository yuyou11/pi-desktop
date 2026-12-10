// A local file address written in a reply: an absolute POSIX path, a `~/…` path, or a Windows drive
// path. Addresses become links (see `remarkLocalPaths`); clicking one is handled by the app, not the
// browser, so a plain path in prose is always a shortcut to the file on disk.

/** ReactMarkdown needs the scheme passed through its URL transform; the click handler does the rest. */
export const PATH_SCHEME = 'pi-path:';

/**
 * The address itself. It must end in a file extension, so ordinary slashes stay text. The lookbehind
 * keeps it out of words and URLs (`https://…` has a `:` before its slashes); the lookahead leaves
 * `file.ts:12` to the file-reference links, which open the file at that line in the app.
 */
const BODY = String.raw`(?:~[\\/]|[\\/]|[A-Za-z]:[\\/])(?:[\p{L}\p{N}_.@+%\-]+[\\/])*[\p{L}\p{N}_.@+%\-]+\.[A-Za-z0-9]{1,8}`;
const IN_TEXT = new RegExp(`(?<![\\p{L}\\p{N}_.:/\\\\+-])(${BODY})(?![:\\p{L}\\p{N}_./\\\\])`, 'gu');
/** An inline code span only becomes a link when the whole span is the address. */
const WHOLE_SPAN = new RegExp(`^${BODY}$`, 'u');

/** `\`path\`:12` is a file reference; the file-reference links open it at that line, so leave it alone. */
const LINE_SUFFIX = /^:(\d+)/;

const linkNode = (target: string) => ({
  type: 'link',
  url: PATH_SCHEME + encodeURIComponent(target),
  children: [{ type: 'text', value: target }],
});

/** Remark plugin: link local addresses in prose and in inline code, without touching links or code fences. */
export function remarkLocalPaths() {
  const visit = (node: any) => {
    if (!node.children || node.type === 'link' || node.type === 'code') return;
    const out: any[] = [];
    for (let i = 0; i < node.children.length; i += 1) {
      const child = node.children[i];
      const atLine = LINE_SUFFIX.test(node.children[i + 1]?.value ?? '');
      if (child.type === 'inlineCode' && !atLine && WHOLE_SPAN.test(child.value)) {
        out.push(linkNode(child.value));
        continue;
      }
      if (child.type !== 'text') {
        visit(child);
        out.push(child);
        continue;
      }
      let last = 0;
      for (const match of child.value.matchAll(IN_TEXT)) {
        const target = match[1];
        if (match.index! > last) out.push({ type: 'text', value: child.value.slice(last, match.index) });
        out.push(linkNode(target));
        last = match.index! + target.length;
      }
      if (last === 0) out.push(child);
      else if (last < child.value.length) out.push({ type: 'text', value: child.value.slice(last) });
    }
    node.children = out;
  };
  return (tree: any) => visit(tree);
}
