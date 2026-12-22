// The Personas page: user-written identity cards, laid out like a bookshelf, plus persona teams.
// A Chat or Code session can adopt one card; the card becomes two named system-prompt sections and
// is read fresh every turn. A team names its lead persona, who can hand the other members to the
// subagents it creates in conversation.
import { useEffect, useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import { PlusIcon, Trash2Icon, UserRoundIcon, UsersRoundIcon, XIcon } from 'lucide-react';
import { toast } from 'sonner';
import {
  PERSONA_LIMITS,
  PERSONA_TEAM_LIMITS,
  isSystemPersona,
  personaPreview,
  type PersonaCard,
  type PersonaDraft,
  type PersonaTeam,
} from '@shared/personas';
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
import { Badge } from '@/components/ui/badge';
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { call, errText } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { loadPersonas } from '@/store/actions';
import { useApp } from '@/store/app';

/** Covers are fetched once per card version: the grid never asks for the same bytes twice. */
const covers = new Map<string, string | null>();

const PERSONA_DRAG_TYPE = 'application/x-pi-persona';
const NO_LEAD = '__none__';

const COVER_GRADIENTS = [
  'from-[#5b6f9c] to-[#2b3657]',
  'from-[#7d8752] to-[#3c4426]',
  'from-[#a1764f] to-[#5c412c]',
  'from-[#86618f] to-[#45304c]',
  'from-[#a45d6b] to-[#552f39]',
  'from-[#4f8a84] to-[#274b4a]',
  'from-[#b0834f] to-[#604326]',
  'from-[#547a63] to-[#294235]',
  'from-[#a4614c] to-[#563024]',
  'from-[#5f808f] to-[#2e4553]',
  'from-[#4f7f96] to-[#284556]',
  'from-[#9a5a86] to-[#4b2b43]',
];

const hashColorIndex = (id: string) => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % COVER_GRADIENTS.length;
};

/** Cards get their palette slot from their position in the shelf so every visible card differs. */
function PersonaCover({
  persona,
  className,
  paletteIndex,
}: {
  persona: PersonaCard;
  className?: string;
  paletteIndex?: number;
}) {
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
  return (
    <span
      aria-hidden
      className={cn(
        'flex size-full items-center justify-center bg-gradient-to-br text-white/90',
        COVER_GRADIENTS[(paletteIndex ?? hashColorIndex(persona.id)) % COVER_GRADIENTS.length],
        className,
      )}
    >
      <svg
        viewBox="0 0 120 120"
        fill="none"
        stroke="currentColor"
        strokeWidth="3.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        preserveAspectRatio="xMidYMid meet"
        className="size-full drop-shadow-[0_2px_8px_rgba(0,0,0,0.16)]"
      >
        <circle cx="60" cy="41" r="20" />
        <path d="M23 109c1.5-25.5 16.5-40 37-40s35.5 14.5 37 40" />
        <path d="M49 69.5 60 81l11-11.5" />
        <path d="M60 81v24" />
      </svg>
    </span>
  );
}

function Book({
  persona,
  paletteIndex,
  dragging,
  onEdit,
  onDragState,
}: {
  persona: PersonaCard;
  paletteIndex: number;
  dragging: boolean;
  onEdit: () => void;
  onDragState: (id: string | null) => void;
}) {
  const t = useT();
  const [deleting, setDeleting] = useState(false);
  const builtin = isSystemPersona(persona.id);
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
  const onDragStart = (event: ReactDragEvent<HTMLButtonElement>) => {
    event.dataTransfer?.setData(PERSONA_DRAG_TYPE, persona.id);
    event.dataTransfer?.setData('text/plain', persona.id);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copyMove';
    onDragState(persona.id);
  };
  const onDragEnd = () => onDragState(null);
  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button
            type="button"
            draggable
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
            onClick={onEdit}
            title={t('personas.team.dragHint')}
            className={cn(
              'group flex flex-col items-stretch gap-2 rounded-lg text-left transition-[opacity,transform] duration-200 outline-none focus-visible:ring-2 focus-visible:ring-ring motion-safe:active:scale-[0.98]',
              dragging && 'scale-[0.96] opacity-45',
            )}
            aria-label={label}
          >
            <span className="relative block aspect-[3/4] w-full overflow-hidden rounded-md border border-border/70 bg-muted shadow-[0_12px_24px_-16px_rgba(0,0,0,0.55)] transition-transform duration-200 group-hover:-translate-y-1 group-hover:shadow-[0_18px_28px_-16px_rgba(0,0,0,0.6)] motion-reduce:transition-none">
              <PersonaCover persona={persona} paletteIndex={paletteIndex} />
              {/* The spine: a darker strip on the left edge, so the tile reads as a book. */}
              <span className="pointer-events-none absolute inset-y-0 left-0 w-1.5 bg-black/15" />
              {builtin && (
                <span className="pointer-events-none absolute top-1.5 right-1.5 rounded bg-background/90 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground shadow-sm backdrop-blur">
                  {t('personas.builtin')}
                </span>
              )}
            </span>
            <span className="min-w-0 px-0.5">
              <span className="block truncate text-sm font-medium">{label}</span>
              <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                {persona.description.trim() || persona.identity.trim().split('\n')[0] || t('personas.noIdentity')}
              </span>
            </span>
          </button>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-40">
          <ContextMenuItem onSelect={onEdit}>{t(builtin ? 'personas.view' : 'personas.edit')}</ContextMenuItem>
          {!builtin && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
                <Trash2Icon className="size-4" />
                {t('personas.delete')}
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>
      <AlertDialog open={!builtin && deleting} onOpenChange={setDeleting}>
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

function LeadSelect({
  personas,
  value,
  onChange,
  className,
}: {
  personas: PersonaCard[];
  value: string | null;
  onChange: (id: string | null) => void;
  className?: string;
}) {
  const t = useT();
  return (
    <Select value={value ?? NO_LEAD} onValueChange={(next) => onChange(next === NO_LEAD ? null : next)}>
      <SelectTrigger size="sm" aria-label={t('personas.team.lead')} className={cn('min-w-0', className)}>
        <SelectValue placeholder={t('personas.team.noLead')} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NO_LEAD}>{t('personas.team.noLead')}</SelectItem>
        {personas.map((persona) => (
          <SelectItem key={persona.id} value={persona.id}>
            <span className="min-w-0 truncate">{persona.name.trim() || t('personas.untitled')}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function TeamPanel({
  team,
  personas,
  draggingId,
  onUpdate,
  onDelete,
  onAssign,
  onRemoveMember,
  onNewPersona,
  onEditPersona,
}: {
  team: PersonaTeam;
  personas: PersonaCard[];
  draggingId: string | null;
  onUpdate: (patch: { name?: string; leadId?: string | null; memberIds?: string[] }) => void;
  onDelete: () => void;
  onAssign: (personaId: string) => void;
  onRemoveMember: (personaId: string) => void;
  onNewPersona: () => void;
  onEditPersona: (persona: PersonaCard) => void;
}) {
  const t = useT();
  const [name, setName] = useState(team.name);
  const [draggingOver, setDraggingOver] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [entering, setEntering] = useState<Set<string>>(new Set());
  const previousMembers = useRef<string[] | null>(null);
  const members = team.memberIds
    .map((id) => personas.find((persona) => persona.id === id))
    .filter((persona): persona is PersonaCard => !!persona);

  useEffect(() => setName(team.name), [team.name]);
  useEffect(() => {
    if (previousMembers.current === null) {
      previousMembers.current = team.memberIds;
      return;
    }
    const previous = previousMembers.current;
    const added = team.memberIds.filter((id) => !previous.includes(id));
    previousMembers.current = team.memberIds;
    if (!added.length) return;
    setEntering(new Set(added));
    const timer = setTimeout(() => setEntering(new Set()), 520);
    return () => clearTimeout(timer);
  }, [team.memberIds]);

  const commitName = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setName(team.name);
      toast.error(t('personas.team.nameRequired'));
      return;
    }
    if (trimmed !== team.name) onUpdate({ name: trimmed });
  };

  const dataTransferPersona = (event: ReactDragEvent) =>
    event.dataTransfer?.getData(PERSONA_DRAG_TYPE) || event.dataTransfer?.getData('text/plain') || draggingId || '';

  return (
    /* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */
    <section
      aria-label={team.name}
      data-team-id={team.id}
      data-drop={draggingOver ? 'true' : 'false'}
      onDragOver={(event) => {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        setDraggingOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingOver(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDraggingOver(false);
        const id = dataTransferPersona(event);
        if (id) onAssign(id);
      }}
      className={cn(
        'persona-team flex min-w-0 flex-col rounded-xl surface-flat bg-card transition-[border-color,background-color,box-shadow,transform] duration-200 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1',
        draggingOver
          ? 'scale-[1.01] border-primary/60 bg-primary/[0.04] ring-2 ring-ring/40 motion-reduce:scale-100'
          : 'hover:border-foreground/20',
      )}
    >
      <header className="flex flex-col gap-2.5 rounded-t-xl border-b border-divider bg-chrome/60 p-3">
        <div className="flex items-start gap-2">
          <label className="grid min-w-0 flex-1 gap-1 text-xs text-muted-foreground">
            <span>{t('personas.team.name')}</span>
            <Input
              aria-label={t('personas.team.name')}
              value={name}
              maxLength={PERSONA_TEAM_LIMITS.name}
              placeholder={t('personas.team.namePlaceholder')}
              onChange={(event) => setName(event.target.value)}
              onBlur={commitName}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
                if (event.key === 'Escape') {
                  setName(team.name);
                  event.currentTarget.blur();
                }
              }}
              className="h-8 font-medium text-foreground"
            />
          </label>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('personas.team.delete')}
            title={t('personas.team.delete')}
            className="mt-4 text-muted-foreground hover:text-destructive"
            onClick={() => setDeleting(true)}
          >
            <Trash2Icon className="size-4" />
          </Button>
        </div>
        <div className="grid gap-1 text-xs text-muted-foreground">
          <span>{t('personas.team.lead')}</span>
          <LeadSelect
            personas={personas}
            value={team.leadId}
            onChange={(leadId) => onUpdate({ leadId })}
            className="w-full"
          />
          <span className="text-[11px]">{t('personas.team.leadHint')}</span>
        </div>
      </header>

      <div className="flex flex-1 flex-col gap-3 p-3">
        {members.length ? (
          <div className="grid min-w-0 grid-cols-1 gap-2">
            {members.map((persona, index) => {
              const label = persona.name.trim() || t('personas.untitled');
              const isLead = team.leadId === persona.id;
              return (
                <div
                  key={persona.id}
                  style={{ animationDelay: `${Math.min(index, 6) * 24}ms` }}
                  className={cn(
                    'flex min-w-0 items-center gap-2.5 rounded-lg border border-border/70 bg-background/60 p-2 transition-[background-color,border-color] hover:border-border hover:bg-accent/40',
                    entering.has(persona.id) && 'persona-member-in',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => onEditPersona(persona)}
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="block size-10 shrink-0 overflow-hidden rounded-md border border-border/70 bg-muted">
                      <PersonaCover
                        persona={persona}
                        paletteIndex={personas.findIndex((item) => item.id === persona.id)}
                        className="text-lg"
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="min-w-0 truncate text-sm font-medium">{label}</span>
                        {isLead && (
                          <Badge variant="secondary" className="shrink-0 px-1.5 py-0 text-[10px]">
                            {t('personas.team.leadBadge')}
                          </Badge>
                        )}
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                        {persona.description.trim() ||
                          persona.identity.trim().split('\n')[0] ||
                          t('personas.noIdentity')}
                      </span>
                    </span>
                  </button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('personas.team.removeMemberLabel', { name: label })}
                    title={t('personas.team.removeMember')}
                    className="shrink-0 text-muted-foreground hover:text-destructive"
                    onClick={() => onRemoveMember(persona.id)}
                  >
                    <XIcon className="size-3.5" />
                  </Button>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="flex min-h-24 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-muted/20 px-4 py-5 text-center text-sm text-muted-foreground">
            <UsersRoundIcon className="size-5 opacity-70" />
            <span>{t('personas.team.empty')}</span>
          </div>
        )}
        <div
          className={cn(
            'flex items-center justify-between gap-2 rounded-lg border border-dashed px-3 py-2 text-xs transition-colors duration-200',
            draggingOver ? 'border-primary/60 bg-primary/5 text-foreground' : 'border-border/70 text-muted-foreground',
          )}
        >
          <span className="min-w-0 truncate">
            {draggingOver ? t('personas.team.dropHint') : t('personas.team.dragHint')}
          </span>
          <Button type="button" variant="outline" size="xs" onClick={onNewPersona} className="shrink-0">
            <PlusIcon className="size-3" />
            {t('personas.team.newInside')}
          </Button>
        </div>
      </div>

      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('personas.team.deleteTitle', { name: team.name })}</AlertDialogTitle>
            <AlertDialogDescription>{t('personas.team.deleteBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('personas.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setDeleting(false);
                onDelete();
              }}
            >
              {t('personas.team.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function TeamDialog({
  personas,
  onClose,
  onCreated,
}: {
  personas: PersonaCard[];
  onClose: () => void;
  onCreated: (team: PersonaTeam) => void;
}) {
  const t = useT();
  const [name, setName] = useState('');
  const [leadId, setLeadId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      toast.error(t('personas.team.nameRequired'));
      return;
    }
    setSaving(true);
    try {
      const team = await call('personas:saveTeam', {
        id: crypto.randomUUID(),
        name: trimmed,
        leadId,
        memberIds: leadId ? [leadId] : [],
      });
      toast.success(t('personas.team.saved'));
      onCreated(team);
      onClose();
    } catch (err) {
      toast.error(errText(err));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('personas.newTeam')}</DialogTitle>
          <DialogDescription>{t('personas.teams.sub')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <label className="grid gap-1.5 text-sm font-medium">
            {t('personas.team.name')}
            <Input
              autoFocus
              value={name}
              maxLength={PERSONA_TEAM_LIMITS.name}
              placeholder={t('personas.team.namePlaceholder')}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            {t('personas.team.lead')}
            <LeadSelect personas={personas} value={leadId} onChange={setLeadId} className="w-full" />
            <span className="text-xs font-normal text-muted-foreground">{t('personas.team.leadHint')}</span>
          </label>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('personas.cancel')}
          </Button>
          <Button disabled={saving || !name.trim()} onClick={() => void save()}>
            {t('personas.team.create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PersonaDialog({
  card,
  team,
  onClose,
}: {
  card: PersonaCard | 'new';
  team?: PersonaTeam | null;
  onClose: () => void;
}) {
  const t = useT();
  const fresh = card === 'new';
  const builtin = !fresh && isSystemPersona(card.id);
  const builtinName = fresh ? '' : card.name;
  const [draft, setDraft] = useState<PersonaDraft>(() => ({
    id: fresh ? crypto.randomUUID() : card.id,
    name: fresh ? '' : card.name,
    description: fresh ? '' : (card.description ?? ''),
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
      const saved = await call('personas:save', { ...draft, ...(cover === undefined ? {} : { coverDataUrl: cover }) });
      if (fresh && team && saved) {
        await call('personas:saveTeam', {
          ...team,
          memberIds: [...new Set([...team.memberIds, saved.id])],
        });
      }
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
          <DialogTitle>{fresh ? t('personas.new') : builtin ? builtinName : t('personas.edit')}</DialogTitle>
          <DialogDescription>{builtin ? t('personas.builtinHint') : t('personas.sub')}</DialogDescription>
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
                readOnly={builtin}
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
                {!builtin && (
                  <>
                    <Button type="button" size="sm" variant="outline" onClick={() => void pick()}>
                      {t('personas.chooseCover')}
                    </Button>
                    {coverPreview && (
                      <Button type="button" size="sm" variant="ghost" onClick={() => setCover(null)}>
                        {t('personas.removeCover')}
                      </Button>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
          <label className="grid gap-1.5 text-sm font-medium">
            <span>{t('personas.description')}</span>
            <Textarea
              value={draft.description}
              maxLength={PERSONA_LIMITS.description}
              placeholder={t('personas.descriptionPlaceholder')}
              onChange={(e) => field('description', e.target.value)}
              readOnly={builtin}
            />
            <span className="text-xs font-normal text-muted-foreground">{t('personas.descriptionHint')}</span>
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            {t('personas.identity')}
            <Textarea
              value={draft.identity}
              maxLength={PERSONA_LIMITS.field}
              placeholder={t('personas.identityPlaceholder')}
              onChange={(e) => field('identity', e.target.value)}
              readOnly={builtin}
            />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            {t('personas.personality')}
            <Textarea
              value={draft.personality}
              maxLength={PERSONA_LIMITS.field}
              placeholder={t('personas.personalityPlaceholder')}
              onChange={(e) => field('personality', e.target.value)}
              readOnly={builtin}
            />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            {t('personas.background')}
            <Textarea
              value={draft.background}
              maxLength={PERSONA_LIMITS.field}
              placeholder={t('personas.backgroundPlaceholder')}
              onChange={(e) => field('background', e.target.value)}
              readOnly={builtin}
            />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            {t('personas.requirements')}
            <Textarea
              value={draft.requirements}
              maxLength={PERSONA_LIMITS.field}
              placeholder={t('personas.requirementsPlaceholder')}
              onChange={(e) => field('requirements', e.target.value)}
              readOnly={builtin}
            />
          </label>
          <div className="flex items-start gap-2.5 rounded-md border border-border px-3 py-2.5">
            <Checkbox
              id="persona-replace-identity"
              className="mt-0.5"
              checked={draft.replaceIdentity === true}
              onCheckedChange={(checked) => setDraft((d) => ({ ...d, replaceIdentity: checked === true }))}
              disabled={builtin}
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
            {t(builtin ? 'personas.close' : 'personas.cancel')}
          </Button>
          {!builtin && (
            <Button
              disabled={saving || total > PERSONA_LIMITS.total || (draft.replaceIdentity === true && !hasIdentity)}
              onClick={() => void save()}
            >
              {t('personas.save')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PersonasPage() {
  const t = useT();
  const personas = useApp((s) => s.personas);
  const teams = useApp((s) => s.personaTeams);
  const [editing, setEditing] = useState<PersonaCard | 'new' | null>(null);
  const [newTeamId, setNewTeamId] = useState<string | null>(null);
  const [creatingTeam, setCreatingTeam] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const loaded = useRef(false);
  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    void loadPersonas();
  }, []);

  const updateTeam = async (
    team: PersonaTeam,
    patch: { name?: string; leadId?: string | null; memberIds?: string[] },
  ) => {
    try {
      await call('personas:saveTeam', {
        id: team.id,
        name: patch.name ?? team.name,
        leadId: patch.leadId !== undefined ? patch.leadId : team.leadId,
        memberIds: patch.memberIds ?? team.memberIds,
      });
    } catch (err) {
      toast.error(errText(err));
    }
  };

  const assignPersona = async (team: PersonaTeam, personaId: string) => {
    if (!personas.some((persona) => persona.id === personaId)) return;
    if (team.memberIds.includes(personaId)) return;
    await updateTeam(team, { memberIds: [...team.memberIds, personaId] });
  };

  const removeMember = async (team: PersonaTeam, personaId: string) => {
    await updateTeam(team, {
      memberIds: team.memberIds.filter((id) => id !== personaId),
      ...(team.leadId === personaId ? { leadId: null } : {}),
    });
  };

  const deleteTeam = async (team: PersonaTeam) => {
    try {
      await call('personas:removeTeam', team.id);
      toast.success(t('personas.team.deleted'));
    } catch (err) {
      toast.error(errText(err));
    }
  };

  const dialogTeam = editing === 'new' && newTeamId ? (teams.find((team) => team.id === newTeamId) ?? null) : null;

  return (
    <div className="relative min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-5xl px-8 py-8 duration-200 fade-in-0 slide-in-from-bottom-1 motion-safe:animate-in">
        <div className="mb-6 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold">{t('personas.title')}</h2>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{t('personas.sub')}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="outline" onClick={() => setCreatingTeam(true)}>
              <UsersRoundIcon className="size-4" />
              {t('personas.newTeam')}
            </Button>
            <Button
              onClick={() => {
                setNewTeamId(null);
                setEditing('new');
              }}
            >
              <PlusIcon className="size-4" />
              {t('personas.new')}
            </Button>
          </div>
        </div>

        <section className="mb-8">
          <div className="mb-3 flex items-baseline justify-between gap-4">
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                <UsersRoundIcon className="size-4 text-muted-foreground" />
                {t('personas.teams')}
              </h3>
              <p className="mt-1 max-w-2xl text-xs text-muted-foreground">{t('personas.teams.sub')}</p>
            </div>
          </div>
          {teams.length ? (
            <div className="grid [grid-template-columns:repeat(auto-fill,minmax(280px,1fr))] gap-4">
              {teams.map((team) => (
                <TeamPanel
                  key={team.id}
                  team={team}
                  personas={personas}
                  draggingId={draggingId}
                  onUpdate={(patch) => void updateTeam(team, patch)}
                  onDelete={() => void deleteTeam(team)}
                  onAssign={(personaId) => void assignPersona(team, personaId)}
                  onRemoveMember={(personaId) => void removeMember(team, personaId)}
                  onNewPersona={() => {
                    setNewTeamId(team.id);
                    setEditing('new');
                  }}
                  onEditPersona={(persona) => {
                    setNewTeamId(null);
                    setEditing(persona);
                  }}
                />
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-3 rounded-xl border border-dashed border-border bg-muted/20 px-4 py-4 text-sm text-muted-foreground">
              <UsersRoundIcon className="size-4 shrink-0 opacity-70" />
              <span>{t('personas.teams.empty')}</span>
            </div>
          )}
        </section>

        <section>
          <h3 className="mb-3 text-sm font-semibold">{t('personas.shelf')}</h3>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-x-6 gap-y-8">
            {personas.map((persona, index) => (
              <Book
                key={persona.id}
                persona={persona}
                paletteIndex={index}
                dragging={draggingId === persona.id}
                onDragState={setDraggingId}
                onEdit={() => {
                  setNewTeamId(null);
                  setEditing(persona);
                }}
              />
            ))}
            <NewBook
              onCreate={() => {
                setNewTeamId(null);
                setCreatingTeam(false);
                setEditing('new');
              }}
            />
          </div>
          {!personas.length && <p className="mt-8 text-sm text-muted-foreground">{t('personas.empty')}</p>}
        </section>
      </div>
      {editing && (
        <PersonaDialog
          key={editing === 'new' ? `new-${newTeamId ?? ''}` : editing.id}
          card={editing}
          team={dialogTeam}
          onClose={() => {
            setEditing(null);
            setNewTeamId(null);
          }}
        />
      )}
      {creatingTeam && (
        <TeamDialog
          personas={personas}
          onClose={() => setCreatingTeam(false)}
          onCreated={() => {
            setCreatingTeam(false);
          }}
        />
      )}
    </div>
  );
}
