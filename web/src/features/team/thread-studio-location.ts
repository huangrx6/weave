import type { TeamThread, TeamThreadRuntimeLocation } from '../../types/team';

type ThreadLocation = Pick<TeamThread, 'workspace' | 'executionHostId' | 'worktreeId'> &
  Partial<Pick<TeamThread, 'roomId' | 'parentThreadId' | 'isolation'>>;

// The main process resolves these members through roomRoot and roomRecord.
// They borrow the verified room directory without owning its worktree ID.
export function usesRoomDirectory(thread: ThreadLocation) {
  return !thread.worktreeId && thread.isolation === 'workspace' && !!thread.roomId &&
    thread.roomId === thread.parentThreadId;
}
type StudioLocation =
  | {kind: 'remote'}
  | {kind: 'missing'}
  | {kind: 'project' | 'worktree'; cwd: string; branch?: string; pending?: boolean};

// Isolation is a preference for the next turn. Only a binding identifies a
// separate working directory now. Never substitute a project for a lost tree.
export function threadStudioLocation(thread: ThreadLocation, project: string,
  location?: TeamThreadRuntimeLocation | null): StudioLocation {
  if (thread.executionHostId && thread.executionHostId !== 'local') return {kind: 'remote'};
  if (!project || thread.workspace !== project || location?.hadMissingWorktree) return {kind: 'missing'};
  const shared = usesRoomDirectory(thread);
  if (shared && !location) return {kind: 'missing'};
  if (location?.kind === 'worktree') {
    if ((!thread.worktreeId && !shared) || !location.cwd || location.cwd === project) return {kind: 'missing'};
    return {kind: 'worktree', cwd: location.cwd, branch: location.branch};
  }
  if (thread.worktreeId || (location?.cwd && location.cwd !== project)) return {kind: 'missing'};
  // Non-Git projects can have no Git location at all.
  return {kind: 'project', cwd: project, branch: location?.branch, pending: location?.kind === 'worktree_pending'};
}
