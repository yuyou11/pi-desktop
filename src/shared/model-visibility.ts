// Which models a picker offers. `settings.hiddenModels` is a display preference: hidden models stay
// configured, keep working in existing sessions, and are still usable by scheduled tasks and tools.

/** The `provider/model` key used by hidden-model settings and pickers. */
export function modelRef(model: { provider: string; id: string }): string {
  return `${model.provider}/${model.id}`;
}

/** Clean a stored hidden list: only `provider/model` strings, no duplicates. */
export function normalizeHiddenModels(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((key): key is string => typeof key === 'string' && key.includes('/')))]
    : [];
}

/**
 * Models a picker should list: everything except the hidden keys, but always the model currently in
 * use, so hiding a model never makes the active selection unrepresentable.
 */
export function shownModels<T extends { provider: string; id: string }>(
  models: readonly T[],
  hidden: readonly string[] | undefined,
  current?: string | null,
): T[] {
  if (!hidden?.length) return [...models];
  const hiddenSet = new Set(hidden);
  return models.filter((model) => modelRef(model) === current || !hiddenSet.has(modelRef(model)));
}

/**
 * The new `hiddenModels` after a picker saved one provider: the provider's unshown listed models are
 * hidden, its other hidden keys are dropped, and hidden keys for other providers are left alone.
 * Hidden keys whose model is not in `listed` (an offline model, a catalog that moved on) are kept, so a
 * temporary disappearance does not silently unhide the model later.
 */
export function hiddenAfterPick(
  hidden: readonly string[],
  providerId: string,
  listed: readonly string[],
  shown: ReadonlySet<string>,
): string[] {
  const prefix = `${providerId}/`;
  const listedSet = new Set(listed);
  const untouched = hidden.filter((key) => !key.startsWith(prefix));
  const stale = hidden.filter((key) => key.startsWith(prefix) && !listedSet.has(key.slice(prefix.length)));
  const picked = listed.filter((id) => !shown.has(id)).map((id) => `${prefix}${id}`);
  return [...untouched, ...picked, ...stale];
}
