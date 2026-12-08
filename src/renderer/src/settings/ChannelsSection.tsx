// Settings → IM control: chat apps drive this machine's sessions. Replaces the old Remote page: instead
// of a second Pi Desktop, the thing on the other end is a bot in a chat.
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  CHANNEL_IDS,
  CHANNEL_LABEL,
  CHANNEL_LOGIN,
  EMPTY_CHANNELS_CONFIG,
  IM_COMMAND_HELP,
  type ChannelConfig,
  type ChannelId,
  type ChannelsConfig,
  type ChannelsState,
} from '@shared/channels';
import type { MessageKey } from '@shared/i18n';
import { projectPathKey } from '@shared/project-path';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { call, errText } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { subscribeResource } from '@/store/resources';
import { Group, Heading, Panel, Row } from './ui';

/** Radix Select cannot carry an empty value, so "no default folder" needs a name of its own. */
const NO_WORKPLACE = '__none__';

/** One folder a channel can start its sessions in: a Work folder or a Code project. */
interface WorkplaceOption {
  path: string;
  name: string;
  kind: 'work' | 'code';
}

/** One chat id or @username per line, so the field stays a plain textarea. */
const lines = (text: string) => [
  ...new Set(
    text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean),
  ),
];

const TEXT: Record<
  ChannelId,
  { token: MessageKey; tokenHint: MessageKey; allowHint: MessageKey; placeholder: string }
> = {
  telegram: {
    token: 'im.token',
    tokenHint: 'im.token.hint',
    allowHint: 'im.allow.hint',
    placeholder: '123456:ABC-DEF…',
  },
  qq: {
    token: 'im.qq.token',
    tokenHint: 'im.qq.token.hint',
    allowHint: 'im.qq.allow.hint',
    placeholder: '102123456:AbCdEf123456',
  },
  weixin: {
    token: 'im.weixin',
    tokenHint: 'im.weixin.scan.hint',
    allowHint: 'im.weixin.allow.hint',
    placeholder: '',
  },
};

/** The scan states the protocol reports, in words; anything else is shown as it came. */
const SCAN: Record<string, MessageKey> = {
  wait: 'im.weixin.status.wait',
  scaned: 'im.weixin.status.scaned',
  expired: 'im.weixin.status.expired',
  confirmed: 'im.weixin.status.confirmed',
};

const KIND_LABEL: Record<WorkplaceOption['kind'], MessageKey> = {
  work: 'im.workplace.kind.work',
  code: 'im.workplace.kind.code',
};

function ChannelCard({
  id,
  state,
  workplaces,
  onSaved,
}: {
  id: ChannelId;
  state: ChannelsState;
  workplaces: readonly WorkplaceOption[];
  onSaved: (next: ChannelsState) => void;
}) {
  const t = useT();
  const config = state.config[id];
  const runtime = state.runtime[id];
  const [token, setToken] = useState(config.token);
  const [allow, setAllow] = useState(config.allow.join('\n'));
  const [busy, setBusy] = useState(false);
  const [qr, setQr] = useState<{ qrcode: string; url: string } | null>(null);
  const [scan, setScan] = useState('');
  const pollTimer = useRef<number | undefined>(undefined);
  const alive = useRef(true);

  // The host is the truth: a save from another channel or a reconnect must not leave stale fields.
  useEffect(() => setToken(config.token), [config.token]);
  useEffect(() => setAllow(config.allow.join('\n')), [config.allow]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      window.clearTimeout(pollTimer.current);
    };
  }, []);

  const save = async (patch: Partial<ChannelConfig>) => {
    setBusy(true);
    const next: ChannelsConfig = {
      ...EMPTY_CHANNELS_CONFIG,
      ...state.config,
      [id]: { ...config, ...patch },
    };
    try {
      onSaved(await call('channels:save', next));
      toast.success(t('im.saved'));
    } catch (err) {
      toast.error(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const schedulePoll = (qrcode: string) => {
    pollTimer.current = window.setTimeout(async () => {
      if (!alive.current) return;
      try {
        const status = await call('channels:weixinPoll', qrcode);
        if (!alive.current) return;
        setScan(status.status);
        if (status.status === 'confirmed' && status.token) {
          setQr(null);
          await save({ token: status.token, enabled: true });
          return;
        }
        if (status.status === 'expired') {
          setQr(null);
          return;
        }
        schedulePoll(qrcode);
      } catch (err) {
        if (alive.current) toast.error(errText(err));
      }
    }, 500);
  };

  const startLogin = async () => {
    try {
      setScan('wait');
      const next = await call('channels:weixinQr');
      setQr(next);
      // The QR lives on a WeChat-hosted page that draws it; open it in the browser and scan the screen.
      await call('app:openExternal', next.url).catch(() => undefined);
      schedulePoll(next.qrcode);
    } catch (err) {
      toast.error(errText(err));
    }
  };

  const status =
    runtime.state === 'ready'
      ? t('im.state.ready', { bot: runtime.bot ?? 'bot' })
      : runtime.state === 'error'
        ? t('im.state.error', { error: runtime.error ?? '' })
        : runtime.state === 'starting'
          ? t('im.state.starting')
          : t('im.state.off');

  const qrLogin = CHANNEL_LOGIN[id] === 'qr';
  const workplace = config.workplace;
  // A folder can be removed from Work/Code after it was picked; keep it visible instead of silently resetting.
  const missing = !!workplace && !workplaces.some((item) => projectPathKey(item.path) === projectPathKey(workplace));
  return (
    <Group title={t(CHANNEL_LABEL[id])}>
      <Panel>
        <Row title={t('im.enable')} hint={t('im.enable.hint')}>
          <Switch checked={config.enabled} disabled={busy} onCheckedChange={(enabled) => void save({ enabled })} />
        </Row>
        <Row title={t('im.status')}>
          <span className="text-xs text-muted-foreground">{status}</span>
        </Row>
        {runtime.state === 'ready' && runtime.chats > 0 && (
          <p className="px-2 pb-2 text-[11px] text-muted-foreground">{t('im.chats', { n: runtime.chats })}</p>
        )}
        {qrLogin ? (
          <Row title={t('im.weixin.scan')} hint={t(TEXT[id].tokenHint)} col>
            {qr ? (
              <p className="rounded-md bg-muted/40 p-2 font-mono text-[11px] break-all text-muted-foreground">
                {qr.url}
              </p>
            ) : null}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button size="sm" disabled={busy} onClick={() => void startLogin()}>
                {qr ? t('im.weixin.rebind') : t('im.weixin.scan')}
              </Button>
              {qr && (
                <Button size="sm" variant="outline" onClick={() => void call('app:openExternal', qr.url)}>
                  {t('im.weixin.open')}
                </Button>
              )}
              {scan && <span className="text-xs text-muted-foreground">{SCAN[scan] ? t(SCAN[scan]) : scan}</span>}
            </div>
          </Row>
        ) : (
          <Row title={t(TEXT[id].token)} hint={t(TEXT[id].tokenHint)} col>
            <Input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={token}
              placeholder={TEXT[id].placeholder}
              onChange={(event) => setToken(event.target.value)}
              onBlur={() => {
                if (token !== config.token) void save({ token: token.trim() });
              }}
            />
          </Row>
        )}
        <Row title={t('im.workplace')} hint={t('im.workplace.hint')} col>
          <Select
            value={workplace ?? NO_WORKPLACE}
            disabled={busy}
            onValueChange={(next) => void save({ workplace: next === NO_WORKPLACE ? null : next })}
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_WORKPLACE}>{t('im.workplace.none')}</SelectItem>
              {(['work', 'code'] as const).map((kind) => {
                const group = workplaces.filter((item) => item.kind === kind);
                if (!group.length) return null;
                return (
                  <SelectGroup key={kind}>
                    <SelectLabel>{t(KIND_LABEL[kind])}</SelectLabel>
                    {group.map((item) => (
                      <SelectItem key={item.path} value={item.path}>
                        {item.name && item.name !== item.path ? `${item.name} — ${item.path}` : item.path}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                );
              })}
              {missing && workplace && (
                <SelectItem value={workplace}>{`${workplace} · ${t('im.workplace.missing')}`}</SelectItem>
              )}
            </SelectContent>
          </Select>
        </Row>
        <Row title={t('im.allow')} hint={t(TEXT[id].allowHint)} col>
          <Textarea
            value={allow}
            spellCheck={false}
            className="min-h-20 font-mono text-xs"
            placeholder={'123456789\n@my_handle'}
            onChange={(event) => setAllow(event.target.value)}
            onBlur={() => {
              if (lines(allow).join('\n') !== config.allow.join('\n')) void save({ allow: lines(allow) });
            }}
          />
        </Row>
        <div className="flex justify-end px-4 pb-3.5">
          <Button size="sm" disabled={busy} onClick={() => void save({ token: token.trim(), allow: lines(allow) })}>
            {t('im.save')}
          </Button>
        </div>
      </Panel>
    </Group>
  );
}

export function ChannelsSection() {
  const t = useT();
  const [state, setState] = useState<ChannelsState | null>(null);
  const [workplaces, setWorkplaces] = useState<WorkplaceOption[]>([]);

  const load = useCallback(async () => {
    try {
      setState(await call('channels:state'));
    } catch (err) {
      toast.error(errText(err));
    }
  }, []);

  // Work folders first, then Code projects, deduplicated: the same order `/workplace` numbers.
  const loadWorkplaces = useCallback(async () => {
    try {
      const [projects, folders] = await Promise.all([call('projects:list'), call('work:folders')]);
      const seen = new Set<string>();
      const items: WorkplaceOption[] = [];
      for (const [kind, list] of [
        ['work', folders],
        ['code', projects],
      ] as const) {
        for (const item of list) {
          const key = projectPathKey(item.path);
          if (seen.has(key)) continue;
          seen.add(key);
          items.push({ path: item.path, name: item.name, kind });
        }
      }
      setWorkplaces(items);
    } catch (err) {
      toast.error(errText(err));
    }
  }, []);

  useEffect(() => {
    void load();
    void loadWorkplaces();
    // The host announces every connect / disconnect / refusal; the page reads the state again.
    const offChannels = subscribeResource('channels', () => void load());
    // Both lists are host-owned: another window or the model can add or remove a folder.
    const offProjects = subscribeResource('projects', () => void loadWorkplaces());
    const offFolders = subscribeResource('workFolders', () => void loadWorkplaces());
    return () => {
      offChannels();
      offProjects();
      offFolders();
    };
  }, [load, loadWorkplaces]);

  if (!state) return null;
  return (
    <>
      <Heading title={t('im.section')} sub={t('im.section.sub')} />
      {CHANNEL_IDS.map((id) => (
        <ChannelCard key={id} id={id} state={state} workplaces={workplaces} onSaved={setState} />
      ))}
      {/* One reminder for all channels: the commands are the same whichever app carries them. */}
      <Group title={t('im.commands')} sub={t('im.commands.hint')}>
        <Panel>
          <pre className="overflow-x-auto p-4 text-[11px] leading-relaxed text-muted-foreground">
            {IM_COMMAND_HELP.map((command) => `${command.syntax} — ${t(command.description)}`).join('\n')}
          </pre>
        </Panel>
      </Group>
    </>
  );
}
