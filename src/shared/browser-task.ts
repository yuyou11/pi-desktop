import { Type, type Static } from 'typebox';
import { workspaceHttpUrl } from './workspace-web';

export const BROWSER_TASK_PARTITION = 'pi-browser-task-';
export const browserTaskPartition = (id: string) => `${BROWSER_TASK_PARTITION}${id}`;
const ID = Type.String({ minLength: 1, maxLength: 64 });
export const BrowserTaskCommand = Type.Union([
  Type.Object({ action: Type.Literal('open'), url: Type.String({ maxLength: 2048 }) }),
  Type.Object({ action: Type.Literal('snapshot'), tab: ID }),
  Type.Object({ action: Type.Literal('click'), tab: ID, ref: ID }),
  Type.Object({ action: Type.Literal('fill'), tab: ID, ref: ID, text: Type.String({ maxLength: 2000 }) }),
  Type.Object({
    action: Type.Literal('handoff'),
    tab: ID,
    instructions: Type.String({ minLength: 1, maxLength: 400 }),
  }),
  Type.Object({ action: Type.Literal('close'), tab: ID }),
]);
export type BrowserTaskCommand = Static<typeof BrowserTaskCommand>;
export type BrowserTaskDecision = 'approve' | 'resume' | 'cancel';
export interface BrowserTaskView {
  id: string;
  origin: string;
  url: string;
  phase: 'approval' | 'opening' | 'active' | 'paused';
  instructions?: string;
}
export interface BrowserTaskReply {
  tab: string;
  message: string;
  page?: unknown;
}

/** An explicitly approved local development origin, not the machine's general network. */
export function browserTaskUrl(input: string): URL | null {
  const url = workspaceHttpUrl(input);
  if (!url) return null;
  const parsed = new URL(url);
  return ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) && parsed.port ? parsed : null;
}
