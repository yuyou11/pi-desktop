import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import {
  BookOpenIcon,
  ChevronLeftIcon,
  CpuIcon,
  DownloadIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  LoaderCircleIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  SettingsIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from 'lucide-react';
import type {
  KnowledgeBase,
  KnowledgeBaseDetail,
  KnowledgeDirectory,
  KnowledgeEntry,
  KnowledgeFileProgress,
  KnowledgeHit,
  KnowledgeProgress,
} from '@shared/knowledge';
import { KNOWLEDGE_SETTINGS_LIMITS, type KnowledgeAgentAccess } from '@shared/knowledge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { BackButton } from '@/customize/ui';
import { useT } from '@/lib/i18n';
import { ago, sizeLabel } from '@/lib/format';
import { call } from '@/lib/api';
import { dialogs } from '@/store/dialogs';
import { getApp, useApp } from '@/store/app';
import {
  addKnowledgeSources,
  browseKnowledge,
  cancelKnowledgeIndex,
  closeKnowledge,
  closeKnowledgeDetail,
  createKnowledgeBase,
  downloadKnowledgeModel,
  indexKnowledgeBase,
  loadKnowledge,
  openKnowledgeBase,
  removeKnowledgeBase,
  removeKnowledgeFile,
  searchKnowledgeBase,
  updateKnowledgeBase,
} from '@/store/actions';

function phaseLabel(t: ReturnType<typeof useT>, progress: KnowledgeProgress): string {
  switch (progress.phase) {
    case 'copying':
      return progress.file ? t('kb.copying', { file: progress.file }) : t('kb.importing');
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
      return t('kb.downloading', {
        percent: progress.total ? Math.floor((progress.done / progress.total) * 100) : 0,
      });
  }
}

function speedLabel(bytesPerSecond: number | undefined): string {
  if (!bytesPerSecond || bytesPerSecond <= 0) return '—';
  return `${sizeLabel(bytesPerSecond)}/s`;
}

/** Numeric completion; phases that cannot count yet (walking) have no total. */
function percentOf(progress: KnowledgeProgress): number | null {
  if (!progress.total || progress.total <= 0) return null;
  return Math.min(100, Math.floor((progress.done / progress.total) * 100));
}

/** The bar keeps a visible sliver even when no measurable progress has been reported yet. */
const MIN_BAR_SCALE = 0.02;

/** Index progress arrives for every reading step and embedding batch; repaint it at a readable rate. */
const PROGRESS_REFRESH_MS = 120;

const progressListeners = new Set<() => void>();
let progressSnapshot: KnowledgeProgress | null = null;
let progressTimer: number | null = null;
let unsubscribeProgressStore: (() => void) | null = null;

function currentProgress(): KnowledgeProgress | null {
  return getApp().knowledge.progress;
}

function publishProgress() {
  progressTimer = null;
  const next = currentProgress();
  if (next === progressSnapshot) return;
  progressSnapshot = next;
  for (const listener of progressListeners) listener();
}

function scheduleProgressPublish() {
  if (progressTimer !== null) return;
  progressTimer = window.setTimeout(publishProgress, PROGRESS_REFRESH_MS);
}

function subscribeProgress(listener: () => void) {
  progressListeners.add(listener);
  if (progressListeners.size === 1) {
    progressSnapshot = currentProgress();
    unsubscribeProgressStore = useApp.subscribe((state, previous) => {
      if (state.knowledge.progress !== previous.knowledge.progress) scheduleProgressPublish();
    });
  }
  return () => {
    progressListeners.delete(listener);
    if (progressListeners.size > 0) return;
    unsubscribeProgressStore?.();
    unsubscribeProgressStore = null;
    if (progressTimer !== null) {
      window.clearTimeout(progressTimer);
      progressTimer = null;
    }
    progressSnapshot = null;
  };
}

function readProgress() {
  return progressListeners.size > 0 ? progressSnapshot : currentProgress();
}

/**
 * A leaf's slice of the shared, throttled progress. `key` names the slice's own
 * inputs (base/path) so the selected value stays cached until either changes.
 */
function useProgressValue<T>(key: string, select: (progress: KnowledgeProgress | null) => T): T {
  const cache = useRef<{ key: string; progress: KnowledgeProgress | null; value: T } | null>(null);
  const selectRef = useRef(select);
  selectRef.current = select;
  const read = () => {
    const progress = readProgress();
    const cached = cache.current;
    if (cached && cached.key === key && cached.progress === progress) return cached.value;
    const value = selectRef.current(progress);
    cache.current = { key, progress, value };
    return value;
  };
  return useSyncExternalStore(subscribeProgress, read, read);
}

/** Shared, throttled progress for a panel that needs the whole event (e.g. a download card). */
export function useKnowledgeProgress(): KnowledgeProgress | null {
  return useProgressValue('knowledge-progress', (progress) => progress);
}

function isBaseProgress(progress: KnowledgeProgress | null, baseId: string): progress is KnowledgeProgress {
  return progress !== null && progress.kbId === baseId && (progress.kind === 'index' || progress.kind === 'import');
}

export interface KnowledgeProgressIndex {
  /** Files being read or embedded right now, by display path. */
  active: ReadonlyMap<string, KnowledgeFileProgress>;
  /** Folders that contain at least one active file. */
  busyFolders: ReadonlySet<string>;
}

const EMPTY_PROGRESS_INDEX: KnowledgeProgressIndex = { active: new Map(), busyFolders: new Set() };
const progressIndexes = new WeakMap<KnowledgeProgress, KnowledgeProgressIndex>();

/**
 * Active files and the folders above them, derived once per progress object.
 * Every folder row can then answer "is anything under me indexing?" in O(1).
 */
export function knowledgeProgressIndex(progress: KnowledgeProgress | null, baseId: string): KnowledgeProgressIndex {
  if (!progress || progress.kind !== 'index' || progress.kbId !== baseId) return EMPTY_PROGRESS_INDEX;
  const cached = progressIndexes.get(progress);
  if (cached) return cached;
  const active = new Map<string, KnowledgeFileProgress>();
  const busyFolders = new Set<string>();
  for (const file of progress.files ?? []) {
    active.set(file.path, file);
    const segments = file.path.split('/');
    for (let i = 1; i < segments.length; i += 1) busyFolders.add(segments.slice(0, i).join('/'));
  }
  const index = { active, busyFolders };
  progressIndexes.set(progress, index);
  return index;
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

function ModelDownloadProgress() {
  const t = useT();
  const progress = useKnowledgeProgress();
  if (!progress) return null;
  return (
    <div className="space-y-1.5 mt-3">
      <Bar value={progress.total ? (progress.done / progress.total) * 100 : 0} />
      <div className="flex justify-between text-[11px] text-muted-foreground">
        <span>{phaseLabel(t, progress)}</span>
        <span>
          {t('kb.speed', {
            speed: speedLabel(progress.bytesPerSecond),
            connections: progress.connections ?? 0,
          })}
        </span>
      </div>
    </div>
  );
}

/** The shared embedding model: nothing ships with the app, the first use downloads it. */
function ModelCard({ compact = false }: { compact?: boolean }) {
  const t = useT();
  const model = useApp((st) => st.knowledge.model);
  const status = useProgressValue('kb-model', (progress) => {
    if (progress?.kind === 'download' || (progress?.kind === 'index' && progress.phase === 'downloading')) {
      return 'downloading';
    }
    if ((progress?.kind === 'index' || progress?.kind === 'import') && progress.phase !== 'downloading') {
      return 'indexing';
    }
    return 'idle';
  });
  const downloading = status === 'downloading';
  const indexing = status === 'indexing';

  return (
    <section
      className={
        compact
          ? 'rounded-xl surface-flat border border-border p-3'
          : 'mt-6 rounded-xl surface-flat border border-border p-4'
      }
    >
      <div className="flex items-start gap-3">
        <CpuIcon aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium">{t('kb.modelTitle')}</h3>
            <span className="text-[11px] text-muted-foreground">{t('kb.modelName')}</span>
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
          {!compact && <p className="mt-1 text-xs text-muted-foreground">{t('kb.modelHint')}</p>}
          {downloading && <ModelDownloadProgress />}
        </div>
        {!model?.ready && !downloading && !indexing && (
          <Button size="sm" variant="secondary" onClick={() => void downloadKnowledgeModel()}>
            <DownloadIcon aria-hidden className="size-3.5" />
            {t('kb.download')}
          </Button>
        )}
      </div>
    </section>
  );
}

function BaseStatus({ base }: { base: KnowledgeBase }) {
  const t = useT();
  const progress = useProgressValue(`base-status:${base.id}`, (p) => (isBaseProgress(p, base.id) ? p : null));
  const busy = base.indexing && progress !== null;

  if (base.error && !busy) {
    return (
      <p className="mt-2 flex items-start gap-1.5 text-[11px] text-destructive">
        <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        {t('kb.error', { message: base.error })}
      </p>
    );
  }

  if (!busy || !progress) return null;
  const pct = progress.total > 0 ? (progress.done / progress.total) * 100 : 0;
  return (
    <div className="space-y-1.5 mt-3">
      <Bar value={pct} />
      <div className="flex justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="min-w-0 truncate">{phaseLabel(t, progress)}</span>
        {progress.phase !== 'downloading' && progress.phase !== 'assembling' && percentOf(progress) !== null && (
          <span className="shrink-0 tabular-nums">{t('kb.percent', { percent: percentOf(progress)! })}</span>
        )}
      </div>
    </div>
  );
}

function BaseActions({
  base,
  onSettings,
  onRemove,
}: {
  base: KnowledgeBase;
  onSettings: () => void;
  onRemove: () => void;
}) {
  const t = useT();
  const kind = useProgressValue(`base-kind:${base.id}`, (p) => (isBaseProgress(p, base.id) ? p.kind : null));
  const busy = base.indexing && kind !== null;
  const importing = busy && kind === 'import';

  return (
    <div className="flex shrink-0 items-center gap-1">
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void indexKnowledgeBase(base.id)}>
        {busy ? (
          <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />
        ) : (
          <RefreshCwIcon aria-hidden className="size-3.5" />
        )}
        {importing ? t('kb.importing') : busy ? t('kb.indexing') : base.lastIndexedAt ? t('kb.reindex') : t('kb.index')}
      </Button>
      <Button
        size="icon"
        variant="ghost"
        aria-label={t('kb.settingsButton')}
        title={t('kb.settingsButton')}
        onClick={onSettings}
      >
        <SettingsIcon aria-hidden className="size-4" />
      </Button>
      <Button size="icon" variant="ghost" aria-label={t('kb.delete')} title={t('kb.delete')} onClick={onRemove}>
        <Trash2Icon aria-hidden className="size-4" />
      </Button>
    </div>
  );
}

function BaseCard({
  base,
  onOpen,
  onSettings,
  onRemove,
}: {
  base: KnowledgeBase;
  onOpen: () => void;
  onSettings: () => void;
  onRemove: () => void;
}) {
  const t = useT();

  return (
    <section className="flex items-start gap-3 rounded-xl surface-flat border border-border p-4">
      <button type="button" className="flex min-w-0 flex-1 items-start gap-3 text-left" onClick={onOpen}>
        <BookOpenIcon aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="truncate text-sm font-medium">{base.name}</h3>
            <span className="text-[11px] text-muted-foreground">
              {t('kb.files', { count: base.fileCount })} · {t('kb.chunks', { count: base.chunkCount })}
            </span>
            <span className="text-[11px] text-muted-foreground">
              · {base.lastIndexedAt ? t('kb.indexedAt', { when: ago(base.lastIndexedAt) }) : t('kb.neverIndexed')}
            </span>
          </div>

          <BaseStatus base={base} />
        </div>
      </button>

      <BaseActions base={base} onSettings={onSettings} onRemove={onRemove} />
    </section>
  );
}

function FolderBusy({ baseId, path, indexing }: { baseId: string; path: string; indexing: boolean }) {
  const t = useT();
  const busy = useProgressValue(`kb-folder:${indexing ? '1' : '0'}:${baseId}\0${path}`, (progress) =>
    indexing ? knowledgeProgressIndex(progress, baseId).busyFolders.has(path) : false,
  );
  if (!busy) return null;
  return (
    <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
      <LoaderCircleIcon aria-hidden className="size-3 animate-spin" />
      {t('kb.folderIndexing')}
    </span>
  );
}

const FolderRow = memo(function FolderRow({
  entry,
  baseId,
  indexing,
  onOpen,
}: {
  entry: KnowledgeEntry;
  baseId: string;
  indexing: boolean;
  onOpen: (path: string) => void;
}) {
  return (
    <li className="flex items-center gap-2 px-3 py-2">
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
        onClick={() => onOpen(entry.path)}
      >
        <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-sm">{entry.name}</span>
        <FolderBusy baseId={baseId} path={entry.path} indexing={indexing} />
      </button>
    </li>
  );
});

function FileStatus({
  baseId,
  path,
  chunks,
  size,
  indexing,
}: {
  baseId: string;
  path: string;
  chunks: number;
  size: number;
  indexing: boolean;
}) {
  const t = useT();
  const percent = useProgressValue(`kb-file:${indexing ? '1' : '0'}:${baseId}\0${path}`, (progress) => {
    if (!indexing) return null;
    const file = knowledgeProgressIndex(progress, baseId).active.get(path);
    return file ? file.percent : null;
  });
  if (percent === null) {
    return (
      <span className="shrink-0 text-[11px] text-muted-foreground">
        {t('kb.chunks', { count: chunks })} · {sizeLabel(size)}
      </span>
    );
  }
  return (
    <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{t('kb.percent', { percent })}</span>
  );
}

const FileRow = memo(function FileRow({
  entry,
  baseId,
  indexing,
  onOpen,
  onRemove,
}: {
  entry: KnowledgeEntry;
  baseId: string;
  indexing: boolean;
  onOpen: (entry: KnowledgeEntry) => void;
  onRemove: (entry: KnowledgeEntry) => void;
}) {
  const t = useT();
  return (
    <li className="flex items-center gap-2 px-3 py-2">
      <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => onOpen(entry)}>
        <FileTextIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-sm">{entry.name}</span>
        {entry.error ? (
          <span className="max-w-[45%] shrink-0 truncate text-[11px] text-destructive" title={entry.error}>
            {t('kb.fileError', { message: entry.error })}
          </span>
        ) : (
          <FileStatus
            baseId={baseId}
            path={entry.path}
            chunks={entry.chunks ?? 0}
            size={entry.size ?? 0}
            indexing={indexing}
          />
        )}
      </button>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={t('kb.removeFile')}
        title={t('kb.removeFile')}
        disabled={indexing}
        onClick={() => void onRemove(entry)}
      >
        <Trash2Icon aria-hidden className="size-3.5" />
      </Button>
    </li>
  );
});

/** The base's imported files, one directory at a time. */
function FileBrowser({ detail }: { detail: KnowledgeBaseDetail }) {
  const t = useT();
  const base = detail.base;
  const dataDir = useApp((st) => st.info?.dataDir);
  const indexing = base.indexing === true;
  const [dir, setDir] = useState('');
  const [listing, setListing] = useState<KnowledgeDirectory | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDir('');
  }, [base.id]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const next = await browseKnowledge(base.id, dir);
        if (!cancelled) setListing(next);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [base.id, dir, base.updatedAt, base.lastIndexedAt, base.chunkCount]);

  const parent = listing?.parent ?? (dir ? dir.split('/').slice(0, -1).join('/') : null);
  const current = dir ? `/${dir}` : '/';

  const openFolder = useCallback((path: string) => setDir(path), []);

  const removeFile = useCallback(
    async (entry: KnowledgeEntry) => {
      const ok = await dialogs.confirm(
        t('kb.removeFile'),
        t('kb.removeFileConfirm', { path: entry.path }),
        t('kb.delete'),
        true,
      );
      if (ok) await removeKnowledgeFile(base.id, entry.path);
    },
    [base.id, t],
  );

  const openFile = useCallback(
    (entry: KnowledgeEntry) => {
      if (dataDir) void call('app:openLocalPath', `${dataDir}/knowledge/${base.id}/raw/${entry.path}`, 'with');
    },
    [base.id, dataDir],
  );

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl surface-flat border border-border">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={!dir}
          aria-label={t('kb.backParent')}
          title={t('kb.backParent')}
          onClick={() => setDir(parent ?? '')}
        >
          <ChevronLeftIcon aria-hidden className="size-4" />
        </Button>
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground" title={current}>
          {current}
        </span>
        {listing && <span className="shrink-0 text-[11px] text-muted-foreground">{listing.entries.length}</span>}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          <div className="flex items-center justify-center py-10">
            <LoaderCircleIcon aria-hidden className="size-4 animate-spin text-muted-foreground" />
          </div>
        ) : error ? (
          <p className="p-4 text-[11px] text-destructive">{error}</p>
        ) : !listing || listing.entries.length === 0 ? (
          <p className="p-6 text-center text-xs text-muted-foreground">{t('kb.emptyFolder')}</p>
        ) : (
          <ul className="divide-y divide-border">
            {listing.entries.map((entry) =>
              entry.kind === 'folder' ? (
                <FolderRow key={entry.path} entry={entry} baseId={base.id} indexing={indexing} onOpen={openFolder} />
              ) : (
                <FileRow
                  key={entry.path}
                  entry={entry}
                  baseId={base.id}
                  indexing={indexing}
                  onOpen={openFile}
                  onRemove={removeFile}
                />
              ),
            )}
          </ul>
        )}
      </div>
    </section>
  );
}

function KnowledgeSettingsDialog({ baseId, onClose }: { baseId: string; onClose: () => void }) {
  const t = useT();
  const base = useApp((st) =>
    st.knowledge.detail?.base.id === baseId
      ? st.knowledge.detail.base
      : st.knowledge.bases.find((b) => b.id === baseId),
  );
  const [chunkSize, setChunkSize] = useState(String(base?.settings.chunkSize ?? ''));
  const [chunkOverlap, setChunkOverlap] = useState(String(base?.settings.chunkOverlap ?? ''));
  const [topK, setTopK] = useState(String(base?.settings.topK ?? ''));
  const [savingAccess, setSavingAccess] = useState(false);
  const storedChunkSize = base?.settings.chunkSize;
  const storedChunkOverlap = base?.settings.chunkOverlap;
  const storedTopK = base?.settings.topK;

  useEffect(() => {
    if (storedChunkSize !== undefined) setChunkSize(String(storedChunkSize));
  }, [storedChunkSize]);
  useEffect(() => {
    if (storedChunkOverlap !== undefined) setChunkOverlap(String(storedChunkOverlap));
  }, [storedChunkOverlap]);
  useEffect(() => {
    if (storedTopK !== undefined) setTopK(String(storedTopK));
  }, [storedTopK]);

  const save = async () => {
    if (!base) return;
    await updateKnowledgeBase(base.id, {
      settings: {
        chunkSize: Number(chunkSize),
        chunkOverlap: Number(chunkOverlap),
        topK: Number(topK),
      },
    });
    toast.success(t('kb.settingsSaved'));
  };

  const setAccess = async (access: KnowledgeAgentAccess) => {
    if (!base) return;
    setSavingAccess(true);
    try {
      await updateKnowledgeBase(base.id, { agentAccess: access });
    } finally {
      setSavingAccess(false);
    }
  };

  if (!base) return null;
  const permissions = [
    t('kb.permRead'),
    t(base.agentAccess === 'write' ? 'kb.permWriteOn' : 'kb.permWriteOff'),
    t('kb.permDelete'),
    t('kb.permChat'),
  ];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[86vh] flex-col gap-4 overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('kb.settingsTitle')}</DialogTitle>
          <DialogDescription>{base.name}</DialogDescription>
        </DialogHeader>

        <section className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-medium">{t('kb.allowAgentControl')}</h3>
            <p className="mt-1 text-[11px] text-muted-foreground">{t('kb.allowAgentControlHint')}</p>
          </div>
          <Switch
            checked={base.agentAccess === 'write'}
            disabled={savingAccess}
            aria-label={t('kb.allowAgentControl')}
            onCheckedChange={(checked) => void setAccess(checked ? 'write' : 'read')}
          />
        </section>

        <section className="border-t border-border pt-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium">{t('kb.settings')}</h3>
            <Button size="sm" variant="ghost" onClick={() => void save()}>
              {t('kb.saveSettings')}
            </Button>
          </div>
          <div className="space-y-2 mt-3">
            <label className="space-y-1 block">
              <span className="text-[11px] text-muted-foreground">{t('kb.chunkSize')}</span>
              <Input
                type="number"
                min={KNOWLEDGE_SETTINGS_LIMITS.chunkSize.min}
                max={KNOWLEDGE_SETTINGS_LIMITS.chunkSize.max}
                value={chunkSize}
                onChange={(event) => setChunkSize(event.target.value)}
              />
            </label>
            <label className="space-y-1 block">
              <span className="text-[11px] text-muted-foreground">{t('kb.chunkOverlap')}</span>
              <Input
                type="number"
                min={KNOWLEDGE_SETTINGS_LIMITS.chunkOverlap.min}
                max={KNOWLEDGE_SETTINGS_LIMITS.chunkOverlap.max}
                value={chunkOverlap}
                onChange={(event) => setChunkOverlap(event.target.value)}
              />
            </label>
            <label className="space-y-1 block">
              <span className="text-[11px] text-muted-foreground">{t('kb.topK')}</span>
              <Input
                type="number"
                min={KNOWLEDGE_SETTINGS_LIMITS.topK.min}
                max={KNOWLEDGE_SETTINGS_LIMITS.topK.max}
                value={topK}
                onChange={(event) => setTopK(event.target.value)}
              />
            </label>
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">{t('kb.settingsHint')}</p>
        </section>

        <section className="border-t border-border pt-3">
          <h3 className="text-sm font-medium">{t('kb.about')}</h3>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[11px]">
            <dt className="text-muted-foreground">{t('kb.aboutId')}</dt>
            <dd className="min-w-0 font-mono break-all">{base.id}</dd>
            <dt className="text-muted-foreground">{t('kb.aboutCreated')}</dt>
            <dd>{ago(base.createdAt)}</dd>
            <dt className="text-muted-foreground">{t('kb.detailSources')}</dt>
            <dd>{t('kb.sources', { count: base.sources.length })}</dd>
            <dt className="text-muted-foreground">{t('kb.aboutContents')}</dt>
            <dd>
              {t('kb.files', { count: base.fileCount })} · {t('kb.chunks', { count: base.chunkCount })}
            </dd>
            <dt className="text-muted-foreground">{t('kb.aboutIndexed')}</dt>
            <dd>{base.lastIndexedAt ? t('kb.indexedAt', { when: ago(base.lastIndexedAt) }) : t('kb.neverIndexed')}</dd>
            <dt className="text-muted-foreground">{t('kb.aboutModel')}</dt>
            <dd>{t('kb.modelName')}</dd>
          </dl>
          <h4 className="mt-3 text-[11px] font-medium">{t('kb.aboutPermissions')}</h4>
          <ul className="space-y-0.5 mt-1 list-disc pl-4 text-[11px] text-muted-foreground">
            {permissions.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>
      </DialogContent>
    </Dialog>
  );
}

function SearchTest({ detail }: { detail: KnowledgeBaseDetail }) {
  const t = useT();
  const base = detail.base;
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<KnowledgeHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      const current = running.current;
      running.current = null;
      current?.abort();
    },
    [],
  );

  const run = async () => {
    const text = query.trim();
    if (!text) return;
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    setBusy(true);
    setError(null);
    try {
      const hits = await searchKnowledgeBase(base.id, text, undefined, controller.signal);
      if (!controller.signal.aborted) setResults(hits);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (running.current === controller) {
        running.current = null;
        setBusy(false);
      }
    }
  };

  return (
    <section className="rounded-xl surface-flat border border-border p-4">
      <h3 className="text-sm font-medium">{t('kb.searchTest')}</h3>
      <div className="mt-3 flex items-center gap-2">
        <Input
          value={query}
          placeholder={t('kb.searchPlaceholder')}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void run();
          }}
        />
        <Button variant="secondary" disabled={busy || !query.trim()} onClick={() => void run()}>
          {busy ? (
            <LoaderCircleIcon aria-hidden className="size-4 animate-spin" />
          ) : (
            <SearchIcon aria-hidden className="size-4" />
          )}
          {busy ? t('kb.searching') : t('kb.search')}
        </Button>
      </div>

      {base.chunkCount === 0 && <p className="mt-2 text-[11px] text-muted-foreground">{t('kb.searchNeedsIndex')}</p>}
      {error && <p className="mt-2 text-[11px] text-destructive">{t('kb.searchFailed', { message: error })}</p>}
      {results && results.length === 0 && !busy && (
        <p className="mt-3 text-xs text-muted-foreground">{t('kb.searchNoResults')}</p>
      )}
      {results && results.length > 0 && (
        <ul className="space-y-2 mt-3">
          {results.map((hit, index) => (
            <li
              key={`${hit.file}:${hit.lineStart}:${index}`}
              className="rounded-lg border border-border/70 bg-muted/20 p-3"
            >
              <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span className="min-w-0 truncate font-mono">
                  {t('kb.searchResultMeta', {
                    file: hit.file,
                    line: hit.lineStart,
                    score: hit.score.toFixed(2),
                  })}
                </span>
                <span className="shrink-0 tabular-nums">
                  bm25 {hit.bm25.toFixed(2)} · vec {hit.vector.toFixed(2)}
                </span>
              </div>
              <p className="mt-1.5 max-h-40 overflow-y-auto text-xs leading-relaxed break-words whitespace-pre-wrap">
                {hit.content}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function DetailProgress() {
  const t = useT();
  const progress = useKnowledgeProgress();
  if (!progress) return null;
  const pct = progress.total > 0 ? (progress.done / progress.total) * 100 : 0;

  return (
    <div className="space-y-1.5 mt-3">
      <Bar value={pct} />
      <div className="flex justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="min-w-0 truncate">{phaseLabel(t, progress)}</span>
        <span className="shrink-0 tabular-nums">
          {progress.phase === 'reading' || progress.phase === 'walking'
            ? `${progress.done}/${progress.total}`
            : progress.phase !== 'downloading' &&
              progress.phase !== 'assembling' &&
              percentOf(progress) !== null &&
              `${t('kb.percent', { percent: percentOf(progress)! })} · ${progress.done}/${progress.total}`}
        </span>
      </div>
    </div>
  );
}

function DetailIndexAction({ base }: { base: KnowledgeBase }) {
  const t = useT();
  const kind = useProgressValue('kb-detail-kind', (progress) => (progress?.kind === 'import' ? 'import' : 'index'));
  const running = base.indexing;
  const importing = running && kind === 'import';
  const indexing = running && !importing;

  if (importing) {
    return (
      <Button size="sm" variant="secondary" disabled>
        <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />
        {t('kb.importing')}
      </Button>
    );
  }
  if (indexing) {
    return (
      <Button size="sm" variant="secondary" onClick={() => void cancelKnowledgeIndex(base.id)}>
        <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />
        {t('kb.cancel')}
      </Button>
    );
  }
  return (
    <Button size="sm" variant="secondary" onClick={() => void indexKnowledgeBase(base.id, true)}>
      <RefreshCwIcon aria-hidden className="size-3.5" />
      {base.lastIndexedAt ? t('kb.reindex') : t('kb.index')}
    </Button>
  );
}

function Detail({ detail, onSettings }: { detail: KnowledgeBaseDetail; onSettings: () => void }) {
  const t = useT();
  const base = detail.base;
  const model = useApp((st) => st.knowledge.model);
  const running = base.indexing;

  const remove = async () => {
    const ok = await dialogs.confirm(t('kb.delete'), t('kb.deleteConfirm', { name: base.name }), t('kb.delete'), true);
    if (!ok) return;
    await removeKnowledgeBase(base.id);
    closeKnowledgeDetail();
  };

  const rename = async () => {
    const name = await dialogs.prompt(t('kb.rename'), base.name, { action: t('kb.saveSettings') });
    if (name?.trim() && name.trim() !== base.name) await updateKnowledgeBase(base.id, { name: name.trim() });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col px-6 py-6">
        <div className="flex items-start gap-3">
          <BackButton onClick={closeKnowledgeDetail} className="mb-0">
            {t('kb.back')}
          </BackButton>
          <div className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="min-w-0 truncate text-lg font-semibold">{base.name}</h2>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={t('kb.rename')}
                  title={t('kb.rename')}
                  onClick={() => void rename()}
                >
                  <PencilIcon aria-hidden className="size-3" />
                </Button>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                {t('kb.files', { count: base.fileCount })} · {t('kb.chunks', { count: base.chunkCount })} ·{' '}
                {base.lastIndexedAt ? t('kb.indexedAt', { when: ago(base.lastIndexedAt) }) : t('kb.neverIndexed')}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant="secondary"
                disabled={running}
                onClick={() => void addKnowledgeSources(base.id, 'file')}
              >
                <PlusIcon aria-hidden className="size-3.5" />
                {t('kb.addFiles')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={running}
                onClick={() => void addKnowledgeSources(base.id, 'folder')}
              >
                <FolderOpenIcon aria-hidden className="size-3.5" />
                {t('kb.addFolder')}
              </Button>
              <DetailIndexAction base={base} />
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t('kb.settingsButton')}
                title={t('kb.settingsButton')}
                onClick={onSettings}
              >
                <SettingsIcon aria-hidden className="size-4" />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t('kb.delete')}
                title={t('kb.delete')}
                onClick={() => void remove()}
              >
                <Trash2Icon aria-hidden className="size-4" />
              </Button>
            </div>
          </div>
        </div>

        {running && <DetailProgress />}

        {base.error && !running && (
          <p className="mt-3 flex items-start gap-1.5 rounded-lg border border-destructive/30 bg-destructive/5 p-2.5 text-[11px] text-destructive">
            <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            {t('kb.error', { message: base.error })}
          </p>
        )}

        <div className="mt-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto lg:flex-row lg:overflow-visible">
          <FileBrowser detail={detail} />
          <aside className="flex w-full shrink-0 flex-col gap-4 lg:w-80 lg:overflow-y-auto">
            {!model?.ready && <ModelCard compact />}
            <SearchTest detail={detail} />
          </aside>
        </div>
      </div>
    </div>
  );
}

export function KnowledgePage() {
  const t = useT();
  const bases = useApp((st) => st.knowledge.bases);
  const detailId = useApp((st) => st.knowledge.detailId);
  const detail = useApp((st) => st.knowledge.detail);
  const [loaded, setLoaded] = useState(false);
  const [settingsId, setSettingsId] = useState<string | null>(null);

  // The page is remounted on navigation; the host owns the list, so read it fresh.
  useEffect(() => {
    void loadKnowledge().finally(() => setLoaded(true));
  }, []);

  const settingsDialog = settingsId ? (
    <KnowledgeSettingsDialog baseId={settingsId} onClose={() => setSettingsId(null)} />
  ) : null;

  if (detailId && detail && detail.base.id === detailId) {
    return (
      <>
        <Detail detail={detail} onSettings={() => setSettingsId(detail.base.id)} />
        {settingsDialog}
      </>
    );
  }

  const remove = async (base: KnowledgeBase) => {
    const ok = await dialogs.confirm(t('kb.delete'), t('kb.deleteConfirm', { name: base.name }), t('kb.delete'), true);
    if (ok) await removeKnowledgeBase(base.id);
  };

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-6 py-8">
          <BackButton onClick={closeKnowledge}>{t('kb.back')}</BackButton>
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-lg font-semibold">{t('kb.title')}</h2>
              <p className="mt-1 text-sm text-muted-foreground">{t('kb.subtitle')}</p>
            </div>
            <Button onClick={() => void createKnowledgeBase()}>
              <PlusIcon aria-hidden className="size-4" />
              {t('kb.add')}
            </Button>
          </div>

          <ModelCard />

          <div className="space-y-3 mt-4 pb-10">
            {bases.length === 0
              ? loaded && (
                  <div className="rounded-xl surface-flat border border-dashed border-border px-6 py-10 text-center">
                    <BookOpenIcon aria-hidden className="mx-auto size-6 text-muted-foreground" />
                    <p className="mt-3 text-sm font-medium">{t('kb.empty')}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{t('kb.emptyHint')}</p>
                    <Button className="mt-4" variant="secondary" onClick={() => void createKnowledgeBase()}>
                      <PlusIcon aria-hidden className="size-4" />
                      {t('kb.add')}
                    </Button>
                  </div>
                )
              : bases.map((base) => (
                  <BaseCard
                    key={base.id}
                    base={base}
                    onOpen={() => void openKnowledgeBase(base.id)}
                    onSettings={() => setSettingsId(base.id)}
                    onRemove={() => void remove(base)}
                  />
                ))}
          </div>
        </div>
      </div>
      {settingsDialog}
    </>
  );
}
