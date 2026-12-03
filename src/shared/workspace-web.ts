export const WORKSPACE_WEB_PARTITION = 'pi-workspace-web-';

export function workspaceWebPartition(id: `resource:${string}`): string {
  return `${WORKSPACE_WEB_PARTITION}${id.slice('resource:'.length)}`;
}

export function workspaceHttpUrl(value: string): string | null {
  if (!/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password && (url.protocol === 'http:' || url.protocol === 'https:')
      ? url.href
      : null;
  } catch {
    return null;
  }
}
