import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ARTIFACT_PREVIEW_PARTITION, artifactPreviewUrl, type ArtifactMeta } from '@shared/artifacts';
import { bridge, call } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { subscribeResource } from '@/store/resources';

function ArtifactPage({ artifact }: { artifact: ArtifactMeta }) {
  const [partition] = useState(() => `${ARTIFACT_PREVIEW_PARTITION}${crypto.randomUUID()}`);
  const view = useRef<HTMLElement | null>(null);
  useLayoutEffect(
    () =>
      bridge.on('workspace-web:focus', (target) => {
        if (target === partition && document.hasFocus() && view.current?.getClientRects().length) view.current.focus();
      }),
    [partition],
  );
  return (
    <webview
      ref={(element) => {
        view.current = element;
      }}
      src={artifactPreviewUrl(artifact.id, artifact.version)}
      partition={partition}
      aria-label={artifact.title}
      className="size-full border-0 bg-white"
    />
  );
}

export function WorkspaceArtifact({ id }: { id: string }) {
  const t = useT();
  const [artifact, setArtifact] = useState<ArtifactMeta | null>();
  useEffect(() => {
    let latest = 0;
    const load = async () => {
      const current = ++latest;
      const next = await call('artifacts:list').then(
        (list) => list.find((item) => item.id === id) ?? null,
        () => null,
      );
      if (current === latest) setArtifact(next);
    };
    const off = subscribeResource('artifacts', load);
    void load();
    return () => {
      latest++;
      off();
    };
  }, [id]);
  if (artifact === undefined)
    return (
      <p role="status" className="p-3 text-sm">
        {t('artifacts.loading')}
      </p>
    );
  if (!artifact)
    return (
      <p role="alert" className="p-3 text-sm">
        {t('remote.artifact.none')}
      </p>
    );
  return <ArtifactPage key={`${artifact.id}:${artifact.version}`} artifact={artifact} />;
}
