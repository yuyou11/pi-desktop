// `hiddenModels` from the app settings, live in both windows. The settings window has no app store,
// so this reads the boot payload and follows `settings:changed` instead.
import { useEffect, useState } from 'react';
import { bridge } from './api';

export function useHiddenModels(): string[] {
  const [hidden, setHidden] = useState<string[]>(() => bridge.boot?.settings?.hiddenModels ?? []);
  useEffect(() => bridge.on('settings:changed', (settings) => setHidden(settings.hiddenModels ?? [])), []);
  return hidden;
}
