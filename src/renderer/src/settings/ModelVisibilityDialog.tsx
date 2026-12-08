// Which of a provider's models the model switcher lists. A local display preference
// (`settings.hiddenModels`), not a models.json override: hidden models stay configured and keep working
// for sessions, schedules and tools that already use them.
import { useMemo, useState } from 'react';
import { Loader2Icon, SearchIcon } from 'lucide-react';
import { toast } from 'sonner';
import type { EndpointModel, ProviderInfo } from '@shared/protocol';
import { hiddenAfterPick, modelRef } from '@shared/model-visibility';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { call, errText } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { modelMetaLine } from './model-format';

export function ModelVisibilityDialog({
  provider,
  models,
  hidden,
  onClose,
}: {
  provider: ProviderInfo;
  /** Every chat model the provider serves right now, shown state aside. */
  models: EndpointModel[];
  /** The app's whole hidden list, other providers included. */
  hidden: readonly string[];
  onClose: () => void;
}) {
  const t = useT();
  const [shown, setShown] = useState<Set<string>>(
    () =>
      new Set(
        models.filter((model) => !hidden.includes(modelRef({ provider: provider.id, id: model.id }))).map((m) => m.id),
      ),
  );
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return models.filter((m) => !q || m.id.toLowerCase().includes(q) || m.name?.toLowerCase().includes(q));
  }, [models, query]);

  const toggle = (id: string) =>
    setShown((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const save = async () => {
    setBusy(true);
    try {
      await call('settings:set', {
        hiddenModels: hiddenAfterPick(
          hidden,
          provider.id,
          models.map((m) => m.id),
          shown,
        ),
      });
      toast.success(t('models.visibilitySaved'));
      onClose();
    } catch (err) {
      toast.error(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="flex max-h-[86vh] flex-col sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('models.chooseModelsTitle', { name: provider.name })}</DialogTitle>
          <DialogDescription>{t('models.visibilityHint')}</DialogDescription>
        </DialogHeader>

        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            disabled={busy}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('endpoint.filter')}
            className="h-8 pl-8 text-xs"
          />
        </div>

        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
          <span>{t('models.visibilityCount', { n: shown.size, total: models.length })}</span>
          <div className="flex gap-2">
            <button
              type="button"
              className="hover:underline"
              onClick={() => setShown(new Set(models.map((m) => m.id)))}
            >
              {t('endpoint.selectAll')}
            </button>
            <button type="button" className="hover:underline" onClick={() => setShown(new Set())}>
              {t('endpoint.clear')}
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border">
          {filtered.length ? (
            filtered.map((model) => (
              <label
                key={model.id}
                className="flex cursor-pointer items-start gap-2 px-3 py-2 hover:bg-accent has-[:disabled]:cursor-default"
              >
                <Checkbox
                  checked={shown.has(model.id)}
                  disabled={busy}
                  onCheckedChange={() => toggle(model.id)}
                  className="mt-0.5"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-xs">{model.id}</span>
                  {model.name && model.name !== model.id && (
                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">{model.name}</span>
                  )}
                </span>
                <span className="shrink-0 text-[11px] text-muted-foreground">{modelMetaLine(model)}</span>
              </label>
            ))
          ) : (
            <p className="px-3 py-4 text-sm text-muted-foreground">{t('endpoint.noMatch')}</p>
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t('endpoint.cancel')}
          </Button>
          <Button disabled={busy} onClick={() => void save()}>
            {busy && <Loader2Icon className="size-3.5 animate-spin" />}
            {t('endpoint.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
