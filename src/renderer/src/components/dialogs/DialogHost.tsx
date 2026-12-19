import { useState } from 'react';
import { LoaderCircleIcon } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { call, errText } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useApp } from '@/store/app';
import { useDialogs, type DialogSpec } from '@/store/dialogs';

function PromptDialog({ spec }: { spec: Extract<DialogSpec, { kind: 'prompt' }> }) {
  const t = useT();
  const [value, setValue] = useState(spec.value);
  return (
    <Dialog open onOpenChange={(o) => !o && spec.resolve(null)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{spec.title}</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            spec.resolve(value.trim());
          }}
          className="space-y-4"
        >
          <Input
            autoFocus
            value={value}
            placeholder={spec.placeholder}
            onChange={(e) => setValue(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => spec.resolve(null)}>
              {t('dialog.cancel')}
            </Button>
            <Button type="submit">{spec.action ?? t('dialog.ok')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The conversations of an export: pick some, import them, see the host's progress. */
function ChatImportDialog({ spec }: { spec: Extract<DialogSpec, { kind: 'chatImport' }> }) {
  const t = useT();
  const progress = useApp((st) => st.chatImport);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(spec.chats.filter((chat) => !chat.imported).map((chat) => chat.id)),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = spec.chats.filter((chat) => !chat.imported);
  const needle = query.trim().toLowerCase();
  const shown = needle ? spec.chats.filter((chat) => chat.title.toLowerCase().includes(needle)) : spec.chats;
  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const run = async () => {
    if (!selected.size || busy) return;
    setBusy(true);
    setError(null);
    try {
      const metas =
        spec.source === 'cherry'
          ? await call('cherry:import', { path: spec.path, ids: [...selected] })
          : await call('deepseek:import', { zip: spec.path, ids: [...selected] });
      spec.resolve(metas);
    } catch (err) {
      setError(errText(err));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && spec.resolve(null)}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t(spec.source === 'cherry' ? 'cherry.title' : 'ds.title')}</DialogTitle>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <Input
            value={query}
            placeholder={t('ds.searchPlaceholder')}
            onChange={(e) => setQuery(e.target.value)}
            disabled={busy}
          />
          <div className="flex shrink-0 gap-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setSelected(new Set(open.map((chat) => chat.id)))}
            >
              {t('ds.selectAll')}
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setSelected(new Set())}>
              {t('ds.selectNone')}
            </Button>
          </div>
        </div>
        {spec.account && <p className="text-xs text-muted-foreground">{t('ds.account', { account: spec.account })}</p>}
        <div className="-mx-1 max-h-[46vh] overflow-y-auto px-1">
          {shown.map((chat) => (
            <label
              key={chat.id}
              className={cn(
                'flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm',
                chat.imported ? 'opacity-60' : 'cursor-pointer hover:bg-accent',
              )}
            >
              <Checkbox
                checked={selected.has(chat.id)}
                disabled={busy || chat.imported}
                onCheckedChange={() => toggle(chat.id)}
                aria-label={chat.title}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate">
                  {chat.title}
                  {chat.kind === 'agent' && (
                    <span className="ml-1.5 rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {t('cherry.kindAgent')}
                    </span>
                  )}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {t('ds.chatMeta', { messages: chat.messages, files: chat.attachments })} ·{' '}
                  {new Date(chat.updatedAt).toLocaleDateString()}
                </span>
              </span>
              {chat.imported && (
                <span className="shrink-0 text-xs text-muted-foreground">{t('ds.alreadyImported')}</span>
              )}
            </label>
          ))}
          {!shown.length && (
            <div className="px-2 py-6 text-center text-sm text-muted-foreground">{t('chat.noChats')}</div>
          )}
        </div>
        <div role="status" className="flex min-h-5 items-center gap-2 text-xs text-muted-foreground">
          {busy ? (
            <>
              <LoaderCircleIcon aria-hidden className="size-3.5 shrink-0 motion-safe:animate-spin" />
              {progress
                ? t('ds.importing', { done: progress.done, total: progress.total })
                : t(spec.source === 'cherry' ? 'cherry.title' : 'ds.title')}
            </>
          ) : (
            t('ds.selected', { count: selected.size })
          )}
        </div>
        {error && (
          <p role="alert" className={cn('text-sm break-words text-destructive')}>
            {error}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => spec.resolve(null)}>
            {t('dialog.cancel')}
          </Button>
          <Button type="button" disabled={busy || !selected.size} onClick={() => void run()}>
            {t('ds.importAction', { count: selected.size })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function DialogHost() {
  const t = useT();
  const spec = useDialogs((s) => s.current);
  if (!spec) return null;
  switch (spec.kind) {
    case 'prompt':
      return <PromptDialog spec={spec} />;
    case 'chatImport':
      return <ChatImportDialog spec={spec} />;
    case 'confirm':
      return (
        <AlertDialog open onOpenChange={(o) => !o && spec.resolve(false)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{spec.title}</AlertDialogTitle>
              <AlertDialogDescription className="break-words whitespace-pre-line">{spec.body}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel onClick={() => spec.resolve(false)}>{t('dialog.cancel')}</AlertDialogCancel>
              <AlertDialogAction
                variant={spec.destructive ? 'destructive' : 'default'}
                onClick={() => spec.resolve(true)}
              >
                {spec.action}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      );
    case 'choose':
      return (
        <Dialog open onOpenChange={(o) => !o && spec.resolve(null)}>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>{spec.title}</DialogTitle>
            </DialogHeader>
            <div className="space-y-1 max-h-[60vh] overflow-y-auto">
              {spec.options.map((o, i) => (
                <button
                  key={i}
                  onClick={() => spec.resolve(i)}
                  className="flex w-full flex-col items-start rounded-lg px-3 py-2 text-left text-sm hover:bg-accent"
                >
                  <span className="truncate">{o.label}</span>
                  {o.hint && <span className="text-xs text-muted-foreground">{o.hint}</span>}
                </button>
              ))}
            </div>
          </DialogContent>
        </Dialog>
      );
  }
}
