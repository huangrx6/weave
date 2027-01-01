import type { TeamThread, TeamThreadDetail, TeamThreadEvent } from '../../types/team';

export function hasProjectMemory(thread: TeamThread) {
  if (thread.executionHostId !== 'local') return false;
  if (thread.roomId) return thread.roomId === thread.id || !!thread.botPresetId;
  return thread.kind === 'standalone' && !thread.parentThreadId && !!thread.botPresetId;
}

export function memoryDraftScope(thread: TeamThread) {
  return hasProjectMemory(thread)
    ? JSON.stringify([thread.workspace, thread.id, thread.botPresetId]) : undefined;
}

// Switching tabs or members can unmount the editor. Keep only the opt-out
// flag in this window, never the draft text or a persistent role preference.
const skips = new Map<string, { clear: () => void }>();
const listeners = new Set<() => void>();
export function subscribeMemoryDraft(update: () => void) {
  listeners.add(update);
  return () => { listeners.delete(update); };
}
export function memorySkip(scope?: string) {
  return scope ? skips.get(scope) : undefined;
}
export function skipMemoryOnce(scope: string) {
  const token = {
    clear() {
      // A slow send cannot consume a newer choice in a remounted editor.
      if (skips.get(scope) !== token) return;
      skips.delete(scope);
      listeners.forEach(update => update());
    },
  };
  skips.set(scope, token);
  listeners.forEach(update => update());
}

// Some jobs and decision replies use user_message for transport too.
// Only offer the original input, never a rendered prompt or a tool result.
export function canRememberQuestion(thread: TeamThread, event: TeamThreadEvent) {
  if (!hasProjectMemory(thread) || event.threadId !== thread.id || event.kind !== 'user_message') return false;
  const { roomTaskId, roomAssignment, automation, rework, steeredIntoAnswerEventId, queuedAfterAnswerEventId, launchMode } = event.payload;
  return !roomTaskId && !roomAssignment && !automation && !rework && launchMode !== 'autonomous'
    && !steeredIntoAnswerEventId && !queuedAfterAnswerEventId
    && !!event.content.trim() && !event.content.trimStart().startsWith('[回复提问]');
}

export function memorySuggestions(pending: TeamThreadDetail['memoryPending'], payload: TeamThreadEvent['payload']) {
  if (!pending?.length) return [];
  const sourceIds = new Set([payload.userEventId, ...(Array.isArray(payload.userEventIds) ? payload.userEventIds : [])]);
  return pending.filter(entry => sourceIds.has(entry.sourceEventId)).map(entry => entry.id);
}

// Never fall back to displaying today's text for an unversioned reference.
export function memoryReceipt({ memoryCount, memoryIds, memoryRevisions }: TeamThreadEvent['payload']) {
  if (typeof memoryCount !== 'number' || !Number.isSafeInteger(memoryCount) || memoryCount < 1) return;
  if (!Array.isArray(memoryIds) || memoryIds.length !== memoryCount || memoryIds.some(id => !id || typeof id !== 'string')
    || !Array.isArray(memoryRevisions) || memoryRevisions.length !== memoryCount
    || memoryRevisions.some(rev => !Number.isSafeInteger(rev) || rev < 1)) return { count: memoryCount };
  return { count: memoryCount, selection: { initialIds: memoryIds, initialRevisions: memoryRevisions } };
}
