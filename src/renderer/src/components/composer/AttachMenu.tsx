import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioLinesIcon, PaperclipIcon, PlugZapIcon, PlusIcon, Settings2Icon } from 'lucide-react';
import { toast } from 'sonner';
import type { ConnectorInfo, SessionMeta } from '@shared/protocol';
import { formatMinutesDuration, formatMinutesTime, type MinutesRecording } from '@shared/minutes';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { call, errText } from '@/lib/api';
import { useLocale, useT } from '@/lib/i18n';
import { useShortcutTarget } from '@/lib/shortcut-keys';
import { showMcp } from '@/store/actions';
import { useApp } from '@/store/app';
import { drafts, useDrafts } from '@/store/drafts';
import { loadMinutes, useMinutes } from '@/store/minutes';
import { subscribeResource } from '@/store/resources';
import { pickAttachments } from './ComposerInput';
import { FootButton } from './Menus';

/**
 * The composer's plus menu: attach files and toggle the MCP servers that apply to this
 * conversation's project. Sessions use their own project; a new Code session uses the
 * selected project, while Work and Chat have no project-level servers.
 */
export function AttachMenu({ meta }: { meta?: SessionMeta }) {
  const t = useT();
  const locale = useLocale();
  const view = useApp((st) => st.view);
  const prefProject = useApp((st) => st.prefs.project);
  const project = meta ? (meta.kind === 'code' ? meta.projectPath : null) : view === 'code' ? prefProject : null;
  const target = useShortcutTarget('attachments', t('composer.composerMenu'));
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const recordings = useMinutes((state) => state.recordings);
  const [pending, setPending] = useState<string | null>(null);
  const epoch = useRef(0);

  const load = useCallback(() => {
    const current = ++epoch.current;
    void (async () => {
      try {
        const list = await call('customize:connectors', project);
        if (epoch.current === current && Array.isArray(list)) setConnectors(list);
      } catch {
        // The host may not be up yet; the customize resource signal retries when it changes.
      }
    })();
  }, [project]);
  useEffect(load, [load]);
  useEffect(() => subscribeResource('customize', load), [load]);

  const toggle = async (connector: ConnectorInfo, enabled: boolean) => {
    setPending(connector.name);
    try {
      const next = await call('customize:connectorSetEnabled', connector.name, connector.scope, enabled, project);
      if (next && Array.isArray(next.connectors)) setConnectors(next.connectors);
    } catch (err) {
      toast.error(errText(err));
    } finally {
      setPending((name) => (name === connector.name ? null : name));
    }
  };

  const attachRecording = (recording: MinutesRecording) => {
    const key = useDrafts.getState().active;
    if (!key) return;
    if (!recording.text.trim()) {
      toast.warning(t('composer.recordingEmptyText'));
      return;
    }
    const added = drafts.addReference(key, {
      id: crypto.randomUUID(),
      kind: 'recording',
      path: '',
      title: recording.title || formatMinutesTime(recording.createdAt, locale),
      recordingId: recording.id,
      text: recording.text,
    });
    if (added)
      requestAnimationFrame(() =>
        document.querySelector<HTMLTextAreaElement>('textarea[data-composer-input]')?.focus(),
      );
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <FootButton
          {...target}
          data-shortcut-menu
          aria-label={t('composer.composerMenu')}
          className="w-8 shrink-0 justify-center px-0"
        >
          <PlusIcon aria-hidden className="size-5" />
        </FootButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-64">
        <DropdownMenuItem onSelect={pickAttachments}>
          <PaperclipIcon className="size-3.5" />
          {t('composer.addFiles')}
        </DropdownMenuItem>
        <DropdownMenuSub onOpenChange={(open) => open && void loadMinutes()}>
          <DropdownMenuSubTrigger>
            <AudioLinesIcon className="size-3.5" />
            {t('composer.recordings')}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-h-72 w-72 overflow-y-auto">
            {recordings.length > 0 ? (
              recordings.map((recording) => (
                <DropdownMenuItem key={recording.id} onSelect={() => attachRecording(recording)}>
                  <AudioLinesIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">
                    {recording.title || formatMinutesTime(recording.createdAt, locale)}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {formatMinutesDuration(recording.durationMs)}
                  </span>
                </DropdownMenuItem>
              ))
            ) : (
              <div className="px-2.5 py-1.5 text-xs text-muted-foreground">{t('composer.recordingsEmpty')}</div>
            )}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          {t('composer.mcpServices')}
        </DropdownMenuLabel>
        {connectors.length > 0 ? (
          connectors.map((connector) => (
            <DropdownMenuCheckboxItem
              key={connector.name}
              checked={connector.enabled}
              disabled={pending === connector.name}
              title={connector.description || connector.target}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={(checked) => void toggle(connector, checked === true)}
            >
              <PlugZapIcon className="size-3.5" />
              <span className="min-w-0 flex-1 truncate">{connector.name}</span>
            </DropdownMenuCheckboxItem>
          ))
        ) : (
          <div className="px-2.5 py-1.5 text-xs text-muted-foreground">{t('composer.mcpEmpty')}</div>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={showMcp}>
          <Settings2Icon className="size-3.5" />
          {t('composer.manageMcp')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
