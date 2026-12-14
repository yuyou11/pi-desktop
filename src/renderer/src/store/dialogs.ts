// Promise-based dialogs: `await dialogs.prompt(...)` from anywhere, rendered by <DialogHost/>.
import { create } from 'zustand';
import type { ChatImportChatSummary, ChatImportSource } from '@shared/chat-import';
import type { SessionMeta } from '@shared/protocol';

export type DialogSpec =
  | {
      kind: 'prompt';
      title: string;
      value: string;
      placeholder?: string;
      action?: string;
      resolve: (v: string | null) => void;
    }
  | {
      kind: 'confirm';
      title: string;
      body: string;
      action: string;
      destructive?: boolean;
      resolve: (v: boolean) => void;
    }
  | { kind: 'choose'; title: string; options: { label: string; hint?: string }[]; resolve: (v: number | null) => void }
  | {
      kind: 'chatImport';
      source: ChatImportSource;
      /** The picked archive or database file. */
      path: string;
      account: string | null;
      chats: ChatImportChatSummary[];
      resolve: (v: SessionMeta[] | null) => void;
    };

export const useDialogs = create<{ current: DialogSpec | null }>(() => ({ current: null }));

function open<T>(spec: (resolve: (v: T) => void) => DialogSpec) {
  return new Promise<T>((resolve) => {
    useDialogs.setState({
      current: spec((v) => {
        useDialogs.setState({ current: null });
        resolve(v);
      }),
    });
  });
}

export const dialogs = {
  prompt: (title: string, value = '', opts: { placeholder?: string; action?: string } = {}) =>
    open<string | null>((resolve) => ({ kind: 'prompt', title, value, ...opts, resolve })),
  confirm: (title: string, body: string, action = 'OK', destructive = false) =>
    open<boolean>((resolve) => ({ kind: 'confirm', title, body, action, destructive, resolve })),
  choose: (title: string, options: { label: string; hint?: string }[]) =>
    open<number | null>((resolve) => ({ kind: 'choose', title, options, resolve })),
  /** Pick which conversations of an export to import; the dialog imports them and resolves the new sessions. */
  chatImport: (
    source: ChatImportSource,
    path: string,
    summary: { account: string | null; chats: ChatImportChatSummary[] },
  ) =>
    open<SessionMeta[] | null>((resolve) => ({
      kind: 'chatImport',
      source,
      path,
      account: summary.account,
      chats: summary.chats,
      resolve,
    })),
};
