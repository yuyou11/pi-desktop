// The app's compression happens at request time in the extension. Pi's own session-mutating
// compaction must stay off: enabling it would replace the transcript with a summary entry.
import type { SettingsManager } from '@earendil-works/pi-coding-agent';

/** Apply an in-memory override; pi's own settings files stay untouched. */
export function applyCompactionSettings(settingsManager: SettingsManager): void {
  settingsManager.applyOverrides({ compaction: { enabled: false } });
}
