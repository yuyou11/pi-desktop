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
import { createAnimateTimeline } from '@/lib/animate-timeline';
import { escapeHtml, highlight, langOfFence } from '@/lib/highlight';
import { PATH_SCHEME, remarkLocalPaths } from '@/lib/local-path-links';
import {
  hasLinkReferenceDefinitions,
  isUnclosedFence,
  MARKDOWN_LINK_DEFINITION_RENDER_MS,
  splitMarkdownIncremental,
  type MarkdownBlockState,
} from '@/lib/markdown-blocks';
import {
  getMarkdownSnapshot,
  markdownSnapshotKey,
  putMarkdownSnapshot,
  reserveMarkdownSnapshotCapture,
} from '@/lib/markdown-snapshot';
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
/** `plain`: the fence is still streaming; show escaped source instead of running highlight.js. */
export function CodeBlock({
  lang,
  code,
  extra,
  flush,
  collapsible,
  plain,
}: {
  lang: string;
  code: string;
  extra?: ReactNode;
  flush?: boolean;
  collapsible?: boolean;
  plain?: boolean;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(!collapsible);
  const html = useMemo(() => (plain ? escapeHtml(code) : highlight(code, langOfFence(lang))), [plain, code, lang]);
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
            <ChevronRightIcon
              className={cn('size-3 transition-transform motion-reduce:transition-none', open && 'rotate-90')}
            />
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
          <code dangerouslySetInnerHTML={{ __html: html }} />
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
    if (code?.['data-md-unclosed']) return <CodeBlock lang={lang} code={text} plain />;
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
  return (
    <img
      src={src}
      alt={alt}
      title={title}
      className="max-w-full rounded-md"
      loading="lazy"
      decoding="async"
      onError={() => setSrc(null)}
    />
  );
}

/**
 * New tokens appear left to right with a short stagger. Streamdown's word mode keeps Latin words
 * together but still splits Chinese into characters, so long English replies mount far fewer
 * animated spans without changing the Chinese typing effect.
 */
const FADE = { animation: 'write', duration: 400, easing: 'ease-out', sep: 'word', stagger: 12 } as const;

/**
 * While a live reply is still writing a fenced block, mark that code node so `CodeBlock` renders
 * the unfinished source as escaped text instead of highlighting a still-changing parse.
 */
function remarkStreamingFence() {
  return (tree: any, file: any) => {
    const source = String(file?.value ?? '');
    let lastCode: any = null;
    const scan = (node: any) => {
      if (node.type === 'code') lastCode = node;
      for (const child of node.children ?? []) scan(child);
    };
    scan(tree);
    const start = lastCode?.position?.start?.offset;
    const end = lastCode?.position?.end?.offset;
    if (typeof start !== 'number' || typeof end !== 'number') return;
    // Only a code block that is still the end of the document can be an unfinished fence.
    if (source.slice(end).trim()) return;
    if (!isUnclosedFence(source.slice(start, end))) return;
    const data = lastCode.data ?? {};
    data.hProperties = { ...data.hProperties, 'data-md-unclosed': 'true' };
    lastCode.data = data;
  };
}

const REMARK_PLUGINS: PluggableList = [
  remarkGfm,
  remarkMath,
  remarkMathExtras,
  remarkTrimAutolinks,
  remarkLocalPaths,
  remarkFileRefs,
];

/** The live-only pass that marks an unfinished code fence. */
const REMARK_PLUGINS_LIVE: PluggableList = [...REMARK_PLUGINS, remarkStreamingFence];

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

/** How far outside the viewport a message may be while it still captures its HTML. */
const SNAPSHOT_CAPTURE_MARGIN = '600px 0px';

/**
 * A settled message keeps the HTML it rendered. The key covers content, renderer revision, theme,
 * fonts and locale; streaming text never reads or writes a snapshot. Capturing waits until the
 * message approaches the viewport and is capped per session, so opening a long conversation does
 * not queue a write for every message in it.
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
    let handle: number | undefined;
    let idle = false;
    const cancel = () => {
      if (handle === undefined) return;
      if (idle && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(handle);
      else window.clearTimeout(handle);
      handle = undefined;
      idle = false;
    };
    const capture = () => {
      handle = undefined;
      idle = false;
      // Images, diagrams and other live widgets are not self-contained: replaying their markup would
      // bring back dead object URLs or an empty diagram frame.
      if (cancelled || !el.isConnected) return;
      if (el.querySelector('img,[data-md-uncacheable]')) return;
      if (/!\[[^\]]*\]\(|```mermaid/.test(text)) return;
      if (!reserveMarkdownSnapshotCapture(sessionId)) return;
      const html = el.innerHTML;
      putMarkdownSnapshot(key, html);
      writeMarkdownSnapshots([{ key, html }]);
    };
    const schedule = () => {
      if (cancelled || handle !== undefined) return;
      if (typeof window.requestIdleCallback === 'function') {
        handle = window.requestIdleCallback(capture, { timeout: 800 });
        idle = true;
      } else {
        handle = window.setTimeout(capture, 120);
      }
    };
    let observer: IntersectionObserver | undefined;
    if (typeof window.IntersectionObserver === 'function') {
      observer = new window.IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return;
          observer?.disconnect();
          observer = undefined;
          schedule();
        },
        { rootMargin: SNAPSHOT_CAPTURE_MARGIN },
      );
      observer.observe(el);
    } else {
      // jsdom and other places without IntersectionObserver keep the old eager capture.
      schedule();
    }
    return () => {
      cancelled = true;
      observer?.disconnect();
      cancel();
    };
  }, [key, html, text, sessionId]);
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
  const fade = useMemo(() => {
    if (!animate) return null;
    const plugin = createAnimatePlugin({ ...FADE, timeline: createAnimateTimeline() });
    // Text already on screen when the block mounts (a reopened streaming reply, a paragraph split
    // out of the stream) must not fade in again; after the first commit, only new characters animate.
    plugin.setPrevContentLength(Number.MAX_SAFE_INTEGER);
    return plugin;
  }, [animate]);
  const rehypePlugins = useMemo<PluggableList>(() => {
    const list: PluggableList = [rehypeMathTag];
    if (fade) list.push(fade.rehypePlugin);
    return list.concat(KATEX_PLUGINS);
  }, [fade]);
  const remarkPlugins = useMemo<PluggableList>(() => (animate ? REMARK_PLUGINS_LIVE : REMARK_PLUGINS), [animate]);
  useLayoutEffect(() => fade?.commit());
  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins}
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
        return <img src={src || undefined} alt={alt} title={title} loading="lazy" decoding="async" />;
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
 * A reply that defines link references cannot be split, so every update parses the whole reply.
 * While it is live, show those updates at a slower pace instead of on every streaming tick.
 */
function useSlowStreamText(value: string, slow: boolean, delay: number): string {
  const [held, setHeld] = useState(value);
  const latest = useRef(value);
  latest.current = value;
  const wasSlow = useRef(slow);
  const timer = useRef<number | undefined>(undefined);
  const justStarted = slow && !wasSlow.current;

  useEffect(() => {
    const entered = slow && !wasSlow.current;
    wasSlow.current = slow;
    if (!slow) {
      if (timer.current !== undefined) {
        window.clearTimeout(timer.current);
        timer.current = undefined;
      }
      return;
    }
    if (entered) {
      setHeld(value);
      return;
    }
    if (held === value || timer.current !== undefined) return;
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      setHeld(latest.current);
    }, delay);
  }, [slow, value, held, delay]);

  useEffect(
    () => () => {
      if (timer.current !== undefined) window.clearTimeout(timer.current);
    },
    [],
  );

  return slow && !justStarted ? held : value;
}

/** Re-split a growing reply from its last block only; earlier blocks keep their parsed identity. */
function useMarkdownBlocks(text: string): string[] {
  const previous = useRef<MarkdownBlockState | undefined>(undefined);
  return useMemo(() => {
    const state = splitMarkdownIncremental(text, previous.current);
    previous.current = state;
    return state.blocks;
  }, [text]);
}

/**
 * A reply that is still growing: the text is coalesced to a few updates per second and rendered as
 * blocks, so only the last block is parsed again while the answer streams (see `splitMarkdownIncremental`).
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
  const live = !!animate;
  const shown = useStreamedText(text, live);
  const linkReferences = live && hasLinkReferenceDefinitions(shown);
  const streamed = useSlowStreamText(shown, linkReferences, MARKDOWN_LINK_DEFINITION_RENDER_MS);
  const blocks = useMarkdownBlocks(streamed);
  const last = blocks.length - 1;
  if (html !== null)
    return <div className={cn('prose-chat', className)} data-md-snapshot dangerouslySetInnerHTML={{ __html: html }} />;
  return (
    <div ref={ref} className={cn('prose-chat', className)}>
      {blocks.map((block, i) => (
        <MarkdownBody key={i} text={block} components={markdownComponents} animate={live && i === last} />
      ))}
      {children}
    </div>
  );
});
