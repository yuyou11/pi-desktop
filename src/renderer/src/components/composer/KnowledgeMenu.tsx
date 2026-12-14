import { BookOpenIcon, CheckIcon } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useApp } from '@/store/app';
import { setSessionKnowledge, showKnowledge } from '@/store/actions';
import type { SessionMeta } from '@shared/protocol';
import { FootButton } from './Menus';

/**
 * Attach local knowledge bases to this conversation. The host stores the
 * selection on the session meta and turns on the knowledge prompt for the next
 * turn, so switching applies without reopening the session.
 */
export function KnowledgeMenu({ meta }: { meta: SessionMeta }) {
  const t = useT();
  const bases = useApp((st) => st.knowledge.bases);
  if (bases.length === 0) return null;

  const selected = meta.knowledgeBaseIds ?? [];
  const toggle = (id: string) =>
    setSessionKnowledge(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <FootButton
          className={cn('shrink-0 px-1.5', selected.length > 0 && 'text-foreground')}
          title={t('kb.attachTitle')}
          aria-label={t('kb.attach')}
        >
          <BookOpenIcon aria-hidden className="size-4" />
          {selected.length > 0 && <span className="text-[11px] tabular-nums">{selected.length}</span>}
        </FootButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-60">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          {t('kb.attachTitle')}
        </DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => setSessionKnowledge([])}>
          <span className="min-w-0 flex-1 truncate">{t('kb.attachNone')}</span>
          {selected.length === 0 && <CheckIcon aria-hidden className="size-3.5" />}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {bases.map((base) => (
          <DropdownMenuItem key={base.id} onSelect={() => toggle(base.id)}>
            <span className="min-w-0 flex-1 truncate">{base.name}</span>
            {base.chunkCount === 0 && (
              <span className="shrink-0 text-[10px] text-muted-foreground">{t('kb.attachNeedsIndex')}</span>
            )}
            {selected.includes(base.id) && <CheckIcon aria-hidden className="size-3.5" />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => showKnowledge()}>
          <span className="min-w-0 flex-1 truncate">{t('page.knowledge')}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
