import type { Entry } from '../define';
import { agent } from './agent';
import { actions } from './actions';
import { personas } from './personas';
import { pet } from './pet';
import { widgets } from './widgets';
import { git } from './git';
import { tools } from './tools';
import { workspace } from './workspace';
import { thread } from './thread';
import { desktopActivity } from './desktop-activity';
import { pages } from './pages';
import { scheduled } from './scheduled';
import { customize } from './customize';
import { remote } from './remote';
import { channels } from './channels';
import { deepseek } from './deepseek';
import { cherry } from './cherry';
import { models } from './models';
import { common } from './common';
import { composer } from './composer';
import { main } from './main';
import { settings } from './settings';
import { sidebar } from './sidebar';
import { web } from './web';
import { update } from './update';
import { privacy } from './privacy';
import { shortcuts } from './shortcuts';
import { knowledge } from './knowledge';
import { minutes } from './minutes';

/** Every message of the app, by dotted key; each area lives in its own file next to this one. */
export const MESSAGES = {
  ...agent,
  ...actions,
  ...personas,
  ...pet,
  ...widgets,
  ...git,
  ...tools,
  ...workspace,
  ...thread,
  ...desktopActivity,
  ...pages,
  ...scheduled,
  ...customize,
  ...remote,
  ...channels,
  ...deepseek,
  ...cherry,
  ...models,
  ...common,
  ...composer,
  ...main,
  ...settings,
  ...sidebar,
  ...web,
  ...update,
  ...privacy,
  ...shortcuts,
  ...knowledge,
  ...minutes,
} satisfies Record<string, Entry>;
export type MessageKey = keyof typeof MESSAGES;
