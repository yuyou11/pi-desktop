// Settings → Session management: archived sessions, with restore, permanent delete and
// checkbox selection for deleting several at once. The list is read from the host so it
// stays current even when the main window archives or restores something.
import { useCallback, useEffect, useState } from 'react';
import { ArchiveRestoreIcon, Trash2Icon } from 'lucide-react';
import { toast } from 'sonner';
import type { SessionCleanup, SessionSummary } from '@shared/protocol';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ago, fname } from '@/lib/format';
import { useT } from '@/lib/i18n';
import { bridge, call, errText } from '@/lib/api';
import { dialogs } from '@/store/dialogs';
import { Group, Heading, Panel } from './ui';

export function SessionManagerSection() {
  const t = useT();
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const all = await call('sessions:list');
    setSessions(all.filter((s) => s.archived).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)));
  }, []);

  useEffect(() => {
    let alive = true;
    const reload = () => {
      void load()
        .catch((err) => {
          if (alive) toast.error(errText(err));
        })
        .finally(() => {
          if (alive) setLoaded(true);
        });
    };
    reload();
    const off = bridge.on('host:event', (ev) => {
      if (ev?.type === 'meta' || ev?.type === 'removed') reload();
    });
    return () => {
      alive = false;
      off();
    };
  }, [load]);

  const archivedIds = sessions.map((s) => s.id);
  const checked = [...selected].filter((id) => archivedIds.includes(id));
  const allChecked = sessions.length > 0 && checked.length === sessions.length;
  const someChecked = checked.length > 0 && !allChecked;

  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const restore = async (id: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await call('sessions:unarchive', id);
      setSelected((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      await load();
    } catch (err) {
      toast.error(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (ids: string[]) => {
    if (busy || !ids.length) return;
    setBusy(true);
    try {
      const lost: SessionCleanup[] = await Promise.all(ids.map((id) => call('sessions:inspect', id)));
      const lines = [t('act.deleteLine')];
      if (ids.length === 1) {
        const one = lost[0];
        if (one.worktree) {
          lines.push(t('act.deleteWorktree', { path: one.worktree }));
          if (one.dirty) lines.push(t('act.deleteDirty', { n: one.dirty }));
          if (one.unpushed) lines.push(t('act.deleteUnpushed', { branch: one.branch ?? '', n: one.unpushed }));
        }
      } else {
        const trees = lost.filter((l) => l.worktree).length;
        const dirty = lost.reduce((n, l) => n + (l.dirty || 0), 0);
        if (trees) lines.push(t('act.deleteWorktrees', { n: trees }));
        if (dirty) lines.push(t('act.deleteDirty', { n: dirty }));
      }
      const title =
        ids.length === 1
          ? t('act.deleteTitle', { title: sessions.find((s) => s.id === ids[0])?.title ?? '' })
          : t('act.deleteManyTitle', { n: ids.length });
      if (!(await dialogs.confirm(title, lines.join('\n'), t('act.delete'), true))) return;
      for (const id of ids) {
        const removed = await call('sessions:remove', id);
        if (removed.branchKept) toast(t('act.branchKept', { branch: removed.branchKept }));
      }
      setSelected((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        return next;
      });
      await load();
    } catch (err) {
      toast.error(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Heading title={t('settings.section.sessionManager')} sub={t('settings.sessionManager.sub')} />
      <Group
        title={t('settings.sessionManager.archived')}
        sub={t('settings.sessionManager.count', { n: sessions.length })}
        action={
          <Button
            size="sm"
            variant="ghost"
            className="text-destructive"
            disabled={busy || !checked.length}
            onClick={() => void remove(checked)}
          >
            <Trash2Icon className="size-4" />
            {t('settings.sessionManager.deleteSelected')}
            {checked.length ? ` (${checked.length})` : ''}
          </Button>
        }
      >
        <Panel>
          {loaded && sessions.length > 0 && (
            <div className="flex items-center gap-3 border-b border-border px-4 py-2.5 text-xs text-muted-foreground">
              <Checkbox
                aria-label={t('settings.sessionManager.selectAll')}
                checked={allChecked ? true : someChecked ? 'indeterminate' : false}
                onCheckedChange={(v) => setSelected(v === true ? new Set(archivedIds) : new Set())}
              />
              <span>{t('settings.sessionManager.selectAll')}</span>
              <span className="ml-auto">{t('settings.sessionManager.selected', { n: checked.length })}</span>
            </div>
          )}
          {sessions.map((s) => (
            <div key={s.id} className="flex items-center gap-3 px-4 py-3 [&+&]:border-t [&+&]:border-border">
              <Checkbox
                aria-label={t('settings.sessionManager.selectSession', { title: s.title })}
                checked={checked.includes(s.id)}
                onCheckedChange={(v) => toggle(s.id, v === true)}
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{s.title}</div>
                <div className="mt-0.5 truncate text-xs text-muted-foreground">
                  {t(`kind.${s.kind}`)}
                  {s.kind === 'chat' ? '' : ` · ${s.scratch ? t('archived.tempWorkspace') : fname(s.projectPath)}`}
                  {s.branch ? ` · ${s.branch}` : ''} · {ago(s.updatedAt || Date.now(), true)}
                </div>
              </div>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void restore(s.id)}>
                <ArchiveRestoreIcon className="size-4" />
                {t('archived.unarchive')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive"
                disabled={busy}
                onClick={() => void remove([s.id])}
              >
                <Trash2Icon className="size-4" />
                {t('archived.delete')}
              </Button>
            </div>
          ))}
          {loaded && !sessions.length && (
            <div className="px-4 py-6 text-center text-sm text-muted-foreground">{t('archived.empty')}</div>
          )}
          {!loaded && <div className="px-4 py-6 text-center text-sm text-muted-foreground">…</div>}
        </Panel>
      </Group>
    </>
  );
}
