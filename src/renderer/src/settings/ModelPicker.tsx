// A model dropdown for settings. It uses the themed Radix select: a native <select>
// pops up a white, unreadable list in the dark theme.
import { useEffect, useMemo, useState } from 'react';
import type { ModelInfo } from '@shared/protocol';
import { shownModels } from '@shared/model-visibility';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { call } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useHiddenModels } from '@/lib/hidden-models';
import { subscribeResource } from '@/store/resources';

// Radix items cannot have an empty value.
const NONE = '__none__';

/** Models with working credentials, grouped by provider; `null` means "no choice". */
export function ModelPicker({
  value,
  onChange,
  emptyLabel,
  label,
  className,
}: {
  value: string | null;
  onChange: (id: string | null) => void;
  emptyLabel: string;
  label: string;
  className?: string;
}) {
  const t = useT();
  const hidden = useHiddenModels();
  const [allModels, setAllModels] = useState<ModelInfo[]>([]);
  useEffect(() => {
    const load = () => {
      void call('models:list')
        .then((r) => setAllModels(r.models.filter((m) => m.provider !== 'demo')))
        .catch(() => {});
    };
    load();
    // A login or an endpoint change in the models section refreshes this list too.
    return subscribeResource('models', load);
  }, []);
  // Hidden models are a switcher preference; the value already in use stays visible.
  const models = useMemo(() => shownModels(allModels, hidden, value), [allModels, hidden, value]);
  const known = !value || models.some((m) => `${m.provider}/${m.id}` === value);
  return (
    <Select value={value || NONE} onValueChange={(v) => onChange(v === NONE ? null : v)}>
      <SelectTrigger aria-label={label} className={cn('h-9 w-full', className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" side="bottom" align="start" sideOffset={4} avoidCollisions={false}>
        <SelectGroup>
          <SelectItem value={NONE}>{emptyLabel}</SelectItem>
          {!known && <SelectItem value={value!}>{t('picker.unavailable', { id: value })}</SelectItem>}
        </SelectGroup>
        {[...new Set(models.map((m) => m.provider))].map((provider) => (
          <SelectGroup key={provider}>
            <SelectLabel>{provider}</SelectLabel>
            {models
              .filter((m) => m.provider === provider)
              .map((m) => (
                <SelectItem key={`${m.provider}/${m.id}`} value={`${m.provider}/${m.id}`}>
                  {m.name || m.id}
                </SelectItem>
              ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}
