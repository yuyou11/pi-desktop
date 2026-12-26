import { memo, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUpRightIcon,
  BookmarkIcon,
  BookOpenIcon,
  BotIcon,
  BrainIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CodeIcon,
  FilePenIcon,
  FileBoxIcon,
  FilePlus2Icon,
  FileTextIcon,
  FolderIcon,
  FolderSearchIcon,
  GitForkIcon,
  GitMergeIcon,
  GlobeIcon,
  LayersIcon,
  LightbulbIcon,
  LoaderCircleIcon,
  MessageCircleQuestionIcon,
  MessagesSquareIcon,
  MinusCircleIcon,
  RotateCcwIcon,
  SearchIcon,
  TerminalIcon,
  WrenchIcon,
  XIcon,
  type LucideIcon,
} from 'lucide-react';
import { PLAN_CHOICES } from '@shared/protocol';
import {
  ARTIFACT_MANAGE_TOOL,
  ARTIFACT_SAVE_ACTION,
  READ_SESSION_TOOL,
  desktopActivitySpec,
} from '@shared/desktop-activity';
import type { MessageKey } from '@shared/i18n';
import {
  BUILTIN_COMMAND_INFO,
  commandLabel,
  decodeCommandMessage,
  type BuiltinCommand,
  type CommandMessage,
} from '@shared/command-message';
import { decodePeerMessage } from '@shared/peer-message';
import { decodeSkillMessage, typedText, type SkillMessage } from '@shared/skill-message';
import { decodeTaskMessage, type TaskMessage } from '@shared/task-message';
import * as previews from '@shared/tool-previews';
import { CodeBlock, Markdown, MarkdownBlocks } from '@/components/common/Markdown';
import { ToolOutput } from '@/components/common/ToolOutput';
import { splitScriptHeader } from '@/lib/tool-output';
import { thoughtTail } from '@/lib/thought';
import { CopyGlyph, useCopy } from '@/components/common/Copy';
import { Tip } from '@/components/common/Tip';
import { AttachmentTiles } from '@/components/common/Attachments';
import { ContextCards } from '@/components/composer/ContextCards';
import { InlineMessage } from '@/components/common/InlineRefs';
import { decodeReferencePrompt, messageSegments, referenceToken } from '@shared/context-reference';
import { DiffRows, TermOutput, ToolPreviewView } from '@/components/common/CodeView';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Kbd } from '@/components/ui/kbd';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Textarea } from '@/components/ui/textarea';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace';
import { QuestionsItem } from './Questions';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { call } from '@/lib/api';
import { t as tr, useT } from '@/lib/i18n';
import { useShortcutHint } from '@/lib/shortcut-keys';
import { ago, fmtCost, fmtMs, fmtTok, fname, useAgo } from '@/lib/format';
import {
  bareName,
  CODEMODE_TOOL,
  codemodeSubject,
  groupStats,
  groupSummary,
  isFileTool,
  skillOf,
  toolActivity,
  toolLabel,
  toolScope,
  type NestedToolCall,
  type ToolState,
} from '@/lib/tools';
import { cn } from '@/lib/utils';
import { useApp, updateSession } from '@/store/app';
import { forgeName, forgeOfUrl } from '@shared/forge';
import {
  answerUi,
  dismissSuggested,
  doSuggestedHere,
  forkSession,
  openAgent,
  openCompressionSummary,
  openContextReference,
  openDiffRef,
  openFileRef,
  openPlan,
  openSession,
  openWorkspaceArtifact,
  sessionDraftKey,
  startSuggested,
  toggleCompactionHistory,
  toggleCompactionSummary,
  toggleHandoffHistory,
  userMessageAction,
} from '@/store/actions';
import { drafts } from '@/store/drafts';
import { findByKey, findTool, hasPendingUser, permissionTitle } from '@/store/transcript';
import type { Item, ItemOf } from '@/store/types';

// ------------------------------------------------------------ user

/** `quoted`: for each reference of the message, the transcript item it replies to (see lib/quote-links). */
export const UserItem = memo(function UserItem({
  sid,
  item,
  quoted,
}: {
  sid: string;
  item: ItemOf<'user'>;
  quoted?: (string | null)[];
}) {
  const t = useT();
  const peer = decodePeerMessage(item.text);
  if (peer) return <PeerMessageCard sessionId={peer.fromId} title={peer.fromTitle} text={peer.text} />;
  const task = decodeTaskMessage(item.text);
  if (task) return <TaskMessageCard task={task} queued={item.queued} />;
  const command = decodeCommandMessage(item.text);
  if (command) return <CommandMessageChip sid={sid} item={item} command={command} />;
  // Context the user attached is shown as cards, like in the composer; only what they typed stays text.
  const attached = decodeReferencePrompt(item.text);
  const body = attached ? attached.text : item.text;
  const skill = decodeSkillMessage(body);
  const typed = skill ? skill.args : body;
  // @ references live inline as badges; only the refs whose badge was deleted fall back to cards.
  const inline = attached
    ? messageSegments(typed, attached.references).filter((segment) => segment.kind === 'reference')
    : [];
  const shown = new Set(inline.map((segment) => (segment.kind === 'reference' ? segment.reference : null)));
  const cards = attached?.references.filter((reference) => !referenceToken(reference) || !shown.has(reference)) ?? [];
  return (
    <div
      className={cn('flex flex-col items-end gap-1.5', item.queued && 'opacity-60')}
      title={item.queued ? t('thread.queued') : undefined}
    >
      <AttachmentTiles attachments={item.attachments} />
      {!!cards.length && (
        <div className="flex max-w-[85%] justify-end">
          <ContextCards
            references={cards}
            onOpen={(reference) =>
              openContextReference(reference, quoted?.[attached?.references.indexOf(reference) ?? 0] ?? null)
            }
          />
        </div>
      )}
      {skill && <SkillChip skill={skill} />}
      {typed && (
        <div
          data-selectable
          className="max-w-[85%] rounded-2xl bg-user-bubble px-4 py-2.5 break-words whitespace-pre-wrap"
        >
          <InlineMessage text={typed} references={attached?.references ?? []} sid={sid} />
        </div>
      )}
      <MessageActions sid={sid} item={item} text={typedText(body)} />
      {item.notice && <div className="text-xs text-muted-foreground">{item.notice}</div>}
      {item.failed && (
        <div className="flex items-center gap-2 text-xs text-destructive">
          {t('thread.deliveryFailed')}
          <Button
            size="sm"
            variant="outline"
            className="h-6 px-2 text-xs"
            onClick={() => item.submission && drafts.recover(sessionDraftKey(sid), item.submission)}
          >
            {t('thread.restoreDraft')}
          </Button>
        </div>
      )}
    </div>
  );
});

/** Copy, rewind and fork under a delivered user message. `text` is what Copy puts on the clipboard. */
function MessageActions({ sid, item, text }: { sid: string; item: ItemOf<'user'>; text: string }) {
  const t = useT();
  const { copied, copy } = useCopy();
  const busy = useApp((state) => {
    const s = state.sessions[sid];
    return !!(s?.running || s?.historyBusy || hasPendingUser(s));
  });
  const relativeTime = useAgo(item.timestamp ?? Date.now(), true);
  if (!item.delivered || item.queued) return null;
  return (
    <div className="flex items-center gap-1 text-xs text-muted-foreground">
      {item.timestamp && (
        <span className="mr-1" title={new Date(item.timestamp).toLocaleString()}>
          {relativeTime}
        </span>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7"
        aria-label={t(copied ? 'thread.copiedMessage' : 'thread.copyMessage')}
        title={t(copied ? 'thread.copied' : 'thread.copyMessage')}
        onClick={() => copy(text)}
      >
        <CopyGlyph copied={copied} />
      </Button>
      {item.entryId && (
        <>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7"
                disabled={busy}
                aria-label={t('thread.rewind')}
                onClick={() => void userMessageAction(sid, item.entryId!, 'rewind')}
              >
                <RotateCcwIcon data-icon="inline-start" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t('thread.rewind.tip')}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7"
                disabled={busy}
                aria-label={t('thread.fork')}
                onClick={() => void userMessageAction(sid, item.entryId!, 'fork')}
              >
                <GitForkIcon data-icon="inline-start" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t('thread.fork.tip')}</TooltipContent>
          </Tooltip>
        </>
      )}
    </div>
  );
}

/** The task a session was started with, as a card instead of a wall of instructions. */
function TaskMessageCard({ task, queued }: { task: TaskMessage; queued?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className={cn('flex justify-end', queued && 'opacity-60')}>
      <div className="max-w-[85%] rounded-xl surface-flat bg-card px-3.5 py-2.5 text-sm">
        <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <LightbulbIcon className="size-3.5" />
          {task.title || t('suggest.title')}
        </div>
        <button
          data-selectable
          className={cn(
            'text-left text-xs break-words whitespace-pre-wrap text-muted-foreground hover:text-foreground',
            !open && 'line-clamp-3',
          )}
          onClick={() => setOpen(!open)}
          title={t('suggest.toggle')}
        >
          {task.prompt}
        </button>
      </div>
    </div>
  );
}

/** `/skill:name` shown as a badge; click to read the instructions it expanded to. */
function SkillChip({ skill }: { skill: SkillMessage }) {
  const t = useT();
  return (
    <div className="flex justify-end">
      <Popover>
        <PopoverTrigger asChild>
          <button
            className="flex items-center gap-1.5 rounded-2xl bg-user-bubble px-3.5 py-2 font-mono text-sm transition-colors hover:bg-accent data-[state=open]:bg-accent"
            title={t('thread.skillTip')}
          >
            <BookmarkIcon className="size-3.5 text-muted-foreground" />/{skill.name}
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-96 p-0">
          <div className="border-b px-3 py-2 font-mono text-xs font-medium">/skill:{skill.name}</div>
          <div data-selectable className="max-h-72 overflow-y-auto px-3 py-2 text-xs break-words whitespace-pre-wrap">
            {skill.content}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

/** A button of Pi-studio's own (Commit, Create PR, ...) shown as the command it ran; click to read the instruction it expanded to. */
function CommandMessageChip({ sid, item, command }: { sid: string; item: ItemOf<'user'>; command: CommandMessage }) {
  const t = useT();
  const userCommands = useApp((st) => st.sessions[sid]?.commands);
  const label = command.user
    ? command.name
    : commandLabel(
        command.name as BuiltinCommand,
        (userCommands ?? []).map((c) => c.name),
      );
  return (
    <div className={cn('flex flex-col items-end gap-1.5', item.queued && 'opacity-60')}>
      <Popover>
        <PopoverTrigger asChild>
          <button
            className="flex items-center gap-1.5 rounded-2xl bg-user-bubble px-3.5 py-2 font-mono text-sm transition-colors hover:bg-accent data-[state=open]:bg-accent"
            title={t('thread.commandTip')}
          >
            <TerminalIcon className="size-3.5 text-muted-foreground" />/{label}
            {command.args && <span className="max-w-64 truncate font-sans text-muted-foreground">{command.args}</span>}
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-96 p-0">
          <div className="border-b px-3 py-2">
            <div className="font-mono text-xs font-medium">/{label}</div>
            {!command.user && (
              <div className="text-xs text-muted-foreground">
                {t(BUILTIN_COMMAND_INFO[command.name as BuiltinCommand])}
              </div>
            )}
          </div>
          <div data-selectable className="max-h-72 overflow-y-auto px-3 py-2 text-xs break-words whitespace-pre-wrap">
            {command.prompt}
          </div>
        </PopoverContent>
      </Popover>
      <MessageActions sid={sid} item={item} text={typedText(item.text)} />
    </div>
  );
}

const peerStatusLabels = {
  sent: 'thread.peerSent',
  queued: 'thread.peerQueued',
  failed: 'thread.peerFailed',
  unconfirmed: 'thread.peerUnconfirmed',
} satisfies Record<ItemOf<'peerSend'>['status'], MessageKey>;

/** Both sides of a peer exchange link to the other session, not to a tool trace. */
export function PeerMessageCard({
  sessionId,
  title,
  text,
  send,
  queued,
}: {
  sessionId?: string;
  title?: string;
  text?: string;
  send?: ItemOf<'peerSend'>;
  queued?: boolean;
}) {
  const t = useT();
  const name = useApp((st) => (sessionId ? st.sessions[sessionId]?.meta.title : undefined));
  const label = title || name || sessionId;
  const status = send ? peerStatusLabels[send.status] : queued ? 'thread.peerQueued' : null;
  return (
    <div className="flex justify-start">
      <div className="max-w-[85%] rounded-xl surface-flat bg-card px-3.5 py-2.5 text-sm">
        <button
          disabled={!name}
          className="mb-1 flex max-w-full items-center gap-1.5 text-xs text-muted-foreground enabled:hover:text-foreground"
          title={t(name ? 'thread.peerOpen' : 'thread.peerGone')}
          onClick={() => sessionId && void openSession(sessionId)}
        >
          <MessagesSquareIcon className="size-3.5" />
          <span className="truncate">
            {label ? t(send ? 'thread.toSession' : 'thread.fromSession', { title: label }) : t('thread.toPeer')}
          </span>
          {name && <ArrowUpRightIcon className="size-3 shrink-0" />}
        </button>
        <div data-selectable className="break-words whitespace-pre-wrap">
          {text ?? t('thread.peerBodyUnavailable')}
        </div>
        {status && (
          <div className={cn('mt-1 text-xs text-muted-foreground', send?.status === 'failed' && 'text-destructive')}>
            {t(status)}
            {send?.error && `: ${send.error}`}
          </div>
        )}
      </div>
    </div>
  );
}

export const PeerSendItem = memo(function PeerSendItem({ item }: { item: ItemOf<'peerSend'> }) {
  return <PeerMessageCard sessionId={item.sessionId} text={item.text} send={item} />;
});

const taskEventLabels = {
  running: 'thread.taskRunning',
  done: 'thread.taskDone',
  err: 'thread.taskFailed',
  stopped: 'thread.taskStopped',
} as const satisfies Record<NonNullable<ItemOf<'taskEvent'>['task']>['state'], MessageKey>;

export const TaskEventItem = memo(function TaskEventItem({ item }: { item: ItemOf<'taskEvent'> }) {
  if (!item.task) return <TaskNotificationPreview text={item.text} />;
  const { state, title } = item.task;
  return <TaskActivity state={state} title={title} text={item.text} />;
});

function TaskActivity({ state, title, text }: NonNullable<ItemOf<'taskEvent'>['task']> & { text: string }) {
  const t = useT();
  const label = t(taskEventLabels[state], { title });
  const Icon =
    state === 'done'
      ? CheckIcon
      : state === 'err'
        ? CircleAlertIcon
        : state === 'running'
          ? LoaderCircleIcon
          : MinusCircleIcon;
  return (
    <Trace>
      <TraceCollapsible>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <TraceLine status={state === 'err' ? 'error' : undefined} className="min-w-0 basis-auto">
            <TraceIcon className={state === 'done' ? 'text-success' : state === 'running' ? 'animate-spin' : undefined}>
              <Icon />
            </TraceIcon>
            <TraceTitle className="wrap-anywhere whitespace-normal">{label}</TraceTitle>
          </TraceLine>
          {text && (
            <CollapsibleTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="text-muted-foreground"
                aria-label={t('tool.detailsFor', { label })}
              >
                {t('tool.details')}
              </Button>
            </CollapsibleTrigger>
          )}
        </div>
        {text && (
          <TraceCollapsibleContent>
            <div className="overflow-hidden rounded-lg border bg-code">
              <ToolOutput text={text} />
            </div>
          </TraceCollapsibleContent>
        )}
      </TraceCollapsible>
    </Trace>
  );
}

function TaskNotificationPreview({ text }: { text: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [clipped, setClipped] = useState(false);
  const previewRef = useRef<HTMLDivElement>(null);
  const preview = text.split('\n', 2).join('\n');
  const hasMoreLines = preview !== text;

  // Even a single log line can wrap beyond the preview in a narrow transcript.
  useLayoutEffect(() => {
    const el = previewRef.current;
    if (!el || hasMoreLines) return;
    const measure = () => setClipped(el.scrollHeight > el.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMoreLines, preview]);

  const expandable = hasMoreLines || clipped;
  return (
    <Collapsible
      open={expandable && open}
      onOpenChange={setOpen}
      className="w-full max-w-[85%] rounded-xl surface-flat border-dashed bg-card/60 px-3.5 py-2.5 text-sm"
    >
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <TerminalIcon className="size-3.5 shrink-0" />
        {t('thread.taskEvent')}
      </div>
      <div ref={previewRef} data-selectable className="mt-1.5 line-clamp-2 break-words whitespace-pre-wrap">
        {preview}
      </div>
      {expandable && (
        <>
          <CollapsibleTrigger className="group mt-2 ml-auto flex items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            {t(open ? 'thread.hideTaskReport' : 'thread.showTaskReport')}
            <ChevronDownIcon className="size-3 group-data-[state=open]:rotate-180 motion-safe:transition-transform" />
          </CollapsibleTrigger>
          <CollapsibleContent className="overflow-hidden motion-safe:data-[state=closed]:animate-collapsible-up motion-safe:data-[state=open]:animate-collapsible-down">
            <div
              data-selectable
              className="mt-1.5 rounded-lg bg-muted/40 px-2.5 py-2 text-xs break-words whitespace-pre-wrap"
            >
              {text}
            </div>
          </CollapsibleContent>
        </>
      )}
    </Collapsible>
  );
}

// ------------------------------------------------------------ PR events

/**
 * A turn Pi-studio started because something happened on the pull request. It belongs to
 * the agent side of the conversation: no user bubble, and it says what it is doing now.
 */
export const PrEventItem = memo(function PrEventItem({ sid, item }: { sid: string; item: ItemOf<'prEvent'> }) {
  const t = useT();
  const running = useApp((st) => !!st.sessions[sid]?.running);
  const waiting = useApp((st) => !!st.sessions[sid]?.waiting);
  const [open, setOpen] = useState(false);
  const { event } = item;
  const look = {
    'ci-fail': { Icon: CircleAlertIcon, tone: 'text-destructive', label: t('prevent.ciFail') },
    conflict: { Icon: GitMergeIcon, tone: 'text-warning', label: t('pr.conflicts') },
    notes: { Icon: MessagesSquareIcon, tone: 'text-info', label: t('prevent.notes') },
    merge: { Icon: GitMergeIcon, tone: 'text-success', label: t('prevent.merge') },
  }[event.kind];
  return (
    <div className="flex justify-start">
      <div className="w-full max-w-[85%] rounded-xl border border-dashed bg-card/60 px-3.5 py-2.5 text-sm">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <look.Icon className={cn('size-3.5 shrink-0', look.tone)} />
          <span className={cn('font-medium', look.tone)}>{look.label}</span>
          <span className="opacity-50">·</span>
          <button
            className="truncate hover:text-foreground"
            title={t('prevent.openOn', { forge: forgeName(forgeOfUrl(event.url)) })}
            onClick={() => void call('app:openExternal', event.url)}
          >
            PR #{event.num}
          </button>
          <span className="ml-auto shrink-0 tabular-nums">{ago(item.at)}</span>
        </div>
        <div className="mt-1.5 text-foreground">{event.summary}</div>
        {!!event.failed?.length && (
          <ul className="space-y-0.5 mt-1 text-xs">
            {event.failed.map((f) => (
              <li key={f.name} className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                <span className="size-1.5 shrink-0 rounded-full bg-destructive" />
                {f.url ? (
                  <button
                    className="truncate hover:text-foreground hover:underline"
                    title={t('prevent.openLog')}
                    onClick={() => void call('app:openExternal', f.url!)}
                  >
                    {f.name}
                  </button>
                ) : (
                  <span className="truncate">{f.name}</span>
                )}
              </li>
            ))}
          </ul>
        )}
        {!!event.notes?.length && (
          <ul className="space-y-1.5 mt-1.5">
            {event.notes.map((n) => (
              <li key={n.id} className="rounded-lg bg-muted/50 px-2.5 py-1.5 text-xs">
                <span className="text-muted-foreground">@{n.author}</span>
                <div className="mt-0.5 line-clamp-3 break-words whitespace-pre-wrap text-foreground/90">{n.body}</div>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-2 flex items-center gap-2 text-xs">
          {waiting ? (
            <span className="flex items-center gap-1.5 text-warning">
              <CircleAlertIcon className="size-3.5" />
              {t('prevent.waiting')}
            </span>
          ) : running ? (
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <LoaderCircleIcon className="size-3.5 animate-spin" />
              {t('prevent.working')}
            </span>
          ) : (
            <span className="text-muted-foreground">{t('prevent.trigger')}</span>
          )}
          <button
            className="ml-auto flex items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
            onClick={() => setOpen(!open)}
          >
            {t(open ? 'prevent.collapse' : 'prevent.showInstruction')}
            <ChevronDownIcon
              className={cn('size-3 transition-transform motion-reduce:transition-none', open && 'rotate-180')}
            />
          </button>
        </div>
        {open && (
          <div
            data-selectable
            className="mt-1.5 rounded-lg bg-muted/40 px-2.5 py-2 text-xs whitespace-pre-wrap text-muted-foreground"
          >
            {event.instruction}
          </div>
        )}
      </div>
    </div>
  );
});

// ------------------------------------------------------------ suggested tasks

/** Work the agent noticed outside the current task: the user decides where (or whether) it runs. */
export const SuggestItem = memo(function SuggestItem({ sid, item }: { sid: string; item: ItemOf<'suggest'> }) {
  const t = useT();
  const decided = useApp((st) => st.sessions[sid]?.meta.suggestions);
  const [open, setOpen] = useState<number | null>(null);
  const open_ = (id: string) => void openSession(id);
  const waiting = item.tasks
    .map((task, index) => ({ task, index }))
    .filter(({ index }) => !decided?.[`${item.toolCallId}:${index}`]);
  return (
    <div className="rounded-xl surface-flat bg-card px-4 py-3 text-sm">
      <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <LightbulbIcon className="size-3.5" />
        {t('suggest.title')}
        <span className="font-normal">{t('suggest.sub')}</span>
      </div>
      <div className="divide-y">
        {item.tasks.map((task, index) => {
          const state = decided?.[`${item.toolCallId}:${index}`];
          return (
            <div key={index} className="py-2.5 first:pt-0 last:pb-0">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{task.title}</span>
                    {task.codeFolder && (
                      <span
                        className="inline-flex min-w-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
                        title={task.codeFolder}
                      >
                        <CodeIcon className="size-3 shrink-0" />
                        <span className="truncate">{fname(task.codeFolder)}</span>
                      </span>
                    )}
                  </div>
                  <button
                    className={cn(
                      'mt-0.5 text-left text-xs text-muted-foreground hover:text-foreground',
                      open !== index && 'line-clamp-2',
                    )}
                    onClick={() => setOpen(open === index ? null : index)}
                    title={t('suggest.toggle')}
                  >
                    {task.prompt}
                  </button>
                </div>
                {!state && (
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="sm"
                      className="h-7"
                      onClick={() => void startSuggested(sid, item, index, task)}
                      title={t(task.codeFolder ? 'suggest.startCodeTip' : 'suggest.startTip')}
                    >
                      {t('suggest.start')}
                    </Button>
                    {!task.codeFolder && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7"
                        onClick={() => void doSuggestedHere(sid, item, index, task)}
                        title={t('suggest.doHereTip')}
                      >
                        {t('suggest.doHere')}
                      </Button>
                    )}
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-7"
                      aria-label={t('suggest.dismiss')}
                      title={t('suggest.dismiss')}
                      onClick={() => void dismissSuggested(sid, item, index)}
                    >
                      <XIcon className="size-3.5" />
                    </Button>
                  </div>
                )}
              </div>
              {state && (
                <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                  {state.state === 'started' && (
                    <>
                      <CheckIcon className="size-3.5 text-success" />
                      {t('suggest.started')}
                      {state.sessionId && (
                        <button className="text-primary hover:underline" onClick={() => open_(state.sessionId!)}>
                          {t('suggest.open')}
                        </button>
                      )}
                    </>
                  )}
                  {state.state === 'here' && (
                    <>
                      <CheckIcon className="size-3.5 text-success" />
                      {t('suggest.sentHere')}
                    </>
                  )}
                  {state.state === 'dismissed' && <>{t('suggest.dismissed')}</>}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {waiting.length > 1 && (
        <div className="mt-2.5 flex justify-end border-t pt-2.5">
          <Button
            size="sm"
            variant="outline"
            className="h-7"
            onClick={() => waiting.forEach(({ task, index }) => void startSuggested(sid, item, index, task))}
          >
            {t('suggest.startAll')}
          </Button>
        </div>
      )}
    </div>
  );
});

// ------------------------------------------------------------ assistant text and notes

export const TextItem = memo(function TextItem({ sid, item }: { sid: string; item: ItemOf<'text'> }) {
  return (
    <MarkdownBlocks text={item.text} animate={!!item.live} sessionId={sid}>
      {item.live && <span className="ml-0.5 inline-block size-2 animate-pulse rounded-full bg-primary align-middle" />}
    </MarkdownBlocks>
  );
});

/**
 * A command the user ran with `!` in the session's own shell. pi keeps the output in the conversation, so
 * it reads like a terminal block: streamed while it runs, then with its exit code.
 */
export const BashItem = memo(function BashItem({ item }: { item: ItemOf<'bash'> }) {
  const t = useT();
  const status = item.running ? (
    <LoaderCircleIcon className="size-3.5 animate-spin" aria-label={t('thread.shellRunning')} />
  ) : item.cancelled ? (
    <span className="text-muted-foreground">{t('thread.shellCancelled')}</span>
  ) : item.exitCode ? (
    <span className="text-destructive">{t('thread.shellExit', { code: item.exitCode })}</span>
  ) : null;
  return (
    <div className="overflow-hidden rounded-xl surface-flat bg-card/60" data-testid="bash-item">
      <div className="flex items-center gap-2 border-b bg-muted/40 px-3 py-1.5 text-xs">
        <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-mono text-foreground">
          {item.excluded ? '!!' : '!'}
          {item.command}
        </span>
        {item.excluded && <span className="shrink-0 text-muted-foreground">{t('thread.shellExcluded')}</span>}
        {status}
        <span className="shrink-0 text-muted-foreground/70 tabular-nums">{ago(item.at)}</span>
      </div>
      {item.error ? (
        <div className="px-3 py-2 text-xs whitespace-pre-wrap text-destructive">{item.error}</div>
      ) : (
        !!item.output && <TermOutput out={item.output} />
      )}
      {item.truncated && (
        <div className="border-t px-3 py-1.5 text-xs text-muted-foreground" title={item.fullOutputPath}>
          {t('thread.shellTruncated')}
        </div>
      )}
    </div>
  );
});

export const NoteItem = memo(function NoteItem({ item }: { item: ItemOf<'note'> }) {
  return (
    <div
      className={cn(
        'rounded-md px-3 py-1.5 text-xs whitespace-pre-wrap',
        item.level === 'error' ? 'bg-destructive/10 text-destructive' : 'text-muted-foreground',
      )}
    >
      {item.text}
    </div>
  );
});

/** `forkAt`: the user message that follows this turn; branching just before it keeps the conversation up to here. Without one, this turn is the last. */
export const FootItem = memo(function FootItem({
  sid,
  item,
  prevText,
  forkAt,
}: {
  sid: string;
  item: ItemOf<'foot'>;
  prevText?: string;
  forkAt?: string;
}) {
  const t = useT();
  const { copied, copy } = useCopy();
  const relativeTime = useAgo(item.t, true);
  return (
    <div className="flex items-center gap-1 text-xs text-muted-foreground">
      <Button
        variant="ghost"
        size="icon"
        className="size-7"
        title={t(copied ? 'foot.copied' : 'foot.copy')}
        onClick={() => copy(prevText ?? '')}
      >
        <CopyGlyph copied={copied} />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="size-7"
        title={t('foot.fork')}
        onClick={() => void (forkAt ? userMessageAction(sid, forkAt, 'fork', false) : forkSession(sid))}
      >
        <GitForkIcon className="size-3.5" />
      </Button>
      <span>{relativeTime}</span>
      {item.usage && <span>· {item.usage}</span>}
    </div>
  );
});

// ------------------------------------------------------------ compaction

/**
 * One deterministic compression: the transcript keeps every message, and this line only marks
 * where the next request switched to the checkpoint. Its summary opens in the right-side panel.
 */
export const CompressionItem = memo(function CompressionItem({
  sid,
  item,
}: {
  sid: string;
  item: ItemOf<'compression'>;
}) {
  const t = useT();
  return (
    <button
      type="button"
      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      title={t('compact.openSummary')}
      onClick={() => openCompressionSummary(sid, item.key)}
    >
      <LayersIcon className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{t('compact.line', { n: item.messages, tokens: fmtTok(item.tokens) })}</span>
      <ChevronRightIcon className="ml-auto size-3.5 shrink-0 opacity-60" />
    </button>
  );
});

/**
 * A compaction checkpoint. The summary is what the model keeps; the messages it replaced sit above
 * the card and stay hidden until asked for, so a long conversation still reads as one page.
 */
export const CompactionItem = memo(function CompactionItem({
  sid,
  item,
  before,
}: {
  sid: string;
  item: ItemOf<'compaction'>;
  before: number;
}) {
  const t = useT();
  const earlier = before + item.hidden;
  return (
    <div className="rounded-xl surface-flat bg-muted/20">
      <div className="flex items-center gap-2 px-3.5 py-2.5 text-sm">
        <LayersIcon className="size-4 shrink-0 text-muted-foreground" />
        <span className="shrink-0 font-medium">{t('compact.title')}</span>
        {item.tokensBefore != null && (
          <span className="min-w-0 truncate text-xs text-muted-foreground">
            {item.tokensAfter != null
              ? t('compact.sizes', { before: fmtTok(item.tokensBefore), after: fmtTok(item.tokensAfter) })
              : t('compact.before', { before: fmtTok(item.tokensBefore) })}
          </span>
        )}
        <span className="flex-1" />
        {earlier > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 shrink-0 px-2 text-xs"
            disabled={item.loading}
            onClick={() => void toggleCompactionHistory(sid, item.key)}
          >
            {item.loading
              ? t('compact.loadingEarlier')
              : t(item.open ? 'compact.hideEarlier' : 'compact.showEarlier', { n: earlier })}
          </Button>
        )}
        <button
          className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          title={t('compact.summaryTip')}
          aria-expanded={item.openSummary}
          onClick={() => toggleCompactionSummary(sid, item.key)}
        >
          <ChevronDownIcon
            className={cn(
              'size-3.5 transition-transform motion-reduce:transition-none',
              !item.openSummary && '-rotate-90',
            )}
          />
        </button>
      </div>
      {item.openSummary && item.summary && (
        <div className="border-t px-3.5 py-2.5 text-sm">
          <Markdown text={item.summary} />
        </div>
      )}
    </div>
  );
});

// ------------------------------------------------------------ idle rebuild

/**
 * An idle rebuild: the card the model was handed instead of the conversation. The messages it replaced
 * sit above it and stay hidden until asked for, so the page reads as one continuous conversation.
 */
export const HandoffItem = memo(function HandoffItem({
  sid,
  item,
  before,
}: {
  sid: string;
  item: ItemOf<'handoff'>;
  before: number;
}) {
  const t = useT();
  const earlier = before + item.hidden;
  return (
    <div className="rounded-xl surface-flat bg-muted/20">
      <div className="flex items-center gap-2 px-3.5 py-2.5 text-sm">
        <RotateCcwIcon className="size-4 shrink-0 text-muted-foreground" />
        <span className="shrink-0 font-medium">{t('handoff.title')}</span>
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          {t('handoff.card', { idle: item.idle, tokens: fmtTok(item.tokensBefore ?? 0) })}
        </span>
        <Tip>{t('handoff.tip')}</Tip>
        <span className="flex-1" />
        {earlier > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 shrink-0 px-2 text-xs"
            disabled={item.loading}
            onClick={() => void toggleHandoffHistory(sid, item.key)}
          >
            {item.loading
              ? t('compact.loadingEarlier')
              : t(item.open ? 'compact.hideEarlier' : 'compact.showEarlier', { n: earlier })}
          </Button>
        )}
      </div>
    </div>
  );
});

// ------------------------------------------------------------ todos
export function TodoList({
  items,
  variant = 'checkboxes',
}: {
  items: ItemOf<'todos'>['items'];
  variant?: 'checkboxes' | 'dots';
}) {
  const dots = variant === 'dots';
  return (
    <ul className={dots ? 'space-y-2' : 'space-y-1'}>
      {items.map((t, i) => (
        <li
          key={i}
          className={cn(
            'flex items-start gap-2 text-sm',
            t.status === 'completed' && 'text-muted-foreground line-through',
            t.status === 'in_progress' && 'font-medium',
            dots && t.status === 'pending' && 'text-muted-foreground',
          )}
        >
          <span
            aria-hidden
            className={cn(
              'mt-[3px] flex size-3.5 shrink-0 items-center justify-center',
              dots ? 'rounded-full' : 'rounded-[4px] border',
              t.status === 'completed' && 'border-primary bg-primary text-primary-foreground',
              t.status === 'in_progress' && 'border border-primary',
            )}
          >
            {t.status === 'completed' && <CheckIcon className="size-2.5" strokeWidth={3} />}
            {t.status === 'in_progress' && <span className="size-1.5 rounded-full bg-primary" />}
            {dots && t.status === 'pending' && <span className="size-2 rounded-full bg-muted-foreground/40" />}
          </span>
          <span className="min-w-0 wrap-anywhere">
            {t.status === 'in_progress' && t.activeForm ? t.activeForm : t.content}
          </span>
        </li>
      ))}
    </ul>
  );
}

// ------------------------------------------------------------ tool groups

function setToolGroupOpen(sid: string, key: string, open: boolean) {
  updateSession(sid, (v) => {
    const g = findByKey(v, key);
    if (g?.kind !== 'group') return;
    g.open = open;
    g.userToggled = true;
  });
}
function toggleTool(sid: string, id: string) {
  updateSession(sid, (v) => {
    const found = findTool(v, id);
    if (found) found.tool.open = !found.tool.open;
  });
}
function setThoughtsOpen(sid: string, key: string, open: boolean) {
  updateSession(sid, (v) => {
    const g = findByKey(v, key);
    if (g?.kind === 'group') g.thoughtsOpen = open;
  });
}
function setWorkFoldOpen(sid: string, textKey: string, open: boolean) {
  updateSession(sid, (v) => {
    const text = findByKey(v, textKey);
    if (text?.kind === 'text') text.workOpen = open;
  });
}

const Stat = ({ add, del }: { add?: number; del?: number }) => (
  <>
    {!!add && <span className="font-mono text-xs text-success">+{add}</span>}
    {!!del && <span className="font-mono text-xs text-destructive">−{del}</span>}
  </>
);

/** What a read tool returned for an image file, so the viewer can show files outside the session too. */
const readImageSrc = (tool: ToolState) => (tool.preview?.type === 'image' ? tool.preview.images[0]?.src : undefined);

function DesktopActivityRow({
  sid,
  tool,
  activity,
}: {
  sid: string;
  tool: ToolState;
  activity: NonNullable<ReturnType<typeof toolActivity>>;
}) {
  const t = useT();
  const status =
    tool.status === 'running'
      ? 'running'
      : tool.status === 'err'
        ? 'error'
        : tool.status === 'denied'
          ? 'pending'
          : undefined;
  const artifact =
    tool.name === ARTIFACT_MANAGE_TOOL && tool.args.action === ARTIFACT_SAVE_ACTION && tool.status === 'done'
      ? tool.activityDetails?.artifact
      : undefined;
  const Icon =
    tool.name === ARTIFACT_MANAGE_TOOL
      ? FileBoxIcon
      : tool.name === READ_SESSION_TOOL
        ? MessagesSquareIcon
        : WrenchIcon;
  return (
    <TraceCollapsible open={tool.open} onOpenChange={() => toggleTool(sid, tool.id)}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <TraceLine status={status} className="min-w-0 flex-1 basis-40">
          <TraceIcon>
            <Icon />
          </TraceIcon>
          <TraceTitle className={cn('wrap-anywhere whitespace-normal', !activity.status && 'text-foreground/90')}>
            {activity.status
              ? t('tool.activityFailed', { activity: activity.description, status: activity.status })
              : activity.description}
          </TraceTitle>
        </TraceLine>
        {artifact && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="shrink-0 text-xs text-primary"
            onClick={() => openWorkspaceArtifact(sid, artifact.id, artifact.title)}
          >
            {t('tool.preview')}
          </Button>
        )}
        <CollapsibleTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="shrink-0 text-xs text-muted-foreground"
            aria-label={t('tool.detailsFor', { label: activity.description })}
          >
            {t('tool.details')}
          </Button>
        </CollapsibleTrigger>
      </div>
      <TraceCollapsibleContent>
        <div className="overflow-hidden rounded-lg border bg-code">
          <div className="border-b px-3 py-1.5 font-mono text-xs wrap-anywhere" data-selectable>
            {tool.name}
          </div>
          <ToolDetail sid={sid} tool={tool} />
        </div>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

function ToolDetail({ sid, tool, rowIds }: { sid: string; tool: ToolState; rowIds?: Set<string> }) {
  if (tool.preview)
    return (
      <ToolPreviewView
        preview={tool.preview}
        path={tool.path ?? ''}
        sid={sid}
        onOpenImage={tool.path ? (src) => void openFileRef(tool.path!, undefined, src) : undefined}
      />
    );
  if (tool.kind === 'bash') return <TermOutput cmd={tool.cmd} dir={tool.dir} out={tool.output ?? ''} />;
  if (bareName(tool.name) === CODEMODE_TOOL) return <CodemodeDetail tool={tool} rowIds={rowIds} />;
  if (tool.output) return <ToolOutput text={tool.output} />;
  return (
    <div className="px-3 py-2 text-xs text-muted-foreground">
      {tr(tool.status === 'running' ? 'tool.running' : 'tool.noOutput')}
    </div>
  );
}

/** How a nested call's status looks: the tool rows' icons and line states, one size down. */
const CALL_LOOK: Record<
  NestedToolCall['status'],
  { Icon: LucideIcon; tone: string; status?: 'running' | 'error' | 'pending' }
> = {
  running: { Icon: LoaderCircleIcon, tone: 'animate-spin', status: 'running' },
  ok: { Icon: CheckIcon, tone: 'text-success' },
  error: { Icon: XIcon, tone: 'text-destructive', status: 'error' },
  cancelled: { Icon: MinusCircleIcon, tone: 'text-muted-foreground', status: 'pending' },
};

/** The tools a codemode script called: name, arguments, how long each took, and what failed. */
function NestedCalls({ calls }: { calls: NestedToolCall[] }) {
  const t = useT();
  return (
    <div className="border-t first:border-t-0">
      <div className="px-3 pt-1.5 pb-1 text-xs text-muted-foreground">
        {t(calls.length === 1 ? 'tool.ranCall' : 'tool.ranCalls', { n: calls.length })}
      </div>
      <Trace className="gap-0.5 px-3 pb-1.5">
        {calls.map((c, i) => {
          const look = CALL_LOOK[c.status];
          return (
            <div key={i}>
              <TraceLine status={look.status} className="w-full text-xs">
                <TraceIcon className={look.tone}>
                  <look.Icon className="size-3.5" />
                </TraceIcon>
                <TraceTitle
                  className={cn('shrink-0 font-mono text-foreground/90', c.status === 'error' && 'text-destructive')}
                >
                  {c.name}
                </TraceTitle>
                {c.args && (
                  <TraceDescription className="min-w-0 flex-1 shrink truncate font-mono" title={c.args}>
                    {c.args}
                  </TraceDescription>
                )}
                {c.durationMs != null && <TraceDescription>{fmtMs(c.durationMs)}</TraceDescription>}
                {!!c.cost && <TraceDescription>{fmtCost(c.cost)}</TraceDescription>}
              </TraceLine>
              {c.error && <div className="mt-0.5 pl-5 break-words whitespace-pre-wrap text-destructive">{c.error}</div>}
            </div>
          );
        })}
      </Trace>
    </div>
  );
}

/** A codemode call: when the script ran, the script, the tools it called, then its output. */
function CodemodeDetail({ tool, rowIds }: { tool: ToolState; rowIds?: Set<string> }) {
  const t = useT();
  const head = tool.output ? splitScriptHeader(tool.output) : null;
  const code = typeof tool.args?.code === 'string' ? tool.args.code.trim() : '';
  const body = (head ? head.body : (tool.output ?? '')).trim();
  const calls = tool.calls?.filter((call) => !call.id || !rowIds?.has(call.id));
  const failed = tool.status !== 'running' && (tool.status === 'err' || (head ? !head.ok : false));
  return (
    <>
      {failed && (
        <div className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-destructive">
          <CodeIcon className="size-3.5 shrink-0" />
          <span>{t('tool.scriptFailed')}</span>
        </div>
      )}
      {!!code && <CodeBlock lang="js" code={code} flush collapsible />}
      {!!calls?.length && <NestedCalls calls={calls} />}
      {!!body && <ToolOutput text={body} />}
    </>
  );
}

/** "Ran" + "npm test": the verb stays muted, the subject is brighter (like Pi-studio Code's tool list). */
function splitLabel(tool: ToolState, rowIds?: ReadonlySet<string>): [string, string] {
  if (tool.kind === 'agent') return [tr(tool.status === 'running' ? 'tool.runningAgent' : 'tool.ranAgent'), tool.desc];
  if (bareName(tool.name) === CODEMODE_TOOL) {
    const what = codemodeSubject(tool, rowIds);
    return [tr(tool.status === 'running' ? 'toolLabel.scripting' : 'toolLabel.scripted'), what];
  }
  if (tool.kind === 'other') return [toolLabel(tool), ''];
  const skill = skillOf(tool);
  if (skill) return [tr(tool.status === 'running' ? 'toolLabel.skillLoading' : 'toolLabel.skillLoaded'), skill];
  if (tool.kind === 'websearch')
    return [tr(tool.status === 'running' ? 'toolLabel.webSearching.verb' : 'toolLabel.webSearched.verb'), tool.q];
  const label = toolLabel(tool);
  const cut = label.indexOf(' ');
  return cut < 0 ? [label, ''] : [label.slice(0, cut), label.slice(cut + 1)];
}

/** The icon a tool row starts with: the kind of work it does. */
function ToolIcon({ tool }: { tool: ToolState }) {
  if (bareName(tool.name) === CODEMODE_TOOL) return <CodeIcon />;
  if (skillOf(tool)) return <BookOpenIcon />;
  switch (tool.kind) {
    case 'read':
      return <FileTextIcon />;
    case 'edit':
      return <FilePenIcon />;
    case 'write':
      return <FilePlus2Icon />;
    case 'bash':
      return <TerminalIcon />;
    case 'grep':
      return <SearchIcon />;
    case 'glob':
      return <FolderSearchIcon />;
    case 'ls':
      return <FolderIcon />;
    case 'agent':
      return <BotIcon />;
    case 'websearch':
      return <GlobeIcon />;
    default:
      return <WrenchIcon />;
  }
}

const ToolRow = memo(function ToolRow({ sid, tool, rowIds }: { sid: string; tool: ToolState; rowIds?: Set<string> }) {
  const t = useT();
  const running = tool.status === 'running';
  const err = tool.status === 'err',
    denied = tool.status === 'denied';
  const activity = toolActivity(tool, t);
  if (activity) return <DesktopActivityRow sid={sid} tool={tool} activity={activity} />;
  const status = running ? 'running' : err ? 'error' : denied ? 'pending' : undefined;
  const [verb, subject] = splitLabel(tool, rowIds);
  const scope = toolScope(tool);
  const wallTime =
    bareName(tool.name) === CODEMODE_TOOL && tool.output ? splitScriptHeader(tool.output)?.secs : undefined;
  const expandable = tool.kind !== 'agent';
  const toggle = () => (expandable ? toggleTool(sid, tool.id) : openAgent(sid, tool.id));
  const extra = tool.kind === 'agent' && (
    <>
      {tool.sub ? (
        <TraceDescription className="shrink">
          {t(tool.sub.toolUses === 1 ? 'tool.use' : 'tool.uses', {
            n: tool.sub.toolUses,
            tokens: fmtTok(tool.sub.tokens),
          })}
          {running && tool.sub.activity ? ` · ${tool.sub.activity}` : ''}
        </TraceDescription>
      ) : (
        tool.summary && <TraceDescription className="min-w-0 shrink truncate">{tool.summary}</TraceDescription>
      )}
      {err && <TraceDescription className="text-destructive">{t('tool.failed')}</TraceDescription>}
      {denied && <TraceDescription className="text-foreground/80">{t('tool.blocked')}</TraceDescription>}
    </>
  );
  return (
    <TraceCollapsible
      open={expandable && tool.open}
      onOpenChange={(open) => (expandable && open !== tool.open ? toggleTool(sid, tool.id) : undefined)}
    >
      <div
        className={cn(
          'group/tool w-fit max-w-full min-w-0 cursor-pointer rounded-lg text-left transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/30',
          err && 'hover:text-destructive',
        )}
        role="button"
        tabIndex={0}
        aria-expanded={expandable ? tool.open : undefined}
        title={toolLabel(tool, t, rowIds)}
        onClick={toggle}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), toggle())}
      >
        <TraceLine status={status} className={cn(!err && 'group-hover/tool:text-foreground')}>
          <TraceIcon>
            <ToolIcon tool={tool} />
          </TraceIcon>
          <TraceTitle className="flex items-baseline gap-1.5">
            <span className={cn('shrink-0', running && 'shimmer')}>{verb}</span>
            {subject &&
              (isFileTool(tool) ? (
                <button
                  className={cn(
                    'min-w-0 truncate text-foreground/90 hover:underline',
                    err && 'text-destructive',
                    denied && 'line-through',
                  )}
                  title={t('tool.openFile', { path: tool.path ?? '' })}
                  onClick={(e) => {
                    e.stopPropagation();
                    void openFileRef(
                      tool.path!,
                      tool.kind === 'read' ? tool.args?.offset : tool.firstChangedLine,
                      readImageSrc(tool),
                    );
                  }}
                >
                  {subject}
                </button>
              ) : (
                <span
                  className={cn(
                    'min-w-0 truncate text-foreground/90',
                    err && 'text-destructive',
                    denied && 'line-through',
                  )}
                >
                  {subject}
                </span>
              ))}
          </TraceTitle>
          {scope && (
            <TraceDescription className="min-w-0 shrink truncate" title={scope}>
              {scope}
            </TraceDescription>
          )}
          {tool.kind === 'websearch' && tool.count != null && (
            <TraceDescription>
              {t(tool.count === 1 ? 'tool.result' : 'tool.results', { n: tool.count })}
            </TraceDescription>
          )}
          {extra}
          {wallTime && <TraceDescription>{t('tool.wallTime', { secs: wallTime })}</TraceDescription>}
          {!!(tool.add || tool.del) && (
            <TraceDescription>
              <Stat add={tool.add} del={tool.del} />
            </TraceDescription>
          )}
          <TraceIcon
            className={cn('transition-transform motion-reduce:transition-none', expandable && tool.open && 'rotate-90')}
          >
            <ChevronRightIcon />
          </TraceIcon>
        </TraceLine>
      </div>
      {expandable && (
        <TraceCollapsibleContent>
          <div className="overflow-hidden rounded-lg border bg-code">
            <ToolDetail sid={sid} tool={tool} rowIds={rowIds} />
            {isFileTool(tool) && tool.status === 'done' && tool.kind !== 'read' && (
              <button
                className="w-full border-t px-3 py-1 text-left text-xs text-primary hover:bg-accent"
                onClick={() => openDiffRef(tool.path!)}
              >
                {t('tool.viewDiff')}
              </button>
            )}
          </div>
        </TraceCollapsibleContent>
      )}
    </TraceCollapsible>
  );
});

const TOOL_PREVIEW_ROWS = 10;
const THOUGHT_PREVIEW_LINES = 10;
const thoughtSeconds = (elapsedMs: number) => Math.max(1, Math.round(elapsedMs / 1000));

function RecentTraceRows<T>({
  rows,
  showAll,
  onShowAllChange,
  renderRow,
}: {
  rows: readonly T[];
  showAll: boolean;
  onShowAllChange: (showAll: boolean) => void;
  renderRow: (row: T, index: number) => ReactNode;
}) {
  const t = useT();
  const listId = useId();
  const olderCount = Math.max(0, rows.length - TOOL_PREVIEW_ROWS);
  const first = showAll ? 0 : olderCount;
  return (
    <div className="relative">
      <Trace id={listId} className="gap-1.5">
        {rows.slice(first).map((row, i) => renderRow(row, first + i))}
      </Trace>
      {olderCount > 0 && (
        <div
          className={cn(
            'pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center',
            !showAll &&
              'before:absolute before:inset-x-0 before:bottom-0 before:h-10 before:bg-linear-to-b before:from-transparent before:to-background/85',
          )}
        >
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="pointer-events-auto relative bg-background/85 hover:bg-background"
            aria-controls={listId}
            aria-expanded={showAll}
            onClick={() => onShowAllChange(!showAll)}
          >
            {t(showAll ? 'group.showLess' : 'group.showMore', { n: olderCount })}
            <ChevronDownIcon aria-hidden="true" className={cn(showAll && 'rotate-180')} />
          </Button>
        </div>
      )}
    </div>
  );
}

function ThoughtPreview({ thoughts }: { thoughts: ItemOf<'group'>['thoughts'] }) {
  const t = useT();
  const id = useId();
  const viewportRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  const [showAll, setShowAll] = useState(false);

  useLayoutEffect(() => {
    const viewport = viewportRef.current!;
    const body = bodyRef.current!;
    const measure = () => {
      const lineHeight = Number.parseFloat(getComputedStyle(viewport).lineHeight);
      const tooTall = body.getBoundingClientRect().height > lineHeight * THOUGHT_PREVIEW_LINES;
      setOverflows(tooTall);
      if (!tooTall) setShowAll(false);
    };
    // Observe the full body, not just the clipped viewport: streaming can grow it without moving the viewport.
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    measure();
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <div
        id={id}
        ref={viewportRef}
        className="flex flex-col justify-end overflow-clip text-sm"
        style={{ maxHeight: showAll ? undefined : `${THOUGHT_PREVIEW_LINES}lh` }}
      >
        <div ref={bodyRef} className="space-y-1.5 shrink-0">
          {thoughts.map((step, index) => (
            <div key={index} className="space-y-1">
              <div className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
                <span aria-hidden="true" className="flex-1 border-t border-divider" />
                {!step.done
                  ? t('tool.thinking')
                  : step.elapsedMs !== undefined && t('tool.wallTime', { secs: thoughtSeconds(step.elapsedMs) })}
              </div>
              {step.text && (
                <p data-selectable className="whitespace-pre-wrap">
                  {step.text}
                </p>
              )}
            </div>
          ))}
        </div>
      </div>
      {overflows && (
        <div className="mt-1 flex justify-center">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-controls={id}
            aria-expanded={showAll}
            onClick={() => setShowAll(!showAll)}
          >
            {t(showAll ? 'group.showLess' : 'group.showFullThought')}
            <ChevronDownIcon aria-hidden="true" className={cn(showAll && 'rotate-180')} />
          </Button>
        </div>
      )}
    </>
  );
}

export const GroupItem = memo(function GroupItem({
  sid,
  item,
  view,
}: {
  sid: string;
  item: ItemOf<'group'>;
  view: string;
}) {
  const t = useT();
  const [showAllTools, setShowAllTools] = useState(false);
  // Thinking is always its own row: collapsed while it streams (the label says so) and after it ends
  // (the label is the last words it reached), opened by a click to watch the text arrive.
  const thoughts = item.thoughts.filter((step) => step.text || !step.done);
  if (!item.tools.length && !thoughts.length) return null;
  const thinking = thoughts.some((step) => !step.done);
  const thoughtsOpen = item.thoughtsOpen ?? view !== 'normal';
  const tail = thoughtTail(thoughts.at(-1)?.text ?? '');
  const running =
    item.tools.find((tool) => tool.status === 'running' && tool.parentToolCallId) ??
    item.tools.find((tool) => tool.status === 'running');
  const scriptRows = new Map<string, Set<string>>();
  for (const tool of item.tools) {
    if (!tool.parentToolCallId) continue;
    const ids = scriptRows.get(tool.parentToolCallId) ?? new Set<string>();
    ids.add(tool.id);
    scriptRows.set(tool.parentToolCallId, ids);
  }
  const { add, del } = groupStats(item.tools);
  const label = running ? `${toolLabel(running, t, scriptRows.get(running.id))}…` : groupSummary(item.tools);
  const toolsOpen = item.open || (!item.userToggled && item.tools.some((tool) => desktopActivitySpec(tool.name)));
  return (
    <Trace>
      {thoughts.length > 0 && (
        <TraceCollapsible open={thoughtsOpen} onOpenChange={(open) => setThoughtsOpen(sid, item.key, open)}>
          <TraceCollapsibleTrigger>
            {/* The thinking label stays still; only the tool row shimmers while it works. */}
            <TraceLine>
              <TraceIcon>
                <BrainIcon />
              </TraceIcon>
              <TraceTitle>
                {thinking ? t('tool.thinking') : tail ? t('tool.thoughtSummary', { words: tail }) : t('tool.thought')}
              </TraceTitle>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent>
            <ThoughtPreview thoughts={thoughts} />
          </TraceCollapsibleContent>
        </TraceCollapsible>
      )}
      {item.tools.length > 0 && (
        <TraceCollapsible
          open={toolsOpen}
          onOpenChange={(open) => {
            if (!open) setShowAllTools(false);
            setToolGroupOpen(sid, item.key, open);
          }}
        >
          <TraceCollapsibleTrigger title={label}>
            <TraceLine status={running ? 'running' : undefined}>
              <TraceIcon>
                <LayersIcon />
              </TraceIcon>
              <TraceTitle>{label}</TraceTitle>
              {(add > 0 || del > 0) && (
                <TraceDescription>
                  <Stat add={add} del={del} />
                </TraceDescription>
              )}
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent>
            <RecentTraceRows
              rows={item.tools}
              showAll={showAllTools}
              onShowAllChange={setShowAllTools}
              renderRow={(tool) => <ToolRow key={tool.id} sid={sid} tool={tool} rowIds={scriptRows.get(tool.id)} />}
            />
          </TraceCollapsibleContent>
        </TraceCollapsible>
      )}
    </Trace>
  );
});

/**
 * The outer layer above a stretch of work: thinking, commands and reads collapse behind a summary,
 * while the assistant text that follows stays visible. Its open choice lives on that text item.
 */
export const WorkFoldItem = memo(function WorkFoldItem({
  sid,
  item,
  view,
}: {
  sid: string;
  item: ItemOf<'workFold'>;
  view: string;
}) {
  const t = useT();
  const parts: string[] = [];
  if (item.thoughts) {
    parts.push(
      t(item.thoughts === 1 ? 'work.thoughts.one' : 'work.thoughts.other', {
        n: item.thoughts,
      }),
    );
  }
  if (item.commands) {
    parts.push(
      t(item.commands === 1 ? 'work.commands.one' : 'work.commands.other', {
        n: item.commands,
      }),
    );
  }
  if (item.readFiles) {
    parts.push(
      t(item.readFiles === 1 ? 'work.reads.one' : 'work.reads.other', {
        n: item.readFiles,
      }),
    );
  }
  const label = parts.length ? parts.join(t('work.separator')) : groupSummary(item.groups.flatMap((g) => g.tools));

  return (
    <Collapsible
      open={item.open}
      onOpenChange={(open) => setWorkFoldOpen(sid, item.textKey, open)}
      className="min-w-0 duration-200 fade-in-0 slide-in-from-top-1 motion-safe:animate-in"
    >
      <CollapsibleTrigger asChild>
        <button
          type="button"
          title={label}
          data-work-fold={item.key}
          className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-left text-sm text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30"
        >
          <span className="min-w-0 flex-1 truncate">{label}</span>
          <ChevronDownIcon
            aria-hidden="true"
            className={cn(
              'size-4 shrink-0 transition-transform duration-200 motion-reduce:transition-none',
              item.open && 'rotate-180',
            )}
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="overflow-hidden motion-safe:data-[state=closed]:animate-collapsible-up motion-safe:data-[state=open]:animate-collapsible-down">
        <div className="mt-2 mb-1 ml-[calc(--spacing(2)-1px)] flex min-w-0 flex-col gap-2 border-l pr-1 pl-4">
          {item.groups.map((group) => (
            <GroupItem key={group.key} sid={sid} item={group} view={view} />
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
});

// ------------------------------------------------------------ prompts

function Resolved({ label, subject, denied }: { label: string; subject?: string; denied?: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground" title={`${label} ${subject ?? ''}`}>
      {denied ? (
        <XIcon className="size-3.5 shrink-0 text-destructive" />
      ) : (
        <CheckIcon className="size-3.5 shrink-0 text-success" />
      )}
      <span className="truncate">
        {label} {subject && <span className="font-mono text-xs">{subject}</span>}
      </span>
    </div>
  );
}

const RESOLVED_LABEL: Record<string, MessageKey> = {
  Allow: 'perm.allowed',
  'Always allow': 'perm.alwaysAllowed',
  Deny: 'perm.denied',
  cancelled: 'perm.cancelled',
};

export const PermItem = memo(function PermItem({ sid, item }: { sid: string; item: ItemOf<'perm'> }) {
  const t = useT();
  const tool = useApp((s) => findTool(s.sessions[sid], item.toolCallId)?.tool);
  const subject = tool?.kind === 'bash' ? tool.cmd : tool?.path || item.title;
  const allow = useShortcutHint('choice1');
  const alwaysAllow = useShortcutHint('choice2');
  const deny = useShortcutHint('choice3');
  const canAlways = item.allowAlways !== false;
  if (item.resolved)
    return (
      <Resolved
        label={RESOLVED_LABEL[item.resolved] ? t(RESOLVED_LABEL[item.resolved]) : item.resolved}
        subject={subject}
        denied={item.resolved === 'Deny' || item.resolved === 'cancelled'}
      />
    );
  const prefix = tool?.kind === 'bash' ? tool.cmd.split(/\s+/).slice(0, 2).join(' ') : '';
  const always =
    tool?.kind === 'bash' ? (
      <>
        {t('perm.alwaysAllow')} <span className="font-mono">{prefix}</span>
      </>
    ) : tool?.kind === 'edit' || tool?.kind === 'write' ? (
      t('perm.allowAllEdits')
    ) : (
      t('perm.alwaysAllow')
    );
  let preview: React.ReactNode = null;
  if (tool?.kind === 'bash') preview = <TermOutput cmd={tool.cmd} dir={tool.dir} out="" />;
  else if (tool?.kind === 'edit')
    preview = (tool.args?.edits ?? [])
      .slice(0, 6)
      .map((e: any, i: number) => (
        <DiffRows key={i} before={e.oldText} after={e.newText} path={tool.path ?? ''} context={2} />
      ));
  else if (tool?.kind === 'write')
    preview = (
      <ToolPreviewView
        preview={{ ...(previews.write(tool.args) as any), note: t('perm.writeNote') }}
        path={tool.path ?? ''}
      />
    );
  else if (tool?.args)
    preview = (
      <pre className="max-h-60 overflow-auto px-3 py-2 font-mono text-xs">
        {JSON.stringify(tool.args, null, 2).slice(0, 2000)}
      </pre>
    );
  const answer = (v: string) => answerUi(sid, item.key, { value: v }, v);
  return (
    <div className="rounded-xl border border-primary/40 bg-card p-3.5 shadow-surface">
      <div className="mb-2 text-sm font-medium wrap-anywhere">{permissionTitle(tool, item.title)}</div>
      {item.commandSummary && <p className="mb-3 text-sm wrap-anywhere">{item.commandSummary}</p>}
      {preview && <div className="mb-3 max-h-72 overflow-auto rounded-lg border bg-code">{preview}</div>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => answer('Allow')}>
          {t('perm.allow')} {allow && <Kbd className="ml-1">{allow}</Kbd>}
        </Button>
        {canAlways && (
          <Button size="sm" variant="outline" onClick={() => answer('Always allow')}>
            {always} {alwaysAllow && <Kbd className="ml-1">{alwaysAllow}</Kbd>}
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={() => answer('Deny')}>
          {t('perm.deny')} {deny && <Kbd className="ml-1">{deny}</Kbd>}
        </Button>
      </div>
    </div>
  );
});

/** A question to the user: open ones are docked above the composer (`AskDock`), answered ones stay in the transcript. */
export const isPendingAsk = (item: Item) => item.kind === 'ask' && !item.resolved;

export const AskCard = memo(function AskCard({ sid, item }: { sid: string; item: ItemOf<'ask'> }) {
  return item.request.kind === 'questions' ? (
    <QuestionsItem sid={sid} item={item} />
  ) : (
    <DialogItem sid={sid} item={item} />
  );
});

/** Dialogs from pi extensions (ctx.ui.select / confirm / input / editor). */
function DialogItem({ sid, item }: { sid: string; item: ItemOf<'ask'> }) {
  const t = useT();
  const r = item.request;
  const [value, setValue] = useState(r.kind === 'input' || r.kind === 'editor' ? (r.prefill ?? '') : '');
  if (item.resolved)
    return <Resolved label={r.title.split('\n')[0]} subject={item.resolved} denied={item.resolved === 'cancelled'} />;
  const answer = (response: Parameters<typeof answerUi>[2], label: string) => answerUi(sid, item.key, response, label);
  // Dialogs from question-style extensions fold optional previews into the title.
  const [question, ...extra] = r.title.split(/\n\n(?=--- \d+\. [^\n]+ preview ---\n)/);
  return (
    <div className="overflow-hidden rounded-xl border border-primary/40 bg-card shadow-surface">
      <div className="flex items-start gap-2 p-3.5 pb-2.5">
        <MessageCircleQuestionIcon className="mt-0.5 size-4 shrink-0 text-primary" />
        <div data-selectable className="min-w-0 flex-1 text-sm font-medium whitespace-pre-wrap">
          {question}
        </div>
      </div>
      <div className="space-y-2 px-3.5 pb-3.5">
        {extra.map((p, i) => {
          const nl = p.indexOf('\n');
          return (
            <Collapsible key={i} className="text-sm">
              <CollapsibleTrigger className="cursor-pointer text-left text-muted-foreground">
                {p.slice(0, nl).replace(/^--- | ---$/g, '')}
              </CollapsibleTrigger>
              <CollapsibleContent>
                <pre className="mt-1 max-h-60 overflow-auto rounded-lg border bg-code p-2 font-mono text-xs">
                  {p.slice(nl + 1)}
                </pre>
              </CollapsibleContent>
            </Collapsible>
          );
        })}
        {r.kind === 'select' && (
          <div className="flex flex-col gap-1.5">
            {r.options.map((o) => {
              const split = o.indexOf(' — ');
              return (
                <button
                  key={o}
                  type="button"
                  className="cursor-pointer rounded-lg border px-3 py-2 text-left transition-colors outline-none hover:border-ring/60 hover:bg-accent/40 focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  onClick={() => answer({ value: o }, o)}
                >
                  <span className="block text-sm font-medium">{split < 0 ? o : o.slice(0, split)}</span>
                  {split >= 0 && (
                    <span className="mt-0.5 block text-xs text-muted-foreground">{o.slice(split + 3)}</span>
                  )}
                </button>
              );
            })}
            <Button
              variant="ghost"
              size="sm"
              className="self-start"
              onClick={() => answer({ cancelled: true }, 'cancelled')}
            >
              {t('dialog.dismiss')}
            </Button>
          </div>
        )}
        {r.kind === 'confirm' && (
          <>
            <div className="text-sm text-muted-foreground">{r.message}</div>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => answer({ confirmed: true }, 'Yes')}>
                {t('dialog.yes')}
              </Button>
              <Button size="sm" variant="outline" onClick={() => answer({ confirmed: false }, 'No')}>
                {t('dialog.no')}
              </Button>
            </div>
          </>
        )}
        {(r.kind === 'input' || r.kind === 'editor') && (
          <>
            <Textarea
              rows={r.kind === 'editor' ? 6 : 1}
              placeholder={r.placeholder}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            <div className="flex gap-2">
              <Button size="sm" onClick={() => answer({ value }, 'OK')}>
                {t('dialog.ok')}
              </Button>
              <Button size="sm" variant="outline" onClick={() => answer({ cancelled: true }, 'cancelled')}>
                {t('dialog.cancel')}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const PLAN_LABEL: Record<(typeof PLAN_CHOICES)[number], MessageKey> = {
  'Approve & edit workspace': 'plan.approveAuto',
  'Approve, ask for edits': 'plan.approveAsk',
  'Keep planning': 'plan.keep',
};

export function PlanActions({ sid, itemKey }: { sid: string; itemKey: string }) {
  const t = useT();
  return (
    <div className="flex flex-wrap gap-2">
      {PLAN_CHOICES.map((o, i) => (
        <Button
          key={o}
          size="sm"
          variant={i === 0 ? 'default' : 'outline'}
          onClick={() => answerUi(sid, itemKey, { value: o }, o)}
        >
          {t(PLAN_LABEL[o])}
        </Button>
      ))}
    </div>
  );
}

export const PlanItem = memo(function PlanItem({ sid, item }: { sid: string; item: ItemOf<'plan'> }) {
  const t = useT();
  const status =
    item.resolved === 'Keep planning'
      ? t('plan.revising')
      : item.resolved === 'cancelled'
        ? t('plan.cancelled')
        : item.resolved
          ? t('plan.approved')
          : null;
  return (
    <div className="rounded-xl surface-flat bg-card">
      <button
        className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left text-sm"
        onClick={() => openPlan(sid, item.key)}
      >
        <BookmarkIcon className="size-4 text-primary" />
        <span className="flex-1 truncate font-medium">{item.title}</span>
        <span className="text-xs text-muted-foreground">{t('plan.open')}</span>
        <ChevronRightIcon className="size-3.5 text-muted-foreground" />
      </button>
      {status && <div className="border-t px-3.5 py-2 text-xs text-muted-foreground">{status}</div>}
      {!item.resolved && item.requestId && (
        <div className="border-t px-3.5 py-2.5">
          <PlanActions sid={sid} itemKey={item.key} />
        </div>
      )}
    </div>
  );
});
