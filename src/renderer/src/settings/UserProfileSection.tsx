// Settings → About you: the user's own profile, added to every turn's prompt so the model knows how to
// address them and what they expect. Saved as Markdown in the app data folder (`user.md`).
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { USER_PROFILE_LIMITS } from '@shared/user-profile';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { call, errText } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { Heading, Panel } from './ui';

export function UserProfileSection() {
  const t = useT();
  const [text, setText] = useState('');
  const [saved, setSaved] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void call('user:get')
      .then((value) => {
        setText(value);
        setSaved(value);
      })
      .catch((err) => toast.error(errText(err)))
      .finally(() => setLoading(false));
  }, []);

  const save = async () => {
    setBusy(true);
    try {
      const value = await call('user:save', text);
      setText(value);
      setSaved(value);
      toast.success(t('profile.saved'));
    } catch (err) {
      toast.error(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const dirty = text.trim() !== saved.trim();

  return (
    <>
      <Heading title={t('profile.title')} sub={t('profile.sub')} />
      <Panel>
        <div className="flex flex-col gap-2 p-4">
          <Textarea
            value={text}
            disabled={loading || busy}
            rows={14}
            maxLength={USER_PROFILE_LIMITS.chars}
            placeholder={t('profile.placeholder')}
            className="min-h-56 resize-y font-mono text-xs leading-relaxed"
            onChange={(event) => setText(event.target.value)}
          />
          <div className="flex items-center gap-3">
            <p className="text-xs text-muted-foreground">{t('profile.hint')}</p>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
              {t('profile.count', { n: text.trim().length, max: USER_PROFILE_LIMITS.chars })}
            </span>
            <Button size="sm" disabled={loading || busy || !dirty} onClick={() => void save()}>
              {t('profile.save')}
            </Button>
          </div>
        </div>
      </Panel>
    </>
  );
}
