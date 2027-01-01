import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type LucideIcon, ArrowDown, ArrowLeft, ArrowUp, Check, CornerDownLeft, Folder, Search, X } from 'lucide-react';
import { compactWorkspaceParent } from '../../shared/lib/workspace-path';
import { useModalDialog } from '../../shared/ui/useModalDialog';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import type { PiWorkspace } from '../layout/app-types';
import type { TeamThread } from '../../types/team';
import { SUBSTATE_LABEL } from '../../features/team/team-display';
import type { SpatialLocation, SpatialRoute } from './spatial-types';
import { boardStatusLabel, compareBoards, indexBoards, isRoom, projectRecordLabel, searchMatches, shortPath } from './boards';
import { CommandPalette } from './CommandPalette';
import type { PaletteItem } from './command-palette';

export type SwitchMode = 'search' | 'projects' | 'railProjects' | 'boards' | 'createRoom';
export type LocationLink = {
  id: string; label: string; icon: LucideIcon; group?: string; active?: boolean; select: () => void;
};

type DrawerProps = {
  mode: SwitchMode;
  route: SpatialLocation;
  workspaces: PiWorkspace[];
  threads: TeamThread[];
  onClose: () => void;
  onNavigate: (route: SpatialRoute) => void;
  paletteItems?: readonly PaletteItem[];
};

const prompts: Record<SwitchMode, string> = {
  search: '搜索项目或工作空间',
  projects: '切换项目',
  railProjects: '切换项目',
  createRoom: '选择新工作空间所属的项目',
  boards: '搜索当前项目的工作空间',
};

export function SpatialQuickDrawer(props: DrawerProps) {
  if (props.mode === 'search' && props.paletteItems) {
    return <CommandPalette items={props.paletteItems} onClose={props.onClose} />;
  }
  return <SearchResults {...props} />;
}

function SearchResults({ mode, route, workspaces, threads, onClose, onNavigate }: DrawerProps) {
  const { dialogRef, onKeyDown } = useModalDialog();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const searching = !!query.trim();
  const contextual = mode !== 'search';
  const parent: SpatialRoute = mode === 'boards' && route.level === 'board'
    ? { level: 'project', cwd: route.cwd } : { level: 'desktop' };
  const projects = mode === 'boards' ? [] : workspaces.filter(ws => searchMatches(query, ws.cwd, ws.name));
  const sources = useMemo(() => {
    if (mode === 'projects' || mode === 'railProjects' || mode === 'createRoom') return [];
    if (mode === 'boards') return route.level === 'board' ? indexBoards(threads).projects.get(route.cwd) || [] : [];
    return threads;
  }, [mode, route, threads]);
  const boards = sources.filter(t => {
    if (mode !== 'boards' && !searching && (t.deliveryOrigin || t.parentThreadId || t.displayState === 'settled')) return false;
    return searchMatches(query, t.title, t.workspace, '#' + t.seqNo, t.branchName, t.description, projectRecordLabel(t));
  }).sort(compareBoards);
  const visible = searching || mode === 'boards' ? boards : boards.slice(0, 8);
  const total = visible.length + projects.length;
  const initialIndex = (() => {
    if (route.level === 'board') {
      const bi = visible.findIndex(t => t.id === route.threadId);
      if (bi >= 0) return bi;
    }
    if ('cwd' in route) {
      const pi = projects.findIndex(ws => ws.cwd === route.cwd);
      if (pi >= 0) return visible.length + pi;
    }
    return 0;
  })();
  const [index, setIndex] = useState(initialIndex);
  const current = Math.min(index, total - 1);
  const go = (next: SpatialRoute) => { onClose(); onNavigate(next); };
  const open = (position: number) => {
    const board = visible[position];
    const project = projects[position - visible.length];
    if (board && route.level === 'board' && route.threadId === board.id) onClose();
    else if (board) go({ level: 'board', cwd: board.workspace, threadId: board.id, tab: 'chat' });
    else if (project) go({ level: 'project', cwd: project.cwd, ...(mode === 'createRoom' && { createRoom: true }) });
  };
  useEffect(() => {
    dialogRef.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [current, query, dialogRef]);

  const row = (i: number, active: boolean) => ({
    className: 'dialog-list-row',
    id: 'spatial-choice-' + i,
    role: 'option' as const,
    'aria-selected': i === current,
    'data-current': active || undefined,
    onClick: () => open(i),
    onMouseMove: () => setIndex(i),
    tabIndex: -1,
  });

  return <dialog ref={dialogRef} aria-label={prompts[mode]} className="spatial-drawer" data-switch={contextual ? mode : undefined}
    onKeyDown={onKeyDown} onCancel={onClose} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="spatial-drawer-inner">
      <div className="spatial-drawer-search">
        <Search aria-hidden="true" />
        <input className="field-inner" ref={inputRef} autoFocus role="combobox" aria-controls="spatial-results" aria-expanded="true" aria-label={prompts[mode]}
          aria-activedescendant={current >= 0 ? 'spatial-choice-' + current : undefined}
          placeholder={prompts[mode]} value={query} onChange={e => { setQuery(e.target.value); setIndex(0); }}
          onKeyDown={e => {
            if (isComposingKey(e.nativeEvent) || !total) return;
            if (e.key === 'Enter') { e.preventDefault(); open(current); }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setIndex((current + (e.key === 'ArrowDown' ? 1 : -1) + total) % total);
            }
          }} />
        {query && (
          <button type="button" className="icon-button is-compact" aria-label="清空搜索"
            onClick={() => { setQuery(''); setIndex(0); inputRef.current?.focus(); }}>
            <X aria-hidden="true" />
          </button>
        )}
      </div>
      <div id="spatial-results" role="listbox" aria-label="切换目标" className="spatial-drawer-list"
        data-scrollable={(mode === 'boards' ? sources.length : workspaces.length) > 6 || undefined}>
        {!!visible.length && <div role="group" aria-label="工作空间与对话">
          <h3>{visible.every(isRoom) ? '工作空间' : visible.some(isRoom) ? '工作空间与历史记录' : '历史记录'} · {visible.length}</h3>
          {visible.map((t, i) => {
            const isCurrent = route.level === 'board' && t.id === route.threadId;
            const state = t.internalSubstate === 'answered' || t.internalSubstate === 'draft' ? 'settled' : t.displayState;
            const statusLabel = boardStatusLabel(t, SUBSTATE_LABEL);
            const wsName = workspaces.find(w => w.cwd === t.workspace)?.name || shortPath(t.workspace);
            return (
              <button key={t.id} type="button" data-overflow-hint="" {...row(i, isCurrent)}>
                {state === 'running'
                  ? <LiveIndicatorGlyph />
                  : <i className="spatial-state-dot" data-state={state} aria-hidden="true" />}
                <span className="spatial-drawer-row-inline">
                  <strong className="dialog-row-title" data-hint-text="">{t.title}</strong>
                  {mode !== 'boards' && <small className="spatial-drawer-path-inline dialog-row-meta" data-hint-text="">{wsName}</small>}
                  <span className="spatial-drawer-seq">#{t.seqNo}</span>
                </span>
                <span className="spatial-drawer-status dialog-row-meta" data-state={state}>{statusLabel}</span>
                {isCurrent && <Check size={14} className="spatial-current" aria-label={'当前' + projectRecordLabel(t)} />}
              </button>
            );
          })}
        </div>}
        {!!projects.length && <div role="group" aria-label="项目">
          <h3>项目 · {projects.length}</h3>
          {projects.map((ws, i) => {
            const isCurrent = 'cwd' in route && ws.cwd === route.cwd;
            const parentHint = compactWorkspaceParent(ws.cwd, ws.name, workspaces);
            return (
              <button key={ws.cwd} type="button" aria-description={ws.cwd} data-overflow-hint="" {...row(i + visible.length, isCurrent)}>
                <Folder size={14} aria-hidden="true" />
                <span className="spatial-drawer-row-inline">
                  <strong className="dialog-row-title" data-hint-text="">{ws.name}</strong>
                  {parentHint && <small className="spatial-drawer-path-inline dialog-row-meta" data-hint-text="">{parentHint}</small>}
                </span>
                {isCurrent && <Check size={14} className="spatial-current" aria-label="当前项目" />}
              </button>
            );
          })}
        </div>}
        {!total && <p role="status">{mode === 'boards'
          ? (searching ? '没有匹配的工作空间或对话' : '当前项目还没有工作空间')
          : mode === 'search' ? (searching ? '没有匹配的项目或工作空间' : '还没有可切换的项目或工作空间')
            : (searching ? '没有匹配的项目' : '还没有项目')}</p>}
      </div>
      <footer className="spatial-drawer-footer dialog-frame-footer">
        {contextual && route.level !== 'desktop' ? (
          <div className="dialog-footer-start">
            <button type="button" className="spatial-drawer-up dialog-text-action" onClick={() => go(parent)}>
              <ArrowLeft size={14} />{parent.level === 'project' ? '返回项目' : '返回项目空间'}
            </button>
          </div>
        ) : <>
          <span className="spatial-drawer-help dialog-footer-start"><ArrowUp size={13} /><ArrowDown size={13} />选择 <CornerDownLeft size={13} />打开</span>
          <kbd>Esc</kbd>关闭
        </>}
      </footer>
    </div>
  </dialog>;
}
