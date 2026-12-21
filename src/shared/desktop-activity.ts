import { ARTIFACT_ID_PATTERN } from './artifacts';
import type { MessageKey } from './i18n';

type Activity = Extract<MessageKey, `activity.${string}.running`> extends `activity.${infer A}.running` ? A : never;
type ActivitySpec = {
  activity: Activity;
  actions?: Readonly<Record<string, Activity>>;
  subject?: readonly string[];
};

export const ARTIFACT_MANAGE_TOOL = 'pidesk_artifact_manage';
export const READ_SESSION_TOOL = 'pidesk_read_session';
export const RENAME_SESSION_TOOL = 'pidesk_rename_session';

const artifactActions = {
  save: 'artifactSave',
  publish: 'artifactPublish',
  unpublish: 'artifactUnpublish',
  delete: 'artifactDelete',
} as const satisfies Record<string, Activity>;
export const ARTIFACT_ACTIONS = Object.keys(artifactActions) as (keyof typeof artifactActions)[];
export const ARTIFACT_SAVE_ACTION = 'save' satisfies keyof typeof artifactActions;

// Only Desktop-owned calls listed here opt into the plain-language trace row. Calls
// with their own cards (questions, plans, progress, etc.) keep their existing lifecycle.
const specs: Readonly<Record<string, ActivitySpec>> = {
  pidesk_artifact_list: { activity: 'artifactList' },
  [ARTIFACT_MANAGE_TOOL]: { activity: 'artifactManage', actions: artifactActions, subject: ['title', 'id'] },
  pidesk_list_sessions: { activity: 'sessionList', subject: ['query'] },
  [READ_SESSION_TOOL]: { activity: 'sessionRead' },
  pidesk_search_session: { activity: 'sessionSearch', subject: ['query'] },
  pidesk_create_session: { activity: 'sessionCreate', subject: ['title'] },
  [RENAME_SESSION_TOOL]: { activity: 'sessionRename', subject: ['title'] },
  pidesk_remember: { activity: 'remember' },
  pidesk_present_files: { activity: 'files' },
  pidesk_web_fetch: { activity: 'webFetch', subject: ['url'] },
  pidesk_browser_task: {
    activity: 'browser',
    subject: ['url'],
    actions: {
      open: 'browserOpen',
      listTabs: 'browserListTabs',
      getTab: 'browserSwitchTab',
      switchTab: 'browserSwitchTab',
      newTab: 'browserNewTab',
      closeTab: 'browserCloseTab',
      reset: 'browserReset',
      close: 'browserClose',
      goBack: 'browserBack',
      goForward: 'browserForward',
      snapshot: 'browserSnapshot',
      screenshot: 'browserScreenshot',
      fetch: 'browserFetch',
      execute: 'browserExecute',
      click: 'browserClick',
      hover: 'browserHover',
      setValue: 'browserSetValue',
      fill: 'browserFill',
      performSecondaryAction: 'browserSecondaryAction',
      clickAt: 'browserClickAt',
      drag: 'browserDrag',
      type: 'browserTypeText',
      typeText: 'browserTypeText',
      pressKey: 'browserPressKey',
      scroll: 'browserScroll',
      selectOption: 'browserSelectOption',
      handleDialog: 'browserHandleDialog',
      listWebTools: 'browserListWebTools',
      callWebTool: 'browserCallWebTool',
      handoff: 'browserHandoff',
    },
  },
  pidesk_set_ci_watch: { activity: 'ciWatch' },
  pidesk_schedule_list: { activity: 'scheduleList' },
  pidesk_schedule_manage: {
    activity: 'scheduleManage',
    subject: ['name'],
    actions: {
      create: 'scheduleCreate',
      update: 'scheduleUpdate',
      enable: 'scheduleEnable',
      disable: 'scheduleDisable',
      delete: 'scheduleDelete',
      run: 'scheduleRun',
    },
  },
  pidesk_persona_manage: {
    activity: 'personaManage',
    subject: ['name', 'id'],
    actions: {
      list: 'personaList',
      save_persona: 'personaSave',
      remove_persona: 'personaRemove',
      save_team: 'personaTeamSave',
      remove_team: 'personaTeamRemove',
    },
  },
  pidesk_customize_list: { activity: 'customizeList' },
  pidesk_customize_manage: {
    activity: 'customizeManage',
    subject: ['name', 'source'],
    actions: {
      create_skill: 'skillCreate',
      set_skill_disabled: 'skillToggle',
      save_connector: 'connectorSave',
      set_connector_enabled: 'connectorToggle',
      remove_connector: 'connectorRemove',
      install_plugin: 'pluginInstall',
      remove_plugin: 'pluginRemove',
    },
  },
  pidesk_plugin_create: { activity: 'pluginCreate', subject: ['title'] },
  pidesk_pet_list: { activity: 'petList' },
  pidesk_pet_manage: {
    activity: 'petSave',
    subject: ['label', 'id'],
    actions: { delete: 'petDelete' },
  },
  pidesk_settings_list: { activity: 'settingsList' },
  pidesk_settings_manage: { activity: 'settingsManage' },
  pidesk_project_manage: { activity: 'projectShow', actions: { update: 'projectUpdate' } },
  pidesk_bg_output: { activity: 'bgOutput' },
  pidesk_bg_kill: { activity: 'bgKill' },
  pidesk_goal_result: { activity: 'goalResult' },
};

export const desktopActivitySpec = (name: string) => (Object.hasOwn(specs, name) ? specs[name] : undefined);

export interface DesktopActivityDetails {
  title?: string;
  artifact?: { id: string; title: string };
}

/** Only retain fields used by the activity UI, not the complete tool result details. */
export function desktopActivityDetails(name: string, raw: unknown): DesktopActivityDetails | undefined {
  if (!raw || typeof raw !== 'object') return;
  if (name === ARTIFACT_MANAGE_TOOL && 'artifact' in raw) {
    const a = raw.artifact;
    if (
      a &&
      typeof a === 'object' &&
      'id' in a &&
      typeof a.id === 'string' &&
      ARTIFACT_ID_PATTERN.test(a.id) &&
      'title' in a &&
      typeof a.title === 'string'
    )
      return { artifact: { id: a.id, title: a.title } };
  }
  if ((name === READ_SESSION_TOOL || name === RENAME_SESSION_TOOL) && 'title' in raw && typeof raw.title === 'string')
    return { title: raw.title };
}
