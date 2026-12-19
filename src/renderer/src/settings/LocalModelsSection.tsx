import { useEffect, useState } from 'react';
import { CpuIcon, DownloadIcon, MicIcon } from 'lucide-react';
import { toast } from 'sonner';
import type { LocalModelId, LocalModelProgress, LocalModelStatus } from '@shared/local-models';
import { Button } from '@/components/ui/button';
import { bridge, call, errText } from '@/lib/api';
import { sizeLabel } from '@/lib/format';
import { useT } from '@/lib/i18n';
import { subscribeResource } from '@/store/resources';
import { Heading } from './ui';

const MIN_BAR_SCALE = 0.02;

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

/** Approximate size in MiB, e.g. `~614 MB`, matching the size shown in the status pill. */
function approxSize(bytes: number): string {
  return `~${Math.round(bytes / 1048576)} MB`;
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
  onDownload,
}: {
  id: LocalModelId;
  icon: React.ReactNode;
  title: string;
  name: string;
  hint: string;
  status?: LocalModelStatus;
  progress?: LocalModelProgress;
  pending: boolean;
  onDownload: () => void;
}) {
  const t = useT();
  const ready = status?.ready === true;
  const downloading = !ready && (status?.downloading === true || pending || progress !== undefined);

  return (
    <section className="rounded-xl surface-flat border border-border p-4" data-local-model={id}>
      <div className="flex items-start gap-3">
        <span aria-hidden className="mt-0.5 text-muted-foreground">
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium">{title}</h3>
            <span className="text-[11px] text-muted-foreground">{name}</span>
            {!status ? (
              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                {t('settings.localModels.checking')}
              </span>
            ) : status.ready ? (
              <span className="rounded-full bg-success/12 px-2 py-0.5 text-[11px] text-success">
                {t('settings.localModels.ready', { size: sizeLabel(status.bytes) })}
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
        {status && !status.ready && !downloading && (
          <Button size="sm" variant="secondary" onClick={onDownload}>
            <DownloadIcon aria-hidden className="size-3.5" />
            {t('settings.localModels.download')}
          </Button>
        )}
      </div>
    </section>
  );
}

export function LocalModelsSection() {
  const t = useT();
  const [models, setModels] = useState<Partial<Record<LocalModelId, LocalModelStatus>>>({});
  const [progress, setProgress] = useState<Partial<Record<LocalModelId, LocalModelProgress>>>({});
  const [pending, setPending] = useState<Partial<Record<LocalModelId, boolean>>>({});

  const load = async () => {
    try {
      const list = await call('localModels:status');
      if (!Array.isArray(list)) return;
      const next: Partial<Record<LocalModelId, LocalModelStatus>> = {};
      for (const item of list) next[item.id] = item;
      setModels(next);
      setProgress((previous) => {
        const rest = { ...previous };
        for (const item of list) if (item.ready) delete rest[item.id];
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
      setProgress((previous) => ({ ...previous, [update.id]: update }));
    });
    return () => {
      offResource();
      offEvent();
    };
    // load only writes state, so the first closure keeps working for the life of the section.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const download = async (id: LocalModelId) => {
    setPending((previous) => ({ ...previous, [id]: true }));
    try {
      await call('localModels:download', id);
    } catch (err) {
      toast.error(t('settings.localModels.downloadFailed', { message: errText(err) }));
    } finally {
      setPending((previous) => ({ ...previous, [id]: false }));
      setProgress((previous) => {
        const next = { ...previous };
        delete next[id];
        return next;
      });
      await load();
    }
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
          status={models.embedding}
          progress={progress.embedding}
          pending={pending.embedding === true}
          onDownload={() => void download('embedding')}
        />
        <ModelCard
          id="speech"
          icon={<MicIcon className="size-5" />}
          title={t('settings.localModels.speech')}
          name={t('settings.localModels.speechName')}
          hint={t('settings.localModels.speechHint')}
          status={models.speech}
          progress={progress.speech}
          pending={pending.speech === true}
          onDownload={() => void download('speech')}
        />
      </div>
    </>
  );
}
