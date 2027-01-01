import { compactWorkspaceParent } from '../../shared/lib/workspace-path.ts';
import type { TeamThread, TeamThreadDisplayState } from '../../types/team.ts';
import type { PiWorkspace } from '../../types/workspace.ts';
import { boardStatusLabel, compareBoards, indexBoards, isRoom, projectContentsLabel, projectRecordLabel, shortPath } from './boards.ts';
import type { CapabilitiesTab, SpatialLocation } from './spatial-types.ts';

export type ConcretePaletteScope = 'boards' | 'projects' | 'actions' | 'spaces' | 'settings';
export type PaletteScope = 'all' | ConcretePaletteScope | 'features';

export const PALETTE_SCOPES: ReadonlyArray<{ id: PaletteScope; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'boards', label: '工作空间' },
  { id: 'projects', label: '项目' },
  { id: 'actions', label: '操作' },
  { id: 'spaces', label: '空间与能力' },
  { id: 'settings', label: '设置' },
  { id: 'features', label: '功能目录' },
];

export type PaletteBadgeTone = TeamThreadDisplayState | 'accent';

export type PaletteActionEntry = {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  badge?: string;
  badgeTone?: PaletteBadgeTone;
  shortcut?: readonly string[];
  themeLabel?: string;
  ask?: (prompt: string) => void;
  keywords?: readonly string[];
  iconKey: string;
  current?: boolean;
  featured?: boolean;
  select: () => void;
};

export type PaletteItem = PaletteActionEntry & {
  scope: ConcretePaletteScope;
  seqNo?: number;
  searchOnly?: boolean;
  spaceKind?: 'capability' | 'draft';
  recent?: boolean;
  inProject?: boolean;
  boardState?: TeamThreadDisplayState;
};

export type PaletteCapabilityEntry = {
  tab: CapabilitiesTab;
  pageId: string;
  groupLabel: string;
  label: string;
  description: string;
  iconKey: string;
  active?: boolean;
  keywords: readonly string[];
  select: () => void;
};

export type PaletteSettingsEntry = {
  id: string;
  group: string;
  label: string;
  description: string;
  keywords: readonly string[];
  active?: boolean;
  select: () => void;
};

export type PaletteScratchDraft = {
  id: string;
  title?: string | null;
  active?: boolean;
  select: () => void;
};

export type BuildPaletteInput = {
  route: SpatialLocation;
  workspaces: readonly PiWorkspace[];
  threads: readonly TeamThread[];
  substateLabels?: Record<string, string>;
  recentBoardId?: string;
  contextActions?: readonly PaletteActionEntry[];
  globalActions?: readonly PaletteActionEntry[];
  spaceEntries?: readonly PaletteActionEntry[];
  capabilities?: readonly PaletteCapabilityEntry[];
  scratchDrafts?: readonly PaletteScratchDraft[];
  settings?: readonly PaletteSettingsEntry[];
  onOpenBoard: (cwd: string, threadId: string) => void;
  onOpenProject: (cwd: string) => void;
};

const SCOPE_BASE_ORDER: Record<ConcretePaletteScope, number> = {
  actions: 0,
  boards: 1,
  projects: 2,
  spaces: 3,
  settings: 4,
};

export function buildCommandPaletteItems(input: BuildPaletteInput): PaletteItem[] {
  const {
    route,
    workspaces,
    threads,
    substateLabels = {},
    recentBoardId,
    contextActions = [],
    globalActions = [],
    spaceEntries = [],
    capabilities = [],
    scratchDrafts = [],
    settings = [],
    onOpenBoard,
    onOpenProject,
  } = input;

  const items: PaletteItem[] = [];
  const wsNameMap = new Map(workspaces.map(ws => [ws.cwd, ws.name]));
  const { projects, children, deliveries } = indexBoards(threads);

  for (const entry of contextActions) {
    items.push({
      ...entry,
      scope: 'actions',
      featured: entry.featured ?? true,
    });
  }

  for (const entry of globalActions) {
    items.push({
      ...entry,
      scope: 'actions',
    });
  }

  const sortedThreads = [...projects.values(), ...children.values(), ...deliveries.values()].flat().sort(compareBoards);
  for (const t of sortedThreads) {
    const isCurrent = route.level === 'board' && route.threadId === t.id;
    const state: TeamThreadDisplayState = t.internalSubstate === 'answered' ? 'settled' : t.displayState;
    const statusLabel = boardStatusLabel(t, substateLabels);
    const wsName = wsNameMap.get(t.workspace) || shortPath(t.workspace);
    const isChild = Boolean(t.parentThreadId);
    const kind = projectRecordLabel(t);
    const recent = recentBoardId === t.id;
    const isActive = !isChild && !t.deliveryOrigin && state !== 'settled';
    items.push({
      id: `board:${t.id}`,
      scope: 'boards',
      group: t.deliveryOrigin ? '交付记录' : isChild ? '成员对话' : kind !== '对话' ? kind : isActive ? '活跃对话' : '已完成对话',
      title: t.title,
      subtitle: wsName,
      badge: statusLabel,
      badgeTone: state,
      seqNo: t.seqNo,
      current: isCurrent,
      featured: isActive || recent,
      recent,
      inProject: 'cwd' in route && route.cwd === t.workspace,
      searchOnly: isChild || !!t.deliveryOrigin,
      boardState: state,
      iconKey: 'board',
      keywords: [
        wsName,
        t.workspace,
        `#${t.seqNo}`,
        String(t.seqNo),
        t.branchName || '',
        t.description || '',
        statusLabel,
        kind,
        '对话',
        'board',
        ...(isRoom(t) ? ['工作空间', '房间', 'room'] : []),
        ...(recent ? ['继续', '最近', 'resume', 'recent'] : []),
      ].filter(Boolean),
      select: () => onOpenBoard(t.workspace, t.id),
    });
  }

  for (const ws of workspaces) {
    const isCurrent = 'cwd' in route && route.cwd === ws.cwd;
    const parentHint = compactWorkspaceParent(ws.cwd, ws.name, workspaces as PiWorkspace[]);
    const boards = projects.get(ws.cwd) || [];
    const needsYou = boards.filter(board => board.displayState === 'needs_you').length;
    const running = boards.filter(board => board.displayState === 'running').length;
    const subtitle = parentHint || shortPath(ws.cwd);
    let badge: string | undefined;
    let badgeTone: PaletteBadgeTone | undefined;
    if (needsYou) {
      badge = `待处理 ${needsYou}`;
      badgeTone = 'needs_you';
    } else if (running) {
      badge = `运行中 ${running}`;
      badgeTone = 'running';
    } else if (boards.length) {
      badge = projectContentsLabel(boards);
    }
    items.push({
      id: `project:${ws.cwd}`,
      scope: 'projects',
      group: '项目',
      title: ws.name,
      subtitle,
      badge,
      badgeTone,
      current: isCurrent,
      featured: true,
      iconKey: 'project',
      keywords: [ws.cwd, parentHint, '项目', '工作区', 'project', 'workspace'].filter(Boolean),
      select: () => onOpenProject(ws.cwd),
    });
  }

  for (const entry of spaceEntries) {
    items.push({
      ...entry,
      scope: 'spaces',
    });
  }

  for (const cap of capabilities) {
    items.push({
      id: `cap:${cap.tab}:${cap.pageId}`,
      scope: 'spaces',
      spaceKind: 'capability',
      group: `能力中心 · ${cap.groupLabel}`,
      title: cap.label,
      subtitle: cap.description,
      current: cap.active,
      iconKey: cap.iconKey,
      keywords: [...cap.keywords, cap.groupLabel, '能力中心', 'capabilities'],
      select: cap.select,
    });
  }

  for (const draft of scratchDrafts) {
    const title = draft.title?.trim() || '未命名草稿';
    items.push({
      id: `scratch:${draft.id}`,
      scope: 'spaces',
      group: '聊天历史',
      spaceKind: 'draft',
      title,
      subtitle: '聊天记录',
      current: draft.active,
      iconKey: 'scratch-history',
      keywords: [title, '聊天空间', '临时对话', '草稿', 'scratchpad', 'temporary'],
      select: draft.select,
    });
  }

  for (const page of settings) {
    items.push({
      id: `settings:${page.id}`,
      scope: 'settings',
      group: `系统设置 · ${page.group}`,
      title: page.label,
      subtitle: page.description,
      current: page.active,
      iconKey: `settings:${page.id}`,
      keywords: [...page.keywords, page.group, '设置', '系统设置', 'settings', page.id],
      select: page.select,
    });
  }

  return items;
}

export function tokenizePaletteQuery(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function scoreItem(item: PaletteItem, tokens: readonly string[]): number {
  const title = item.title.toLowerCase();
  const subtitle = (item.subtitle || '').toLowerCase();
  const group = item.group.toLowerCase();
  const seq = item.seqNo != null ? `#${item.seqNo}` : '';
  const keywords = (item.keywords || []).map(k => k.toLowerCase());
  const fullQuery = tokens.join(' ');

  let score = 0;
  for (const token of tokens) {
    let tokenScore = 0;
    if (title === token) tokenScore = Math.max(tokenScore, 130);
    else if (title.startsWith(token)) tokenScore = Math.max(tokenScore, 92);
    else if (title.includes(token)) tokenScore = Math.max(tokenScore, 64);

    if (seq && (seq === token || String(item.seqNo) === token)) {
      tokenScore = Math.max(tokenScore, seq === token ? 160 : 84);
    }

    if (subtitle.startsWith(token)) tokenScore = Math.max(tokenScore, 44);
    else if (subtitle.includes(token)) tokenScore = Math.max(tokenScore, 34);

    if (group.includes(token)) tokenScore = Math.max(tokenScore, 26);

    for (const kw of keywords) {
      if (kw === token) tokenScore = Math.max(tokenScore, 54);
      else if (kw.startsWith(token)) tokenScore = Math.max(tokenScore, 40);
      else if (kw.includes(token)) tokenScore = Math.max(tokenScore, 24);
    }

    if (tokenScore === 0) return -1;
    score += tokenScore;
  }

  if (tokens.length > 1) {
    if (title === fullQuery) score += 80;
    else if (title.startsWith(fullQuery)) score += 40;
    else if (title.includes(fullQuery)) score += 20;
  }

  if (item.inProject) score += 4;
  if (item.featured) score += 6;
  if (item.boardState === 'needs_you') score += 8;
  else if (item.boardState === 'running') score += 5;

  return score;
}

function inScope(item: PaletteItem, scope: PaletteScope) {
  if (scope === 'features') {
    return item.scope === 'actions' || item.scope === 'settings' || (item.scope === 'spaces' && item.spaceKind !== 'draft');
  }
  return scope === 'all' || item.scope === scope;
}

// Keep a group's commands together even when different providers append them separately.
function groupCommands(items: PaletteItem[]) {
  const groups = new Map<string, PaletteItem[]>();
  for (const item of items) {
    const group = groups.get(item.group);
    if (group) group.push(item);
    else groups.set(item.group, [item]);
  }
  return [...groups.values()].flat();
}

export function filterCommandPaletteItems(
  items: readonly PaletteItem[],
  query: string,
  scope: PaletteScope = 'all',
): PaletteItem[] {
  const tokens = tokenizePaletteQuery(query);

  if (tokens.length === 0) {
    if (scope !== 'all') {
      const rows = items.filter(item => inScope(item, scope) && !item.searchOnly);
      // Lead with capabilities that do not appear among the overview shortcuts.
      if (scope === 'features') {
        rows.sort((a, b) => Number(b.spaceKind === 'capability') - Number(a.spaceKind === 'capability'));
      }
      return scope === 'actions' || scope === 'features' ? groupCommands(rows) : rows;
    }
    // Keep a single page of suggestions. Every other target stays available by scope or search.
    const available = items.filter(item => item.featured && !item.current && !item.searchOnly);
    const boards = available.filter(item => item.scope === 'boards')
      .sort((a, b) => Number(!!b.inProject) - Number(!!a.inProject) || Number(!!b.recent) - Number(!!a.recent))
      .slice(0, 3);
    const work = [...boards, ...available.filter(item => item.scope === 'projects')].slice(0, 4);
    const actions = available.filter(item => item.scope === 'actions');
    const shortcuts = work.length ? actions : [...actions, ...available.filter(item => item.scope === 'spaces')];
    return [...work, ...shortcuts.slice(0, work.length ? 3 : 6)];
  }

  const scored: { item: PaletteItem; score: number; index: number }[] = [];
  items.forEach((item, index) => {
    if (!inScope(item, scope)) return;
    const score = scoreItem(item, tokens);
    if (score >= 0) scored.push({ item, score, index });
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const scopeDiff = SCOPE_BASE_ORDER[a.item.scope] - SCOPE_BASE_ORDER[b.item.scope];
    if (scopeDiff !== 0) return scopeDiff;
    return a.index - b.index;
  });

  return scored.map(entry => entry.item);
}

export type PaletteRow = Omit<PaletteItem, 'select'> & (
  { select: () => void } | { openThemes: true }
);

/** Keep direct search hits executable. Only the overview folds theme choices into a single row. */
export function commandPaletteRows(
  items: readonly PaletteItem[], query: string, scope: PaletteScope, page?: 'themes',
): PaletteRow[] {
  const text = query.trim();
  if (page === 'themes') {
    const choices = items.filter(item => item.themeLabel).map(item => ({ ...item, title: item.themeLabel! }));
    return filterCommandPaletteItems(choices, text, 'actions');
  }

  const matches = filterCommandPaletteItems(items, text, scope);
  if (scope !== 'all' || (text && matches.length)) return matches;
  const assistant = items.find(item => item.ask);
  if (text) {
    const ask = assistant?.ask;
    if (!assistant || !ask) return [];
    return [{ ...assistant, id: 'ask', title: '问问 Weave', subtitle: text, shortcut: undefined, select: () => ask(text) }];
  }

  const work = matches.filter(item => item.scope === 'boards' || item.scope === 'projects');
  const actions = matches.filter(item => item.scope === 'actions' || item.scope === 'spaces');
  const themes = items.filter(item => item.themeLabel);
  const recommended: PaletteRow[] = [];
  if (assistant) recommended.push({ ...assistant, title: '问问 Weave', subtitle: '聊天空间' });
  const slots = (work.length ? 3 : 6) - recommended.length - (themes.length ? 1 : 0);
  recommended.push(...actions.filter(item => item !== assistant).slice(0, slots));
  const rows: PaletteRow[] = [...recommended, ...work];
  if (themes.length) rows.push({
    id: 'themes', title: '切换主题', scope: 'actions', group: '外观', iconKey: 'theme',
    badge: themes.find(item => item.current)?.themeLabel, openThemes: true,
  });
  return rows;
}

export type HighlightSegment = { text: string; match: boolean };

export function splitMatchSegments(text: string, query: string): HighlightSegment[] {
  const tokens = tokenizePaletteQuery(query);
  if (!text || tokens.length === 0) return [{ text, match: false }];

  const lower = text.toLowerCase();
  const ranges: [number, number][] = [];
  for (const token of tokens) {
    let pos = 0;
    while (pos < lower.length) {
      const idx = lower.indexOf(token, pos);
      if (idx < 0) break;
      ranges.push([idx, idx + token.length]);
      pos = idx + token.length;
    }
  }
  if (ranges.length === 0) return [{ text, match: false }];

  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: [number, number][] = [];
  for (const [start, end] of ranges) {
    const prev = merged[merged.length - 1];
    if (prev && start <= prev[1]) {
      prev[1] = Math.max(prev[1], end);
    } else {
      merged.push([start, end]);
    }
  }

  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) segments.push({ text: text.slice(cursor, start), match: false });
    segments.push({ text: text.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), match: false });
  return segments;
}
