import { summarizeThreadError } from '../../features/team/thread-error.ts';
import type { TeamAttentionNeedsYouItem, TeamThread, TeamThreadDisplayState } from '../../types/team';
import { compactWorkspaceParent } from '../../shared/lib/workspace-path.ts';
import type { PiWorkspace } from '../../types/workspace';

export const boardLabels: Record<TeamThreadDisplayState, string> = {
  pending: '待启动', running: '进行中', needs_you: '待处理', ready: '待审阅', settled: '已完成',
};

const priority = { needs_you: 0, running: 1, ready: 2, pending: 3, settled: 4 };

export function compareBoards(a: TeamThread, b: TeamThread) {
  return priority[a.displayState] - priority[b.displayState] || b.updatedAt - a.updatedAt;
}

export function shortPath(cwd: string) {
  const parts = cwd.split(/[/\\]/).filter(Boolean);
  return parts.length > 2 ? '…/' + parts.slice(-2).join('/') : cwd;
}

export function isRoom(board: TeamThread) {
  return !!board.roomId && board.roomId === board.id;
}

export function projectRecordLabel(board: TeamThread) {
  if (isRoom(board)) return '工作空间';
  if (board.deliveryOrigin) return '交付记录';
  if (board.groupReview) return '计划组';
  // Never infer delivery from autoAdvance, role names or permissions.
  if (board.kind === 'orchestrator') return '协作组';
  if (board.kind === 'standalone' && board.executionHostId && board.executionHostId !== 'local') return '远程执行';
  return '对话';
}

export function projectContentsLabel(boards: readonly TeamThread[]) {
  const rooms = boards.filter(isRoom).length;
  const conversations = boards.filter(board => projectRecordLabel(board) === '对话').length;
  const others = boards.length - rooms - conversations;
  return [rooms && rooms + ' 个工作空间', conversations && conversations + ' 个对话', others && others + ' 条其他记录']
    .filter(Boolean).join(' · ') || '暂无工作空间';
}

export function galleryState(board: TeamThread) {
  if (board.displayState === 'ready') {
    if (isRoom(board) && board.internalSubstate === 'draft') return 'draft';
    if (board.internalSubstate === 'answered') return isRoom(board) ? 'idle' : 'answered';
  }
  return board.displayState;
}

export function boardStatusLabel(board: TeamThread, substateLabels: Record<string, string>) {
  const state = galleryState(board);
  if (state === 'draft') return '未开始';
  if (state === 'idle') return '空闲';
  if (board.roomId && board.internalSubstate === 'waiting_task' && state === 'ready') return '待命';
  return substateLabels[board.internalSubstate] || boardLabels[board.displayState];
}

export function indexBoards(threads: readonly TeamThread[]) {
  const projects = new Map<string, TeamThread[]>();
  const children = new Map<string, TeamThread[]>();
  const deliveries = new Map<string, TeamThread[]>();
  for (const board of threads) {
    const map = board.deliveryOrigin ? deliveries : board.parentThreadId ? children : projects;
    const key = board.deliveryOrigin?.roomId || board.parentThreadId || board.workspace;
    const list = map.get(key) ?? [];
    list.push(board);
    map.set(key, list);
  }
  for (const list of projects.values()) {
    // Only project the room's activity for navigation. Never overwrite the leader's actual state.
    list.forEach((root, index) => {
      if (!isRoom(root) || root.displayState === 'settled') return;
      const members = [...(children.get(root.id) ?? []), ...(deliveries.get(root.id) ?? [])];
      if (!members.length) return;
      let activity = root;
      let updatedAt = root.updatedAt;
      for (const member of members) {
        updatedAt = Math.max(updatedAt, member.updatedAt);
        if (member.displayState === 'needs_you' ||
            (member.displayState === 'running' && activity.displayState !== 'needs_you') ||
            (galleryState(activity) === 'draft' && member.displayState === 'ready' && member.internalSubstate === 'answered')) {
          activity = member;
        }
      }
      if (activity.displayState === root.displayState && galleryState(root) !== 'draft') activity = root;
      list[index] = { ...root, updatedAt, displayState: activity.displayState,
        internalSubstate: activity === root || activity.displayState === 'ready' ? activity.internalSubstate : '' };
    });
    list.sort(compareBoards);
  }
  return { projects, children, deliveries };
}

// Sidebar counts and project rows share the same visible workspaces and root boards.
export function groupProjects(workspaces: PiWorkspace[], threads: TeamThread[]) {
  const { projects } = indexBoards(threads);
  const names = new Map<string, number>();
  for (const { name } of workspaces) names.set(name, (names.get(name) ?? 0) + 1);
  const all = workspaces.map(ws => {
    const boards = projects.get(ws.cwd) || [];
    let running = 0, needsYou = 0, updatedAt = 0;
    for (const board of boards) {
      if (board.displayState === 'running') running++;
      if (board.displayState === 'needs_you') needsYou++;
      updatedAt = Math.max(updatedAt, board.updatedAt);
    }
    const parent = (names.get(ws.name) ?? 0) > 1 ? compactWorkspaceParent(ws.cwd, ws.name, workspaces) : '';
    return { ws, boards, running, needsYou, updatedAt, parent };
  });
  return {
    all,
    needs_you: all.filter(row => row.needsYou > 0),
    running: all.filter(row => row.running > 0),
  };
}

export type ProjectGroups = ReturnType<typeof groupProjects>;
export type ProjectFilter = keyof ProjectGroups;

/** The overview shows project cards only. Status filters also link to matching root boards. */
export function recentProjectBoards(groups: ProjectGroups, filter: ProjectFilter) {
  if (filter === 'all') return [];
  return groups[filter].flatMap(({ ws, boards, parent }) => boards
    .filter(board => board.displayState === filter)
    .map(board => ({ ws, parent, board })))
    .sort((a, b) => b.board.updatedAt - a.board.updatedAt)
    .slice(0, 5);
}

export function searchMatches(query: string, ...terms: string[]) {
  const text = terms.join(' ').toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every(part => text.includes(part));
}

export type GallerySortMode = 'updated' | 'created' | 'name' | 'status' | 'manual';
export type GallerySortDir = 'desc' | 'asc';

export function sortGalleryBoards(
  boards: readonly TeamThread[],
  mode: GallerySortMode,
  dir: GallerySortDir = 'desc',
  manualOrder: readonly string[] = [],
): TeamThread[] {
  const list = boards.slice();
  if (mode === 'status') return list.sort(compareBoards);
  if (mode === 'manual') {
    const rank = new Map(manualOrder.map((id, i) => [id, i]));
    return list.sort((a, b) => {
      const ra = rank.get(a.id);
      const rb = rank.get(b.id);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return 1;
      if (rb !== undefined) return -1;
      return b.updatedAt - a.updatedAt;
    });
  }
  const sign = dir === 'asc' ? 1 : -1;
  if (mode === 'updated') {
    return list.sort((a, b) => sign * ((a.updatedAt - b.updatedAt) || (a.createdAt - b.createdAt)));
  }
  if (mode === 'created') {
    return list.sort((a, b) => sign * ((a.createdAt - b.createdAt) || (a.seqNo - b.seqNo)));
  }
  return list.sort((a, b) => sign * a.title.localeCompare(b.title, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }));
}

export function reorderBoardIds(
  currentVisibleIds: readonly string[],
  existingOrder: readonly string[],
  dragId: string,
  targetId: string,
): string[] {
  if (!dragId || !targetId || dragId === targetId) return existingOrder.slice();
  const merged = [...currentVisibleIds];
  const seen = new Set(merged);
  for (const id of existingOrder) {
    if (!seen.has(id)) {
      seen.add(id);
      merged.push(id);
    }
  }
  const from = merged.indexOf(dragId);
  const to = merged.indexOf(targetId);
  if (from < 0 || to < 0) return merged;
  merged.splice(from, 1);
  merged.splice(to, 0, dragId);
  return merged;
}

// Permission payloads stay in the decision view.
type AttentionPreview = { kind: 'escalation' | 'plan_proposal'; text: string };
export type AttentionPreviews = ReadonlyMap<string, AttentionPreview>;

export function attentionPreviews(items: readonly TeamAttentionNeedsYouItem[]) {
  const previews = new Map<string, AttentionPreview>();
  for (const item of items) {
    if (item.kind !== 'escalation' && item.kind !== 'plan_proposal') continue;
    const text = item.content?.trim().split('\n', 1)[0];
    if (!text) continue;
    const prior = previews.get(item.threadId);
    if (!prior || (item.kind === 'escalation' && prior.kind === 'plan_proposal')) {
      previews.set(item.threadId, { kind: item.kind, text: text.slice(0, 180) });
    }
  }
  return previews;
}

export function boardPreview(board: TeamThread, previews: AttentionPreviews) {
  if (board.displayState === 'needs_you') {
    const preview = previews.get(board.id);
    if (preview) return preview.text;
    if (board.lastError) return summarizeThreadError(board.lastError);
  }
  const description = board.description !== board.title ? board.description?.trim() : '';
  return (board.displayState !== 'running' && board.resultEnvelope?.summary?.trim()) || description || board.title;
}

// Older task titles can be a truncated copy of the first message.
export function galleryPreview(board: TeamThread, previews: AttentionPreviews) {
  const text = boardPreview(board, previews).replace(/\s+/g, ' ').trim();
  const title = board.title.replace(/\s+/g, ' ').trim();
  if (text === title) return '';
  const prefix = title.replace(/(?:…+|\.{3})$/, '').trimEnd();
  if (!prefix || !text.startsWith(prefix)) return text;
  const rest = text.slice(prefix.length);
  if (title !== prefix || /^[\s:：·、，,。]/.test(rest)) {
    return rest.replace(/^[\s:：·、，,。]+/, '');
  }
  return text;
}
