// A file the model declared as a deliverable with `pidesk_present_files`: it exists on disk, and the
// model may add one line saying what it is. The desktop shows these in a card at the end of the reply.
export interface PresentedFile {
  path: string;
  description?: string;
}

/** Per-call ceiling; the tool asks the model for the one or two files that actually matter. */
export const MAX_PRESENTED_FILES = 8;

export function isPresentedFile(value: unknown): value is PresentedFile {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const file = value as Record<string, unknown>;
  return (
    typeof file.path === 'string' &&
    file.path.trim().length > 0 &&
    (file.description === undefined || typeof file.description === 'string')
  );
}
