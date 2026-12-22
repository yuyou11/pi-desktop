import { useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  ArrowLeftIcon,
  AudioLinesIcon,
  FolderOpenIcon,
  LoaderCircleIcon,
  MicIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  SparklesIcon,
  Trash2Icon,
} from 'lucide-react';
import { toast } from 'sonner';
import { DEFAULT_SPEECH_MODEL, isCustomSpeechConfigured, speechModelOption } from '@shared/local-models';
import { formatMinutesDuration, formatMinutesTime, minutesAudioUrl, type MinutesRecording } from '@shared/minutes';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { call, errText } from '@/lib/api';
import { useLocale, useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { ModelPicker } from '@/settings/ModelPicker';
import { closeMinutes } from '@/store/actions';
import { useApp } from '@/store/app';
import { dialogs } from '@/store/dialogs';
import {
  deleteMinutes,
  loadMinutes,
  loadMinutesModel,
  renameMinutes,
  setMinutesScreen,
  setSelectedMinutes,
  summarizeMinutes,
  updateMinutesText,
  useMinutes,
} from '@/store/minutes';
import { pauseMinutesRecording, resumeMinutesRecording, startMinutesRecording, stopMinutesRecording } from './recorder';

function Visualizer({ status }: { status: 'recording' | 'paused' | 'idle' }) {
  const level = useMinutes((state) => state.level);
  const levelRef = useRef(level);
  levelRef.current = level;
  const barsRef = useRef<number[]>(Array.from({ length: 28 }, () => 0.08));
  const [bars, setBars] = useState<number[]>(() => Array.from({ length: 28 }, () => 0.08));

  useEffect(() => {
    if (status !== 'recording') {
      const flat = Array.from({ length: 28 }, () => 0.08);
      barsRef.current = flat;
      setBars(flat);
      return;
    }
    const timer = window.setInterval(() => {
      const amplitude = levelRef.current;
      const next = [...barsRef.current.slice(1), Math.max(0.06, Math.min(1, amplitude * (0.35 + Math.random() * 1.3)))];
      barsRef.current = next;
      setBars(next);
    }, 70);
    return () => window.clearInterval(timer);
  }, [status]);

  return (
    <span aria-hidden className="flex h-12 w-56 items-center justify-center gap-1">
      {bars.map((value, index) => (
        <span
          key={index}
          className={cn(
            'w-1.5 rounded-full transition-[height,background-color] duration-100 ease-out',
            status === 'recording' ? 'bg-primary' : status === 'paused' ? 'bg-primary/35' : 'bg-muted-foreground/30',
          )}
          style={{ height: `${Math.max(8, Math.round(value * 100))}%` }}
        />
      ))}
    </span>
  );
}

function RecordButton({
  recording,
  starting,
  stopping,
  onStart,
  onStop,
}: {
  recording: boolean;
  starting: boolean;
  stopping: boolean;
  onStart: () => void;
  onStop: () => void;
}) {
  const t = useT();
  if (recording) {
    return (
      <button
        type="button"
        aria-label={t('minutes.stop')}
        title={t('minutes.stop')}
        disabled={stopping}
        onClick={onStop}
        className="relative flex size-10 shrink-0 items-center justify-center rounded-full bg-destructive text-white transition-[transform,background-color] duration-150 ease-out outline-none hover:scale-105 hover:bg-destructive/90 focus-visible:ring-2 focus-visible:ring-ring active:scale-95 disabled:scale-100 disabled:opacity-60 disabled:hover:scale-100 disabled:hover:bg-destructive"
      >
        {!stopping && (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0 rounded-full border-2 border-destructive/50 [animation-duration:1.8s] motion-safe:animate-ping"
          />
        )}
        {stopping ? (
          <LoaderCircleIcon aria-hidden className="size-4 motion-safe:animate-spin" />
        ) : (
          <span aria-hidden className="size-4 rounded-sm bg-white duration-150 zoom-in-50 motion-safe:animate-in" />
        )}
      </button>
    );
  }
  return (
    <button
      type="button"
      aria-label={t('minutes.start')}
      title={t('minutes.start')}
      disabled={starting}
      onClick={onStart}
      className="flex size-10 shrink-0 items-center justify-center rounded-full bg-destructive text-white transition-[transform,background-color] duration-150 ease-out outline-none hover:scale-105 hover:bg-destructive/90 focus-visible:ring-2 focus-visible:ring-ring active:scale-95 disabled:scale-100 disabled:opacity-60 disabled:hover:scale-100 disabled:hover:bg-destructive"
    >
      {starting && <LoaderCircleIcon aria-hidden className="size-4 motion-safe:animate-spin" />}
    </button>
  );
}

function Transcript({ text, error, live = false }: { text: string; error?: string | null; live?: boolean }) {
  const t = useT();
  return (
    <div className="mt-6">
      <h3 className="text-sm font-medium">{t('minutes.transcript')}</h3>
      <div
        className={cn(
          'mt-2 min-h-40 rounded-xl surface-flat border border-border bg-card p-4 text-sm leading-relaxed whitespace-pre-wrap transition-colors duration-300',
          live && 'border-primary/35',
        )}
      >
        {text ? (
          <>
            {text}
            {live && (
              <span
                aria-hidden
                className="ml-0.5 inline-block h-4 w-0.5 translate-y-0.5 rounded-full bg-primary align-baseline motion-safe:animate-pulse"
              />
            )}
          </>
        ) : (
          <span className="text-muted-foreground">{t('minutes.noTranscript')}</span>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-xs text-destructive duration-200 fade-in-0 motion-safe:animate-in">
          {t('minutes.recognitionError', { message: error })}
        </p>
      )}
    </div>
  );
}

function AudioPlayer({ recording }: { recording: MinutesRecording }) {
  const t = useT();
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(recording.durationMs / 1000);
  const total = duration > 0 ? duration : recording.durationMs / 1000;
  const max = Math.max(total, 0.1);
  const progress = total > 0 ? Math.min(100, (current / total) * 100) : 0;

  useEffect(() => () => audioRef.current?.pause(), []);

  const seek = (value: number) => {
    const next = Math.min(Math.max(value, 0), total > 0 ? total : 0);
    const audio = audioRef.current;
    if (audio) {
      try {
        audio.currentTime = next;
      } catch {
        return;
      }
    }
    setCurrent(next);
  };

  const toggle = async () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!audio.paused) {
      audio.pause();
      return;
    }
    if (failed) {
      setFailed(false);
      setCurrent(0);
      audio.load();
    } else if (audio.ended) {
      setCurrent(0);
    }
    setLoading(true);
    try {
      await audio.play();
      setLoading(false);
    } catch {
      setFailed(true);
      setPlaying(false);
      setLoading(false);
    }
  };

  return (
    <div className="mt-4">
      {/* oxlint-disable-next-line jsx-a11y/media-has-caption */}
      <audio
        ref={audioRef}
        src={minutesAudioUrl(recording.id, recording.endedAt ?? recording.updatedAt)}
        preload="metadata"
        aria-hidden
        className="hidden"
        onLoadedMetadata={(event) => {
          const next = event.currentTarget.duration;
          if (Number.isFinite(next) && next > 0) setDuration(next);
        }}
        onTimeUpdate={(event) => setCurrent(event.currentTarget.currentTime)}
        onPlay={() => {
          setPlaying(true);
          setFailed(false);
        }}
        onPlaying={() => {
          setPlaying(true);
          setLoading(false);
        }}
        onPause={() => setPlaying(false)}
        onEnded={(event) => {
          setPlaying(false);
          setCurrent(event.currentTarget.duration || total);
        }}
        onWaiting={() => setLoading(true)}
        onCanPlay={() => setLoading(false)}
        onError={() => {
          setFailed(true);
          setPlaying(false);
          setLoading(false);
        }}
      />
      <div className="flex items-center gap-3">
        <button
          type="button"
          aria-label={t(playing ? 'minutes.pausePlayback' : 'minutes.play')}
          title={t(playing ? 'minutes.pausePlayback' : 'minutes.play')}
          onClick={() => void toggle()}
          className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary text-white transition-[transform,background-color] duration-150 ease-out outline-none hover:scale-105 hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring active:scale-95"
        >
          {loading ? (
            <LoaderCircleIcon aria-hidden className="size-4 motion-safe:animate-spin" />
          ) : (
            <span key={playing ? 'pause' : 'play'} className="duration-150 fade-in-0 zoom-in-75 motion-safe:animate-in">
              {playing ? (
                <PauseIcon aria-hidden className="size-5 fill-current" />
              ) : (
                <PlayIcon aria-hidden className="ml-0.5 size-5 fill-current" />
              )}
            </span>
          )}
        </button>
        <div className="min-w-0 flex-1">
          <input
            type="range"
            min={0}
            max={max}
            step={0.05}
            value={Math.min(current, max)}
            disabled={failed}
            aria-label={t('minutes.seek')}
            aria-valuetext={`${formatMinutesDuration(current * 1000)} / ${formatMinutesDuration(total * 1000)}`}
            onChange={(event) => seek(event.currentTarget.valueAsNumber)}
            className="minutes-range block w-full"
            style={{ '--minutes-progress': `${progress}%` } as CSSProperties}
          />
          <div className="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
            <span>{formatMinutesDuration(current * 1000)}</span>
            <span>{formatMinutesDuration(total * 1000)}</span>
          </div>
        </div>
      </div>
      {failed && (
        <p role="alert" className="mt-2 text-xs text-destructive duration-200 fade-in-0 motion-safe:animate-in">
          {t('minutes.playbackFailed')}
        </p>
      )}
    </div>
  );
}

function EditableTranscript({ recording, error }: { recording: MinutesRecording; error?: string | null }) {
  const t = useT();
  const [text, setText] = useState(recording.text);
  const [saving, setSaving] = useState(false);
  const [summarizing, setSummarizing] = useState(false);
  const [summaryModel, setSummaryModel] = useState<string | null>(null);
  useEffect(() => {
    setText(recording.text);
  }, [recording.id, recording.text]);
  useEffect(() => {
    setSummaryModel(null);
  }, [recording.id]);
  const dirty = text !== recording.text;
  const save = async (): Promise<boolean> => {
    if (!dirty || saving) return !dirty;
    setSaving(true);
    try {
      await updateMinutesText(recording.id, text);
      return true;
    } catch (err) {
      toast.error(errText(err));
      return false;
    } finally {
      setSaving(false);
    }
  };
  const summarize = async () => {
    if (summarizing || saving || !text.trim()) return;
    if (dirty && !(await save())) return;
    setSummarizing(true);
    try {
      await summarizeMinutes(recording.id, summaryModel);
    } catch (err) {
      toast.error(errText(err));
    } finally {
      setSummarizing(false);
    }
  };
  return (
    <div className="mt-6">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{t('minutes.transcript')}</h3>
        <div className="flex items-center gap-1.5">
          {dirty && (
            <div className="flex items-center gap-1.5 duration-150 fade-in-0 slide-in-from-right-1 motion-safe:animate-in">
              <button
                type="button"
                disabled={saving || summarizing}
                onClick={() => setText(recording.text)}
                className="h-7 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
              >
                {t('minutes.cancelEdit')}
              </button>
              <button
                type="button"
                disabled={saving || summarizing}
                onClick={() => void save()}
                className="flex h-7 items-center gap-1.5 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-60"
              >
                {saving && <LoaderCircleIcon aria-hidden className="size-3 motion-safe:animate-spin" />}
                {t('minutes.saveText')}
              </button>
            </div>
          )}
          <button
            type="button"
            disabled={summarizing || saving || !text.trim()}
            title={recording.summary ? t('minutes.summarizeAgain') : t('minutes.aiSummary')}
            onClick={() => void summarize()}
            className="flex h-7 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-xs font-medium text-foreground transition-[background-color,color,transform] duration-150 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100"
          >
            {summarizing ? (
              <>
                <LoaderCircleIcon aria-hidden className="size-3 motion-safe:animate-spin" />
                <span className="shimmer motion-reduce:shimmer-none">{t('minutes.summarizing')}</span>
              </>
            ) : (
              <>
                <SparklesIcon aria-hidden className="size-3.5 text-primary" />
                {t('minutes.aiSummary')}
              </>
            )}
          </button>
          <ModelPicker
            value={summaryModel}
            onChange={setSummaryModel}
            emptyLabel={t('minutes.defaultModel')}
            label={t('minutes.summaryModel')}
            className="h-7 w-40 text-xs"
          />
        </div>
      </div>
      <textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void save();
          }
        }}
        aria-label={t('minutes.transcript')}
        placeholder={t('minutes.noTranscript')}
        spellCheck={false}
        className="mt-2 min-h-40 w-full resize-y rounded-xl surface-flat border border-border bg-card p-4 text-sm leading-relaxed transition-[border-color,box-shadow] duration-200 outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
      />
      {error && (
        <p role="alert" className="mt-2 text-xs text-destructive duration-200 fade-in-0 motion-safe:animate-in">
          {t('minutes.recognitionError', { message: error })}
        </p>
      )}
      {(summarizing || recording.summary) && (
        <div className="mt-6">
          <h3 className="text-sm font-medium">{t('minutes.summaryTitle')}</h3>
          <div
            className={cn(
              'mt-2 min-h-20 rounded-xl surface-flat border border-border bg-card p-4 text-sm leading-relaxed',
              summarizing && 'border-primary/35',
            )}
          >
            {summarizing ? (
              <div role="status" aria-live="polite" className="space-y-2.5">
                <div className="flex items-center gap-2">
                  <span aria-hidden className="spark spin size-3.5" />
                  <span className="shimmer text-sm motion-reduce:shimmer-none">{t('minutes.summarizing')}</span>
                </div>
                <div aria-hidden className="space-y-1.5">
                  <div className="h-2 w-11/12 rounded-full bg-muted motion-safe:animate-pulse" />
                  <div className="h-2 w-4/5 rounded-full bg-muted [animation-delay:150ms] motion-safe:animate-pulse" />
                  <div className="h-2 w-2/3 rounded-full bg-muted [animation-delay:300ms] motion-safe:animate-pulse" />
                </div>
              </div>
            ) : (
              <div className="whitespace-pre-wrap">{recording.summary}</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function History({
  recordings,
  locale,
  onOpen,
  onRename,
  onDelete,
  onReveal,
}: {
  recordings: MinutesRecording[];
  locale: string;
  onOpen: (recording: MinutesRecording) => void;
  onRename: (recording: MinutesRecording) => void;
  onDelete: (recording: MinutesRecording) => void;
  onReveal: (recording: MinutesRecording) => void;
}) {
  const t = useT();
  if (recordings.length === 0) {
    return <p className="mt-6 text-sm text-muted-foreground">{t('minutes.noRecords')}</p>;
  }
  return (
    <div className="space-y-2 mt-6">
      {recordings.map((recording, index) => {
        const active = recording.status !== 'saved';
        return (
          <ContextMenu key={recording.id}>
            <ContextMenuTrigger asChild>
              <button
                type="button"
                onClick={() => onOpen(recording)}
                style={{ animationDelay: `${Math.min(index, 12) * 35}ms` }}
                className="minutes-rise group flex w-full items-start gap-3 rounded-xl surface-flat border border-border bg-card px-4 py-3 text-left transition-[background-color,transform] duration-200 hover:bg-accent/60 active:scale-[0.995]"
              >
                <span className="mt-0.5 shrink-0 text-muted-foreground transition-transform duration-200 group-hover:scale-110">
                  {active ? (
                    <MicIcon aria-hidden className="size-4" />
                  ) : (
                    <AudioLinesIcon aria-hidden className="size-4" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">
                      {recording.title || formatMinutesTime(recording.createdAt, locale)}
                    </span>
                    {recording.title && <span>{formatMinutesTime(recording.createdAt, locale)}</span>}
                    <span className="tabular-nums">{formatMinutesDuration(recording.durationMs)}</span>
                    {active && (
                      <span className="flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] text-destructive">
                        <span aria-hidden className="size-1.5 rounded-full bg-destructive motion-safe:animate-pulse" />
                        {t(recording.status === 'paused' ? 'minutes.paused' : 'minutes.recording')}
                      </span>
                    )}
                  </span>
                  <span
                    className={cn(
                      'mt-1 text-sm text-muted-foreground',
                      recording.text ? 'minutes-history-preview' : 'block',
                    )}
                  >
                    {recording.text || t('minutes.noTranscript')}
                  </span>
                </span>
              </button>
            </ContextMenuTrigger>
            <ContextMenuContent className="min-w-40">
              <ContextMenuItem onSelect={() => onRename(recording)}>
                <PencilIcon aria-hidden className="size-4" />
                {t('minutes.rename')}
              </ContextMenuItem>
              <ContextMenuItem disabled={active} onSelect={() => onReveal(recording)}>
                <FolderOpenIcon aria-hidden className="size-4" />
                {t('minutes.openFolder')}
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem variant="destructive" disabled={active} onSelect={() => onDelete(recording)}>
                <Trash2Icon aria-hidden className="size-4" />
                {t('minutes.delete')}
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        );
      })}
    </div>
  );
}

export function MinutesPage() {
  const t = useT();
  const locale = useLocale();
  const recordings = useMinutes((state) => state.recordings);
  const selectedId = useMinutes((state) => state.selectedId);
  const screen = useMinutes((state) => state.screen);
  const modelReady = useMinutes((state) => state.modelReady);
  const starting = useMinutes((state) => state.starting);
  const stopping = useMinutes((state) => state.stopping);
  const error = useMinutes((state) => state.error);
  const speechModel = useApp((state) => state.settings.speechModel ?? DEFAULT_SPEECH_MODEL);
  const customSpeech = useApp((state) => state.settings.customSpeech);
  const selectedSpeech = speechModelOption(speechModel);
  const customConfigured = speechModel !== 'custom-openai' || isCustomSpeechConfigured(customSpeech);

  useEffect(() => {
    void loadMinutes();
  }, []);

  useEffect(() => {
    void loadMinutesModel(speechModel);
  }, [speechModel]);

  const active =
    recordings.find((recording) => recording.status === 'recording' || recording.status === 'paused') ?? null;
  const selected = selectedId ? (recordings.find((recording) => recording.id === selectedId) ?? null) : null;
  const modelMissing = modelReady === false;
  const showList = screen === 'list' || (screen === 'detail' && !selected);
  const viewKey = showList ? 'list' : screen === 'recorder' ? 'recorder' : selected ? `detail:${selected.id}` : 'empty';
  const recorderScreen = screen === 'recorder';

  const exit = () => {
    if (screen === 'list' || showList) {
      closeMinutes();
      return;
    }
    setMinutesScreen('list');
    setSelectedMinutes(null);
  };

  const openRecording = (recording: MinutesRecording) => {
    setSelectedMinutes(recording.id);
    setMinutesScreen(recording.status === 'saved' ? 'detail' : 'recorder');
  };

  const renameRecording = async (recording: MinutesRecording) => {
    const next = await dialogs.prompt(t('minutes.rename'), recording.title ?? '', {
      placeholder: t('minutes.namePlaceholder'),
      action: t('minutes.saveName'),
    });
    const title = next?.trim();
    if (!title || title === recording.title) return;
    try {
      await renameMinutes(recording.id, title);
    } catch (err) {
      toast.error(errText(err));
    }
  };

  const deleteRecording = async (recording: MinutesRecording) => {
    const name = recording.title || formatMinutesTime(recording.createdAt, locale);
    const ok = await dialogs.confirm(
      t('minutes.deleteTitle'),
      t('minutes.deleteConfirm', { name }),
      t('minutes.delete'),
      true,
    );
    if (!ok) return;
    try {
      await deleteMinutes(recording.id);
    } catch (err) {
      toast.error(errText(err));
    }
  };

  const revealRecording = async (recording: MinutesRecording) => {
    try {
      await call('minutes:reveal', recording.id);
    } catch (err) {
      toast.error(errText(err));
    }
  };

  const startNew = () => {
    if (active) return;
    setSelectedMinutes(null);
    setMinutesScreen('recorder');
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center px-3">
        <button
          type="button"
          onClick={exit}
          aria-label={t('minutes.exit')}
          title={t('minutes.exit')}
          className="flex h-8 items-center gap-1.5 rounded-lg px-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t('minutes.exit')}
        </button>
      </div>
      <div
        className={cn(
          'min-h-0 flex-1',
          recorderScreen ? 'flex flex-col overflow-hidden' : '[scrollbar-gutter:stable] overflow-y-auto',
        )}
      >
        <div
          key={viewKey}
          className={cn(
            'mx-auto flex w-full max-w-3xl flex-col px-6 duration-300 fade-in-0 slide-in-from-bottom-2 motion-safe:animate-in',
            recorderScreen ? 'min-h-0 flex-1' : 'min-h-full pb-24',
          )}
        >
          {showList ? (
            <>
              <h2 className="text-lg font-semibold">{t('minutes.title')}</h2>
              <p className="mt-1 text-sm text-muted-foreground">{t('minutes.subtitle')}</p>
              <History
                recordings={recordings}
                locale={locale}
                onOpen={openRecording}
                onRename={(recording) => void renameRecording(recording)}
                onDelete={(recording) => void deleteRecording(recording)}
                onReveal={(recording) => void revealRecording(recording)}
              />
            </>
          ) : screen === 'recorder' ? (
            modelReady === null ? (
              <div className="grid min-h-80 flex-1 place-items-center">
                <LoaderCircleIcon aria-hidden className="size-5 text-muted-foreground motion-safe:animate-spin" />
              </div>
            ) : !selectedSpeech.available && !active ? (
              <div className="flex min-h-80 flex-1 items-center justify-center px-6 text-center text-sm text-muted-foreground">
                {t('minutes.modelUnsupported', { name: selectedSpeech.name })}
              </div>
            ) : !customConfigured && !active ? (
              <div className="flex min-h-80 flex-1 items-center justify-center px-6 text-center text-sm text-muted-foreground">
                {t('minutes.modelConfigMissing')}
              </div>
            ) : modelMissing && !active ? (
              <div className="flex min-h-80 flex-1 items-center justify-center px-6 text-center text-sm text-muted-foreground">
                {t('minutes.modelMissing')}
              </div>
            ) : (
              <>
                <div className="flex shrink-0 flex-wrap items-center justify-center gap-4 pt-6 pb-2">
                  <RecordButton
                    recording={Boolean(active)}
                    starting={starting}
                    stopping={stopping}
                    onStart={() => void startMinutesRecording()}
                    onStop={() => void stopMinutesRecording()}
                  />
                  <button
                    type="button"
                    disabled={!active}
                    aria-label={t(active?.status === 'paused' ? 'minutes.resume' : 'minutes.pause')}
                    title={t(active?.status === 'paused' ? 'minutes.resume' : 'minutes.pause')}
                    onClick={() =>
                      void (active?.status === 'paused' ? resumeMinutesRecording() : pauseMinutesRecording())
                    }
                    className="flex size-10 shrink-0 items-center justify-center rounded-full border-2 border-black bg-card text-foreground transition-[transform,background-color] duration-150 ease-out hover:scale-105 hover:bg-accent active:scale-95 disabled:scale-100 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:scale-100"
                  >
                    <span
                      key={active?.status === 'paused' ? 'play' : 'pause'}
                      className="duration-150 fade-in-0 zoom-in-75 motion-safe:animate-in"
                    >
                      {active?.status === 'paused' ? (
                        <PlayIcon aria-hidden className="size-4 fill-current" />
                      ) : (
                        <PauseIcon aria-hidden className="size-4 fill-current" />
                      )}
                    </span>
                  </button>
                  <Visualizer status={active?.status === 'paused' ? 'paused' : active ? 'recording' : 'idle'} />
                </div>
                <div className="min-h-0 flex-1 [scrollbar-gutter:stable] overflow-y-auto pb-6">
                  <Transcript
                    text={active?.text ?? ''}
                    error={active?.error ?? error}
                    live={active?.status === 'recording'}
                  />
                </div>
              </>
            )
          ) : selected ? (
            <>
              <section className="rounded-xl surface-flat border border-border bg-card p-4">
                {selected.title && <h2 className="mb-2 text-base font-semibold break-words">{selected.title}</h2>}
                <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <AudioLinesIcon aria-hidden className="size-4" />
                  <span>{formatMinutesTime(selected.createdAt, locale)}</span>
                  <span className="tabular-nums">{formatMinutesDuration(selected.durationMs)}</span>
                </div>
                <AudioPlayer key={`${selected.id}:${selected.endedAt ?? selected.updatedAt}`} recording={selected} />
              </section>
              <EditableTranscript recording={selected} error={selected.error ?? error} />
            </>
          ) : null}
        </div>
      </div>
      {screen !== 'recorder' && (
        <button
          type="button"
          aria-label={t('minutes.newRecording')}
          title={t('minutes.newRecording')}
          disabled={Boolean(active)}
          onClick={startNew}
          className={cn(
            'group absolute right-6 bottom-6 z-20 flex size-12 items-center justify-center rounded-full transition-[transform,background-color] duration-150 ease-out fade-in-0 outline-none zoom-in-95 hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring active:scale-95 disabled:scale-100 disabled:hover:scale-100 motion-safe:animate-in',
            active ? 'cursor-not-allowed bg-muted text-muted-foreground' : 'bg-primary text-white hover:bg-primary/90',
          )}
        >
          <PlusIcon
            aria-hidden
            className={cn('size-6 transition-transform duration-200', !active && 'group-hover:rotate-90')}
          />
        </button>
      )}
    </div>
  );
}
