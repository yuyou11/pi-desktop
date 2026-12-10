import { useEffect, useState } from 'react';
import {
  BookOpenIcon,
  CpuIcon,
  DownloadIcon,
  FolderOpenIcon,
  LoaderCircleIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from 'lucide-react';
import type { KnowledgeBase, KnowledgeProgress } from '@shared/knowledge';
import { Button } from '@/components/ui/button';
import { BackButton } from '@/customize/ui';
import { useT } from '@/lib/i18n';
import { ago, sizeLabel } from '@/lib/format';
import { call } from '@/lib/api';
import { dialogs } from '@/store/dialogs';
import { useApp } from '@/store/app';
import {
  addKnowledgeBase,
  closeKnowledge,
  downloadKnowledgeModel,
  indexKnowledgeBase,
  loadKnowledge,
  removeKnowledgeBase,
} from '@/store/actions';

/** Bytes/sec for the download readout. */
function speedLabel(bytesPerSecond: number | undefined): string {
  if (!bytesPerSecond || bytesPerSecond <= 0) return '—';
  return `${sizeLabel(bytesPerSecond)}/s`;
}

function phaseLabel(t: ReturnType<typeof useT>, progress: KnowledgeProgress): string {
  switch (progress.phase) {
    case 'walking':
      return t('kb.scanning');
    case 'reading':
      return progress.file ? t('kb.reading', { file: progress.file }) : t('kb.indexing');
    case 'embedding':
      return t('kb.embedding', { done: progress.done, total: progress.total });
    case 'saving':
      return t('kb.saving');
    case 'assembling':
      return t('kb.downloadAssembling');
    default:
      return t('kb.downloading', { percent: progress.total ? Math.floor((progress.done / progress.total) * 100) : 0 });
  }
}

function Bar({ value }: { value: number }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <div
        className="h-full rounded-full bg-primary transition-[width] duration-200"
        style={{ width: `${Math.max(2, Math.min(100, value))}%` }}
      />
    </div>
  );
}

/** The shared embedding model: nothing ships with the app, the first use downloads it. */
function ModelCard() {
  const t = useT();
  const model = useApp((st) => st.knowledge.model);
  const progress = useApp((st) => st.knowledge.progress);
  const downloading = progress?.kind === 'download';

  return (
    <section className="surface-flat mt-6 rounded-xl border border-border p-4">
      <div className="flex items-start gap-3">
        <CpuIcon aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-medium">{t('kb.modelTitle')}</h3>
            {model?.ready ? (
              <span className="rounded-full bg-success/12 px-2 py-0.5 text-[11px] text-success">
                {t('kb.modelReady', { size: sizeLabel(model.bytes) })}
              </span>
            ) : (
              <span className="rounded-full bg-warning/12 px-2 py-0.5 text-[11px] text-warning">
                {t('kb.modelMissing', { size: '~614 MB' })}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{model?.dir}</p>
          {downloading && (
            <div className="mt-3 space-y-1.5">
              <Bar value={progress.total ? (progress.done / progress.total) * 100 : 0} />
              <div className="flex justify-between text-[11px] text-muted-foreground">
                <span>
                  {progress.total
                    ? t('kb.downloading', { percent: Math.floor((progress.done / progress.total) * 100) })
                    : phaseLabel(t, progress)}
                </span>
                <span>
                  {t('kb.speed', {
                    speed: speedLabel(progress.bytesPerSecond),
                    connections: progress.connections ?? 0,
                  })}
                </span>
              </div>
            </div>
          )}
        </div>
        {!model?.ready && !downloading && (
          <Button size="sm" variant="secondary" onClick={() => void downloadKnowledgeModel()}>
            <DownloadIcon aria-hidden className="size-3.5" />
            {t('kb.download')}
          </Button>
        )}
      </div>
    </section>
  );
}

function BaseCard({ base, progress, onRemove }: { base: KnowledgeBase; progress: KnowledgeProgress | null; onRemove: () => void }) {
  const t = useT();
  const indexing = base.indexing && progress?.kind === 'index' && progress.kbId === base.id;
  const pct = progress && progress.total > 0 ? (progress.done / progress.total) * 100 : 0;

  return (
    <section className="surface-flat rounded-xl border border-border p-4">
      <div className="flex items-start gap-3">
        <BookOpenIcon aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="truncate text-sm font-medium">{base.name}</h3>
            <span className="text-[11px] text-muted-foreground">
              {t('kb.files', { count: base.fileCount })} · {t('kb.chunks', { count: base.chunkCount })}
            </span>
            {base.lastIndexedAt ? (
              <span className="text-[11px] text-muted-foreground">· {t('kb.indexedAt', { when: ago(base.lastIndexedAt) })}</span>
            ) : (
              <span className="text-[11px] text-muted-foreground">· {t('kb.neverIndexed')}</span>
            )}
          </div>
          <button
            className="mt-1 block max-w-full truncate text-left font-mono text-[11px] text-muted-foreground hover:text-foreground"
            title={base.path}
            onClick={() => void call('app:openLocalPath', base.path, 'folder')}
          >
            {base.path}
          </button>

          {indexing && (
            <div className="mt-3 space-y-1.5">
              <Bar value={pct} />
              <div className="text-[11px] text-muted-foreground">{phaseLabel(t, progress)}</div>
            </div>
          )}

          {base.error && !indexing && (
            <p className="mt-2 flex items-start gap-1.5 text-[11px] text-destructive">
              <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              {t('kb.error', { message: base.error })}
            </p>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            disabled={indexing}
            onClick={() => void indexKnowledgeBase(base.id)}
          >
            {indexing ? (
              <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />
            ) : (
              <RefreshCwIcon aria-hidden className="size-3.5" />
            )}
            {indexing ? t('kb.indexing') : base.lastIndexedAt ? t('kb.reindex') : t('kb.index')}
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('kb.openFolder')}
            title={t('kb.openFolder')}
            onClick={() => void call('app:openLocalPath', base.path, 'folder')}
          >
            <FolderOpenIcon aria-hidden className="size-4" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('kb.delete')}
            title={t('kb.delete')}
            onClick={onRemove}
          >
            <Trash2Icon aria-hidden className="size-4" />
          </Button>
        </div>
      </div>
    </section>
  );
}

export function KnowledgePage() {
  const t = useT();
  const bases = useApp((st) => st.knowledge.bases);
  const progress = useApp((st) => st.knowledge.progress);
  const [loaded, setLoaded] = useState(false);

  // The page is remounted on navigation; the host owns the list, so read it fresh.
  useEffect(() => {
    void loadKnowledge().finally(() => setLoaded(true));
  }, []);

  const remove = async (base: KnowledgeBase) => {
    const ok = await dialogs.confirm(
      t('kb.delete'),
      t('kb.deleteConfirm', { name: base.name }),
      t('kb.delete'),
      true,
    );
    if (ok) await removeKnowledgeBase(base.id);
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-3xl px-6 py-8">
        <BackButton onClick={closeKnowledge}>{t('kb.back')}</BackButton>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold">{t('kb.title')}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{t('kb.subtitle')}</p>
          </div>
          <Button onClick={() => void addKnowledgeBase()}>
            <PlusIcon aria-hidden className="size-4" />
            {t('kb.add')}
          </Button>
        </div>

        <ModelCard />

        <div className="mt-4 space-y-3 pb-10">
          {bases.length === 0 ? (
            loaded && (
              <div className="surface-flat rounded-xl border border-dashed border-border px-6 py-10 text-center">
                <BookOpenIcon aria-hidden className="mx-auto size-6 text-muted-foreground" />
                <p className="mt-3 text-sm font-medium">{t('kb.empty')}</p>
                <p className="mt-1 text-xs text-muted-foreground">{t('kb.emptyHint')}</p>
                <Button className="mt-4" variant="secondary" onClick={() => void addKnowledgeBase()}>
                  <PlusIcon aria-hidden className="size-4" />
                  {t('kb.add')}
                </Button>
              </div>
            )
          ) : (
            bases.map((base) => (
              <BaseCard key={base.id} base={base} progress={progress} onRemove={() => void remove(base)} />
            ))
          )}
        </div>
      </div>
    </div>
  );
}
