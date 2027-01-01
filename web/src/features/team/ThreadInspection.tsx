import { ArrowLeft, ListChecks } from 'lucide-react';
import { useContext, type ComponentProps } from 'react';
import { SurfaceActiveContext, useSurfaceActive } from '../../shared/lib/surface-visibility';
import { LoadingState } from '../../shared/ui/LoadingState';
import { PanelScopeContext, usePanelNavigation } from '../../shared/ui/PanelDock';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import { BoardInspectionView } from './BoardInspection';
import { MemberTranscript, usePaneDetail } from './CollaborationPane';
import { turnRequestTarget } from './TeamTurnRequestsDialog';
import type { ThreadPanelState } from './ThreadPanels';
import { SharedChanges, WorktreeChanges } from './ThreadSummaryChanges';
import { inspectionSource, type Inspection } from './thread-inspection';
import { projectRounds } from './thread-rounds';
import { threadStudioLocation } from './thread-studio-location';

type BoardProps = ComponentProps<typeof BoardInspectionView>;
type Common = Pick<BoardProps, 'detail' | 'people' | 'onAsk'> & {
  panels: ThreadPanelState;
  owner: string;
  onOpenFile?: (path: string, cwd?: string) => void;
};

const titles = { task: '任务详情', deliveries: '交付记录', delivery: '自动交付', execution: '执行记录', diff: '变更' };

function Back({ name, onBack, onAsk }: { name: string; onBack: () => void; onAsk?: () => void }) {
  return <div className="thread-summary-toolbar">
    <button type="button" className="icon-button" aria-label="返回上一层" onClick={onBack}><ArrowLeft /></button>
    <span className="summary-text">{name}</span>
    {onAsk && <button type="button" className="text-button" onClick={onAsk}>问项目经理</button>}
  </div>;
}

export function ExecutionInspection({ detail, people, panels, owner, target, onBack, onOpenFile, onAsk }: Common & {
  target: Extract<Inspection, { threadId: string }>;
  onBack: () => void;
}) {
  const { threadId, batchId } = target;
  const active = useSurfaceActive();
  const source = inspectionSource(detail, threadId, batchId);
  const snapshot = usePaneDetail(threadId, detail.thread.workspace, active && !!source, source?.roomId);
  const item = snapshot.detail;
  const name = people.get(threadId)?.name || source?.name || titles[target.kind];
  const header = <Back name={name} onBack={onBack} onAsk={source && batchId ? () => onAsk(batchId, threadId) : undefined} />;
  if (!source || snapshot.failure || (item && !source.matches(item))) return <>
    {header}
    <div className="thread-summary-scroll" role="status">{snapshot.failure || '这条记录已不可用。'}
      {source && snapshot.failure && <button type="button" className="text-button" onClick={() => snapshot.refresh.current()}>重试</button>}
    </div>
  </>;
  if (!item) return <>{header}<LoadingState variant="section">读取记录</LoadingState></>;
  const { thread } = item;
  if (target.kind === 'diff') {
    const location = threadStudioLocation(thread, detail.thread.workspace, item.runtimeLocation);
    return <>{header}{thread.worktreeId
      ? <WorktreeChanges key={thread.worktreeId} thread={thread} active={active} changedFiles={thread.changedFiles} />
      : <SharedChanges thread={thread} detail={item} cwd={'cwd' in location ? location.cwd : ''}
          onOpenFile={onOpenFile} transcript={projectRounds(item.events)} />}</>;
  }
  const participants = new Map(people);
  if (!participants.has(threadId)) participants.set(threadId, { name, engineId: thread.engineId, avatarId: '' });
  if (batchId && thread.parentThreadId && !participants.has(thread.parentThreadId)) {
    participants.set(thread.parentThreadId, { name: '项目经理', engineId: detail.thread.engineId, avatarId: '' });
  }
  return <>{header}
    <MemberTranscript inspecting snapshot={snapshot} thread={thread} people={participants} panels={panels}
      active={active} onOpenFile={onOpenFile} onLeader={onBack}
      onInspectRequests={(event, current) => {
        const request = turnRequestTarget(event, current);
        if (request) panels.open(owner, 'turn', request);
      }}
      onOpenDiff={() => panels.inspect(owner, { ...target, kind: 'diff' }, true)} />
  </>;
}

export function ThreadInspection({ path, onClose, ...props }: Common &
  Pick<BoardProps, 'onRefresh' | 'onMember' | 'onPrepare' | 'onSummary'> & {
    path: Inspection[];
    onClose: () => void;
  }) {
  const { panels, owner } = props;
  const target = path[path.length - 1];
  const previous = path[path.length - 2];
  const scope = useContext(PanelScopeContext);
  const dock = usePanelNavigation();
  const label = '任务详情';
  const active = useSurfaceActive() && scope?.visible !== false && dock.activeLabel === label;
  const inspect = (next: Inspection) => panels.inspect(owner, next, true);
  const back = () => previous ? inspect(previous) : dock.setOpen?.(false);
  return <SideDrawer label={label} title={titles[target.kind]} layout="workspace" icon={ListChecks}
    className={'thread-summary is-' + (target.kind === 'diff' ? 'changes' : 'inspection')} onClose={onClose}>
    <SurfaceActiveContext.Provider value={active}>
      {'threadId' in target
        ? <ExecutionInspection key={target.threadId} {...props} target={target} onBack={back} />
        : <>
          {previous && <Back name={titles[previous.kind]} onBack={back} />}
          <BoardInspectionView {...props} target={target} onInspect={inspect}
            onOpen={(threadId, tab) => inspect({ kind: tab === 'diff' ? 'diff' : 'execution', threadId,
              batchId: target.kind === 'delivery' ? target.batchId : undefined })} />
        </>}
    </SurfaceActiveContext.Provider>
  </SideDrawer>;
}
