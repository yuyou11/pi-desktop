// The Personas page: user-written identity cards, laid out like a bookshelf. A Chat or Code session
// can adopt one; the card becomes two named system-prompt sections and is read fresh every turn.
import { useEffect, useRef, useState } from 'react';
import { PlusIcon, Trash2Icon, UserRoundIcon } from 'lucide-react';
import { toast } from 'sonner';
import { PERSONA_LIMITS, personaPreview, type PersonaCard, type PersonaDraft } from '@shared/personas';
import { Checkbox } from '@/components/ui/checkbox';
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
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { call, errText } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { loadPersonas } from '@/store/actions';
import { useApp } from '@/store/app';

/** Covers are fetched once per card version: the grid never asks for the same bytes twice. */
const covers = new Map<string, string | null>();

const COVER_GRADIENTS = [
  'from-[#8c6b4f] to-[#4b3a2c]',
  'from-[#5b6f86] to-[#2f3f53]',
  'from-[#6f7f5a] to-[#39452e]',
  'from-[#8a5a63] to-[#4a2f35]',
  'from-[#7a6a8c] to-[#40344f]',
  'from-[#a1764f] to-[#5c412c]',
];

const gradientOf = (id: string) => {
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return COVER_GRADIENTS[Math.abs(hash) % COVER_GRADIENTS.length];
};

function PersonaCover({ persona, className }: { persona: PersonaCard; className?: string }) {
  const key = `${persona.id}:${persona.updatedAt}`;
  const [src, setSrc] = useState<string | null>(() => covers.get(key) ?? null);
  useEffect(() => {
    if (!persona.cover) {
      covers.set(key, null);
      setSrc(null);
      return;
    }
    if (covers.has(key)) {
      setSrc(covers.get(key) ?? null);
      return;
    }
    let live = true;
    void call('personas:cover', persona.id)
      .then((url) => {
        covers.set(key, url);
        if (live) setSrc(url);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [persona.cover, persona.id, key]);
  if (src) return <img src={src} alt="" draggable={false} className={cn('size-full object-cover', className)} />;
  const initial = (persona.name.trim()[0] ?? '?').toUpperCase();
  return (
    <span
      aria-hidden
      className={cn(
        'flex size-full items-center justify-center bg-gradient-to-br text-4xl font-semibold text-white/90',
        gradientOf(persona.id),
        className,
      )}
    >
      {initial}
    </span>
  );
}

function Book({ persona, onEdit }: { persona: PersonaCard; onEdit: () => void }) {
  const t = useT();
  const [deleting, setDeleting] = useState(false);
  const remove = async () => {
    try {
      await call('personas:remove', persona.id);
      covers.clear();
      // The host's `personas` signal makes every view reread the list.
      toast.success(t('personas.deleted'));
    } catch (err) {
      toast.error(errText(err));
    }
  };
  const label = persona.name.trim() || t('personas.untitled');
  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button
            type="button"
            onClick={onEdit}
            className="group flex flex-col items-stretch gap-2 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={label}
          >
            <span className="relative block aspect-[3/4] w-full overflow-hidden rounded-md border border-border/70 bg-muted shadow-[0_12px_24px_-16px_rgba(0,0,0,0.55)] transition-transform duration-200 group-hover:-translate-y-1 group-hover:shadow-[0_18px_28px_-16px_rgba(0,0,0,0.6)] motion-reduce:transition-none">
              <PersonaCover persona={persona} />
              {/* The spine: a darker strip on the left edge, so the tile reads as a book. */}
              <span className="pointer-events-none absolute inset-y-0 left-0 w-1.5 bg-black/15" />
            </span>
            <span className="min-w-0 px-0.5">
              <span className="block truncate text-sm font-medium">{label}</span>
              <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                {persona.identity.trim().split('\n')[0] || t('personas.noIdentity')}
              </span>
            </span>
          </button>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-40">
          <ContextMenuItem onSelect={onEdit}>{t('personas.edit')}</ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
            <Trash2Icon className="size-4" />
            {t('personas.delete')}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('personas.deleteTitle', { name: label })}</AlertDialogTitle>
            <AlertDialogDescription>{t('personas.deleteBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('personas.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void remove()}>
              {t('personas.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function NewBook({ onCreate }: { onCreate: () => void }) {
  const t = useT();
  return (
    <button
      type="button"
      onClick={onCreate}
      className="group flex flex-col items-stretch gap-2 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="flex aspect-[3/4] w-full items-center justify-center rounded-md border border-dashed border-border bg-muted/30 text-muted-foreground transition-colors group-hover:border-primary/50 group-hover:bg-muted/60 group-hover:text-foreground">
        <PlusIcon className="size-6" />
      </span>
      <span className="px-0.5 text-sm font-medium text-muted-foreground group-hover:text-foreground">
        {t('personas.new')}
      </span>
    </button>
  );
}

function PersonaDialog({ card, onClose }: { card: PersonaCard | 'new'; onClose: () => void }) {
  const t = useT();
  const fresh = card === 'new';
  const [draft, setDraft] = useState<PersonaDraft>(() => ({
    id: fresh ? crypto.randomUUID() : card.id,
    name: fresh ? '' : card.name,
    identity: fresh ? '' : card.identity,
    personality: fresh ? '' : card.personality,
    background: fresh ? '' : card.background,
    requirements: fresh ? '' : card.requirements,
    replaceIdentity: fresh ? false : card.replaceIdentity === true,
  }));
  const [cover, setCover] = useState<string | null | undefined>(undefined);
  const [existing, setExisting] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const field = (key: keyof PersonaDraft, value: string) => setDraft((d) => ({ ...d, [key]: value }));
  const total = draft.identity.length + draft.personality.length + draft.background.length + draft.requirements.length;
  const hasIdentity = !!(draft.identity.trim() || draft.personality.trim() || draft.background.trim());
  const promptPreview = personaPreview(draft);

  useEffect(() => {
    if (fresh || !card.cover) return;
    let live = true;
    void call('personas:cover', card.id).then((url) => live && setExisting(url));
    return () => {
      live = false;
    };
  }, [card, fresh]);

  const pick = async () => {
    try {
      const picked = await call('personas:pickCover');
      if (picked) setCover(picked.dataUrl);
    } catch (err) {
      toast.error(errText(err));
    }
  };
  const coverPreview = typeof cover === 'string' ? cover : cover === null ? null : existing;
  const save = async () => {
    setSaving(true);
    try {
      await call('personas:save', { ...draft, ...(cover === undefined ? {} : { coverDataUrl: cover }) });
      covers.clear();
      // The host's `personas` signal makes every view reread the list.
      toast.success(t('personas.saved'));
      onClose();
    } catch (err) {
      toast.error(errText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{fresh ? t('personas.new') : t('personas.edit')}</DialogTitle>
          <DialogDescription>{t('personas.sub')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="flex flex-wrap items-end gap-4">
            <label className="grid flex-1 gap-1.5 text-sm font-medium">
              {t('personas.name')}
              <Input
                value={draft.name}
                maxLength={PERSONA_LIMITS.name}
                placeholder={t('personas.namePlaceholder')}
                onChange={(e) => field('name', e.target.value)}
              />
            </label>
            <div className="grid gap-1.5">
              <span className="text-sm font-medium">{t('personas.cover')}</span>
              <div className="flex items-center gap-2">
                <span className="flex size-16 items-center justify-center overflow-hidden rounded-md border bg-muted">
                  {coverPreview ? (
                    <img src={coverPreview} alt="" className="size-full object-cover" />
                  ) : (
                    <UserRoundIcon className="size-6 text-muted-foreground" />
                  )}
                </span>
                <Button type="button" size="sm" variant="outline" onClick={() => void pick()}>
                  {t('personas.chooseCover')}
                </Button>
                {coverPreview && (
                  <Button type="button" size="sm" variant="ghost" onClick={() => setCover(null)}>
                    {t('personas.removeCover')}
                  </Button>
                )}
              </div>
            </div>
          </div>
          <label className="grid gap-1.5 text-sm font-medium">
            {t('personas.identity')}
            <Textarea
              value={draft.identity}
              maxLength={PERSONA_LIMITS.field}
              placeholder={t('personas.identityPlaceholder')}
              onChange={(e) => field('identity', e.target.value)}
            />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            {t('personas.personality')}
            <Textarea
              value={draft.personality}
              maxLength={PERSONA_LIMITS.field}
              placeholder={t('personas.personalityPlaceholder')}
              onChange={(e) => field('personality', e.target.value)}
            />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            {t('personas.background')}
            <Textarea
              value={draft.background}
              maxLength={PERSONA_LIMITS.field}
              placeholder={t('personas.backgroundPlaceholder')}
              onChange={(e) => field('background', e.target.value)}
            />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            {t('personas.requirements')}
            <Textarea
              value={draft.requirements}
              maxLength={PERSONA_LIMITS.field}
              placeholder={t('personas.requirementsPlaceholder')}
              onChange={(e) => field('requirements', e.target.value)}
            />
          </label>
          <div className="flex items-start gap-2.5 rounded-md border border-border px-3 py-2.5">
            <Checkbox
              id="persona-replace-identity"
              className="mt-0.5"
              checked={draft.replaceIdentity === true}
              onCheckedChange={(checked) => setDraft((d) => ({ ...d, replaceIdentity: checked === true }))}
            />
            <label htmlFor="persona-replace-identity" className="grid cursor-pointer gap-0.5">
              <span className="text-sm font-medium">{t('personas.replaceIdentity')}</span>
              <span className="text-xs text-muted-foreground">{t('personas.replaceIdentityHint')}</span>
            </label>
          </div>
          {draft.replaceIdentity === true && !hasIdentity && (
            <p className="text-xs text-destructive">{t('personas.replaceIdentityNeedsText')}</p>
          )}
          <p className={cn('text-xs', total > PERSONA_LIMITS.total ? 'text-destructive' : 'text-muted-foreground')}>
            {t('personas.total', { count: total, limit: PERSONA_LIMITS.total })}
          </p>
          {promptPreview && (
            <details className="rounded-md border border-border bg-muted/30">
              <summary className="cursor-pointer px-3 py-2 text-sm font-medium select-none">
                {t('personas.preview')}
              </summary>
              <div className="border-t border-border px-3 py-2">
                {draft.replaceIdentity === true && hasIdentity && (
                  <p className="mb-2 text-xs text-muted-foreground">{t('personas.replacesNote')}</p>
                )}
                <pre className="max-h-64 overflow-auto font-mono text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground">
                  {promptPreview}
                </pre>
              </div>
            </details>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('personas.cancel')}
          </Button>
          <Button
            disabled={saving || total > PERSONA_LIMITS.total || (draft.replaceIdentity === true && !hasIdentity)}
            onClick={() => void save()}
          >
            {t('personas.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PersonasPage() {
  const t = useT();
  const personas = useApp((s) => s.personas);
  const [editing, setEditing] = useState<PersonaCard | 'new' | null>(null);
  const loaded = useRef(false);
  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    void loadPersonas();
  }, []);
  return (
    <div className="relative min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-5xl px-8 py-8 duration-200 fade-in-0 slide-in-from-bottom-1 motion-safe:animate-in">
        <div className="mb-6 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold">{t('personas.title')}</h2>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{t('personas.sub')}</p>
          </div>
          <Button onClick={() => setEditing('new')}>
            <PlusIcon className="size-4" />
            {t('personas.new')}
          </Button>
        </div>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-x-6 gap-y-8">
          {personas.map((persona) => (
            <Book key={persona.id} persona={persona} onEdit={() => setEditing(persona)} />
          ))}
          <NewBook onCreate={() => setEditing('new')} />
        </div>
        {!personas.length && <p className="mt-8 text-sm text-muted-foreground">{t('personas.empty')}</p>}
      </div>
      {editing && <PersonaDialog card={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
