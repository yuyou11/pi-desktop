import type { ToolState } from '@/lib/tools';
import type { SessionView } from '@/store/types';

/** Every subagent of the session, newest first. Kept independent of the workspace UI. */
export function agentTools(s: SessionView): ToolState[] {
  const out: ToolState[] = [];
  for (const item of s.items)
    if (item.kind === 'group') for (const tool of item.tools) if (tool.kind === 'agent') out.push(tool);
  return out.reverse();
}

export const runningTasks = (s: SessionView) => agentTools(s).filter((tool) => tool.status === 'running');
