import type { SubagentStatus } from '../../types/subagent-types.ts';
import type { directSubagentRows } from './direct-subagents.ts';
import type { RoomTraceStep } from './room-trace-text.ts';

export type DirectAgent = ReturnType<typeof directSubagentRows>[number];
export type AgentTool = Extract<RoomTraceStep, { kind: 'tool' }>;

// Sending a follow-up or inspecting a child isn't a new assignment.
export function isSubagentStep(step: RoomTraceStep): boolean {
  if (step.kind !== 'tool' || step.name !== 'subagent') return false;
  const action = step.arguments?.action;
  return action === undefined || action === 'run' || action === 'spawn';
}

type Assignment = {
  name: string;
  agent?: DirectAgent;
  status?: SubagentStatus;
  startedAt?: number;
  endedAt?: number;
};

// A completed tool can include failed, stopped or still-queued children.
// Never infer a child's outcome from the tool status or its clipped stdout.
export function assignments(step: AgentTool, agents: readonly DirectAgent[], streaming: boolean): Assignment[] {
  if (step.subagents?.length) return step.subagents.map(report => {
    const agent = agents.find(item => item.child.key === report.key);
    const child = agent?.child;
    const sameRun = child && report.runId && report.runId === child.runId && report.status === child.status;
    const startedAt = sameRun ? child.startedAt : undefined;
    const endedAt = startedAt && child?.durationMs != null ? startedAt + child.durationMs : undefined;
    return { name: agent?.name || report.name, agent, status: report.status, startedAt, endedAt };
  });
  const args = step.arguments;
  const tasks = Array.isArray(args?.tasks) ? args.tasks : [args];
  return tasks.map(task => {
    const name = typeof task?.name === 'string' ? task.name.trim() : '';
    // While the tool is open there is no receipt yet. Require both the
    // original assignment and its explicit unique name in the same session.
    const text = task?.task || task?.message;
    if (streaming && step.status === 'running' && name && typeof text === 'string' && text.trim()) {
      const matches = agents.filter(item => item.child.name === name && item.child.task === text.trim());
      if (matches.length === 1) {
        const agent = matches[0];
        return { name, agent, status: agent.child.status, startedAt: agent.child.startedAt };
      }
    }
    return { name };
  });
}

export function assignmentEvents(rows: Assignment[]) {
  const events = rows.flatMap(row => {
    const outcome = { ...row, start: false, time: row.endedAt };
    return row.startedAt && row.endedAt && row.status && ['completed', 'stopped', 'failed'].includes(row.status)
      ? [{ ...row, start: true, time: row.startedAt }, outcome]
      : [outcome];
  });
  // Missing timestamps are common after a follow-up. Keep receipt order
  // rather than moving those children to the end of the timeline.
  return events.every(event => event.time != null) ? events.sort((a, b) => a.time! - b.time!) : events;
}
