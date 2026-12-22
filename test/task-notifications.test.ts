import { describe, expect, it } from 'vitest';
import { TASK_NOTIFICATION_TYPE, taskNotification, taskNotificationId } from '../src/shared/task-message';
import type { AgentMessage, SessionMeta, TaskUpdate } from '../src/shared/protocol';
import { applyPiEvent, emptySession, replay } from '../src/renderer/src/store/transcript';

const meta = { id: 's1', cwd: '/p', title: 'Main', kind: 'code' } as SessionMeta;

function notification(
  id: string,
  state: TaskUpdate['state'],
  { idInDetails = true }: { idInDetails?: boolean } = {},
): AgentMessage {
  return {
    role: 'custom',
    customType: TASK_NOTIFICATION_TYPE,
    content: `<task-notification id="${id}" status="${state}">\nstill running\nreport\n</task-notification>`,
    display: true,
    details: {
      title: 'Build',
      state,
      resumesAgent: state !== 'running',
      ...(idInDetails ? { id } : {}),
    },
  } as unknown as AgentMessage;
}

describe('task notification state', () => {
  it('reads the task id from details or from the model-facing envelope', () => {
    expect(taskNotification({ id: 't1', title: 'Build', state: 'running' })).toEqual({
      id: 't1',
      title: 'Build',
      state: 'running',
    });
    expect(taskNotification({ title: 'Build', state: 'done' })).toEqual({ title: 'Build', state: 'done' });
    expect(taskNotificationId('<task-notification id="bg-2" status="done">\nx\n</task-notification>')).toBe('bg-2');
  });

  it.each(['live', 'history'] as const)('settles an earlier running reminder when the task finishes (%s)', (mode) => {
    const s = emptySession(meta);
    const running = notification('bg-1', 'running');
    const other = notification('bg-2', 'running');
    const done = notification('bg-1', 'done', { idInDetails: false });
    if (mode === 'live') {
      for (const message of [running, other, done]) applyPiEvent(s, { type: 'message_end', message }, 'normal');
    } else {
      replay(s, [running, other, done], 'normal');
    }
    const tasks = s.items.filter((item) => item.kind === 'taskEvent');
    expect(tasks.map((item) => item.task?.state)).toEqual(['done', 'running', 'done']);
  });

  it.each(['done', 'err', 'stopped'] as const)('uses the final state for the earlier reminder (%s)', (state) => {
    const s = emptySession(meta);
    replay(s, [notification('bg-1', 'running'), notification('bg-1', state)], 'normal');
    const tasks = s.items.filter((item) => item.kind === 'taskEvent');
    expect(tasks.map((item) => item.task?.state)).toEqual([state, state]);
  });
});
