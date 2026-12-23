import { DEFAULT_PR_BAR } from './pr-bar-settings';
import { DEFAULT_CONTEXT_COMPRESSION, normalizeContextCompression } from './context-compression';
import { DEFAULT_PET_ID } from './pets';
import {
  DEFAULT_CUSTOM_SPEECH,
  DEFAULT_SPEECH_MODEL,
  SPEECH_MODEL_IDS,
  normalizeCustomSpeechConfig,
} from './local-models';
import { IDLE_RESET_DEFAULT_MINUTES } from './idle-reset';
import {
  AUTO_REVIEW_DEFAULT_TIMEOUT,
  CONTENT_FONT_SIZE_DEFAULT,
  DEFAULT_PALETTE,
  SUGGESTION_DEFAULT_CONTEXT,
  TERMINAL_DEFAULT_LINES,
  type Settings,
  UI_FONT_SIZE_DEFAULT,
} from './protocol';

/** What a setting is until the user changes it; `theme: null` means "not chosen yet": follow the system. */
export const DEFAULT_SETTINGS: Settings = {
  shortcuts: {},
  theme: null,
  palette: DEFAULT_PALETTE,
  density: 'compact',
  fontSize: UI_FONT_SIZE_DEFAULT,
  contentFontSize: CONTENT_FONT_SIZE_DEFAULT,
  uiFont: null,
  codeFont: null,
  language: 'system',
  notify: true,
  sound: true,
  soundOff: [],
  sessionLinkBrowser: 'built-in',
  renderMermaid: true,
  suggestions: true,
  suggestionModel: 'session',
  suggestionModelId: null,
  suggestionContext: SUGGESTION_DEFAULT_CONTEXT,
  suggestionFullContext: true,
  workIdeas: true,
  workIdeasModel: 'session',
  workIdeasModelId: null,
  sessionPeerHints: true,
  autoReview: true,
  autoReviewModel: null,
  autoReviewTimeout: AUTO_REVIEW_DEFAULT_TIMEOUT,
  hiddenModels: [],
  defaultMode: 'code',
  sidebarCollapsed: false,
  todosExpanded: false,
  prBar: DEFAULT_PR_BAR,
  worktreeDir: null,
  pet: true,
  petSkin: DEFAULT_PET_ID,
  terminalShell: null,
  terminalContextLines: TERMINAL_DEFAULT_LINES,
  idleResetMinutes: IDLE_RESET_DEFAULT_MINUTES,
  idleResetModels: {},
  shellSession: 'session',
  aiSchedule: true,
  aiCustomize: true,
  speechModel: DEFAULT_SPEECH_MODEL,
  customSpeech: DEFAULT_CUSTOM_SPEECH,
  aiSettings: true,
  aiProject: true,
  contextCompression: DEFAULT_CONTEXT_COMPRESSION,
};

/**
 * Stored settings over the defaults, with values an older version wrote brought up to date.
 * `autoReviewModel` was a `session | auto | fixed` mode beside `autoReviewModelId`; the review now
 * asks one chosen model, so an older file maps onto it instead of falling back to the session's.
 */
export function normalizeSettings(raw: Partial<Settings> & Record<string, unknown>): Settings {
  const next: Settings = { ...DEFAULT_SETTINGS, ...raw };
  next.contextCompression = normalizeContextCompression(raw.contextCompression);
  if (!(SPEECH_MODEL_IDS as readonly string[]).includes(next.speechModel)) {
    next.speechModel = DEFAULT_SPEECH_MODEL;
  }
  next.customSpeech = normalizeCustomSpeechConfig(raw.customSpeech);
  const stored = raw.autoReviewModel;
  next.autoReviewModel =
    typeof stored === 'string' && stored.includes('/')
      ? stored
      : stored === 'fixed' && typeof raw.autoReviewModelId === 'string'
        ? raw.autoReviewModelId
        : null;
  return next;
}
