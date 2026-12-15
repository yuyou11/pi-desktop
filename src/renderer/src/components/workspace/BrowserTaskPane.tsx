import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { browserTaskPartition, type BrowserTaskDecision, type BrowserTaskView } from '@shared/browser-task';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { bridge, call, isRemote } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { fail, syncBrowserTaskTab } from '@/store/actions';
import { subscribeResource } from '@/store/resources';

function decide(sid: string, id: string, decision: BrowserTaskDecision) {
  void call('browser-task:decide', sid, id, decision).catch(fail);
}

/** Mounted even when the workspace is empty; approval is always a deliberate user action. */
export function useBrowserTaskApproval(sid: string) {
  const [approval, setApproval] = useState<BrowserTaskView | null>(null);
  useEffect(() => {
    if (isRemote) return;
    let sequence = 0;
    let present = true;
    const load = () => {
      const seq = ++sequence;
      void call('browser-task:state', sid)
        .then((task) => {
          if (!present || seq !== sequence) return;
          setApproval(task?.phase === 'approval' ? task : null);
          syncBrowserTaskTab(sid, task?.phase === 'approval' ? null : task);
        })
        .catch(fail);
    };
    const off = subscribeResource('browserTasks', load);
    void call('browser-task:select', sid).then(load).catch(fail);
    return () => {
      present = false;
      off();
      void call('browser-task:select', null).catch(() => {});
    };
  }, [sid]);
  return approval;
}

export function BrowserTaskDock({ sid, approval }: { sid: string; approval: BrowserTaskView | null }) {
  const t = useT();
  if (!approval) return null;
  return (
    <div className="mx-4 my-2 flex flex-wrap items-center gap-2 rounded-md surface-flat bg-card p-3 text-sm">
      <span className="min-w-0 flex-1 break-all">{t('browserTask.approval', { origin: approval.origin })}</span>
      <Button size="sm" variant="outline" onClick={() => decide(sid, approval.id, 'cancel')}>
        {t('browserTask.cancel')}
      </Button>
      <Button size="sm" onClick={() => decide(sid, approval.id, 'approve')}>
        {t('browserTask.approve')}
      </Button>
    </div>
  );
}

export function BrowserTaskPane({ sid, task, visible }: { sid: string; task: BrowserTaskView; visible: boolean }) {
  const t = useT();
  const guests = useRef(new Map<string, HTMLElement>());
  const activeTabId = task.activeTabId ?? task.tabs[0]?.tabId ?? null;
  useLayoutEffect(() => {
    void call('browser-task:visible', sid, task.id, visible).catch(fail);
    return () => {
      if (visible) void call('browser-task:visible', sid, task.id, false).catch(() => {});
    };
  }, [sid, task.id, visible]);
  useEffect(
    () =>
      bridge.on('workspace-web:focus', (target) => {
        if (!visible || !document.hasFocus()) return;
        for (const tab of task.tabs) {
          if (browserTaskPartition(task.id, tab.privateMode) !== target) continue;
          if (guests.current.get(tab.tabId)?.getClientRects().length) guests.current.get(tab.tabId)?.focus();
        }
      }),
    [task.id, task.tabs, visible],
  );
  return (
    <div className="flex size-full min-h-0 flex-col">
      <div className="panel-heading flex shrink-0 flex-wrap items-center gap-2 px-2 py-1.5 text-xs">
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium" title={task.origin}>
            {task.origin}
          </div>
          <div role="status" className="break-words text-muted-foreground">
            {task.phase === 'paused'
              ? task.instructions
              : t(task.phase === 'opening' ? 'browserTask.opening' : 'browserTask.active')}
          </div>
        </div>
        {task.phase === 'paused' && (
          <Button size="sm" onClick={() => decide(sid, task.id, 'resume')}>
            {t('browserTask.resume')}
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={() => decide(sid, task.id, 'cancel')}>
          {t('browserTask.cancel')}
        </Button>
      </div>
      <div className="relative min-h-0 flex-1">
        {task.tabs.map((tab) => (
          <webview
            key={tab.tabId}
            ref={(node) => {
              if (node) guests.current.set(tab.tabId, node);
              else guests.current.delete(tab.tabId);
            }}
            src={tab.url}
            partition={browserTaskPartition(task.id, tab.privateMode)}
            aria-hidden={tab.tabId !== activeTabId}
            className={cn(
              'absolute inset-0 size-full border-0 bg-white',
              tab.tabId !== activeTabId && 'pointer-events-none opacity-0',
            )}
            aria-label={t('browserTask.title')}
          />
        ))}
      </div>
    </div>
  );
}
