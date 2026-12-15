// Standalone MCP services page, opened from the Pi Desktop menu. It reuses the Connectors
// management UI from Customize, so both entry points read and write the same mcp.json files.
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { CustomizeCatalog } from '@shared/protocol';
import { call, errText } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { useApp } from '@/store/app';
import { closeMcp } from '@/store/actions';
import { subscribeResource } from '@/store/resources';
import { ConnectorsSection } from './ConnectorsSection';
import { BackButton } from './ui';

export function McpPage() {
  const t = useT();
  const view = useApp((s) => s.view);
  // Work folders are usually plain document folders, so project-level entries (a `.pi` folder) belong to Code only.
  const project = useApp((s) => (s.view === 'work' ? null : s.prefs.project));
  const [catalog, setCatalog] = useState<CustomizeCatalog | null>(null);

  const load = useCallback(() => {
    void call('customize:list', project)
      .then(setCatalog)
      .catch((e) => toast.error(errText(e)));
  }, [project]);
  useEffect(load, [load, view]);
  useEffect(() => subscribeResource('customize', load), [load]);

  return (
    <div className="relative min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-3xl px-8 py-8">
        <BackButton onClick={closeMcp}>{t('mcp.back')}</BackButton>
        {catalog ? (
          <>
            <ConnectorsSection
              catalog={catalog}
              project={project}
              onCatalog={setCatalog}
              title={t('page.mcp')}
              sub={t('connectors.sub')}
            />
            {!catalog.projectTrusted && catalog.project && (
              <p className="mt-4 text-xs text-muted-foreground">{t('skills.untrusted')}</p>
            )}
          </>
        ) : (
          <div className="text-sm text-muted-foreground">{t('customize.loading')}</div>
        )}
      </div>
    </div>
  );
}
