import { useLocale, useT } from '@/lib/i18n';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import type { PluggableList } from 'unified';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { createAnimatePlugin } from 'streamdown';
import 'katex/dist/katex.min.css';
import 'streamdown/styles.css';
import { CheckIcon, ChevronRightIcon, CopyIcon } from 'lucide-react';
import { ConversationLink } from './ConversationLink';
import { call } from '@/lib/api';
import { highlight, langOfFence } from '@/lib/highlight';
import { PATH_SCHEME, remarkLocalPaths } from '@/lib/local-path-links';
import { splitMarkdown } from '@/lib/markdown-blocks';
import { getMarkdownSnapshot, markdownSnapshotKey, putMarkdownSnapshot } from '@/lib/markdown-snapshot';
import { writeMarkdownSnapshots } from '@/lib/markdown-snapshot-store';
import { remarkMathExtras } from '@/lib/remark-math-extras';
import { remarkTrimAutolinks } from '@/lib/remark-autolink';
import { useStreamedText } from '@/lib/use-streamed-text';
import { cn } from '@/lib/utils';
import { openFileRef, openLocalPath } from '@/store/actions';
import { MermaidBlock } from './MermaidBlock';

// Paths may contain non-ASCII names (e.g. 收件箱整理.md:1) and extensions with digits (mp3, m4a).
const FILE_REF =
  /((?:~[\\/]|\/|[A-Za-z]:[\\/])?(?:[\p{L}\p{N}_.-]+[\\/])*[\p{L}\p{N}_.-]+\.[a-z][a-z0-9]{0,4}):(\d+)/gu;
// The same path with no `:line`, for inline code whose `:line` follows outside the backticks.
const FILE_NAME = /^(?:[\p{L}\p{N}_.-]+\/)*[\p{L}\p{N}_.-]+\.[a-z][a-z0-9]{0,4}$/u;
const LINE_SUFFIX = /^:(\d+)/;
// A bare relative path in inline code needs a directory part: `package.json` or `console.log` alone are too ambiguous to link.
const BARE_PATH = /^(?:[\p{L}\p{N}_.-]+\/)+[\p{L}\p{N}_.-]+\.[a-z][a-z0-9]{0,4}$/u;
const FILE_SCHEME = 'pi-file:';

/** remark plugin: `path/to/file.ts:12` becomes a link that opens the file at that line. */
function remarkFileRefs() {
  const visit = (node: any) => {
    if (!node.children || node.type === 'link' || node.type === 'code') return;
    const out: any[] = [];
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i];
      if (child.type === 'inlineCode') {
        // `name.mp3`:1 — the line number sits outside the backticks.
        const next = node.children[i + 1];
        const line = next?.type === 'text' ? LINE_SUFFIX.exec(next.value) : null;
        if (line && FILE_NAME.test(child.value)) {
          out.push({ type: 'link', url: `${FILE_SCHEME}${child.value}:${line[1]}`, children: [child] });
          next.value = next.value.slice(line[0].length);
          continue;
        }
        FILE_REF.lastIndex = 0;
        const m = FILE_REF.exec(child.value);
        if (m && m[0] === child.value)
          out.push({ type: 'link', url: `${FILE_SCHEME}${m[1]}:${m[2]}`, children: [child] });
        else if (BARE_PATH.test(child.value))
          out.push({ type: 'link', url: `${FILE_SCHEME}${child.value}:0`, children: [child] });
        else out.push(child);
        continue;
      }
      if (child.type !== 'text') {
        visit(child);
        out.push(child);
        continue;
      }
      let last = 0;
      FILE_REF.lastIndex = 0;
      for (const m of child.value.matchAll(FILE_REF)) {
        if (m.index! > last) out.push({ type: 'text', value: child.value.slice(last, m.index) });
        out.push({ type: 'link', url: `${FILE_SCHEME}${m[1]}:${m[2]}`, children: [{ type: 'text', value: m[0] }] });
        last = m.index! + m[0].length;
      }
      if (last === 0) out.push(child);
      else if (last < child.value.length) out.push({ type: 'text', value: child.value.slice(last) });
    }
    node.children = out;
  };
  return (tree: any) => visit(tree);
}

/** `flush`: for a code block that is already inside a bordered panel (tool output): it draws only the separator above itself. */
/** `collapsible` starts the block folded to its header; the header toggles it. */
export function CodeBlock({
  lang,
  code,
  extra,
  flush,
  collapsible,
}: {
  lang: string;
  code: string;
  extra?: ReactNode;
  flush?: boolean;
  collapsible?: boolean;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(!collapsible);
  const copy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
  };
  return (
    <div
      data-md-code
      className={cn('bg-code', flush ? 'border-t first:border-t-0' : 'my-2 overflow-hidden rounded-lg border')}
    >
      <div
        className={cn('flex items-center justify-between px-3 py-1 text-xs text-muted-foreground', open && 'border-b')}
      >
        {collapsible ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="flex items-center gap-1 font-mono hover:text-foreground"
          >
            <ChevronRightIcon className={cn('size-3 transition-transform', open && 'rotate-90')} />
            {lang || 'text'}
          </button>
        ) : (
          <span className="font-mono">{lang || 'text'}</span>
        )}
        <div className="flex items-center gap-1">
          {extra}
          <button
            data-md-copy
            onClick={copy}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-accent hover:text-foreground"
          >
            {copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
            <span data-md-copy-label>{t(copied ? 'md.copied' : 'md.copy')}</span>
          </button>
        </div>
      </div>
      {open && (
        <pre
          className={cn(
            'overflow-x-auto px-3 py-2.5 font-mono text-[12.5px] leading-relaxed',
            flush && 'max-h-80 overflow-y-auto',
          )}
        >
          <code dangerouslySetInnerHTML={{ __html: highlight(code, langOfFence(lang)) }} />
        </pre>
      )}
    </div>
  );
}

const components: Components = {
  a: markdownLink(),
  pre({ children }) {
    const code = (children as any)?.props;
    const lang = /language-([\w+-]+)/.exec(code?.className ?? '')?.[1] ?? '';
    const text = String(code?.children ?? '').replace(/\n$/, '');
    if (lang !== 'mermaid') return <CodeBlock lang={lang} code={text} />;
    return <MermaidBlock code={text} fallback={(extra) => <CodeBlock lang={lang} code={text} extra={extra} />} />;
  },
  table({ children }) {
    return (
      <div className="overflow-x-auto">
        <table>{children}</table>
      </div>
    );
  },
};

function markdownLink(sid?: string): Components['a'] {
  return function Link({ href, children }) {
    const t = useT();
    if (href?.startsWith(PATH_SCHEME)) {
      let target = href.slice(PATH_SCHEME.length);
      try {
        target = decodeURIComponent(target);
      } catch {
        /* not encoded after all */
      }
      return (
        <button
          type="button"
          title={t('md.openPathTip')}
          data-md-path={target}
          className="text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
          onClick={(event) => void openLocalPath(target, event.ctrlKey || event.metaKey ? 'with' : 'folder')}
        >
          {children}
        </button>
      );
    }
    if (href?.startsWith(FILE_SCHEME)) {
      // Markdown percent-encodes non-ASCII characters in a link target (下午好 → %E4%B8%8B…).
      let ref = href.slice(FILE_SCHEME.length);
      try {
        ref = decodeURIComponent(ref);
      } catch {
        /* not encoded after all */
      }
      const at = ref.lastIndexOf(':');
      return (
        <button
          type="button"
          data-md-file={ref}
          className="text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
          onClick={() => void openFileRef(ref.slice(0, at), Number(ref.slice(at + 1)))}
        >
          {children}
        </button>
      );
    }
    return (
      <ConversationLink href={href} sid={sid}>
        {children}
      </ConversationLink>
    );
  };
}

const urlTransform = (url: string) =>
  url.startsWith(FILE_SCHEME) || url.startsWith(PATH_SCHEME) ? url : defaultUrlTransform(url);

function relativeImagePath(src: string) {
  try {
    const path = decodeURIComponent(src);
    return path && !/^(?:[/\\]|[a-z][a-z\d+.-]*:)/i.test(path) ? path : null;
  } catch {
    return null;
  }
}

function SessionMarkdownImage({ sid, path, alt, title }: { sid: string; path: string; alt: string; title?: string }) {
  const t = useT();
  const [src, setSrc] = useState<string | null>();
  useEffect(() => {
    let active = true;
    call('sessions:readImage', sid, path).then(
      (image) => {
        if (active) setSrc(image?.src ?? null);
      },
      () => {
        if (active) setSrc(null);
      },
    );
    return () => {
      active = false;
    };
  }, [sid, path]);

  if (src === undefined) return null;
  if (!src)
    return <span className="text-sm text-muted-foreground">{t('md.imageUnavailable', { name: alt || path })}</span>;
  return <img src={src} alt={alt} title={title} className="max-w-full rounded-md" onError={() => setSrc(null)} />;
}

/** New characters appear left to right with a short stagger; Chinese has no spaces, so it splits by character. */
const FADE = { animation: 'write', duration: 400, easing: 'ease-out', sep: 'char', stagger: 12 } as const;

const REMARK_PLUGINS: PluggableList = [
  remarkGfm,
  remarkMath,
  remarkMathExtras,
  remarkTrimAutolinks,
  remarkLocalPaths,
  remarkFileRefs,
];

/** KaTeX renders every formula it is given; an unknown command or unbalanced brace must not blank the reply. */
const KATEX_PLUGINS: PluggableList = [[rehypeKatex, { strict: false }]];

/**
 * remark-math tags formulas with `math-inline`/`math-display`, and rehype-katex finds them by that class.
 * The tag is renamed to `math` first so the streamed-text animation skips the formula: wrapping its
 * characters in animated spans would both distort KaTeX's layout and spend the fade schedule on them.
 */
function rehypeMathTag() {
  const mark = (node: any, parent?: any) => {
    if (node.type === 'element' && node.tagName !== 'math') {
      const classes = node.properties?.className;
      // A fenced math block is a `<pre><code>` that rehype-katex replaces as a whole; the animation skips
      // it because of the `<pre>` anyway.
      const fenced = node.tagName === 'code' && parent?.tagName === 'pre';
      if (!fenced && Array.isArray(classes) && (classes.includes('math-inline') || classes.includes('math-display')))
        node.tagName = 'math';
    }
    for (const child of node.children ?? []) mark(child, node);
  };
  return (tree: any) => mark(tree);
}

/**
 * A settled message keeps the HTML it rendered. The key covers content, renderer revision, theme,
 * fonts and locale; streaming text never reads or writes a snapshot.
 */
function useMarkdownSnapshot(text: string, animate: boolean | undefined, sessionId?: string, cacheable = true) {
  const locale = useLocale();
  const key = useMemo(
    () => (animate || !cacheable ? null : markdownSnapshotKey(text, sessionId, locale)),
    [text, animate, sessionId, locale, cacheable],
  );
  const html = useMemo(() => getMarkdownSnapshot(key), [key]);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!key || html !== null) return;
    const el = ref.current;
    if (!el) return;
    let cancelled = false;
    const capture = () => {
      // Images, diagrams and other live widgets are not self-contained: replaying their markup would
      // bring back dead object URLs or an empty diagram frame.
      if (cancelled || !el.isConnected) return;
      if (el.querySelector('img,[data-md-uncacheable]')) return;
      if (/!\[[^\]]*\]\(|```mermaid/.test(text)) return;
      const html = el.innerHTML;
      putMarkdownSnapshot(key, html);
      writeMarkdownSnapshots([{ key, html }]);
    };
    const handle =
      typeof window.requestIdleCallback === 'function'
        ? window.requestIdleCallback(capture, { timeout: 800 })
        : window.setTimeout(capture, 120);
    return () => {
      cancelled = true;
      if (typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(handle);
      else window.clearTimeout(handle);
    };
  }, [key, html, text]);
  return { key, html, ref };
}

interface MarkdownProps {
  text: string;
  className?: string;
  children?: ReactNode;
  animate?: boolean;
  sessionId?: string;
}

/** The parsed text without its wrapper, so a long reply can render one of these per block. */
const MarkdownBody = memo(function MarkdownBody({
  text,
  components,
  animate,
}: {
  text: string;
  components: Components;
  animate?: boolean;
}) {
  // The plugin remembers how much text was already shown, so it lives as long as this body.
  const fade = useMemo(() => (animate ? createAnimatePlugin(FADE) : null), [animate]);
  const rehypePlugins = useMemo<PluggableList>(() => {
    const list: PluggableList = [rehypeMathTag];
    if (fade) list.push(fade.rehypePlugin);
    return list.concat(KATEX_PLUGINS);
  }, [fade]);
  useLayoutEffect(() => fade?.commit());
  return (
    <ReactMarkdown
      remarkPlugins={REMARK_PLUGINS}
      rehypePlugins={rehypePlugins}
      components={components}
      urlTransform={urlTransform}
    >
      {text}
    </ReactMarkdown>
  );
});

function useMarkdownComponents(sessionId?: string) {
  return useMemo<Components>(() => {
    if (!sessionId) return components;
    return {
      ...components,
      a: markdownLink(sessionId),
      img({ src, alt = '', title }) {
        const path = typeof src === 'string' ? relativeImagePath(src) : null;
        if (path) return <SessionMarkdownImage key={path} sid={sessionId} path={path} alt={alt} title={title} />;
        return <img src={src || undefined} alt={alt} title={title} />;
      },
    };
  }, [sessionId]);
}

/** `animate`: fade in newly arrived text (the reply is still streaming). */
export const Markdown = memo(function Markdown({ text, className, children, animate, sessionId }: MarkdownProps) {
  const markdownComponents = useMarkdownComponents(sessionId);
  const { html, ref } = useMarkdownSnapshot(text, animate, sessionId, !children);
  if (html !== null)
    return <div className={cn('prose-chat', className)} data-md-snapshot dangerouslySetInnerHTML={{ __html: html }} />;
  return (
    <div ref={ref} className={cn('prose-chat', className)}>
      <MarkdownBody text={text} components={markdownComponents} animate={animate} />
      {children}
    </div>
  );
});

/**
 * A reply that is still growing: the text is coalesced to a few updates per second and rendered as
 * blocks, so only the last block is parsed again while the answer streams (see `splitMarkdown`).
 */
export const MarkdownBlocks = memo(function MarkdownBlocks({
  text,
  className,
  children,
  animate,
  sessionId,
}: MarkdownProps) {
  const markdownComponents = useMarkdownComponents(sessionId);
  const { html, ref } = useMarkdownSnapshot(text, animate, sessionId, !children);
  const shown = useStreamedText(text, !!animate);
  const blocks = useMemo(() => splitMarkdown(shown), [shown]);
  const last = blocks.length - 1;
  if (html !== null)
    return <div className={cn('prose-chat', className)} data-md-snapshot dangerouslySetInnerHTML={{ __html: html }} />;
  return (
    <div ref={ref} className={cn('prose-chat', className)}>
      {blocks.map((block, i) => (
        <MarkdownBody key={i} text={block} components={markdownComponents} animate={!!animate && i === last} />
      ))}
      {children}
    </div>
  );
});
