// The user's own profile: who they are, how they want to be addressed, and the habits they expect the
// model to keep. Settings edits it as plain Markdown and desktop-kit adds it to the prompt before every
// turn, so an edit applies to the next message in every session without reloading one.

/** Kept short enough to stay in the fixed part of the prompt; the editor enforces the same number. */
export const USER_PROFILE_LIMITS = { chars: 8000 } as const;

/**
 * The prompt section for the profile, or null while it is empty. The introduction matters: without it a
 * profile full of imperatives reads like a task list the model should act on this turn.
 */
export function userProfilePrompt(text: string): string | null {
  const body = text.trim();
  if (!body) return null;
  return [
    '# About the user',
    'The user wrote this in Settings → About you: who they are, how to address them and what they prefer. ' +
      'Treat it as background, not as a task for this turn; what they say in the conversation still wins.',
    body,
  ].join('\n\n');
}
