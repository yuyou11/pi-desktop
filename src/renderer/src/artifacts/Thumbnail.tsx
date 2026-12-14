import { useEffect, useState } from 'react';
import { EyeIcon, LoaderCircleIcon, ShapesIcon } from 'lucide-react';
import { toast } from 'sonner';
import type { ArtifactMeta } from '@shared/artifacts';
import { call, errText } from '@/lib/api';
import { useT } from '@/lib/i18n';

/** Screenshot of the page, taken by the app the first time a version is shown; a placeholder until it arrives. */
export function Thumbnail({ a }: { a: ArtifactMeta }) {
  const t = useT();
  const [src, setSrc] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    setSrc(undefined);
    void call('artifacts:thumbnail', a.id)
      .then((url) => live && setSrc(url))
      .catch(() => live && setSrc(null));
    return () => {
      live = false;
    };
  }, [a.id, a.version]);
  return (
    <button
      className="group/thumb relative block aspect-[16/10] w-full overflow-hidden bg-muted/40"
      title={t('artifacts.preview')}
      onClick={() => void call('artifacts:preview', a.id).catch((err) => toast.error(errText(err)))}
    >
      {src ? (
        <img
          src={src}
          alt=""
          draggable={false}
          className="size-full object-cover object-top transition-transform duration-300 group-hover/thumb:scale-[1.03] motion-reduce:transition-none"
          loading="lazy"
          decoding="async"
        />
      ) : (
        <span className="flex size-full items-center justify-center text-muted-foreground">
          {src === undefined ? (
            <LoaderCircleIcon className="size-5 animate-spin" />
          ) : (
            <ShapesIcon className="size-8 opacity-40" />
          )}
        </span>
      )}
      <span className="absolute inset-0 flex items-center justify-center bg-background/0 opacity-0 transition group-hover/thumb:bg-background/40 group-hover/thumb:opacity-100">
        <span className="flex items-center gap-1.5 rounded-full bg-background px-3 py-1 text-xs font-medium shadow">
          <EyeIcon className="size-3.5" />
          {t('artifacts.preview')}
        </span>
      </span>
    </button>
  );
}
