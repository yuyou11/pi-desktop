// Settings → About: a manual update check and one-click install. The main window also checks on startup.
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { UpdateCheck, UpdateProgress } from '@shared/update';
import { Button } from '@/components/ui/button';
import { bridge, call, errText } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { Panel, Row } from './ui';

const PERCENT = 100;

export function UpdateSection() {
  const t = useT();
  const [check, setCheck] = useState<UpdateCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);

  const run = async () => {
    setChecking(true);
    try {
      setCheck(await call('update:check'));
    } catch (err) {
      toast.error(errText(err));
    } finally {
      setChecking(false);
    }
  };
  // Only progress belongs to this window; this manual check and the startup check stay independent.
  useEffect(() => bridge.on('update:progress', setProgress), []);

  const install = async () => {
    setProgress({ stage: 'downloading', received: 0, total: 0 });
    try {
      await call('update:install');
    } catch (err) {
      toast.error(errText(err));
    } finally {
      setProgress(null);
    }
  };

  const available = check?.available ?? null;
  const percent = progress && progress.total ? Math.floor((progress.received / progress.total) * PERCENT) : 0;
  const status = progress
    ? progress.stage === 'launching'
      ? t('update.launching')
      : t('update.downloading', { percent })
    : checking
      ? t('update.checking')
      : !check
        ? ''
        : available
          ? t('update.available', { version: available.version })
          : t('update.upToDate');

  return (
    <Panel>
      <Row title={t('update.title')} hint={status} tip={available?.asset ? t('update.installTip') : undefined}>
        <Button size="sm" variant="outline" disabled={checking || !!progress} onClick={() => void run()}>
          {t('update.check')}
        </Button>
        {available &&
          (available.asset ? (
            <Button size="sm" disabled={!!progress} onClick={() => void install()}>
              {t('update.install')}
            </Button>
          ) : (
            <Button size="sm" onClick={() => void call('app:openExternal', available.url)}>
              {t('update.viewOnGithub')}
            </Button>
          ))}
      </Row>
    </Panel>
  );
}
