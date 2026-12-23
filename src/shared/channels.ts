// IM channels: instead of another desktop driving this one over HTTP, a chat app does. The host opens a
// long connection to the channel (Telegram long polling, a QQ bot gateway), reads commands from allowed
// chats, and drives the same sessions the window does. Shared so the settings page and the host agree.
import type { MessageKey } from './i18n';

/** Settings order: the two domestic apps people already have on their phone first, then Telegram. */
export const CHANNEL_IDS = ['weixin', 'qq', 'telegram'] as const;
export type ChannelId = (typeof CHANNEL_IDS)[number];

export const CHANNEL_LABEL: Record<ChannelId, MessageKey> = {
  telegram: 'im.telegram',
  qq: 'im.qq',
  weixin: 'im.weixin',
};
/** WeChat ClawBot binds by scanning a QR instead of pasting a credential. */
export const CHANNEL_LOGIN: Record<ChannelId, 'token' | 'qr'> = { telegram: 'token', qq: 'token', weixin: 'qr' };

export interface ChannelConfig {
  /** Off closes the connection and stops answering. */
  enabled: boolean;
  /** Telegram: the bot token. QQ: `appId:secret` from the bot's own page. */
  token: string;
  /** Chats allowed to command the agent (numeric id, `c2c:<openid>`, `group:<id>` or @username); empty denies everyone. */
  allow: string[];
  /** Folder a new session from this channel runs in; null leaves it to the chat's `/workspace` or the newest session. */
  workplace: string | null;
}

export interface ChannelsConfig {
  telegram: ChannelConfig;
  qq: ChannelConfig;
  weixin: ChannelConfig;
}

export type ChannelLinkState = 'off' | 'starting' | 'ready' | 'error';

/** A ClawBot login: the token to poll about, and the page showing the QR to scan. */
export interface WeixinLogin {
  qrcode: string;
  /** A WeChat-hosted page that renders the QR; it has no static image to inline. */
  url: string;
}
export interface WeixinStatus {
  status: string;
  token?: string;
}

export interface ChannelRuntime {
  state: ChannelLinkState;
  /** Who the bot is, once the connection is up. */
  bot?: string;
  error?: string;
  /** How many chats have sent something since the connection came up. */
  chats: number;
  /** Last chat that reached it, so the user can copy the id into the allow list. */
  lastChat?: string;
}

export interface ChannelsState {
  config: ChannelsConfig;
  runtime: Record<ChannelId, ChannelRuntime>;
}

export const EMPTY_CHANNELS_CONFIG: ChannelsConfig = {
  weixin: { enabled: false, token: '', allow: [], workplace: null },
  qq: { enabled: false, token: '', allow: [], workplace: null },
  telegram: { enabled: false, token: '', allow: [], workplace: null },
};

export const EMPTY_CHANNEL_RUNTIME: Record<ChannelId, ChannelRuntime> = {
  weixin: { state: 'off', chats: 0 },
  qq: { state: 'off', chats: 0 },
  telegram: { state: 'off', chats: 0 },
};

/** One command every channel accepts: the syntax stays language-neutral, the prose is localized. */
export interface ImCommandHelp {
  syntax: string;
  description: MessageKey;
}

/** The chat commands, in help order; the settings page and the bot's `/help` share this one list. */
export const IM_COMMAND_HELP = [
  { syntax: '/new [title]', description: 'im.cmd.new' },
  { syntax: '/sessionlist [--all] [--limit N]', description: 'im.cmd.sessionlist' },
  { syntax: '/session <number|id>', description: 'im.cmd.session' },
  { syntax: '/workspace [number|path]', description: 'im.cmd.workplace' },
  { syntax: '/workplacelist', description: 'im.cmd.workplacelist' },
  { syntax: '/permission [number|id]', description: 'im.cmd.permission' },
  { syntax: '/permissionlist', description: 'im.cmd.permissionlist' },
  { syntax: '/persona [number|id|none]', description: 'im.cmd.persona' },
  { syntax: '/personalist', description: 'im.cmd.personalist' },
  { syntax: '/mcp [number]', description: 'im.cmd.mcp' },
  { syntax: '/status', description: 'im.cmd.status' },
  { syntax: '/pending', description: 'im.cmd.pending' },
  { syntax: 'yes | no | <answer> (or /yes | /no)', description: 'im.cmd.answer' },
  { syntax: '/stop', description: 'im.cmd.stop' },
  { syntax: '/force <message>', description: 'im.cmd.force' },
  { syntax: '/help', description: 'im.cmd.help' },
  { syntax: 'text', description: 'im.cmd.prompt' },
] as const satisfies readonly ImCommandHelp[];

/** A chat may be listed by its id or by @username, so a renamed handle keeps working either way. */
export function chatAllowed(allow: readonly string[], chat: { id: string; username?: string }): boolean {
  if (!allow.length) return false;
  const wanted = new Set(allow.map((entry) => entry.trim().toLowerCase()).filter(Boolean));
  return wanted.has(chat.id.toLowerCase()) || (!!chat.username && wanted.has(`@${chat.username.toLowerCase()}`));
}
