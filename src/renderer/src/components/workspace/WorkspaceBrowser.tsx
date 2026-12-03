import type { WebviewTag } from 'electron';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeftIcon, ArrowRightIcon, ExternalLinkIcon, RefreshCwIcon } from 'lucide-react';
import { toast } from 'sonner';
import { workspaceHttpUrl, workspaceWebPartition } from '@shared/workspace-web';
import { Input } from '@/components/ui/input';
import { bridge, call } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { PanelToolbar } from './PanelToolbar';

type BrowserView = HTMLElement &
  Pick<WebviewTag, 'canGoBack' | 'canGoForward' | 'goBack' | 'goForward' | 'reload' | 'loadURL'>;
const ERR_ABORTED = -3;

export function WorkspaceBrowser({ id, url }: { id: `resource:${string}`; url: string }) {
  const t = useT();
  const view = useRef<BrowserView | null>(null);
  const [currentUrl, setCurrentUrl] = useState(url);
  const [address, setAddress] = useState(url);
  const [history, setHistory] = useState({ back: false, forward: false });
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [invalid, setInvalid] = useState(false);

  useLayoutEffect(() => {
    const page = view.current;
    if (!page) return;
    const syncHistory = () => setHistory({ back: page.canGoBack(), forward: page.canGoForward() });
    const navigated = (event: Event) => {
      const details = event as Event & { url: string; isMainFrame?: boolean };
      if (details.isMainFrame === false) return;
      const next = workspaceHttpUrl(details.url);
      if (!next) return;
      setCurrentUrl(next);
      setAddress(next);
      setInvalid(false);
      syncHistory();
    };
    const started = () => setLoading(true);
    const stopped = () => setLoading(false);
    const loaded = () => {
      setReady(true);
      setFailed(false);
      syncHistory();
    };
    const loadFailed = (event: Event) => {
      const details = event as Event & { errorCode: number; isMainFrame: boolean };
      if (details.isMainFrame && details.errorCode !== ERR_ABORTED) {
        setReady(true);
        setFailed(true);
        syncHistory();
      }
    };
    const gone = () => {
      setHistory({ back: false, forward: false });
      setLoading(false);
      setFailed(true);
    };
    const listeners = {
      'did-navigate': navigated,
      'did-navigate-in-page': navigated,
      'did-start-loading': started,
      'did-stop-loading': stopped,
      'did-finish-load': loaded,
      'did-fail-load': loadFailed,
      'render-process-gone': gone,
    };
    for (const [event, listener] of Object.entries(listeners)) page.addEventListener(event, listener);
    // React drops the nonstandard boolean attribute. Electron reads it when src attaches the guest.
    page.setAttribute('allowpopups', '');
    if (!page.getAttribute('src')) page.setAttribute('src', url);
    return () => {
      for (const [event, listener] of Object.entries(listeners)) page.removeEventListener(event, listener);
    };
  }, [url]);

  useLayoutEffect(
    () =>
      bridge.on('workspace-web:focus', (partition) => {
        const page = view.current;
        if (partition === workspaceWebPartition(id) && document.hasFocus() && page?.getClientRects().length) {
          page.focus();
        }
      }),
    [id],
  );

  function navigate(event: FormEvent) {
    event.preventDefault();
    const next = workspaceHttpUrl(address.trim());
    if (!next) {
      setInvalid(true);
      return;
    }
    setAddress(next);
    setInvalid(false);
    setCurrentUrl(next);
    void view.current?.loadURL(next).catch(() => {
      // The guest reports top-level failures through did-fail-load, including history and reload.
    });
  }

  return (
    <div className="flex size-full min-h-0 flex-col">
      <div className="panel-heading flex shrink-0 items-center px-2 py-1">
        <PanelToolbar
          fillTitle
          title={
            <form onSubmit={navigate} className="min-w-0 flex-1" title={currentUrl}>
              <Input
                className="h-7"
                value={address}
                aria-label={t('panel.webAddress')}
                aria-invalid={invalid}
                spellCheck={false}
                onChange={(event) => {
                  setAddress(event.target.value);
                  setInvalid(false);
                }}
              />
            </form>
          }
          actions={[
            {
              id: 'back',
              label: t('panel.back'),
              icon: <ArrowLeftIcon />,
              disabled: !history.back,
              onSelect: () => view.current?.goBack(),
            },
            {
              id: 'forward',
              label: t('panel.forward'),
              icon: <ArrowRightIcon />,
              disabled: !history.forward,
              onSelect: () => view.current?.goForward(),
            },
            {
              id: 'reload',
              label: t('panel.reload'),
              icon: <RefreshCwIcon />,
              disabled: !ready,
              onSelect: () => view.current?.reload(),
            },
            {
              id: 'system-browser',
              label: t('panel.openInSystemBrowser'),
              icon: <ExternalLinkIcon />,
              onSelect: () =>
                void call('app:openExternal', currentUrl).catch(() => toast.error(t('md.openLinkFailed'))),
            },
          ]}
        />
      </div>
      {invalid || failed ? (
        <p role="alert" className="border-b border-divider px-3 py-1 text-xs text-destructive">
          {t(invalid ? 'panel.invalidWebAddress' : 'panel.webLoadFailed')}
        </p>
      ) : null}
      <div aria-busy={loading} className="min-h-0 flex-1">
        <webview
          ref={(element) => {
            view.current = element as BrowserView | null;
          }}
          partition={workspaceWebPartition(id)}
          aria-label={t('panel.webAddress')}
          className="size-full border-0 bg-white"
        />
      </div>
    </div>
  );
}
