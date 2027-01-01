import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowUpRight, Ellipsis, Trash2 } from 'lucide-react';
import type { TeamThreadDiff } from '../../types/team';
import { ActionMenu } from '../../shared/ui/ActionMenu';
import { BranchIcon } from '../../shared/ui/studio-icons';
import { errorText } from '../../shared/lib/error-text';
import { isRemoteThread } from './remote-member';
import { ThreadTurnChanges } from './ThreadTurnChanges';
import { TeamThreadDiffView } from './TeamThreadDiffView';
import { threadIdentity, useThreadIdentityActions } from './ThreadIdentity';
import { summaryEdits } from './thread-summary';
import type { ThreadSummaryProps } from './ThreadSummary';

export function WorktreeChanges({ thread, active, changedFiles }: Pick<ThreadSummaryProps, 'thread' | 'changedFiles'> & { active: boolean }) {
  const [diff, setDiff] = useState<TeamThreadDiff | null>(null);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState('');
  const refresh = () => setRetry(value => value + 1);
  const { id, worktreeId, displayState } = thread;
  useEffect(() => {
    if (!active) return;
    let live = true;
    setError('');
    void window.piApi.teamThreadDiff(id).then(result => {
      if (!live) return;
      if (result.threadId !== id || result.worktreeId !== worktreeId) {
        throw Error('工作树已变化，请刷新后重新查看。');
      }
      setDiff(result);
    }).catch(cause => { if (live) setError(errorText(cause)); });
    return () => { live = false; };
  }, [id, worktreeId, changedFiles, displayState, active, retry]);
  if (error) return <div className="t2-diff-empty" role="alert">{error}
    <button type="button" className="secondary-button" onClick={refresh}>重试</button>
  </div>;
  return <TeamThreadDiffView thread={thread} diff={diff} loading={!diff}
    onRefreshDiff={refresh} onLocateReview={() => {}} />;
}

export function SharedChanges({ thread, detail, cwd, onOpenFile, transcript }:
  Pick<ThreadSummaryProps, 'thread' | 'detail' | 'cwd' | 'onOpenFile' | 'transcript'>) {
  const { turns } = useMemo(() => summaryEdits(thread, cwd, detail?.events ?? []), [thread, cwd, detail?.events]);
  return <div className="thread-summary-scroll" data-panel-content="">
    {turns.length ? turns.map(event => {
      const round = transcript.byId.get(event.id);
      const index = round ? transcript.rounds.indexOf(round) + 1 : event.turnNo;
      return <section key={event.id}>
        <h3>第 {index} 轮 · 编辑记录</h3>
        <ThreadTurnChanges event={event} cwd={cwd} onOpenFile={onOpenFile} />
      </section>;
    }) : <p role="status">当前对话暂无编辑记录</p>}
  </div>;
}

export function ThreadChangeToolbar({ thread, detail, active, onDiscard, onReview, children }:
  Pick<ThreadSummaryProps, 'thread' | 'detail' | 'onDiscard' | 'onReview'> & { active: boolean; children?: ReactNode }) {
  const identity = threadIdentity(thread, detail?.runtimeLocation);
  const actions = useThreadIdentityActions(identity);
  const [menu, setMenu] = useState<HTMLElement>();
  useEffect(() => { if (!active) setMenu(undefined); }, [active]);
  if (thread.worktreeId && onDiscard) actions.push({
    label: '放弃 Worktree 改动', icon: Trash2, destructive: true, dividerBefore: true, run: onDiscard,
  });
  return <div className="thread-summary-toolbar">
      <span data-overflow-hint="fields"><BranchIcon aria-hidden />
        <span data-hint-text="">{identity.branch || (thread.worktreeId ? '独立工作树' : '共享目录')}</span>
      </span>
      {children}
      {onReview && thread.worktreeId && <button type="button" className="text-button" onClick={() => onReview()}>
        完整验收<ArrowUpRight aria-hidden />
      </button>}
      {actions.length > 0 && <button type="button" className="icon-button" aria-haspopup="menu"
        aria-expanded={!!menu} aria-label="变更操作" onClick={e => setMenu(menu ? undefined : e.currentTarget)}>
        <Ellipsis aria-hidden />
      </button>}
      {active && menu && <ActionMenu anchor={menu} placement="below" label="变更操作" align="end" items={actions}
        onClose={() => setMenu(undefined)} />}
    </div>;
}

export function ThreadSummaryChanges(props: ThreadSummaryProps & { active: boolean }) {
  const { thread, active } = props;
  if (isRemoteThread(thread)) return <div className="t2-diff-empty">此成员没有本地变更。</div>;
  return <>
    <ThreadChangeToolbar {...props} />
    {thread.worktreeId ? <WorktreeChanges key={thread.id + ':' + thread.worktreeId}
      thread={thread} changedFiles={props.changedFiles} active={active} /> : <SharedChanges {...props} />}
  </>;
}
