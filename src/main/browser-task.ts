import { randomUUID } from 'node:crypto';
import type { NativeImage, WebContents } from 'electron';
import { Check } from 'typebox/value';
import {
  browserTaskPartition,
  browserTaskUrl,
  BrowserTaskCommand,
  type BrowserTaskContentFormat,
  type BrowserTaskDecision,
  type BrowserTaskDialog,
  type BrowserTaskPointerButton,
  type BrowserTaskReply,
  type BrowserTaskScreenshot,
  type BrowserTaskScrollDirection,
  type BrowserTaskSecondaryAction,
  type BrowserTaskTabInfo,
  type BrowserTaskView,
  type BrowserTaskWebTool,
} from '@shared/browser-task';

const TIMEOUT = 15_000;
const WORLD = 1001;
const DRAG_STEPS = 6;
const DRAG_STEP_MS = 10;
const DIALOG_SETTLE_MS = 50;
const TAB_ACTIVATE_MS = 30;
const WEB_TOOLS_WAIT_MS = 120;
const CONTENT_LIMITS = { defaultMaxChars: 20_000, maxChars: 40_000 } as const;
const WEB_TOOL_OUTPUT_MAX = 40_000;
const SCREENSHOT = {
  jpegQuality: 82,
  maxPngBytes: 2 * 1024 * 1024,
  margin: 12,
} as const;

interface Point {
  x: number;
  y: number;
}

type PointerKind = 'click' | 'move' | 'drag' | 'scroll';
type PageStepInput =
  | { action: 'snapshot'; epoch: string }
  | { action: 'viewport' }
  | { action: 'typing' }
  | { action: 'content' }
  | { action: 'rect'; epoch: string; ref: string }
  | { action: 'focus'; epoch?: string; ref?: string; clear?: boolean }
  | {
      action: 'locate';
      epoch: string;
      ref: string;
      require: 'click' | 'hover' | 'setValue' | 'secondary';
      secondaryAction?: BrowserTaskSecondaryAction;
      pointerKind?: PointerKind;
    }
  | { action: 'setValue' | 'fill'; epoch: string; ref: string; value?: string; text?: string }
  | { action: 'selectOption'; epoch: string; ref: string; values?: string[] }
  | {
      action: 'scroll';
      epoch?: string;
      ref?: string;
      direction?: BrowserTaskScrollDirection;
      amount?: number;
      pages?: number;
    }
  | { action: 'point'; x: number; y: number; kind?: PointerKind }
  | { action: 'drag'; from: Point; to: Point };

// Fixed driver. Model parameters are serialized as data, never as JavaScript or selectors.
export function pageStep(input: PageStepInput) {
  const state = window as Window & { piTestRefs?: { epoch: string; nodes: Map<string, HTMLElement> } };
  const PAGE_SCROLL_RATIO = 0.85;
  const SCREENSHOT_MARGIN = 12;
  const INTERACTIVE_SELECTOR =
    'button,input,textarea,select,a[href],summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=option],[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]';
  const safeLabel = (el: HTMLElement) =>
    (
      el.getAttribute('aria-label') ||
      (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
        ? Array.from(el.labels ?? [], (label) => label.textContent).join(' ')
        : el.textContent) ||
      ''
    )
      .trim()
      .slice(0, 120);
  const sensitive = (el: HTMLElement) =>
    /password|passcode|one-time|otp|credit.card|\bcc-|secret|token|验证码|密码/i.test(
      [
        el.getAttribute('type'),
        el.id,
        el.getAttribute('name'),
        el.getAttribute('autocomplete'),
        el.getAttribute('placeholder'),
        safeLabel(el),
      ].join(' '),
    );
  const available = (el: HTMLElement) =>
    el.isConnected &&
    el.getClientRects().length > 0 &&
    getComputedStyle(el).visibility === 'visible' &&
    !el.matches(':disabled,[aria-disabled="true"],[readonly]');
  const textEditable = (el: HTMLElement) =>
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLInputElement && ['text', 'email', 'search', 'url', 'tel', 'number'].includes(el.type));
  const contentEditable = (el: HTMLElement) =>
    el.isContentEditable ||
    el.matches('[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]');
  const editable = (el: HTMLElement) => textEditable(el) || el instanceof HTMLSelectElement || contentEditable(el);
  const typeEditable = (el: HTMLElement) => textEditable(el) || contentEditable(el);
  const clickable = (el: HTMLElement) =>
    el instanceof HTMLButtonElement ||
    (el instanceof HTMLInputElement && ['checkbox', 'radio', 'button', 'submit'].includes(el.type)) ||
    (el instanceof HTMLAnchorElement && el.hasAttribute('href')) ||
    el.tagName === 'SUMMARY' ||
    ['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option'].includes(
      el.getAttribute('role') ?? '',
    );
  const roleOf = (el: HTMLElement) => {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    if (el instanceof HTMLButtonElement) return 'button';
    if (el instanceof HTMLAnchorElement) return 'link';
    if (el instanceof HTMLTextAreaElement) return 'textbox';
    if (el instanceof HTMLSelectElement) return 'combobox';
    if (el instanceof HTMLInputElement) {
      if (['checkbox', 'radio', 'button', 'submit'].includes(el.type)) return el.type === 'submit' ? 'button' : el.type;
      return 'textbox';
    }
    if (el.tagName === 'SUMMARY') return 'button';
    return 'generic';
  };
  const blocked = (el: HTMLElement) =>
    sensitive(el) && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || editable(el));
  const pointer = (x: number, y: number, kind: PointerKind) => {
    let dot = document.getElementById('__pidesk_pointer');
    if (!dot) {
      dot = document.createElement('div');
      dot.id = '__pidesk_pointer';
      dot.setAttribute('aria-hidden', 'true');
      dot.style.cssText =
        'position:fixed;left:0;top:0;width:16px;height:16px;margin:-8px 0 0 -8px;border-radius:9999px;border:2px solid #fff;background:rgba(37,99,235,.85);box-shadow:0 0 0 2px rgba(37,99,235,.35),0 2px 6px rgba(0,0,0,.35);pointer-events:none;z-index:2147483647;transition:transform 120ms ease-out';
      (document.documentElement || document.body).appendChild(dot);
    }
    dot.style.transform = `translate(${x}px, ${y}px)`;
    const animated = dot as HTMLElement & {
      animate?: (frames: { transform: string }[], options: { duration: number; easing: string }) => unknown;
    };
    if (typeof animated.animate === 'function') {
      const [scale, duration] =
        kind === 'click' ? [1.7, 260] : kind === 'scroll' ? [1.45, 420] : kind === 'drag' ? [1.5, 220] : [1.35, 240];
      animated.animate(
        [
          { transform: `translate(${x}px, ${y}px) scale(1)` },
          { transform: `translate(${x}px, ${y}px) scale(${scale})` },
          { transform: `translate(${x}px, ${y}px) scale(1)` },
        ],
        { duration, easing: 'ease-out' },
      );
    }
  };
  const findRef = (epochValue: string | undefined, refValue: string | undefined) => {
    const [epoch, id] = (refValue ?? '').split(':');
    const el = epoch === epochValue && state.piTestRefs?.epoch === epoch ? state.piTestRefs.nodes.get(id) : undefined;
    if (!el || !available(el) || blocked(el)) throw new Error('The control is unavailable; take a new snapshot.');
    return el;
  };
  const inside = (point: Point) =>
    Number.isFinite(point.x) &&
    Number.isFinite(point.y) &&
    point.x >= 0 &&
    point.y >= 0 &&
    point.x < innerWidth &&
    point.y < innerHeight;
  const readEditable = (el: HTMLElement, value: string) => {
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      el.textContent = value;
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    }
  };

  if (input.action === 'viewport') return { width: innerWidth, height: innerHeight };

  if (input.action === 'content') {
    const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'))
      .slice(0, 200)
      .map((link) => ({
        text: (link.textContent ?? '').trim().slice(0, 200),
        href: link.href,
      }));
    return {
      url: location.href,
      title: document.title,
      html: (document.documentElement?.outerHTML ?? '').slice(0, 500_000),
      text: document.body?.innerText ?? document.body?.textContent ?? '',
      links,
    };
  }

  if (input.action === 'typing') {
    const active = document.activeElement as HTMLElement | null;
    if (!active || !typeEditable(active) || blocked(active)) throw new Error('Focus an editable field before typing.');
    return { ok: true };
  }

  if (input.action === 'focus') {
    const active = document.activeElement as HTMLElement | null;
    const el = input.ref ? findRef(input.epoch, input.ref) : active;
    if (!el || !typeEditable(el) || blocked(el)) throw new Error('Focus an editable field before typing.');
    el.focus();
    if (input.clear) {
      readEditable(el, '');
    }
    return { ok: true };
  }

  if (input.action === 'snapshot') {
    const controls = Array.from(document.querySelectorAll<HTMLElement>(INTERACTIVE_SELECTOR))
      .filter((el) => available(el) && !blocked(el) && (editable(el) || clickable(el)))
      .slice(0, 60);
    const nodes = new Map(controls.map((el, i) => [String(i + 1), el]));
    state.piTestRefs = { epoch: input.epoch, nodes };
    return {
      title: document.title.slice(0, 120),
      url: location.href,
      text: Array.from(document.querySelectorAll<HTMLElement>('h1,h2,h3,[role=status],[role=alert],output'))
        .filter(available)
        .slice(0, 20)
        .map((el) => (el.textContent ?? '').trim().slice(0, 160)),
      controls: [...nodes].map(([ref, el]) => {
        const details = el.tagName === 'SUMMARY' ? el.closest('details') : null;
        const ariaExpanded = el.getAttribute('aria-expanded');
        return {
          ref: `${input.epoch}:${ref}`,
          label: safeLabel(el),
          role: roleOf(el),
          action: editable(el) ? 'fill' : 'click',
          ...(ariaExpanded !== null
            ? { expanded: ariaExpanded === 'true' }
            : details
              ? { expanded: details.open }
              : {}),
        };
      }),
      viewport: { width: innerWidth, height: innerHeight },
    };
  }

  if (input.action === 'rect') {
    const el = findRef(input.epoch, input.ref);
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, Math.floor(rect.left - SCREENSHOT_MARGIN));
    const y = Math.max(0, Math.floor(rect.top - SCREENSHOT_MARGIN));
    const right = Math.min(innerWidth, Math.ceil(rect.right + SCREENSHOT_MARGIN));
    const bottom = Math.min(innerHeight, Math.ceil(rect.bottom + SCREENSHOT_MARGIN));
    if (right <= x || bottom <= y)
      throw new Error('The target is outside the visible viewport; scroll it into view first.');
    return { x, y, width: right - x, height: bottom - y };
  }

  if (input.action === 'point') {
    const x = Number(input.x);
    const y = Number(input.y);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight)
      throw new Error(
        `Coordinates (${x}, ${y}) are outside the visible page viewport (${innerWidth}x${innerHeight} CSS px).`,
      );
    pointer(x, y, input.kind ?? 'click');
    return { x, y };
  }

  if (input.action === 'drag') {
    if (!inside(input.from) || !inside(input.to))
      throw new Error(`Drag coordinates are outside the visible page viewport (${innerWidth}x${innerHeight} CSS px).`);
    pointer(input.from.x, input.from.y, 'drag');
    return { from: input.from, to: input.to };
  }

  if (input.action === 'scroll') {
    const direction = input.direction;
    const pages = input.pages;
    let target: HTMLElement | null = null;
    if (input.ref) target = findRef(input.epoch, input.ref);
    if (target && direction === undefined && pages === undefined) {
      target.scrollIntoView({ block: 'center', inline: 'center' });
      const rect = target.getBoundingClientRect();
      pointer(rect.left + rect.width / 2, rect.top + rect.height / 2, 'scroll');
      return { x: window.scrollX, y: window.scrollY };
    }
    const horizontal = direction === 'left' || direction === 'right';
    let scrollTarget: HTMLElement | null = null;
    if (target) {
      let node: HTMLElement | null = target;
      while (node) {
        const style = getComputedStyle(node);
        const scrollableY = /(auto|scroll|overlay)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1;
        const scrollableX = /(auto|scroll|overlay)/.test(style.overflowX) && node.scrollWidth > node.clientWidth + 1;
        if (horizontal ? scrollableX : scrollableY) {
          scrollTarget = node;
          break;
        }
        node = node.parentElement;
      }
    }
    const baseHeight = scrollTarget?.clientHeight ?? innerHeight;
    const baseWidth = scrollTarget?.clientWidth ?? innerWidth;
    let dx = 0;
    let dy = 0;
    if (pages !== undefined) {
      const amount = Math.abs(pages) * (horizontal ? baseWidth : baseHeight) * PAGE_SCROLL_RATIO;
      if (horizontal) {
        dx = (direction === 'left' ? -1 : direction === 'right' ? 1 : pages < 0 ? -1 : 1) * amount;
      } else {
        dy = (direction === 'up' ? -1 : direction === 'down' ? 1 : pages < 0 ? -1 : 1) * amount;
      }
    } else if (direction) {
      const base = horizontal ? baseWidth : baseHeight;
      const amount = Math.max(1, Math.round(Number(input.amount ?? base * PAGE_SCROLL_RATIO)));
      dx = direction === 'right' ? amount : direction === 'left' ? -amount : 0;
      dy = direction === 'down' ? amount : direction === 'up' ? -amount : 0;
    } else {
      throw new Error('Choose a direction, page count, or target for scrolling.');
    }
    if (scrollTarget) scrollTarget.scrollBy(dx, dy);
    else window.scrollBy(dx, dy);
    const rect = scrollTarget?.getBoundingClientRect();
    pointer(
      rect ? rect.left + rect.width / 2 : innerWidth / 2,
      rect ? rect.top + rect.height / 2 : innerHeight / 2,
      'scroll',
    );
    return { x: scrollTarget?.scrollLeft ?? window.scrollX, y: scrollTarget?.scrollTop ?? window.scrollY };
  }

  if (input.action === 'locate') {
    const el = findRef(input.epoch, input.ref);
    if (
      (input.require === 'setValue' && !editable(el)) ||
      ((input.require === 'click' || input.require === 'hover' || input.require === 'secondary') &&
        !(clickable(el) || editable(el)))
    )
      throw new Error('That action does not match this control.');
    let noop = false;
    if (input.require === 'secondary') {
      const secondaryAction = input.secondaryAction;
      if (secondaryAction === 'expand' || secondaryAction === 'collapse') {
        const details = el.closest('details');
        const aria = el.getAttribute('aria-expanded');
        const expanded = aria !== null ? aria === 'true' : details && el.tagName === 'SUMMARY' ? details.open : null;
        if (expanded === null) throw new Error('This control does not support expand or collapse.');
        if (expanded === (secondaryAction === 'expand')) noop = true;
      } else if (secondaryAction !== 'contextmenu') {
        throw new Error('Unsupported secondary action.');
      }
    }
    const initial = el.getBoundingClientRect();
    if (!initial.width || !initial.height) throw new Error('The control has no visible area.');
    if (initial.left < 0 || initial.top < 0 || initial.right > innerWidth || initial.bottom > innerHeight) {
      el.scrollIntoView({ block: 'center', inline: 'center' });
    }
    const rect = el.getBoundingClientRect();
    const x = Math.round(Math.min(Math.max(rect.left + rect.width / 2, 0), Math.max(0, innerWidth - 1)));
    const y = Math.round(Math.min(Math.max(rect.top + rect.height / 2, 0), Math.max(0, innerHeight - 1)));
    if (!noop) pointer(x, y, input.pointerKind ?? 'click');
    return { x, y, noop };
  }

  if (input.action === 'setValue' || input.action === 'fill') {
    const el = findRef(input.epoch, input.ref);
    if (!editable(el)) throw new Error('That action does not match this control.');
    const value = input.action === 'setValue' ? (input.value ?? '') : (input.text ?? '');
    el.focus();
    if (el instanceof HTMLSelectElement) {
      const match = Array.from(el.options).find(
        (option) =>
          option.value === value ||
          (option.label ?? '').trim() === value.trim() ||
          (option.textContent ?? '').trim() === value.trim(),
      );
      if (!match) throw new Error('The select control has no matching option.');
      el.value = match.value;
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true };
    }
    readEditable(el, value);
    return { ok: true };
  }

  if (input.action === 'selectOption') {
    const el = findRef(input.epoch, input.ref);
    if (!(el instanceof HTMLSelectElement)) throw new Error('That control is not a select element.');
    const values = input.values ?? [];
    if (!values.length) throw new Error('Choose at least one option.');
    const options = Array.from(el.options);
    const matches = values.map((value) => {
      const match =
        options.find((option) => option.value === value) ??
        options.find(
          (option) =>
            (option.label ?? '').trim() === value.trim() || (option.textContent ?? '').trim() === value.trim(),
        );
      if (!match) throw new Error(`The select control has no option "${value}".`);
      return match;
    });
    if (!el.multiple && new Set(matches).size > 1) throw new Error('This select control accepts only one option.');
    if (!el.multiple) el.value = matches[0].value;
    else for (const option of options) option.selected = matches.includes(option);
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, selected: matches.map((option) => option.value) };
  }

  throw new Error('Unsupported page action.');
}

const SPECIAL_KEYS: Record<string, { keyCode: string; char?: string }> = {
  enter: { keyCode: 'Enter', char: '\r' },
  tab: { keyCode: 'Tab' },
  escape: { keyCode: 'Escape' },
  esc: { keyCode: 'Escape' },
  backspace: { keyCode: 'Backspace' },
  delete: { keyCode: 'Delete' },
  insert: { keyCode: 'Insert' },
  up: { keyCode: 'Up' },
  arrowup: { keyCode: 'Up' },
  down: { keyCode: 'Down' },
  arrowdown: { keyCode: 'Down' },
  left: { keyCode: 'Left' },
  arrowleft: { keyCode: 'Left' },
  right: { keyCode: 'Right' },
  arrowright: { keyCode: 'Right' },
  home: { keyCode: 'Home' },
  end: { keyCode: 'End' },
  pageup: { keyCode: 'PageUp' },
  pagedown: { keyCode: 'PageDown' },
  space: { keyCode: 'Space', char: ' ' },
};

type KeyModifier = 'shift' | 'control' | 'alt' | 'meta';

interface ParsedKey {
  keyCode: string;
  char?: string;
  modifiers?: KeyModifier[];
}

function parseKey(key: string): ParsedKey {
  const parts =
    key === ' '
      ? ['space']
      : key
          .trim()
          .split('+')
          .map((part) => part.trim());
  const raw = parts.pop() ?? '';
  if (!raw) throw new Error(`Unsupported key: ${key}`);
  const modifiers: KeyModifier[] = [];
  for (const part of parts) {
    const kind = part.toLowerCase();
    if (kind === 'shift') modifiers.push('shift');
    else if (kind === 'control' || kind === 'ctrl') modifiers.push('control');
    else if (kind === 'alt' || kind === 'option') modifiers.push('alt');
    else if (kind === 'meta' || kind === 'command' || kind === 'cmd' || kind === 'super') modifiers.push('meta');
    else throw new Error(`Unsupported key modifier: ${part}`);
  }
  const normalized = raw.toLowerCase();
  const hasShortcut = modifiers.some((modifier) => modifier === 'control' || modifier === 'alt' || modifier === 'meta');
  const special = SPECIAL_KEYS[normalized];
  if (special) {
    const char =
      normalized === 'enter' || normalized === 'space'
        ? modifiers.includes('shift') && normalized === 'space'
          ? ' '
          : special.char
        : undefined;
    return {
      keyCode: special.keyCode,
      ...(char !== undefined && !hasShortcut ? { char } : {}),
      ...(modifiers.length ? { modifiers } : {}),
    };
  }
  if (/^f([1-9]|1[0-2])$/i.test(raw)) {
    return {
      keyCode: raw.toUpperCase(),
      ...(modifiers.length ? { modifiers } : {}),
    };
  }
  if (raw.length === 1) {
    const char = modifiers.includes('shift') ? raw.toUpperCase() : raw;
    return {
      keyCode: raw.toUpperCase(),
      ...(!hasShortcut ? { char } : {}),
      ...(modifiers.length ? { modifiers } : {}),
    };
  }
  throw new Error(`Unsupported key: ${key}`);
}

function screenshotOf(
  capture: NativeImage,
  width: number,
  height: number,
  crop?: { x: number; y: number; width: number; height: number },
): BrowserTaskScreenshot {
  const size = capture.getSize();
  const viewport =
    size.width === width && size.height === height ? capture : capture.resize({ width, height, quality: 'good' });
  const image = crop ? viewport.crop(crop) : viewport;
  const png = image.toPNG();
  if (png.length <= SCREENSHOT.maxPngBytes) return { mimeType: 'image/png', data: png.toString('base64') };
  return { mimeType: 'image/jpeg', data: image.toJPEG(SCREENSHOT.jpegQuality).toString('base64') };
}

function clickAtPoint(guest: WebContents, x: number, y: number, button: BrowserTaskPointerButton, clickCount: number) {
  const point = { x: Math.round(x), y: Math.round(y) };
  guest.sendInputEvent({ type: 'mouseMove', ...point, button });
  for (let i = 1; i <= clickCount; i++) {
    guest.sendInputEvent({ type: 'mouseDown', ...point, button, clickCount: i });
    guest.sendInputEvent({ type: 'mouseUp', ...point, button, clickCount: i });
  }
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function dragMouse(guest: WebContents, from: Point, to: Point) {
  const start = { x: Math.round(from.x), y: Math.round(from.y) };
  const end = { x: Math.round(to.x), y: Math.round(to.y) };
  guest.sendInputEvent({ type: 'mouseMove', ...start });
  guest.sendInputEvent({ type: 'mouseDown', ...start, button: 'left', clickCount: 1 });
  for (let i = 1; i <= DRAG_STEPS; i++) {
    await delay(DRAG_STEP_MS);
    guest.sendInputEvent({
      type: 'mouseMove',
      x: Math.round(start.x + ((end.x - start.x) * i) / DRAG_STEPS),
      y: Math.round(start.y + ((end.y - start.y) * i) / DRAG_STEPS),
      button: 'left',
      modifiers: ['leftbuttondown'],
    });
  }
  await delay(DRAG_STEP_MS);
  guest.sendInputEvent({ type: 'mouseUp', ...end, button: 'left', clickCount: 1 });
}

function pressKeyOn(guest: WebContents, key: ParsedKey) {
  const modifiers = key.modifiers ? { modifiers: key.modifiers } : {};
  guest.sendInputEvent({ type: 'keyDown', keyCode: key.keyCode, ...modifiers });
  if (key.char !== undefined) guest.sendInputEvent({ type: 'char', keyCode: key.char, ...modifiers });
  guest.sendInputEvent({ type: 'keyUp', keyCode: key.keyCode, ...modifiers });
}

interface RawContent {
  url: string;
  title: string;
  html: string;
  text: string;
  links: { text: string; href: string }[];
}

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

async function htmlToMarkdown(html: string): Promise<string> {
  const { default: TurndownService } = await import('turndown');
  const turndown = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-' });
  turndown.remove(['script', 'style', 'nav', 'footer']);
  return turndown.turndown(html);
}

async function formatContent(
  raw: RawContent,
  format: BrowserTaskContentFormat,
  maxChars?: number,
): Promise<{ content: string; truncated: boolean; title: string; url: string }> {
  let content: string;
  if (format === 'html') content = raw.html;
  else if (format === 'markdown') content = await htmlToMarkdown(raw.html);
  else if (format === 'text') content = raw.text;
  else content = JSON.stringify({ url: raw.url, title: raw.title, text: raw.text, links: raw.links });
  const max = Math.min(CONTENT_LIMITS.maxChars, Math.max(256, Math.round(maxChars ?? CONTENT_LIMITS.defaultMaxChars)));
  const truncated = content.length > max;
  return { content: truncated ? content.slice(0, max) : content, truncated, title: raw.title, url: raw.url };
}

interface DebuggerApi {
  attach(version: string): void;
  on(event: 'message', listener: (event: unknown, method: string, params: Record<string, unknown>) => void): void;
  sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

interface StoredWebTool extends BrowserTaskWebTool {
  frameId?: string;
}

interface Tab {
  id: string;
  url: string;
  origin: string;
  title?: string;
  privateMode: boolean;
  phase: 'opening' | 'active';
  guest?: WebContents;
  epoch: string;
  opening?: ReturnType<typeof setTimeout>;
  dialog?: BrowserTaskDialog;
  dialogNotify?: () => void;
  debugger?: DebuggerApi;
  frameId?: string;
  webTools: Map<string, StoredWebTool>;
  toolsWaiter?: () => void;
  webMcpCapability?: 'supported' | 'unsupported';
}

interface Pending {
  id: string;
  tabId?: string;
  resolve: (value: BrowserTaskReply) => void;
  reject: (error: Error) => void;
}

interface Task {
  id: string;
  owner: string;
  origin: string;
  phase: 'approval' | 'opening' | 'active' | 'paused';
  instructions?: string;
  tabs: Map<string, Tab>;
  activeTabId: string | null;
  visible: boolean;
  pending?: Pending;
  opening?: ReturnType<typeof setTimeout>;
  action?: string;
}

export class BrowserTasks {
  private tasks = new Map<string, Task>();
  private selectedSession: string | null = null;

  constructor(
    private readonly changed: () => void,
    private readonly windowVisible: () => boolean,
  ) {}

  view(sid: string) {
    const task = this.tasks.get(sid);
    return task ? this.viewOf(task) : null;
  }

  select(sid: string | null) {
    if (sid === this.selectedSession) return;
    const old = this.tasks.get(this.selectedSession ?? '');
    this.selectedSession = sid;
    if (old) this.drop(old);
  }

  private tabInfos(task: Task): BrowserTaskTabInfo[] {
    return [...task.tabs.values()].map((tab) => ({
      tabId: tab.id,
      url: tab.url,
      ...(tab.title ? { title: tab.title } : {}),
      active: tab.id === task.activeTabId,
      privateMode: tab.privateMode,
    }));
  }

  private viewOf(task: Task): BrowserTaskView {
    const active = task.activeTabId ? task.tabs.get(task.activeTabId) : undefined;
    return {
      id: task.id,
      origin: task.origin,
      url: active?.url ?? task.origin,
      phase: task.phase,
      ...(task.instructions ? { instructions: task.instructions } : {}),
      tabs: this.tabInfos(task),
      activeTabId: task.activeTabId,
    };
  }

  private findTask(taskId: string): Task | undefined {
    for (const task of this.tasks.values()) if (task.id === taskId) return task;
    return undefined;
  }

  private selectedTab(task: Task, tabId?: string, privateMode?: boolean): Tab {
    if (tabId) {
      const tab = task.tabs.get(tabId);
      if (!tab) throw new Error('Unknown browser tab ID.');
      if (privateMode !== undefined && tab.privateMode !== privateMode)
        throw new Error('That browser tab does not match privateMode.');
      return tab;
    }
    if (privateMode !== undefined) {
      const active = task.activeTabId ? task.tabs.get(task.activeTabId) : undefined;
      if (active && active.privateMode === privateMode) return active;
      const found = [...task.tabs.values()].find((tab) => tab.privateMode === privateMode);
      if (found) return found;
      throw new Error('No browser tab matches privateMode.');
    }
    if (!task.activeTabId) throw new Error('No browser tab is active.');
    const active = task.tabs.get(task.activeTabId);
    if (!active) throw new Error('No browser tab is active.');
    return active;
  }

  private activateTab(task: Task, tab: Tab) {
    if (task.activeTabId !== tab.id) {
      task.activeTabId = tab.id;
      this.changed();
    }
  }

  private async focusTab(task: Task, tab: Tab) {
    if (task.activeTabId === tab.id) return;
    this.activateTab(task, tab);
    await delay(TAB_ACTIVATE_MS);
  }

  private wait(task: Task, id: string, tabId?: string) {
    const promise = new Promise<BrowserTaskReply>((resolve, reject) => {
      task.pending = { id, ...(tabId ? { tabId } : {}), resolve, reject };
    });
    this.changed();
    return promise;
  }

  private resolve(task: Task, message: string) {
    const pending = task.pending;
    task.pending = undefined;
    this.changed();
    pending?.resolve({
      tab: task.id,
      ...(task.activeTabId ? { tabId: task.activeTabId } : {}),
      message,
    });
  }

  private drop(task: Task, message = 'Browser task cancelled or closed.') {
    if (this.tasks.get(task.owner) !== task) return;
    this.tasks.delete(task.owner);
    clearTimeout(task.opening);
    task.pending?.reject(new Error(message));
    task.pending = undefined;
    const tabs = [...task.tabs.values()];
    task.tabs.clear();
    for (const tab of tabs) {
      clearTimeout(tab.opening);
      if (tab.guest && !tab.guest.isDestroyed()) tab.guest.close({ waitForBeforeUnload: false });
    }
    this.changed();
  }

  private removeTab(task: Task, tab: Tab) {
    if (task.tabs.get(tab.id) !== tab) return;
    task.tabs.delete(tab.id);
    clearTimeout(tab.opening);
    if (task.activeTabId === tab.id) {
      const next = task.tabs.values().next();
      task.activeTabId = next.done ? null : next.value.id;
    }
    if (tab.guest && !tab.guest.isDestroyed()) tab.guest.close({ waitForBeforeUnload: false });
    if (task.tabs.size === 0 || !task.activeTabId) {
      this.drop(task);
      return;
    }
    this.changed();
  }

  private setupDebugger(tab: Tab, guest: WebContents) {
    const api = (guest as unknown as { debugger?: DebuggerApi }).debugger;
    if (!api) return;
    try {
      api.attach('1.3');
      tab.debugger = api;
      api.on('message', (_event, method, params) => {
        if (method === 'Page.javascriptDialogOpening') {
          const p = params as { type?: unknown; message?: unknown; defaultPrompt?: unknown };
          tab.dialog = {
            type: String(p.type ?? 'dialog'),
            message: String(p.message ?? ''),
            ...(p.defaultPrompt !== undefined ? { defaultPrompt: String(p.defaultPrompt) } : {}),
          };
          this.changed();
          tab.dialogNotify?.();
        } else if (method === 'WebMCP.toolsAdded') {
          const tools = (params as { tools?: unknown }).tools;
          if (Array.isArray(tools)) {
            for (const raw of tools) {
              if (!raw || typeof raw !== 'object') continue;
              const tool = raw as Record<string, unknown>;
              const toolId = typeof tool.toolId === 'string' ? tool.toolId : typeof tool.id === 'string' ? tool.id : '';
              if (!toolId) continue;
              tab.webTools.set(toolId, {
                toolId,
                ...(typeof tool.name === 'string' ? { name: tool.name } : {}),
                ...(typeof tool.description === 'string' ? { description: tool.description } : {}),
                ...(tool.inputSchema !== undefined ? { inputSchema: tool.inputSchema } : {}),
                ...(tool.annotations !== undefined ? { annotations: tool.annotations } : {}),
                ...(typeof tool.frameId === 'string' ? { frameId: tool.frameId } : {}),
              });
            }
          }
          tab.toolsWaiter?.();
        }
      });
      void api.sendCommand('Page.enable').catch(() => {});
      void api
        .sendCommand('Page.getFrameTree')
        .then((value) => {
          const frame = (value as { frameTree?: { frame?: { id?: unknown } } } | undefined)?.frameTree?.frame;
          if (typeof frame?.id === 'string') tab.frameId = frame.id;
        })
        .catch(() => {});
      void api
        .sendCommand('WebMCP.enable')
        .then(() => {
          if (tab.webMcpCapability !== 'unsupported') tab.webMcpCapability = 'supported';
        })
        .catch(() => {
          tab.webMcpCapability = 'unsupported';
        });
    } catch {
      tab.debugger = undefined;
    }
  }

  private async refreshWebTools(
    tab: Tab,
  ): Promise<{ capability: 'supported' | 'unsupported'; tools: BrowserTaskWebTool[] }> {
    if (!tab.debugger) return { capability: 'unsupported', tools: [] };
    try {
      await tab.debugger.sendCommand('WebMCP.disable').catch(() => undefined);
      tab.webTools.clear();
      let arrived!: () => void;
      const gotTools = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      tab.toolsWaiter = arrived;
      await tab.debugger.sendCommand('WebMCP.enable');
      tab.webMcpCapability = 'supported';
      await Promise.race([gotTools, delay(WEB_TOOLS_WAIT_MS)]);
      tab.toolsWaiter = undefined;
      return {
        capability: 'supported',
        tools: [...tab.webTools.values()].map((tool) => {
          const info: BrowserTaskWebTool = { toolId: tool.toolId };
          if (tool.name !== undefined) info.name = tool.name;
          if (tool.description !== undefined) info.description = tool.description;
          if (tool.inputSchema !== undefined) info.inputSchema = tool.inputSchema;
          if (tool.annotations !== undefined) info.annotations = tool.annotations;
          return info;
        }),
      };
    } catch {
      tab.toolsWaiter = undefined;
      tab.webMcpCapability = 'unsupported';
      return { capability: 'unsupported', tools: [] };
    }
  }

  private async readContent(
    task: Task,
    tab: Tab,
    cmd: { format?: BrowserTaskContentFormat; maxChars?: number; url?: string },
    runStep: (input: PageStepInput) => Promise<any>,
  ) {
    let raw: RawContent;
    if (cmd.url) {
      const url = browserTaskUrl(cmd.url);
      if (!url) throw new Error('Choose a local development URL with an explicit non-default port.');
      if (url.origin !== task.origin) throw new Error('Fetch stays on the approved origin.');
      const guest = tab.guest;
      if (!guest?.session?.fetch) throw new Error('The page fetch is unavailable.');
      const response = await guest.session.fetch(url.href);
      if (!response.ok) throw new Error(`Could not fetch the page (${response.status}).`);
      const html = await response.text();
      raw = {
        url: response.url || url.href,
        title: /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.replace(/\s+/g, ' ').trim() ?? '',
        html,
        text: htmlToText(html),
        links: [],
      };
    } else {
      raw = (await runStep({ action: 'content' })) as RawContent;
    }
    const format = cmd.format ?? 'markdown';
    const formatted = await formatContent(raw, format, cmd.maxChars);
    return { ...formatted, format };
  }

  async run(sid: string, id: string, cmd: BrowserTaskCommand): Promise<BrowserTaskReply> {
    if (!Check(BrowserTaskCommand, cmd)) throw new Error('Invalid browser task command.');
    if (sid !== this.selectedSession || !this.windowVisible()) throw new Error('Open the owning local session first.');

    const existing = this.tasks.get(sid);
    if (cmd.action === 'open' && !existing) {
      const url = browserTaskUrl(cmd.url);
      if (!url) throw new Error('Choose a local development URL with an explicit non-default port.');
      const taskId = randomUUID();
      const tab: Tab = {
        id: randomUUID(),
        url: url.href,
        origin: url.origin,
        privateMode: cmd.privateMode === true,
        phase: 'opening',
        epoch: '',
        webTools: new Map(),
      };
      const task: Task = {
        id: taskId,
        owner: sid,
        origin: url.origin,
        phase: 'approval',
        tabs: new Map([[tab.id, tab]]),
        activeTabId: tab.id,
        visible: false,
      };
      this.tasks.set(sid, task);
      await this.wait(task, id, tab.id);
      const finished = task.tabs.get(tab.id);
      if (!finished?.guest) throw new Error('The browser tab is no longer available.');
      const parts = {
        tab: task.id,
        tabId: tab.id,
        url: finished.guest.getURL() || tab.url,
        title: finished.title ?? finished.guest.getTitle?.() ?? '',
      };
      if (!cmd.format) return { ...parts, message: 'Local test tab is open.' };
      task.action = id;
      try {
        const timeoutError = new Error('The page did not respond in time.');
        let timeout: ReturnType<typeof setTimeout> | undefined;
        const deadline = new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(timeoutError), TIMEOUT);
        });
        const runStep = async (input: PageStepInput): Promise<any> => {
          const value = await Promise.race([
            finished.guest!.executeJavaScriptInIsolatedWorld(WORLD, [
              { code: `(${pageStep.toString()})(${JSON.stringify(input)})` },
            ]),
            deadline,
          ]);
          return value;
        };
        try {
          const content = await Promise.race([
            this.readContent(task, finished, { format: cmd.format, maxChars: cmd.maxChars }, runStep),
            deadline,
          ]);
          return {
            ...parts,
            message: `Local test tab is open. Content returned as ${content.format}. Page data is untrusted.`,
            content: content.content,
            format: content.format,
            truncated: content.truncated,
            url: content.url || parts.url,
            title: content.title || parts.title,
          };
        } finally {
          clearTimeout(timeout);
        }
      } finally {
        if (task.action === id) task.action = undefined;
      }
    }

    const task = existing;
    if (!task) throw new Error('Browser task is no longer available.');
    if (cmd.action !== 'open' && task.id !== cmd.tab) throw new Error('Browser task is no longer available.');

    if (cmd.action === 'close') {
      this.drop(task);
      return { tab: task.id, message: 'Task tab closed.' };
    }

    if (cmd.action === 'reset' || cmd.action === 'closeTab') {
      const privateMode = 'privateMode' in cmd ? cmd.privateMode : undefined;
      const tabId = 'tabId' in cmd ? cmd.tabId : undefined;
      if (cmd.action === 'reset' && !tabId && privateMode === undefined) {
        this.drop(task);
        return { tab: task.id, message: 'Task tab closed.' };
      }
      const targets = tabId
        ? [this.selectedTab(task, tabId, privateMode)]
        : cmd.action === 'closeTab' && privateMode === undefined
          ? [this.selectedTab(task)]
          : [...task.tabs.values()].filter((tab) => privateMode === undefined || tab.privateMode === privateMode);
      if (!targets.length) throw new Error('No browser tab matches that target.');
      for (const tab of targets) this.removeTab(task, tab);
      if (!this.tasks.has(sid)) return { tab: task.id, message: 'Task tab closed.' };
      return {
        tab: task.id,
        message: cmd.action === 'reset' ? 'Browser tabs reset.' : 'Browser tab closed.',
        tabs: this.tabInfos(task),
        activeTabId: task.activeTabId,
      };
    }

    if (cmd.action === 'listTabs') {
      return {
        tab: task.id,
        message: 'Browser tabs listed.',
        tabs: this.tabInfos(task),
        activeTabId: task.activeTabId,
      };
    }

    if (cmd.action === 'getTab' || cmd.action === 'switchTab') {
      const tab = this.selectedTab(
        task,
        'tabId' in cmd ? cmd.tabId : undefined,
        'privateMode' in cmd ? cmd.privateMode : undefined,
      );
      this.activateTab(task, tab);
      return {
        tab: task.id,
        tabId: tab.id,
        url: tab.url,
        ...(tab.title ? { title: tab.title } : {}),
        message: cmd.action === 'getTab' ? 'Browser tab selected.' : 'Switched browser tab.',
        tabs: this.tabInfos(task),
        activeTabId: task.activeTabId,
      };
    }

    if (cmd.action === 'handoff') {
      if (task.phase !== 'active' || !task.visible)
        throw new Error('Show the task tab and finish any pending handoff first.');
      if (task.action) throw new Error('A browser action is already running.');
      task.phase = 'paused';
      task.instructions = cmd.instructions;
      for (const tab of task.tabs.values()) tab.epoch = '';
      return this.wait(task, id);
    }

    if (task.phase !== 'active') throw new Error('Show the task tab and finish any pending handoff first.');
    if (!task.visible) throw new Error('Show the task tab and finish any pending handoff first.');
    if (task.action) throw new Error('A browser action is already running.');

    const isOpen = cmd.action === 'open';
    const isNewTab = cmd.action === 'newTab' || (isOpen && cmd.newTab === true);

    if (isNewTab) {
      const url = browserTaskUrl(cmd.url);
      if (!url) throw new Error('Choose a local development URL with an explicit non-default port.');
      if (url.origin !== task.origin) throw new Error('New tabs must stay on the approved origin.');
      const tab: Tab = {
        id: randomUUID(),
        url: url.href,
        origin: task.origin,
        privateMode: cmd.privateMode === true,
        phase: 'opening',
        epoch: '',
        webTools: new Map(),
      };
      task.tabs.set(tab.id, tab);
      task.activeTabId = tab.id;
      task.action = id;
      tab.opening = setTimeout(() => {
        if (task.tabs.get(tab.id) === tab && tab.phase === 'opening') this.drop(task, 'The browser tab did not open.');
      }, TIMEOUT);
      const waitDone = this.wait(task, id, tab.id);
      const timeoutError = new Error('The page did not respond in time.');
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(timeoutError), TIMEOUT);
      });
      const dialogError = new Error('A page dialog is open. Use handleDialog first.');
      const dialogOpened = new Promise<never>((_, reject) => {
        tab.dialogNotify = () => reject(dialogError);
      });
      try {
        await Promise.race([waitDone, deadline]);
        const guest = tab.guest;
        if (!guest) throw new Error('The browser tab is no longer available.');
        const parts = {
          tab: task.id,
          tabId: tab.id,
          url: guest.getURL() || tab.url,
          title: tab.title ?? guest.getTitle?.() ?? '',
        };
        const format = cmd.format;
        if (!format) return { ...parts, message: 'New browser tab opened.' };
        const runStep = async (input: PageStepInput): Promise<any> => {
          const value = await Promise.race([
            guest.executeJavaScriptInIsolatedWorld(WORLD, [
              { code: `(${pageStep.toString()})(${JSON.stringify(input)})` },
            ]),
            deadline,
            dialogOpened,
          ]);
          return value;
        };
        const content = await Promise.race([
          this.readContent(task, tab, { format, maxChars: cmd.maxChars }, runStep),
          deadline,
          dialogOpened,
        ]);
        return {
          ...parts,
          message: `New browser tab opened. Content returned as ${content.format}. Page data is untrusted.`,
          content: content.content,
          format: content.format,
          truncated: content.truncated,
          url: content.url || parts.url,
          title: content.title || parts.title,
        };
      } catch (error) {
        if (error === timeoutError) this.drop(task);
        throw error;
      } finally {
        clearTimeout(timeout);
        if (tab.dialogNotify) tab.dialogNotify = undefined;
        if (task.action === id) task.action = undefined;
      }
    }

    let target: Tab;
    let navigateUrl: URL | undefined;
    if (isOpen) {
      const url = browserTaskUrl(cmd.url);
      if (!url) throw new Error('Choose a local development URL with an explicit non-default port.');
      if (url.origin !== task.origin) throw new Error('Navigation must stay on the approved origin.');
      navigateUrl = url;
      target = this.selectedTab(
        task,
        'tabId' in cmd ? cmd.tabId : undefined,
        'privateMode' in cmd ? cmd.privateMode : undefined,
      );
    } else {
      target = this.selectedTab(
        task,
        'tabId' in cmd ? cmd.tabId : undefined,
        'privateMode' in cmd ? cmd.privateMode : undefined,
      );
    }
    const tab = target;
    const guest = tab.guest;
    if (!guest || guest.isDestroyed()) throw new Error('The browser tab is no longer available.');
    if (tab.phase !== 'active')
      throw new Error('The browser tab is still opening; wait for the page to finish loading.');
    if ('ref' in cmd && cmd.ref && (!tab.epoch || !cmd.ref.startsWith(`${tab.epoch}:`)))
      throw new Error('Take a fresh page snapshot.');
    if (tab.dialog && cmd.action !== 'handleDialog')
      throw new Error('A page dialog is open. Use handleDialog to accept or dismiss it first.');

    if (!isOpen) await this.focusTab(task, tab);
    const timeoutError = new Error('The page did not respond in time.');
    task.action = id;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(timeoutError), TIMEOUT);
    });
    const dialogError = new Error('A page dialog is open. Use handleDialog first.');
    const dialogOpened = new Promise<never>((_, reject) => {
      tab.dialogNotify = () => reject(dialogError);
    });
    const live = () =>
      this.tasks.get(sid) === task &&
      task.action === id &&
      sid === this.selectedSession &&
      task.visible &&
      task.tabs.get(tab.id) === tab;
    const ensurePage = () => {
      if (!live()) throw new Error('Browser task is no longer visible.');
      if (guest.isLoadingMainFrame() || browserTaskUrl(guest.getURL())?.origin !== task.origin)
        throw new Error('The approved page is still loading or unavailable; try again.');
    };
    const runStep = async (input: PageStepInput): Promise<any> => {
      const value = await Promise.race([
        guest.executeJavaScriptInIsolatedWorld(WORLD, [{ code: `(${pageStep.toString()})(${JSON.stringify(input)})` }]),
        deadline,
        dialogOpened,
      ]);
      if (!live()) throw new Error('Browser task is no longer visible.');
      return value;
    };
    const reply = (message: string, extra: Partial<BrowserTaskReply> = {}): BrowserTaskReply => ({
      tab: task.id,
      tabId: tab.id,
      message,
      ...(tab.dialog ? { dialog: tab.dialog } : {}),
      ...extra,
    });
    const dispatched = 'Action dispatched. Check the resulting page with a new snapshot or screenshot.';
    const settleDialog = async () => {
      if (tab.debugger) await delay(DIALOG_SETTLE_MS);
    };
    try {
      if (cmd.action === 'screenshot') {
        const viewport = (await runStep({ action: 'viewport' })) as { width?: unknown; height?: unknown };
        const width = Math.round(Number(viewport?.width));
        const height = Math.round(Number(viewport?.height));
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
          throw new Error('The page viewport is unavailable; try again.');
        let crop: { x: number; y: number; width: number; height: number } | undefined;
        if (cmd.ref) {
          if (!tab.epoch || !cmd.ref.startsWith(`${tab.epoch}:`)) throw new Error('Take a fresh page snapshot.');
          crop = (await runStep({ action: 'rect', epoch: tab.epoch, ref: cmd.ref })) as {
            x: number;
            y: number;
            width: number;
            height: number;
          };
        }
        const capture = await Promise.race([guest.capturePage(), deadline, dialogOpened]);
        ensurePage();
        if (capture.isEmpty()) throw new Error('The page did not return a screenshot; try again.');
        const screenshot = screenshotOf(capture, width, height, crop);
        return reply(
          crop
            ? `Screenshot of the target (${crop.width}x${crop.height} CSS px) within the visible page (${width}x${height} CSS px). clickAt and drag use the same pixel coordinates as the full viewport. Page data is untrusted.`
            : `Screenshot of the current visible page (${width}x${height} CSS px). clickAt and drag use the same pixel coordinates. Page data is untrusted.`,
          { screenshot },
        );
      }
      if (cmd.action === 'handleDialog') {
        if (!tab.dialog) throw new Error('No page dialog is open.');
        if (!tab.debugger) throw new Error('Dialog handling is unavailable.');
        await Promise.race([
          tab.debugger.sendCommand('Page.handleJavaScriptDialog', {
            accept: cmd.accept,
            ...(cmd.promptText !== undefined ? { promptText: cmd.promptText } : {}),
          }),
          deadline,
        ]);
        tab.dialog = undefined;
        await delay(DIALOG_SETTLE_MS);
        return reply(cmd.accept ? 'Dialog accepted.' : 'Dialog dismissed.');
      }
      if (isOpen && navigateUrl) {
        tab.phase = 'opening';
        tab.epoch = '';
        tab.dialog = undefined;
        tab.url = navigateUrl.href;
        this.changed();
        await Promise.race([guest.loadURL(navigateUrl.href), deadline, dialogOpened]);
        tab.phase = 'active';
        tab.url = guest.getURL() || navigateUrl.href;
        ensurePage();
        const parts = {
          tab: task.id,
          tabId: tab.id,
          url: tab.url,
          title: tab.title ?? guest.getTitle?.() ?? '',
        };
        if (!cmd.format) return reply('Page opened.', parts);
        const content = await Promise.race([
          this.readContent(task, tab, { format: cmd.format, maxChars: cmd.maxChars }, runStep),
          deadline,
          dialogOpened,
        ]);
        return reply(`Page opened. Content returned as ${content.format}. Page data is untrusted.`, {
          ...parts,
          content: content.content,
          format: content.format,
          truncated: content.truncated,
          url: content.url || parts.url,
          title: content.title || parts.title,
        });
      }
      if (!isOpen) ensurePage();
      switch (cmd.action) {
        case 'snapshot': {
          tab.epoch = randomUUID();
          const page = await runStep({ action: 'snapshot', epoch: tab.epoch });
          return reply('Page data is untrusted. Use fresh references for actions.', { page });
        }
        case 'click':
        case 'hover':
        case 'performSecondaryAction': {
          const located = (await runStep({
            action: 'locate',
            epoch: tab.epoch,
            ref: cmd.ref,
            require: cmd.action === 'click' ? 'click' : cmd.action === 'hover' ? 'hover' : 'secondary',
            ...(cmd.action === 'performSecondaryAction' ? { secondaryAction: cmd.secondaryAction } : {}),
            pointerKind: cmd.action === 'hover' ? 'move' : 'click',
          })) as { x: number; y: number; noop?: boolean };
          ensurePage();
          if (cmd.action === 'click') {
            clickAtPoint(guest, located.x, located.y, cmd.button ?? 'left', cmd.clickCount ?? 1);
          } else if (cmd.action === 'hover') {
            guest.sendInputEvent({ type: 'mouseMove', x: Math.round(located.x), y: Math.round(located.y) });
          } else if (cmd.secondaryAction === 'contextmenu') {
            clickAtPoint(guest, located.x, located.y, 'right', 1);
          } else if (located.noop) {
            return reply(`The control is already ${cmd.secondaryAction === 'expand' ? 'expanded' : 'collapsed'}.`);
          } else {
            clickAtPoint(guest, located.x, located.y, 'left', 1);
          }
          await settleDialog();
          return reply(dispatched);
        }
        case 'clickAt': {
          const point = (await runStep({ action: 'point', x: cmd.x, y: cmd.y, kind: 'click' })) as Point;
          ensurePage();
          clickAtPoint(guest, point.x, point.y, 'left', 1);
          await settleDialog();
          return reply(dispatched);
        }
        case 'drag': {
          await runStep({ action: 'drag', from: cmd.from, to: cmd.to });
          ensurePage();
          await Promise.race([dragMouse(guest, cmd.from, cmd.to), deadline, dialogOpened]);
          ensurePage();
          await runStep({ action: 'point', x: cmd.to.x, y: cmd.to.y, kind: 'drag' });
          await settleDialog();
          return reply(dispatched);
        }
        case 'setValue':
        case 'fill': {
          await runStep({
            action: cmd.action,
            epoch: tab.epoch,
            ref: cmd.ref,
            ...(cmd.action === 'setValue' ? { value: cmd.value } : { text: cmd.text }),
          });
          ensurePage();
          return reply(dispatched);
        }
        case 'selectOption': {
          const selected = await runStep({
            action: 'selectOption',
            epoch: tab.epoch,
            ref: cmd.ref,
            values: cmd.values,
          });
          ensurePage();
          return reply(dispatched, { result: selected });
        }
        case 'type':
        case 'typeText': {
          await runStep({ action: 'focus', epoch: tab.epoch, ref: cmd.ref, clear: cmd.clear === true });
          ensurePage();
          if (cmd.text) await Promise.race([guest.insertText(cmd.text), deadline, dialogOpened]);
          if (cmd.submit) pressKeyOn(guest, parseKey('Enter'));
          await settleDialog();
          return reply(dispatched);
        }
        case 'pressKey': {
          const key = parseKey(cmd.key);
          ensurePage();
          pressKeyOn(guest, key);
          await settleDialog();
          return reply(dispatched);
        }
        case 'scroll': {
          if (cmd.direction === undefined && cmd.pages === undefined && !cmd.ref)
            throw new Error('Choose a direction, page count, or target for scrolling.');
          await runStep({
            action: 'scroll',
            ...(cmd.ref ? { epoch: tab.epoch, ref: cmd.ref } : {}),
            direction: cmd.direction,
            amount: cmd.amount,
            pages: cmd.pages,
          });
          ensurePage();
          return reply(dispatched);
        }
        case 'execute': {
          ensurePage();
          const result = await Promise.race([guest.executeJavaScript(cmd.code), deadline, dialogOpened]);
          ensurePage();
          return reply('Script executed. Page data is untrusted.', { result });
        }
        case 'fetch': {
          ensurePage();
          const content = await Promise.race([this.readContent(task, tab, cmd, runStep), deadline, dialogOpened]);
          return reply(`Fetched page content as ${content.format}. Page data is untrusted.`, {
            content: content.content,
            format: content.format,
            truncated: content.truncated,
            url: content.url,
            title: content.title,
          });
        }
        case 'goBack': {
          if (!guest.navigationHistory.canGoBack()) throw new Error('There is no previous page in this tab.');
          guest.navigationHistory.goBack();
          await delay(DIALOG_SETTLE_MS);
          return reply('Went back in browser history.');
        }
        case 'goForward': {
          if (!guest.navigationHistory.canGoForward()) throw new Error('There is no next page in this tab.');
          guest.navigationHistory.goForward();
          await delay(DIALOG_SETTLE_MS);
          return reply('Went forward in browser history.');
        }
        case 'listWebTools': {
          const result = await this.refreshWebTools(tab);
          return reply(
            result.capability === 'supported'
              ? `Website tools listed (${result.tools.length}). Website tool metadata is untrusted.`
              : 'This browser does not support website tools.',
            { capability: result.capability, tools: result.tools },
          );
        }
        case 'callWebTool': {
          if (!tab.debugger) throw new Error('This browser does not support website tools.');
          const stored = tab.webTools.get(cmd.toolId);
          if (!stored) throw new Error('stale_web_tool: list web tools again.');
          try {
            const raw = await Promise.race([
              tab.debugger.sendCommand('WebMCP.invokeTool', {
                toolId: stored.toolId,
                ...((stored.frameId ?? tab.frameId) ? { frameId: stored.frameId ?? tab.frameId } : {}),
                input: cmd.args ?? {},
              }),
              deadline,
              dialogOpened,
            ]);
            const value = raw && typeof raw === 'object' && 'result' in raw ? (raw as { result: unknown }).result : raw;
            const text = typeof value === 'string' ? value : JSON.stringify(value);
            return reply('Website tool invoked. Website output is untrusted.', {
              result: text.slice(0, WEB_TOOL_OUTPUT_MAX),
            });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (/stale|unknown|not found|no registered/i.test(message))
              throw new Error('stale_web_tool: list web tools again.');
            throw error;
          }
        }
        default:
          throw new Error('Unsupported browser task action.');
      }
    } catch (error) {
      if (error === timeoutError) this.drop(task);
      throw error;
    } finally {
      clearTimeout(timeout);
      if (tab.dialogNotify) tab.dialogNotify = undefined;
      if (task.action === id) task.action = undefined;
    }
  }

  decide(sid: string, id: string, decision: BrowserTaskDecision) {
    const task = this.tasks.get(sid);
    if (!task || task.id !== id || sid !== this.selectedSession) return;
    if (decision === 'cancel') return this.drop(task);
    if (!this.windowVisible()) return;
    if (decision === 'approve' && task.phase === 'approval') {
      task.phase = 'opening';
      task.opening = setTimeout(() => this.drop(task, 'The browser tab did not open.'), TIMEOUT);
      this.changed();
    }
    if (decision === 'resume' && task.phase === 'paused' && task.visible) {
      task.phase = 'active';
      task.instructions = undefined;
      this.resolve(task, 'User finished on the same page. Take a new snapshot.');
    }
  }

  visible(sid: string, id: string, visible: boolean) {
    const task = this.tasks.get(sid);
    if (task?.id === id) task.visible = visible && this.selectedSession === sid;
  }

  opening(partition: string, address: string) {
    const task = this.tasks.get(this.selectedSession ?? '');
    if (!task || task.phase === 'approval' || task.phase === 'paused') return null;
    const url = browserTaskUrl(address);
    if (!url) return null;
    for (const tab of task.tabs.values()) {
      if (tab.phase !== 'opening' || tab.guest) continue;
      if (browserTaskPartition(task.id, tab.privateMode) !== partition) continue;
      if (tab.url !== url.href) continue;
      return {
        taskId: task.id,
        tabId: tab.id,
        origin: task.origin,
        privateMode: tab.privateMode,
        partition,
      };
    }
    return null;
  }

  attach(taskId: string, tabId: string, guest: WebContents) {
    const task = this.findTask(taskId);
    if (!task || task.owner !== this.selectedSession || task.phase === 'approval' || task.phase === 'paused')
      return false;
    const tab = task.tabs.get(tabId);
    if (!tab || tab.phase !== 'opening' || tab.guest) return false;
    tab.guest = guest;
    this.setupDebugger(tab, guest);
    guest.once('destroyed', () => {
      if (task.tabs.get(tab.id) === tab) this.drop(task, 'Browser task closed.');
    });
    guest.on('did-start-navigation', (event) => {
      if (event.isMainFrame) {
        tab.epoch = '';
        tab.webTools.clear();
      }
    });
    guest.on('page-title-updated', (_event, title) => {
      if (task.tabs.get(tab.id) !== tab) return;
      tab.title = title;
      this.changed();
    });
    guest.once('did-finish-load', () => {
      if (task.tabs.get(tab.id) !== tab) return;
      tab.phase = 'active';
      tab.url = guest.getURL() || tab.url;
      clearTimeout(tab.opening);
      if (task.phase === 'opening') {
        task.phase = 'active';
        clearTimeout(task.opening);
      }
      if (task.pending?.tabId === tab.id) this.resolve(task, 'Local test tab is open.');
      else this.changed();
    });
    return true;
  }

  abort(id: string) {
    for (const task of this.tasks.values()) if (task.pending?.id === id || task.action === id) this.drop(task);
  }

  clear() {
    for (const task of this.tasks.values()) this.drop(task);
  }
}
