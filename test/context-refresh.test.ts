// Context usage changes after every persisted message, including while a tool-using turn is still running.
import { describe, expect, it } from 'vitest';
import type { SessionMeta } from '../src/shared/protocol';
import { applyPiEvent, emptySession } from '../src/renderer/src/store/transcript';

const meta = { id: 's1', title: 'Main', kind: 'code', projectPath: '/p', cwd: '/p' } as SessionMeta;

describe('context stats refresh', () => {
  it.each(['user', 'assistant', 'toolResult'] as const)('asks for fresh stats after a %s message ends', (role) => {
    const s = emptySession(meta);
    const fx = applyPiEvent(
      s,
      {
        type: 'message_end',
        message: {
          role,
          content: [{ type: 'text', text: 'hello' }],
          timestamp: 1,
          ...(role === 'toolResult' ? { toolCallId: 'call-1', toolName: 'bash', isError: false } : {}),
        },
      },
      'normal',
    );
    expect(fx.refreshStats).toBe(true);
  });
});
