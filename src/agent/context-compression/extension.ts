// pi extension wiring for model-only context compression. The controller owns a stable
// checkpoint per session; the extension only forwards pi events and keeps pi's own
// session-mutating compaction disabled so the transcript never loses messages.
import type {
  ExtensionAPI,
  ExtensionFactory,
  SessionBoundaryDraft,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import type { ContextCompressionMarker, ContextCompressionSettings } from '@shared/context-compression';
import { OutboundCompressionController, type ContextCompressionHandle } from './controller';
import { CONTEXT_COMPRESSION_ENTRY_TYPE } from './outbound';
import { applyCompactionSettings } from './settings';

export interface ContextCompressionDeps {
  getConfig: () => ContextCompressionSettings;
  settingsManager: SettingsManager;
  /** Lets the app's manual “Compact now” action reach this session's controller. */
  onReady?: (handle: ContextCompressionHandle) => void;
  /** A compression changed the next request: show one line in the transcript. */
  onCompressed?: (marker: ContextCompressionMarker) => void;
}

export function createContextCompressionExtension({
  getConfig,
  settingsManager,
  onReady,
  onCompressed,
}: ContextCompressionDeps): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    const controller = new OutboundCompressionController({
      getConfig,
      appendEntry: (customType, data) => pi.appendEntry(customType, data),
      onCompressed,
    });
    onReady?.(controller);
    const apply = () => applyCompactionSettings(settingsManager);

    pi.on('session_start', (_event, ctx) => {
      controller.onSessionStart(ctx);
      apply();
    });
    pi.on('session_tree', (_event, ctx) => {
      controller.onSessionTree(ctx);
      apply();
    });
    pi.on('session_shutdown', () => {
      controller.onSessionShutdown();
    });
    pi.on('before_agent_start', (_event, ctx) => {
      controller.onBeforeAgentStart(ctx);
      apply();
    });
    pi.on('agent_settled', (_event, ctx) => {
      controller.onAgentSettled(ctx);
      apply();
    });
    pi.on('model_select', (_event, ctx) => {
      controller.onBeforeAgentStart(ctx);
      apply();
    });
    pi.on('turn_end', (event, ctx) => {
      const state = controller.onTurnEnd(event, ctx);
      apply();
      if (!state) return;
      const entry: SessionBoundaryDraft = {
        type: 'custom',
        customType: CONTEXT_COMPRESSION_ENTRY_TYPE,
        data: state,
      };
      return { entries: [...event.entries, entry] };
    });
    pi.on('context', (event, ctx) => controller.onContext(event, ctx));
    pi.on('agent_before_settle', (event, ctx) => controller.onBeforeSettle(event, ctx));
    pi.on('cache_warming_decision', () => controller.onCacheWarmingDecision());
    // The app owns manual compression as a request-time transformation. If anything else
    // reaches pi's own compaction path, cancel it rather than rewrite the session transcript.
    pi.on('session_before_compact', () => ({ cancel: true }));
  };
}
