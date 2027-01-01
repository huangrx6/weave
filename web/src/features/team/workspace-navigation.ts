import type { TeamThread, TeamThreadTab } from '../../types/team';
import type { SourceRef } from '../board/space/board-contract';

// The shell persists the original tab. Only the two meanings of its 'chat'
// route and the last real member belong here. Never persist a runtime child,
// message body, composer value, approval, or executable board intent.
export type WorkspaceLocation = { version: 1; rootId: string; memberId: string; view: 'member' | 'tasks' };
export const tasksKey = 'task-board';
const storageKey = (id: string) => 'studio.workspace.view.' + id;

export function validMember(root: TeamThread, candidate: TeamThread) {
  return candidate.workspace === root.workspace && candidate.parentThreadId === root.id &&
    candidate.roomId === root.roomId;
}

export function restoreWorkspaceLocation(root: TeamThread, children: readonly TeamThread[], raw: string | null) {
  const fallback: WorkspaceLocation = { version: 1, rootId: root.id, memberId: root.id, view: 'member' };
  if (!raw || root.parentThreadId) return fallback;
  try {
    const saved = JSON.parse(raw);
    if (saved?.version !== 1 || saved.rootId !== root.id || !['member', 'tasks'].includes(saved.view) ||
      typeof saved.memberId !== 'string' || !saved.memberId) return fallback;
    const member = children.find(child => child.id === saved.memberId && validMember(root, child));
    return { ...fallback, memberId: member?.id ?? root.id, view: saved.view as WorkspaceLocation['view'] };
  } catch { return fallback; }
}

export function readWorkspaceLocation(root: TeamThread, children: readonly TeamThread[]) {
  let raw = null;
  try { raw = localStorage.getItem(storageKey(root.id)); } catch { /* storage unavailable */ }
  return restoreWorkspaceLocation(root, children, raw);
}

export function lastWorkspaceMember(rootId: string, threads: readonly TeamThread[]) {
  const root = threads.find(t => t.id === rootId);
  return root ? readWorkspaceLocation(root, threads).memberId : rootId;
}

export function saveWorkspaceLocation(rootId: string, memberId: string, tasks: boolean) {
  const location: WorkspaceLocation = { version: 1, rootId, memberId, view: tasks ? 'tasks' : 'member' };
  try { localStorage.setItem(storageKey(rootId), JSON.stringify(location)); } catch { /* in-memory navigation still works */ }
}

export type ReadingTarget =
  | { view: 'source'; ref: SourceRef; action?: 'explain' }
  | { view: 'compare'; refs: SourceRef[] };

export type ReturnPoint = {
  rootId: string;
  tab: TeamThreadTab;
  memberId?: string;
  eventId?: string;
  boardId?: string;
  cardId?: string;
  focusId?: string;
  scrollTop?: number;
  blockId?: string;
  offset?: number;
};
export type ReadingEntry = { sequence: number; target: ReadingTarget; origin: ReturnPoint };
export type ReadingHistory = { entries: ReadingEntry[]; depth: number };
export const emptyReading: ReadingHistory = { entries: [], depth: 0 };

export function pushReading(history: ReadingHistory, entry: ReadingEntry): ReadingHistory {
  const { target, origin } = entry;
  if (!(target.view === 'compare' ? target.refs.length >= 2 && target.refs.every(validRef) : validRef(target.ref))) return history;
  function validRef(ref: SourceRef) {
    return ref.roomId === origin.rootId && !!ref.sourceId && !!ref.versionId;
  }
  return { entries: [...history.entries.slice(0, history.depth), entry], depth: history.depth + 1 };
}

// A resumed answer replaces the paused version at this depth.
export function continueReading(history: ReadingHistory, previous: number, sequence: number, ref: SourceRef): ReadingHistory {
  const entry = history.entries[history.depth - 1];
  if (!entry || entry.sequence !== previous || entry.target.view !== 'source' ||
      ref.roomId !== entry.origin.rootId || !ref.sourceId || !ref.versionId) return history;
  return pushReading({ ...history, depth: history.depth - 1 },
    { sequence, target: { view: 'source', ref }, origin: entry.origin });
}

// Removing a deleted source also drops every dependent forward entry. Never
// substitute the same ordinal from a refreshed transcript or comparison.
export function invalidateReading(history: ReadingHistory, sequence: number): ReadingHistory {
  const index = history.entries.findIndex(entry => entry.sequence === sequence);
  return index < 0 ? history : { entries: history.entries.slice(0, index), depth: Math.min(index, history.depth) };
}
