// Settings → Data: bring conversations from other apps in as Chat sessions.
import { useState } from 'react';
import { toast } from 'sonner';
import { CHAT_IMPORT_SOURCES, type ChatImportChatSummary, type ChatImportSource } from '@shared/chat-import';
import type { MessageKey } from '@shared/i18n';
import { Button } from '@/components/ui/button';
import { call, errText, isRemote } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { setApp } from '@/store/app';
import { dialogs } from '@/store/dialogs';
import { Group, Heading, Panel, Row } from './ui';

const fail = (err: unknown) => toast.error(errText(err));

const SOURCE_UI: Record<ChatImportSource, { title: string; hint: MessageKey; action: MessageKey; remote: MessageKey }> =
  {
    deepseek: { title: 'DeepSeek', hint: 'ds.importHint', action: 'ds.import', remote: 'ds.remote' },
    cherry: { title: 'Cherry Studio', hint: 'cherry.importHint', action: 'cherry.import', remote: 'cherry.remote' },
  };

/** Pick the file on this machine and read what conversations it holds. */
async function pickSummary(
  source: ChatImportSource,
): Promise<{ path: string; summary: { account: string | null; chats: ChatImportChatSummary[] } } | null> {
  if (source === 'deepseek') {
    const zip = await call('deepseek:pick');
    if (!zip) return null;
    return { path: zip, summary: await call('deepseek:scan', zip) };
  }
  const path = await call('cherry:pick');
  if (!path) return null;
  return { path, summary: await call('cherry:scan', path) };
}

export function DataSection() {
  const t = useT();
  const [busy, setBusy] = useState<ChatImportSource | null>(null);
  const run = async (source: ChatImportSource) => {
    if (busy) return;
    const ui = SOURCE_UI[source];
    if (isRemote) {
      toast.warning(t(ui.remote));
      return;
    }
    setBusy(source);
    try {
      const picked = await pickSummary(source);
      if (!picked) return;
      if (!picked.summary.chats.some((chat) => !chat.imported)) {
        toast.info(t('ds.importedNone'));
        return;
      }
      const metas = await dialogs.chatImport(source, picked.path, picked.summary);
      setApp((st) => void (st.chatImport = null));
      if (!metas?.length) return;
      toast.success(t('ds.imported', { count: metas.length }));
      // The new sessions live in the main window; bring it forward on the first one.
      await call('sessions:focus', metas[0].id);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
      setApp((st) => void (st.chatImport = null));
    }
  };
  return (
    <>
      <Heading title={t('settings.section.data')} sub={t('settings.data.sub')} />
      <Group title={t('settings.data.import')}>
        <Panel>
          {CHAT_IMPORT_SOURCES.map((source) => {
            const ui = SOURCE_UI[source];
            return (
              <Row key={source} title={ui.title} hint={t(ui.hint)}>
                <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void run(source)}>
                  {busy === source ? t('settings.data.importing') : t(ui.action)}
                </Button>
              </Row>
            );
          })}
        </Panel>
      </Group>
    </>
  );
}
