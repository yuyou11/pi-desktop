import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CpuIcon, DownloadIcon, MicIcon, Trash2Icon } from 'lucide-react';
import { toast } from 'sonner';
import {
  DEFAULT_CUSTOM_SPEECH,
  DEFAULT_SPEECH_MODEL,
  SPEECH_MODEL_OPTIONS,
  isCustomSpeechConfigured,
  normalizeCustomSpeechConfig,
  speechModelOption,
  type CustomSpeechConfig,
  type LocalModelId,
  type LocalModelProgress,
  type LocalModelStatus,
  type SpeechModelId,
} from '@shared/local-models';
import type { MessageKey } from '@shared/i18n';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu';
import { bridge, call, errText } from '@/lib/api';
import { sizeLabel } from '@/lib/format';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { dialogs } from '@/store/dialogs';
import { subscribeResource } from '@/store/resources';
import { Heading } from './ui';

const MIN_BAR_SCALE = 0.02;

const SPEECH_MODEL_COPY: Record<SpeechModelId, { name?: MessageKey; size: MessageKey; requirements: MessageKey }> = {
  'paraformer-zh-streaming': {
    size: 'settings.localModels.speechOption.paraformer.size',
    requirements: 'settings.localModels.speechOption.paraformer.requirements',
  },
  'sensevoice-small': {
    size: 'settings.localModels.speechOption.sensevoice.size',
    requirements: 'settings.localModels.speechOption.sensevoice.requirements',
  },
  'funasr-nano': {
    size: 'settings.localModels.speechOption.funasr.size',
    requirements: 'settings.localModels.speechOption.funasr.requirements',
  },
  'qwen3-asr': {
    size: 'settings.localModels.speechOption.qwen3.size',
    requirements: 'settings.localModels.speechOption.qwen3.requirements',
  },
  'custom-openai': {
    name: 'settings.localModels.speechOption.custom.name',
    size: 'settings.localModels.speechOption.custom.size',
    requirements: 'settings.localModels.speechOption.custom.requirements',
  },
};

function speechOptionLabel(t: ReturnType<typeof useT>, id: SpeechModelId): string {
  const copy = SPEECH_MODEL_COPY[id];
  if (copy.name) return t(copy.name);
  return speechModelOption(id).name;
}

const stateKey = (id: LocalModelId, speechModel?: SpeechModelId) =>
  id === 'speech' && speechModel ? `speech:${speechModel}` : id;

function CustomSpeechFields({
  value,
  onChange,
}: {
  value: CustomSpeechConfig;
  onChange: (next: CustomSpeechConfig) => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    setDraft(value);
  }, [value.baseUrl, value.model, value.apiKey, value.startCommand, value.stopCommand]); // eslint-disable-line react-hooks/exhaustive-deps
  const trimmed = {
    baseUrl: draft.baseUrl.trim(),
    model: draft.model.trim(),
    apiKey: draft.apiKey.trim(),
    startCommand: draft.startCommand.trim(),
    stopCommand: draft.stopCommand.trim(),
  };
  const dirty =
    trimmed.baseUrl !== value.baseUrl ||
    trimmed.model !== value.model ||
    trimmed.apiKey !== value.apiKey ||
    trimmed.startCommand !== value.startCommand ||
    trimmed.stopCommand !== value.stopCommand;
  const valid = isCustomSpeechConfigured(trimmed);
  return (
    <div className="mt-3 rounded-lg bg-muted/40 p-3">
      <h4 className="text-xs font-medium">{t('settings.localModels.custom.title')}</h4>
      <p className="mt-0.5 text-[11px] text-muted-foreground">{t('settings.localModels.custom.hint')}</p>
      <form
        className="space-y-2 mt-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && dirty) onChange(trimmed);
        }}
      >
        <label className="block text-xs">
          <span className="text-muted-foreground">{t('settings.localModels.custom.baseUrl')}</span>
          <Input
            className="mt-1 h-8 text-xs"
            value={draft.baseUrl}
            placeholder="http://127.0.0.1:8000/v1"
            spellCheck={false}
            onChange={(event) => setDraft((current) => ({ ...current, baseUrl: event.target.value }))}
          />
        </label>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block text-xs">
            <span className="text-muted-foreground">{t('settings.localModels.custom.model')}</span>
            <Input
              className="mt-1 h-8 text-xs"
              value={draft.model}
              placeholder="whisper-1"
              spellCheck={false}
              onChange={(event) => setDraft((current) => ({ ...current, model: event.target.value }))}
            />
          </label>
          <label className="block text-xs">
            <span className="text-muted-foreground">{t('settings.localModels.custom.apiKey')}</span>
            <Input
              className="mt-1 h-8 text-xs"
              type="password"
              value={draft.apiKey}
              placeholder="—"
              spellCheck={false}
              onChange={(event) => setDraft((current) => ({ ...current, apiKey: event.target.value }))}
            />
          </label>
        </div>
        <p className="text-[11px] text-muted-foreground">{t('settings.localModels.custom.commandHint')}</p>
        <label className="block text-xs">
          <span className="text-muted-foreground">{t('settings.localModels.custom.startCommand')}</span>
          <Input
            className="mt-1 h-8 font-mono text-xs"
            value={draft.startCommand}
            placeholder="whisper-server --port 8000"
            spellCheck={false}
            onChange={(event) => setDraft((current) => ({ ...current, startCommand: event.target.value }))}
          />
        </label>
        <label className="block text-xs">
          <span className="text-muted-foreground">{t('settings.localModels.custom.stopCommand')}</span>
          <Input
            className="mt-1 h-8 font-mono text-xs"
            value={draft.stopCommand}
            placeholder="pkill -f whisper-server"
            spellCheck={false}
            onChange={(event) => setDraft((current) => ({ ...current, stopCommand: event.target.value }))}
          />
        </label>
        <div className="flex items-center justify-between gap-3">
          <span className={cn('text-[11px]', valid ? 'text-muted-foreground' : 'text-warning')}>
            {valid
              ? t('settings.localModels.custom.endpoint', {
                  endpoint: `${trimmed.baseUrl.replace(/\/+$/, '')}/audio/transcriptions`,
                })
              : t('settings.localModels.custom.incomplete')}
          </span>
          <Button type="submit" size="sm" variant="secondary" disabled={!dirty || !valid}>
            {t('settings.localModels.custom.save')}
          </Button>
        </div>
      </form>
    </div>
  );
}

function SpeechModelChooser({
  value,
  onChange,
  statuses,
  deleting,
  customDirty,
  onDelete,
}: {
  value: SpeechModelId;
  onChange: (id: SpeechModelId) => void;
  statuses: Partial<Record<SpeechModelId, LocalModelStatus>>;
  deleting: Partial<Record<string, boolean>>;
  customDirty: boolean;
  onDelete: (id: SpeechModelId) => void;
}) {
  const t = useT();
  return (
    <div>
      <span id="speech-model-choose" className="text-xs font-medium">
        {t('settings.localModels.speechChoose')}
      </span>
      <div role="radiogroup" aria-labelledby="speech-model-choose" className="space-y-1 mt-2">
        {SPEECH_MODEL_OPTIONS.map((option) => {
          const copy = SPEECH_MODEL_COPY[option.id];
          const label = speechOptionLabel(t, option.id);
          const checked = value === option.id;
          const status = statuses[option.id];
          const canDelete =
            option.available &&
            !deleting[stateKey('speech', option.id)] &&
            (option.id === 'custom-openai'
              ? customDirty
              : status !== undefined && !status.downloading && (status.ready || status.bytes > 0));
          return (
            <ContextMenu key={option.id}>
              <ContextMenuTrigger asChild>
                <button
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  onClick={() => {
                    if (!checked) onChange(option.id);
                  }}
                  className={cn(
                    'flex w-full items-start gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    checked ? 'bg-accent/60' : 'hover:bg-accent/40',
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      'mt-0.5 flex size-3.5 shrink-0 items-center justify-center rounded-full border',
                      checked ? 'border-primary' : 'border-muted-foreground/50',
                    )}
                  >
                    {checked && <span className="size-2 rounded-full bg-primary" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm">{label}</span>
                      <span
                        className={cn(
                          'rounded-full px-1.5 py-0.5 text-[10px]',
                          option.available ? 'bg-success/12 text-success' : 'bg-muted text-muted-foreground',
                        )}
                      >
                        {t(
                          option.available
                            ? 'settings.localModels.speechAvailable'
                            : 'settings.localModels.speechUnsupported',
                        )}
                      </span>
                    </span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {t(copy.size)} · {t(copy.requirements)}
                    </span>
                  </span>
                </button>
              </ContextMenuTrigger>
              <ContextMenuContent className="min-w-40">
                <ContextMenuItem variant="destructive" disabled={!canDelete} onSelect={() => onDelete(option.id)}>
                  <Trash2Icon aria-hidden className="size-4" />
                  {t('settings.localModels.delete')}
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          );
        })}
      </div>
    </div>
  );
}

function Bar({ value }: { value: number }) {
  const scale = Math.max(MIN_BAR_SCALE, Math.min(1, value / 100));
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <div
        className="h-full origin-left rounded-full bg-primary transition-transform duration-200 motion-reduce:transition-none"
        style={{ transform: `scaleX(${scale})` }}
      />
    </div>
  );
}

function speedLabel(bytesPerSecond: number): string {
  if (!bytesPerSecond || bytesPerSecond <= 0) return '—';
  return `${sizeLabel(bytesPerSecond)}/s`;
}

/** Approximate size: `~614 MB` below 1 GB, `~3.8 GB` for the larger models. */
function approxSize(bytes: number): string {
  if (bytes >= 1_000_000_000) return `~${(bytes / 1_000_000_000).toFixed(1)} GB`;
  const mb = bytes / 1048576;
  return `~${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

function readySize(bytes: number): string {
  if (bytes >= 1_000_000_000) return `~${(bytes / 1_000_000_000).toFixed(1)} GB`;
  return sizeLabel(bytes);
}

function Progress({ progress }: { progress: LocalModelProgress }) {
  const t = useT();
  const percent = progress.total > 0 ? Math.min(100, Math.floor((progress.done / progress.total) * 100)) : 0;
  return (
    <div className="space-y-1.5 mt-3">
      <Bar value={percent} />
      <div className="flex justify-between gap-3 text-[11px] text-muted-foreground">
        <span>
          {progress.phase === 'assembling'
            ? t('settings.localModels.assembling')
            : t('settings.localModels.downloading', { percent })}
        </span>
        <span>
          {t('settings.localModels.speed', {
            speed: speedLabel(progress.bytesPerSecond),
            connections: progress.connections,
          })}
        </span>
      </div>
    </div>
  );
}

function ModelCard({
  id,
  icon,
  title,
  name,
  hint,
  status,
  progress,
  pending,
  deleting,
  unavailable = false,
  warning,
  onDownload,
  onDelete,
  children,
}: {
  id: LocalModelId;
  icon: React.ReactNode;
  title: string;
  name: string;
  hint: string;
  status?: LocalModelStatus;
  progress?: LocalModelProgress;
  pending: boolean;
  deleting: boolean;
  unavailable?: boolean;
  warning?: string;
  onDownload: () => void;
  onDelete?: () => void;
  children?: React.ReactNode;
}) {
  const t = useT();
  const ready = !unavailable && status?.ready === true;
  const downloading = !unavailable && !ready && (status?.downloading === true || pending || progress !== undefined);

  const canDelete =
    !unavailable && status !== undefined && !downloading && !deleting && (status.ready || status.bytes > 0);

  const card = (
    <section className="rounded-xl surface-flat border border-border p-4" data-local-model={id}>
      <div className="flex items-start gap-3">
        <span aria-hidden className="mt-0.5 text-muted-foreground">
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium">{title}</h3>
            <span className="text-[11px] text-muted-foreground">{name}</span>
            {warning ? (
              <span className="rounded-full bg-warning/12 px-2 py-0.5 text-[11px] text-warning">{warning}</span>
            ) : unavailable ? (
              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                {t('settings.localModels.speechUnsupported')}
              </span>
            ) : !status ? (
              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                {t('settings.localModels.checking')}
              </span>
            ) : status.ready ? (
              <span className="rounded-full bg-success/12 px-2 py-0.5 text-[11px] text-success">
                {t('settings.localModels.ready', { size: readySize(status.bytes) })}
              </span>
            ) : (
              <span className="rounded-full bg-warning/12 px-2 py-0.5 text-[11px] text-warning">
                {t('settings.localModels.missing', { size: approxSize(status.totalBytes) })}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
          {downloading && progress ? (
            <Progress progress={progress} />
          ) : downloading ? (
            <p className="mt-2 text-xs text-muted-foreground">{t('settings.localModels.preparing')}</p>
          ) : null}
        </div>
        {!unavailable && status && !status.ready && !downloading && (
          <Button size="sm" variant="secondary" onClick={onDownload}>
            <DownloadIcon aria-hidden className="size-3.5" />
            {t('settings.localModels.download')}
          </Button>
        )}
      </div>
      {children && <div className="mt-4 border-t border-divider pt-3">{children}</div>}
    </section>
  );
  if (!onDelete) return card;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{card}</ContextMenuTrigger>
      <ContextMenuContent className="min-w-40">
        <ContextMenuItem variant="destructive" disabled={!canDelete} onSelect={onDelete}>
          <Trash2Icon aria-hidden className="size-4" />
          {t('settings.localModels.delete')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function LocalModelsSection({
  value = DEFAULT_SPEECH_MODEL,
  customSpeech = DEFAULT_CUSTOM_SPEECH,
  onChange,
  onCustomSpeechChange,
}: {
  value?: SpeechModelId;
  customSpeech?: CustomSpeechConfig;
  onChange?: (id: SpeechModelId) => void;
  onCustomSpeechChange?: (next: CustomSpeechConfig) => void;
}) {
  const t = useT();
  const selectedSpeech = speechModelOption(value);
  const selectedSpeechName = speechOptionLabel(t, selectedSpeech.id);
  const customConfig = normalizeCustomSpeechConfig(customSpeech);
  const customDirty = (Object.keys(DEFAULT_CUSTOM_SPEECH) as (keyof CustomSpeechConfig)[]).some(
    (key) => customConfig[key] !== DEFAULT_CUSTOM_SPEECH[key],
  );
  const [embeddingStatus, setEmbeddingStatus] = useState<LocalModelStatus | undefined>(undefined);
  const [speechStatuses, setSpeechStatuses] = useState<Partial<Record<SpeechModelId, LocalModelStatus>>>({});
  const [progress, setProgress] = useState<Partial<Record<string, LocalModelProgress>>>({});
  const [pending, setPending] = useState<Partial<Record<string, boolean>>>({});
  const [deleting, setDeleting] = useState<Partial<Record<string, boolean>>>({});

  const load = async () => {
    try {
      const speechIds = SPEECH_MODEL_OPTIONS.map((option) => option.id);
      const lists = await Promise.all(speechIds.map((id) => call('localModels:status', id)));
      let embedding: LocalModelStatus | undefined;
      const speech: Partial<Record<SpeechModelId, LocalModelStatus>> = {};
      lists.forEach((list, index) => {
        if (!Array.isArray(list)) return;
        const requested = speechIds[index];
        for (const item of list) {
          if (item.id === 'embedding') embedding = item;
          else if (item.id === 'speech' && requested) speech[item.speechModel ?? requested] = item;
        }
      });
      setEmbeddingStatus(embedding);
      setSpeechStatuses(speech);
      setProgress((previous) => {
        const rest = { ...previous };
        if (embedding?.ready) delete rest.embedding;
        for (const [id, item] of Object.entries(speech))
          if (item?.ready) delete rest[stateKey('speech', id as SpeechModelId)];
        return rest;
      });
    } catch (err) {
      toast.error(errText(err));
    }
  };

  useEffect(() => {
    void load();
    const offResource = subscribeResource('localModels', () => void load());
    const offEvent = bridge.on('host:event', (event) => {
      if (event.type !== 'localModel') return;
      const update = event.update;
      if (update.id === 'speech' && update.speechModel && update.speechModel !== value) return;
      setProgress((previous) => ({ ...previous, [stateKey(update.id, update.speechModel)]: update }));
    });
    return () => {
      offResource();
      offEvent();
    };
  }, [value]);

  const download = async (id: LocalModelId, speechModel?: SpeechModelId) => {
    const key = stateKey(id, speechModel);
    setPending((previous) => ({ ...previous, [key]: true }));
    try {
      if (speechModel) await call('localModels:download', id, speechModel);
      else await call('localModels:download', id);
    } catch (err) {
      toast.error(t('settings.localModels.downloadFailed', { message: errText(err) }));
    } finally {
      setPending((previous) => ({ ...previous, [key]: false }));
      setProgress((previous) => {
        const next = { ...previous };
        delete next[key];
        return next;
      });
      await load();
    }
  };

  const remove = async (id: LocalModelId, title: string, speechModel?: SpeechModelId) => {
    const confirmed = await dialogs.confirm(
      t('settings.localModels.deleteTitle', { name: title }),
      t('settings.localModels.deleteConfirm', { name: title }),
      t('settings.localModels.delete'),
      true,
    );
    if (!confirmed) return;
    const key = stateKey(id, speechModel);
    setDeleting((previous) => ({ ...previous, [key]: true }));
    try {
      if (speechModel) await call('localModels:delete', id, speechModel);
      else await call('localModels:delete', id);
    } catch (err) {
      toast.error(t('settings.localModels.deleteFailed', { message: errText(err) }));
    } finally {
      setDeleting((previous) => ({ ...previous, [key]: false }));
      await load();
    }
  };

  const removeCustomSpeech = async () => {
    const name = speechOptionLabel(t, 'custom-openai');
    const confirmed = await dialogs.confirm(
      t('settings.localModels.deleteTitle', { name }),
      t('settings.localModels.custom.deleteConfirm'),
      t('settings.localModels.delete'),
      true,
    );
    if (!confirmed) return;
    // The configured service is the custom model; its VAD file is only a shared runtime dependency.
    onCustomSpeechChange?.(DEFAULT_CUSTOM_SPEECH);
  };

  return (
    <>
      <Heading title={t('settings.section.localModels')} sub={t('settings.localModels.sub')} />
      <div className="space-y-4">
        <ModelCard
          id="embedding"
          icon={<CpuIcon className="size-5" />}
          title={t('settings.localModels.embedding')}
          name={t('settings.localModels.embeddingName')}
          hint={t('settings.localModels.embeddingHint')}
          status={embeddingStatus}
          progress={progress.embedding}
          pending={pending.embedding === true}
          deleting={deleting.embedding === true}
          onDownload={() => void download('embedding')}
          onDelete={() => void remove('embedding', t('settings.localModels.embedding'))}
        />
        <ModelCard
          id="speech"
          icon={<MicIcon className="size-5" />}
          title={t('settings.localModels.speech')}
          name={t('settings.localModels.speechCurrent', { name: selectedSpeechName })}
          hint={t('settings.localModels.speechHint')}
          status={selectedSpeech.available ? speechStatuses[selectedSpeech.id] : undefined}
          progress={selectedSpeech.available ? progress[stateKey('speech', selectedSpeech.id)] : undefined}
          pending={selectedSpeech.available && pending[stateKey('speech', selectedSpeech.id)] === true}
          deleting={deleting[stateKey('speech', selectedSpeech.id)] === true}
          unavailable={!selectedSpeech.available}
          warning={
            selectedSpeech.id === 'custom-openai' && !isCustomSpeechConfigured(customConfig)
              ? t('settings.localModels.custom.notConfigured')
              : undefined
          }
          onDownload={() => void download('speech', selectedSpeech.id)}
        >
          <SpeechModelChooser
            value={selectedSpeech.id}
            statuses={speechStatuses}
            deleting={deleting}
            customDirty={customDirty}
            onChange={(id) => onChange?.(id)}
            onDelete={(id) => {
              if (id === 'custom-openai') void removeCustomSpeech();
              else void remove('speech', speechOptionLabel(t, id), id);
            }}
          />
          {selectedSpeech.id === 'custom-openai' && (
            <CustomSpeechFields value={customConfig} onChange={(next) => onCustomSpeechChange?.(next)} />
          )}
          {!selectedSpeech.available && (
            <p role="status" className="mt-2 text-xs text-warning">
              {t('settings.localModels.speechUnsupportedHint', { name: selectedSpeechName })}
            </p>
          )}
        </ModelCard>
      </div>
    </>
  );
}
