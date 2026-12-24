import { useState } from 'react';
import { ChevronDown, Folder, GitBranch, Pencil } from 'lucide-react';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import { useToast } from '../../shared/ui/Toast';
import type { TeamThread, TeamThreadRuntimeLocation } from '../../types/team';
import type { ThreadHeaderSummary } from './thread-rounds';
import { copyTeamText } from './team-display';

export function ThreadIdentity({ thread, location, label, state, onFocus, onRename }: {
  thread: TeamThread;
  location?: TeamThreadRuntimeLocation | null;
  label: string;
  state: ThreadHeaderSummary | null;
  onFocus: () => void;
  onRename: () => void;
}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const toast = useToast();
  const kind = location?.kind || (thread.branchName ? 'worktree' : 'shared');
  const pending = kind === 'worktree_pending';
  const workspace = pending ? '下轮新建工作树' : kind === 'worktree' ? '线程工作树' : '主工作区';
  const branch = pending ? location?.baseBranch || thread.baseBranch : location?.branch || thread.branchName;
  const cwd = location?.cwd || thread.workspace;
  const hint = `线程 #${thread.seqNo} · ${workspace}`;
  const copy = async (value: string, name: string) => {
    if (await copyTeamText(value)) toast.info('已复制' + name);
    else toast.error('复制失败');
  };
  const items: MenuAction[] = [];
  if (branch) {
    const name = pending ? '基准分支名' : '分支名';
    items.push({ label: '复制' + name, description: branch, icon: GitBranch, run: () => void copy(branch, name) });
  }
  if (cwd) {
    const name = pending ? '主目录路径' : '工作目录路径';
    items.push({ label: '复制' + name, description: cwd, icon: Folder, run: () => void copy(cwd, name) });
  }
  items.push({ label: '重命名线程', icon: Pencil, dividerBefore: true, run: onRename });

  const status = <>
    {state?.tone === 'running' ? <LiveIndicatorGlyph /> : <span className="t2-status-pill-dot" aria-hidden="true" />}
    <span>{label}</span>
  </>;
  return <div className="t2-thread-identity t2-thread-status-pill" data-tone={state?.tone || 'pending'}>
    {state?.clickable && <button type="button" title={state.hint} onClick={onFocus}>{status}</button>}
    <button type="button" title={[hint, branch].filter(Boolean).join('\n')}
      aria-label={state?.clickable ? '线程信息' : label + ' · 线程信息'}
      aria-haspopup="menu" aria-expanded={!!anchor} onClick={event => setAnchor(anchor ? null : event.currentTarget)}>
      {!state?.clickable && status}
      <ChevronDown size={12} aria-hidden="true" />
    </button>
    {anchor && <ActionMenu anchor={anchor} placement="below" items={items} hint={hint} label="线程信息"
      className="t2-identity-menu" onClose={() => setAnchor(null)} />}
  </div>;
}
