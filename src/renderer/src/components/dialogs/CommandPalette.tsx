import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '@/components/ui/command';
import { call, canTerminal } from '@/lib/api';
import { useShortcutHint } from '@/lib/shortcut-keys';
import { useT } from '@/lib/i18n';
import { ago, fname } from '@/lib/format';
import { addProject, openSession, setView, showTaskWelcome, showWelcome, togglePanel } from '@/store/actions';
import { currentSession, getApp, setApp, useApp, useSessionSummaries } from '@/store/app';

/** Jump to a session or run an action. */
export function CommandPalette() {
  const t = useT();
  const open = useApp((s) => s.paletteOpen);
  const setOpen = (o: boolean) => setApp((s) => void (s.paletteOpen = o));
  return (
    <CommandDialog open={open} onOpenChange={setOpen} title={t('palette.title')} description={t('palette.description')}>
      {open && <PaletteContent onDone={() => setOpen(false)} />}
    </CommandDialog>
  );
}

/** Mounted only while the palette is open: the list is derived on demand, not on every stream frame. */
function PaletteContent({ onDone }: { onDone: () => void }) {
  const t = useT();
  const panelHint = useShortcutHint('panel');
  const settingsHint = useShortcutHint('settings');
  const sessionsHint = useShortcutHint('sessions');
  const sessions = useSessionSummaries();
  const run = (fn: () => unknown) => {
    onDone();
    fn();
  };
  const list = sessions
    .filter((s) => !s.meta.archived)
    .sort((a, b) => (b.meta.updatedAt || 0) - (a.meta.updatedAt || 0))
    .slice(0, 40);
  // The diff and the terminal are Code panels: a Work session has no card to show for them.
  const codeSession = useApp((s) => (s.current ? s.sessions[s.current]?.meta.kind : undefined)) === 'code';
  const actions: { label: string; hint?: string; run: () => unknown }[] = [
    {
      label: t('palette.newSession'),
      hint: 'Code',
      run: () => {
        setView('code');
        showWelcome();
      },
    },
    {
      label: t('palette.newTask'),
      hint: 'Work',
      run: () => {
        setView('work');
        showTaskWelcome();
      },
    },
    { label: t('palette.openFolder'), run: () => void addProject() },
    ...(codeSession
      ? [
          {
            label: t('palette.toggleDiff'),
            hint: panelHint,
            run: () => {
              const s = currentSession();
              if (s) togglePanel(s.meta.id, 'diff');
            },
          },
          ...(canTerminal
            ? [
                {
                  label: t('palette.toggleTerminal'),
                  run: () => {
                    const s = currentSession();
                    if (s) togglePanel(s.meta.id, 'terminal');
                  },
                },
              ]
            : []),
        ]
      : []),
    { label: t('palette.models'), run: () => call('settings:open', 'models') },
    {
      label: t('palette.toggleTheme'),
      run: () => call('settings:set', { theme: getApp().settings.resolvedTheme === 'dark' ? 'light' : 'dark' }),
    },
    { label: t('shortcuts.sessions'), hint: sessionsHint, run: () => setApp((s) => void (s.sessionsOpen = true)) },
    { label: t('palette.settings'), hint: settingsHint, run: () => call('settings:open') },
  ];
  return (
    <>
      <CommandInput placeholder={t('palette.placeholder')} />
      <CommandList>
        <CommandEmpty>{t('palette.empty')}</CommandEmpty>
        {list.length > 0 && (
          <CommandGroup heading={t('palette.sessions')}>
            {list.map((s) => (
              <CommandItem
                key={s.meta.id}
                value={`${s.meta.title} ${s.meta.id}`}
                onSelect={() => run(() => void openSession(s.meta.id))}
              >
                <span className="truncate">{s.meta.title}</span>
                <CommandShortcut>
                  {s.meta.kind === 'chat'
                    ? t('kind.chat')
                    : s.meta.kind === 'work'
                      ? 'Work'
                      : fname(s.meta.projectPath)}{' '}
                  · {ago(s.meta.updatedAt || Date.now())}
                </CommandShortcut>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        <CommandGroup heading={t('palette.actions')}>
          {actions.map((a) => (
            <CommandItem key={a.label} value={a.label} onSelect={() => run(a.run)}>
              {a.label}
              {a.hint && <CommandShortcut>{a.hint}</CommandShortcut>}
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </>
  );
}
