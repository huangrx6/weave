import type { TeamThread } from '../../types/team';
import { validMember } from '../../features/team/workspace-navigation.ts';
import { isKeyboardFocusNavKey, menuFocusIndex } from '../../shared/lib/keyboard-navigation.ts';
import { readCachedNavigation } from '../layout/navigation-persistence.ts';

export type CapabilitiesTab =
  | 'plugins'
  | 'plans'
  | 'hosts'
  | 'mobile';

export type SpatialRoute =
  | { level: 'desktop' }
  | { level: 'project'; cwd: string; tab?: 'code'; terminalRequest?: number; createRoom?: true }
  | { level: 'board'; cwd: string; threadId: string; tab?: 'board' | 'chat' | 'code' | 'diff'; terminalRequest?: number }
  | { level: 'scratchpad' }
  | { level: 'capabilities'; tab: CapabilitiesTab };

export type BoardRoute = Extract<SpatialRoute, { level: 'board' }>;

// Leave modified arrows to history even at the beginning or end of its stack.
export function boardTabIndex(event: KeyboardEvent, current: number, size: number) {
  if (current < 0 || event.defaultPrevented || event.shiftKey || !isKeyboardFocusNavKey(event)) return null;
  const key = event.key === 'ArrowRight' ? 'ArrowDown' : event.key === 'ArrowLeft' ? 'ArrowUp' : event.key;
  return menuFocusIndex(key, current, size, true);
}

export function threadForRoute(route: BoardRoute, threads: readonly TeamThread[]) {
  return threads.find(t => t.id === route.threadId && t.workspace === route.cwd);
}

// Look through a worker's execution root in one step. An older member
// snapshot may not carry the root's navigation hint. Never trust a child's
// hint on its own or switch to a different workspace to make it fit.
function conversationOwner(thread: TeamThread, threads: readonly TeamThread[]) {
  const root = thread.parentThreadId ? threads.find(t => validMember(t, thread)) : thread;
  if (!root || root.parentThreadId) return;
  const origin = root.deliveryOrigin;
  if (thread.deliveryOrigin && (thread.deliveryOrigin.roomId !== origin?.roomId ||
    thread.deliveryOrigin.batchId !== origin?.batchId)) return;
  if (!origin) return { owner: root };
  if (!origin.batchId || root.roomId || root.kind !== 'orchestrator') return;
  const room = threads.find(t => t.id === origin.roomId && t.workspace === root.workspace);
  if (!room || room.parentThreadId || room.id !== room.roomId || room.deliveryOrigin) return;
  return { owner: room, batchId: origin.batchId };
}

// Navigation history persists the room. Keep the exact execution target as
// a one-shot panel request, independent from the selected room member.
export function threadConversationRequest(route: SpatialRoute, id: string | undefined, threads: readonly TeamThread[]) {
  if (id === undefined || route.level !== 'board' || (route.tab && route.tab !== 'chat') || route.terminalRequest) return;
  if (!id) return { id };
  const thread = threadForRoute({ ...route, threadId: id }, threads);
  // A brand-new workspace can be selected before the index refreshes.
  if (!thread) return id === route.threadId ? { id } : undefined;
  const target = conversationOwner(thread, threads);
  if (target?.owner.id !== route.threadId) return;
  return target.batchId ? { id, deliveryBatchId: target.batchId } : { id };
}

// Resolve old links, search hits and inbox destinations through the same
// ownership check. A worktree, diff or terminal still belongs to its worker.
export function threadDestination(route: SpatialRoute, threads: readonly TeamThread[]): SpatialRoute {
  if (route.level !== 'board') return route;
  const thread = threadForRoute(route, threads);
  if (!thread) return { level: 'project', cwd: route.cwd };
  if (route.tab === 'code' || route.tab === 'diff' || route.terminalRequest) return route;
  const target = conversationOwner(thread, threads);
  if (!target) return { level: 'project', cwd: route.cwd };
  const { owner, batchId } = target;
  if (batchId || (route.tab === 'board' && owner.roomId !== owner.id)) {
    return { ...route, threadId: owner.id, tab: 'chat' };
  }
  return owner === thread ? route : { ...route, threadId: owner.id };
}

// Settings uses its own controller and is never persisted as a project route.
export type SpatialLocation = SpatialRoute | { level: 'settings' };

export type SpatialHistoryState = {
  entries: SpatialLocation[];
  index: number;
};

export const SPATIAL_NAV_STORAGE_KEY = 'pi-studio:spatial-nav:v2';
export const SPATIAL_LAST_BOARD_STORAGE_KEY = 'pi-studio:spatial-last-board:v1';
const MAX_SPATIAL_HISTORY = 40;

export function sameSpatialLocation(a?: SpatialLocation | null, b?: SpatialLocation | null): boolean {
  if (!a || !b || a.level !== b.level) return false;
  if (a.level === 'project' && b.level === 'project') return a.cwd === b.cwd && a.tab === b.tab;
  if (a.level === 'board' && b.level === 'board') {
    return a.cwd === b.cwd && a.threadId === b.threadId && (a.tab || 'chat') === (b.tab || 'chat');
  }
  if (a.level === 'capabilities' && b.level === 'capabilities') return a.tab === b.tab;
  return true;
}

export function pushSpatialHistory(state: SpatialHistoryState, next: SpatialLocation): SpatialHistoryState {
  const current = state.entries[state.index];
  if (sameSpatialLocation(current, next)) return state;
  const trimmed = state.entries.slice(0, state.index + 1);
  trimmed.push(next);
  if (trimmed.length > MAX_SPATIAL_HISTORY) {
    const excess = trimmed.length - MAX_SPATIAL_HISTORY;
    return { entries: trimmed.slice(excess), index: trimmed.length - excess - 1 };
  }
  return { entries: trimmed, index: trimmed.length - 1 };
}

export function stepSpatialHistory(
  state: SpatialHistoryState,
  delta: -1 | 1,
): { next: SpatialLocation | null; state: SpatialHistoryState } {
  const targetIndex = state.index + delta;
  if (targetIndex < 0 || targetIndex >= state.entries.length) {
    return { next: null, state };
  }
  return {
    next: state.entries[targetIndex],
    state: { ...state, index: targetIndex },
  };
}

// Older clients stored the terminal as a conversation tab. Translate it once,
// keeping the action out of navigation history and future restores.
export function boardView(tab: unknown): Pick<BoardRoute, 'tab' | 'terminalRequest'> {
  if (tab === 'terminal') return { tab: 'code', terminalRequest: 1 };
  return { tab: tab === 'board' || tab === 'code' || tab === 'diff' ? tab : 'chat' };
}

export function spatialDestination<T extends SpatialRoute>(target: T): T {
  if (!('terminalRequest' in target) && !('createRoom' in target)) return target;
  const route = { ...target };
  if ('terminalRequest' in route) delete route.terminalRequest;
  if (route.level === 'project') delete route.createRoom;
  return route;
}

export function readLastBoardRoute(): BoardRoute | null {
  try {
    const raw = window.localStorage.getItem(SPATIAL_LAST_BOARD_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      parsed
      && parsed.level === 'board'
      && typeof parsed.cwd === 'string' && parsed.cwd
      && typeof parsed.threadId === 'string' && parsed.threadId
    ) {
      return { level: 'board', cwd: parsed.cwd, threadId: parsed.threadId, ...boardView(parsed.tab) };
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

export function writeLastBoardRoute(route: BoardRoute | null): void {
  try {
    if (!route) window.localStorage.removeItem(SPATIAL_LAST_BOARD_STORAGE_KEY);
    else window.localStorage.setItem(SPATIAL_LAST_BOARD_STORAGE_KEY, JSON.stringify(spatialDestination(route)));
  } catch {
    // Ignore storage quota errors
  }
}

export function readSpatialRoute(): SpatialRoute {
  try {
    const raw = window.localStorage.getItem(SPATIAL_NAV_STORAGE_KEY);
    if (!raw) {
      // Before the spatial shell, Team stored an explicit launch page or
      // thread. Never override a newer spatial route or replay a prompt.
      const { section, teamRoute } = readCachedNavigation(window.localStorage);
      if (section === 'team' && teamRoute.view !== 'members' && teamRoute.cwd) {
        const { cwd } = teamRoute;
        if (teamRoute.view === 'thread') return { level: 'board', cwd, threadId: teamRoute.threadId, ...boardView(teamRoute.tab) };
        return teamRoute.view === 'new' ? { level: 'project', cwd, createRoom: true } : { level: 'project', cwd };
      }
      return { level: 'desktop' };
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return { level: 'desktop' };
    if (parsed.level === 'project' && typeof parsed.cwd === 'string' && parsed.cwd) {
      return parsed.tab === 'code' ? { level: 'project', cwd: parsed.cwd, tab: 'code' } : { level: 'project', cwd: parsed.cwd };
    }
    if (
      parsed.level === 'board'
      && typeof parsed.cwd === 'string' && parsed.cwd
      && typeof parsed.threadId === 'string' && parsed.threadId
    ) {
      return { level: 'board', cwd: parsed.cwd, threadId: parsed.threadId, ...boardView(parsed.tab) };
    }
    if (parsed.level === 'scratchpad') return { level: 'scratchpad' };
    if (parsed.level === 'capabilities') {
      const tab = parsed.tab === 'plugins' || parsed.tab === 'plans' || parsed.tab === 'hosts' || parsed.tab === 'mobile'
        ? parsed.tab
        : 'plugins';
      return { level: 'capabilities', tab };
    }
  } catch {
    // Ignore storage read errors
  }
  return { level: 'desktop' };
}

export function writeSpatialRoute(route: SpatialRoute): void {
  try {
    window.localStorage.setItem(SPATIAL_NAV_STORAGE_KEY, JSON.stringify(spatialDestination(route)));
  } catch {
    // Ignore storage quota errors
  }
}
