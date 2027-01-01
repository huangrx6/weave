import type { SubagentChild, SubagentTranscript } from '../../types/subagent-types.ts';
import type { TeamThreadDetail, TeamThreadDisplayState } from '../../types/team.ts';

export function threadSubagentSessions(detail: TeamThreadDetail) {
  const { thread, events } = detail;
  if (thread.engineId !== 'pi-studio' || thread.executionHostId !== 'local') return [];
  const ids = new Set<string>();
  if (thread.durableConversationId) ids.add(thread.durableConversationId);
  let hasTurn = false;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.threadId !== thread.id || event.kind !== 'agent_turn') continue;
    hasTurn = true;
    const id = event.payload?.engineSessionId;
    if (typeof id === 'string' && id.trim()) ids.add(id.trim());
  }
  if (hasTurn && !ids.size) ids.add('team-task-' + thread.id);
  return [...ids];
}

const states: Record<SubagentChild['status'], TeamThreadDisplayState> = {
  pending: 'pending', queued: 'pending', running: 'running',
  waiting: 'needs_you', paused: 'needs_you', failed: 'needs_you',
  completed: 'settled', stopped: 'settled',
};

export function directSessionIds(ids: string[]) {
  return [...new Set(ids.map(id => id.trim()).filter(Boolean))];
}

/** Keep explicitly opened history when the live tail slides. A Durable entry
 * can project several messages. Neither its id alone nor a time is an anchor. */
export function refreshChildTranscript(previous: SubagentTranscript | null, page: SubagentTranscript) {
  if (!previous || previous.child.key !== page.child.key || previous.child.runId !== page.child.runId
      || !page.hasMore || !page.messages.length) return page;
  const first = page.messages[0];
  if (first.sourceIndex == null) return page;
  const overlap = previous.messages.findIndex(message =>
    message.sourceIndex === first.sourceIndex && (message.sourceOffset ?? 0) === (first.sourceOffset ?? 0));
  // A gap can appear after a hidden window resumes. Never present it as continuous.
  if (overlap <= 0) return page;
  return {
    ...page, messages: [...previous.messages.slice(0, overlap), ...page.messages],
    messageStart: previous.messageStart, hasMore: previous.hasMore, nextCursor: previous.nextCursor,
  };
}

// A thread may span several Durable sessions after a branch or context change.
// Restrict every render to the current session set, even before effects have run.
export function directSubagentRows(ids: string[], sessions: ReadonlyMap<string, SubagentChild[]>) {
  return ids.flatMap(sessionId => (sessions.get(sessionId) || []).map(child => ({
    id: `pi-subagent:${sessionId}:${child.key}`,
    engineId: 'pi-studio',
    sessionId, child,
    name: child.name?.trim() || (child.agent !== 'subagent' && child.agent?.trim()) || `子智能体 ${child.index + 1}`,
    state: states[child.status],
  })));
}
