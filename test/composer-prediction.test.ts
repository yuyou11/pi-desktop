import { describe, expect, it } from 'vitest';
import { addUiRequest, applyPiEvent, emptySession, resolveUi, settle } from '../src/renderer/src/store/transcript';
import { encodeCommandMessage } from '../src/shared/command-message';
import { encodePrEvent } from '../src/shared/pr-event';
import type { PiEvent, SessionMeta } from '../src/shared/protocol';
import { DEFAULT_SETTINGS } from '../src/shared/settings';
import { TASK_NOTIFICATION_TYPE } from '../src/shared/task-message';

function session() {
  const s = emptySession({ id: 's1', kind: 'code', cwd: '/repo' } as SessionMeta);
  const event = (ev: PiEvent) => applyPiEvent(s, ev, 'normal');
  const deliver = (text: string) => event({ type: 'message_end', message: { role: 'user', content: text } });
  const queue = (text: string, predictAfter = true) => {
    s.items.push({ kind: 'user', key: text, text, attachments: [], queued: true, predictAfter });
    s.pendingUser.push(text);
  };
  const end = (aborted = false) => event({ type: 'agent_settled', aborted }).suggestion;
  const start = () => event({ type: 'agent_start' });
  const launch = (toolName: string, background: boolean) =>
    event({ type: 'tool_execution_end', toolName, toolCallId: 'call', result: { details: { background } } });
  const report = (resumesAgent: boolean) =>
    event({
      type: 'message_end',
      message: { role: 'custom', customType: TASK_NOTIFICATION_TYPE, content: 'Finished', details: { resumesAgent } },
    });
  return { s, event, start, end, queue, deliver, launch, report };
}

describe('Composer input prediction', () => {
  it('defaults to the whole conversation', () => {
    expect(DEFAULT_SETTINGS.suggestionFullContext).toBe(true);
  });

  it('predicts only after delivery and actual settle, even if host status goes idle first', () => {
    const chat = session();
    chat.start();
    chat.queue('Review the changes');
    chat.deliver('Review the changes');
    expect(settle(chat.s, false, 'normal').suggestion).toBeUndefined();
    expect(chat.end()).toBe('predict');
    expect(chat.end()).toBe('clear');
  });

  it('does not predict after PR Bar commands, PR events, or prompts injected by other app features', () => {
    const chat = session();
    for (const command of ['commit', 'create-pr'] as const) {
      chat.start();
      const message = encodeCommandMessage(command, 'Perform the action');
      chat.queue(message, false);
      chat.deliver(message);
      expect(chat.end()).toBe('clear');
    }
    chat.start();
    chat.deliver(encodePrEvent({ kind: 'ci-fail', num: 1, url: '', summary: 'CI failed', instruction: 'Check CI' }));
    expect(chat.end()).toBe('clear');
    chat.start();
    chat.deliver('A scheduled prompt');
    expect(chat.end()).toBe('clear');
  });

  it.each(['pidesk_bg_shell', 'pidesk_task'])('skips only the user turn that starts a background %s', (tool) => {
    const chat = session();
    chat.start();
    chat.queue('Start the task');
    chat.deliver('Start the task');
    chat.launch(tool, true);
    expect(chat.end()).toBe('clear');

    chat.start();
    chat.queue('Review progress');
    chat.deliver('Review progress');
    expect(chat.end()).toBe('predict'); // The previous task need not finish before this reply.

    chat.start();
    chat.report(true);
    expect(chat.end()).toBe('clear'); // The old task is now waking the agent on its own.
  });

  it('allows a queued user follow-up once delivered, even if a prior turn launched a background task', () => {
    const chat = session();
    chat.start();
    chat.queue('Start the task');
    chat.deliver('Start the task');
    chat.launch('pidesk_bg_shell', true);
    chat.queue('Explain the next step');
    expect(chat.s.suggestionEligible).toBe(false);
    chat.deliver('Explain the next step');
    chat.report(false); // A passive result does not start a model turn.
    chat.launch('pidesk_task', false);
    expect(chat.end()).toBe('predict');
  });

  it.each(['Option A', 'Cancelled'])('skips a structured question after it is resolved (%s)', (reply) => {
    const chat = session();
    chat.start();
    chat.queue('Pick a design');
    chat.deliver('Pick a design');
    addUiRequest(
      chat.s,
      {
        id: 'question',
        kind: 'questions',
        toolCallId: 'call',
        title: 'Which design?',
        questions: [],
      },
      'normal',
    );
    resolveUi(chat.s, 'question', reply);
    expect(chat.end()).toBe('clear');

    chat.start();
    chat.queue('Compare the options again');
    chat.deliver('Compare the options again');
    chat.event({
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Would you prefer A or B?' }] },
    });
    expect(chat.end()).toBe('predict'); // A plain-text question can still get a suggestion.
  });

  it('does not predict when a completion wake-up takes over or the run is stopped', () => {
    const chat = session();
    chat.start();
    chat.queue('Explain the next step');
    chat.deliver('Explain the next step');
    chat.report(true);
    expect(chat.end()).toBe('clear');

    chat.start();
    chat.queue('Try again');
    chat.deliver('Try again');
    expect(chat.end(true)).toBe('clear');
  });
});
