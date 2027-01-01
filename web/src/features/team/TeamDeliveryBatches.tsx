import { useState } from 'react';
import { guardDecisionClick } from '../../shared/lib/decision-click';
import { errorText } from '../../shared/lib/error-text';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { DetailDialog, DetailHeader } from '../../shared/ui/DetailDialog';
import type { TeamDeliveryBatch, TeamDeliveryDraft, TeamThreadTab } from '../../types/team';
import { deliveryGoalTitle } from './thread-task-board';
import './styles/team-delivery-batches.css';

type Actions = {
  onAsk: (batchId: string, threadId?: string) => void;
  onOpen: (threadId: string, tab?: TeamThreadTab) => void;
  onRefresh: () => Promise<void>;
  onPrepare: (draft: TeamDeliveryDraft) => void;
};

const stages = {
  planning: '经理规划中', executing: '执行中', integrating: '集成中', verifying: '验证中', reviewing: '独立审查中',
  merging: '正在核对交付结果', checking: '正在核对交付结果', delivered: '已合入本地',
  cancelled: '已取消', manual: '已转人工',
};
const states = { pending: '待执行', running: '执行中', needs_you: '待处理', ready: '已完成', settled: '已结束' };

export function deliveryStageLabel({ stage, reworks }: TeamDeliveryBatch) {
  return stage === 'executing' && reworks?.length ? '第 ' + reworks.length + ' 次返工中' : stages[stage];
}

function DeliveryBatch({ batch, onOpen, onRefresh, onPrepare, onAsk }: Actions & {
  batch: TeamDeliveryBatch;
}) {
  const { roomId, batchId, stage, receipt, candidate, goal, scope, acceptanceCriteria, materialIds } = batch;
  const [pending, setPending] = useState<'cancel' | 'check' | 'patch'>();
  const [error, setError] = useState('');
  const [patch, setPatch] = useState<{ commit: string; text: string }>();
  const confirmation = useActionConfirmation();
  const checking = stage === 'merging' || stage === 'checking' || !!batch.pendingCommit;
  const prepare = stage === 'manual' || stage === 'cancelled';
  const reviewer = batch.roles.find(role => role.roleKind === 'reviewer')?.name;
  const leader = batch.roles.find(role => role.roleKind === 'lead')?.name;

  async function run(action: 'cancel' | 'check' | 'patch') {
    if (pending) return;
    if (action === 'cancel' && !await confirmation.confirm({
      title: '取消本批自动交付？', tone: 'danger', confirmLabel: '确认取消', cancelLabel: '继续执行',
      description: `将撤销「${goal}」的自动交付授权并停止本批任务，保留已有改动。如果已开始合入 ${batch.branch}，系统会核对结果并保留已合入的提交。`,
    })) return;
    setPending(action);
    setError('');
    try {
      if (action === 'patch') {
        const result = await window.piApi.teamDeliveryGet(roomId, batchId);
        if (!candidate || result.roomId !== roomId || result.batchId !== batchId ||
          result.candidate !== candidate || !result.patch) throw new Error('无法读取本批送审版本，请核对执行记录。');
        setPatch({ commit: candidate, text: result.patch });
      } else {
        if (action === 'cancel') await window.piApi.teamDeliveryCancel(roomId, batchId);
        else await window.piApi.teamDeliveryReconcile(roomId, batchId);
        await onRefresh();
      }
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPending(undefined);
    }
  }

  return <>
    <section className="team-delivery-batch panel-stack" data-batch-id={batchId} data-stage={stage} aria-label="自动交付详情">
      <div className="panel-block">
        <header className="board-inspection-heading">
          <h3>{deliveryGoalTitle(goal)}</h3>
          <span role="status">{deliveryStageLabel(batch)}</span>
        </header>
        <div className="team-delivery-target">
          <code>{receipt?.branch || batch.branch}</code>
          <code title={receipt?.sha || batch.head}>{(receipt?.sha || batch.head).slice(0, 10)}</code>
          {(stage === 'planning' || stage === 'integrating') && <span>{leader}</span>}
          {stage === 'reviewing' && <span>{reviewer}</span>}
          {stage === 'verifying' && <code>{batch.verifyCommand}</code>}
        </div>
        {batch.reason && batch.reason !== stages[stage] && <p className="team-delivery-reason">{batch.reason}</p>}
        <details className="team-delivery-rework">
          <summary>交付目标与验收要求</summary>
          <p>{goal}</p>
          <p>范围 · {scope === '.' ? '整个仓库' : scope}</p>
          <p>{acceptanceCriteria}</p>
          <p>验证命令 · <code>{batch.verifyCommand}</code></p>
        </details>
        {batch.reworks?.map(({ titles, reason }, index) => <details key={index} className="team-delivery-rework"
          open={stage === 'executing' && index === (batch.reworks?.length ?? 0) - 1}>
          <summary>第 {index + 1} 次自动退回 · {titles.join('、')}</summary>
          <p>{reason}</p>
        </details>)}
        {batch.pendingCommit && <p>待核对提交 <code>{batch.pendingCommit}</code></p>}
      </div>
      {batch.tasks.length > 0 && <section className="panel-block">
        <h4 className="panel-block-title">任务分工</h4>
        {batch.tasks.map(task => <div key={task.threadId} className="team-delivery-task" data-thread-id={task.threadId}>
          <button type="button" className="dialog-list-row" data-overflow-hint="fields"
            onClick={() => onOpen(task.threadId, 'chat')}>
            <span className="dialog-row-title" data-hint-text="">{task.title}</span>
            <span className="dialog-row-meta" data-hint-text="">{task.name}</span>
            <span>{task.state === 'ready' && stage !== 'delivered' ? '已提交' : states[task.state]}</span>
          </button>
          {task.changed && <button type="button" className="dialog-text-action" aria-description={task.title}
            onClick={() => onOpen(task.threadId, 'diff')}>查看变更</button>}
        </div>)}
      </section>}
      {receipt && <section className="team-delivery-receipt panel-block">
          <h4 className="panel-block-title">交付结果</h4>
          <div>{receipt.verified ? '验证通过' : '验证未通过'} · <code>{batch.verifyCommand}</code></div>
          <div>独立审查{receipt.review === 'approved' ? '通过' : '未通过'} · {reviewer}</div>
          {receipt.summary && <p>{receipt.summary}</p>}
          {receipt.files.map(file => <div className="team-delivery-file" key={file.name}>
            <code>{file.name}</code><span>+{file.added} −{file.removed}</span>
          </div>)}
      </section>}
      {error && <p role="alert">{error}</p>}
      <footer className="board-inspection-actions">
        <button type="button" className="secondary-button is-compact" onClick={() => onAsk(batchId)}>问项目经理</button>
        {batch.threadId && <button type="button" className="secondary-button is-compact"
          onClick={() => onOpen(batch.threadId, 'chat')}>查看执行记录</button>}
        {candidate && <button type="button" className="secondary-button is-compact" disabled={!!pending}
          onClick={() => void run('patch')}>{pending === 'patch' ? '正在读取…' : '查看送审补丁'}</button>}
        {checking ? <button type="button" className="secondary-button is-compact" disabled={!!pending}
          onClick={() => void run('check')}>{pending === 'check' ? '正在查验…' : '查验结果'}</button>
          : prepare ? <button type="button" className="secondary-button is-compact" disabled={!!pending}
            onClick={() => onPrepare({ goal, scope, acceptanceCriteria, materialIds })}>重新准备一批</button>
          : stage !== 'delivered' && <button type="button" className="secondary-button is-compact is-danger-hover" disabled={!!pending}
            onClickCapture={guardDecisionClick} onClick={() => void run('cancel')}>
            {pending === 'cancel' ? '正在取消…' : '取消本批交付'}
          </button>}
      </footer>
    </section>
    {confirmation.dialog}
    {patch && <DetailDialog label="送审补丁" size="lg" onClose={() => setPatch(undefined)}>
      {close => <>
        <DetailHeader title="送审补丁" context={patch.commit} onClose={close} />
        <pre className="detail-code" aria-label="完整送审补丁" tabIndex={0} data-scroll>{patch.text}</pre>
      </>}
    </DetailDialog>}
  </>;
}

export function TeamDeliveryBatches({ batches, batchId, onSelect, ...actions }: Actions & {
  batches: TeamDeliveryBatch[];
  batchId?: string;
  onSelect: (batchId: string) => void;
}) {
  if (batchId !== undefined) {
    const batch = batches.find(item => item.batchId === batchId);
    return batch ? <DeliveryBatch key={batch.roomId + '/' + batch.batchId} batch={batch} {...actions} />
      : <p role="status">找不到这批交付记录。</p>;
  }
  if (!batches.length) return <p role="status">暂无交付记录</p>;
  return <section className="team-delivery-batches panel-block panel-list" aria-label="自动交付记录">
    {batches.map((batch, index) => <button type="button" className="dialog-list-row" key={batch.batchId}
      data-batch-id={batch.batchId} data-stage={batch.stage} data-overflow-hint="fields"
      onClick={() => onSelect(batch.batchId)}>
      <span className="dialog-row-title" data-hint-text="">{deliveryGoalTitle(batch.goal)}</span>
      <span className="dialog-row-meta" data-hint-text="">第 {batches.length - index} 批 · {batch.branch}</span>
      <span>{deliveryStageLabel(batch)}</span>
    </button>)}
  </section>;
}
