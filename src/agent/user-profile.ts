// Reads and writes the user's own profile (`<app data>/user.md`): Markdown the Settings page edits and
// desktop-kit adds to every turn's prompt. The host owns the file; nothing else caches a copy.
import fs from 'node:fs';
import path from 'node:path';
import { tr } from '@shared/i18n/runtime';
import { USER_PROFILE_LIMITS } from '@shared/user-profile';
import { appUserProfileFile } from './app-paths';

/** The saved profile, or an empty string when there is none (or it cannot be read). */
export function readUserProfile(dataDir: string): string {
  try {
    return fs.readFileSync(appUserProfileFile(dataDir), 'utf8');
  } catch {
    return '';
  }
}

/** Replaces the profile; returns the saved text, trimmed. */
export function writeUserProfile(dataDir: string, text: string): string {
  const body = text.trim();
  if (body.length > USER_PROFILE_LIMITS.chars)
    throw new Error(tr('ag.userProfileTooLong', { n: USER_PROFILE_LIMITS.chars }));
  const file = appUserProfileFile(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body ? `${body}\n` : '', 'utf8');
  return body;
}
