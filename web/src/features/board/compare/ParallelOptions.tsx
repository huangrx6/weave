import { useLayoutEffect, useRef, useState } from 'react';
import { formatFileSize } from '../../../shared/files/filesize';
import { guardDecisionClick } from '../../../shared/lib/decision-click';
import { errorText } from '../../../shared/lib/error-text';
import { useActionConfirmation } from '../../../shared/ui/ConfirmDialog';
import { Select } from '../../../shared/ui/Select';
import type { RoomChoice } from '../../team/room-choices';
import {
  parallelActions, parallelConfirmation, parallelRoles, parallelStatus,
  type ParallelAction, type ParallelCandidate, type ParallelDraft, type ParallelGroup, type ParallelTarget,
} from './parallel-options';
import './styles/parallel-options.css';

/** The plan editor owns the draft, validation and approval. Keep unfinished lines while editing. */
export function ParallelOptionsForm({ value, choices, disabled, onChange }: {
  value: ParallelDraft;
  choices: RoomChoice[];
  disabled?: boolean;
  onChange: (draft: ParallelDraft) => void;
}) {
  const roles = parallelRoles(choices);
  return <section className="parallel-options" aria-label="并行试做">
    <label className="parallel-field">共同目标
      <textarea rows={2} required maxLength={8000} disabled={disabled} value={value.goal}
        onChange={event => onChange({ ...value, goal: event.target.value })} />
    </label>
    <p>批准后，两份方案从同一提交开始，各用独立对话和工作树。可选同一 Bot 和相同文件，最终由你选一份合回。</p>
    {!roles.length && <p role="status">没有可用的本地执行者，请先配置本地 Bot。</p>}
    <div className="parallel-pair">{value.candidates.map(candidate => {
      const name = '方案 ' + candidate.id;
      const change = (patch: Partial<Pick<typeof candidate, 'roleId' | 'requirement' | 'writePaths'>>) =>
        onChange({ ...value, candidates: value.candidates.map(item => item.id === candidate.id ? { ...item, ...patch } : item) });
      return <section key={candidate.id} className="parallel-option" aria-label={name}>
        <div className="parallel-heading">
          <strong>{name}</strong>
          <Select label={name + ' · 本地执行者'} value={candidate.roleId} options={roles}
            disabled={disabled || !roles.length} placeholder={candidate.roleId ? '请重选本地执行者' : '选择本地执行者'}
            onChange={roleId => change({ roleId })} />
        </div>
        <label className="parallel-field">补充要求
          <textarea rows={3} required maxLength={8000} disabled={disabled} aria-label={name + ' · 补充要求'}
            value={candidate.requirement} placeholder={'仅发给' + name + ' 的执行者'}
            onChange={event => change({ requirement: event.target.value })} />
        </label>
        <label className="parallel-field">写入文件
          <textarea className="parallel-paths" rows={2} required disabled={disabled} spellCheck={false}
            aria-label={name + ' · 写入文件'} value={candidate.writePaths.join('\n')} placeholder="每行一个项目相对路径"
            onChange={event => change({ writePaths: event.target.value.split('\n') })} />
        </label>
      </section>;
    })}</div>
    <label className="parallel-field">共同验收条件
      <textarea rows={2} required maxLength={4000} disabled={disabled} value={value.criteria.join('\n')}
        placeholder="每行一条，两份方案分别验收"
        onChange={event => onChange({ ...value, criteria: event.target.value.split('\n') })} />
    </label>
  </section>;
}

function ManualAcceptance({ criteria, disabled, onAccept }: {
  criteria: string[];
  disabled: boolean;
  onAccept: (checked: string[]) => void;
}) {
  const [checked, setChecked] = useState<number[]>([]);
  const items = ['我已核对这个版本的实际变更', ...criteria];
  return <fieldset className="parallel-acceptance" disabled={disabled}>
    <legend>逐项确认</legend>
    {items.map((text, i) => <label key={i}>
      <input type="checkbox" checked={checked.includes(i)} autoComplete="off"
        onChange={event => setChecked(event.target.checked ? [...checked, i] : checked.filter(index => index !== i))} />
      {text}
    </label>)}
    <button type="button" className="secondary-button is-compact" disabled={checked.length !== items.length}
      onClick={() => onAccept([...criteria])}>记录人工验收通过</button>
  </fieldset>;
}

type ReviewProps = {
  group: ParallelGroup;
  roleNames?: Record<string, string>;
  readOnly?: boolean;
  historical?: boolean;
  /** Resolve after refreshing the group. A lost receipt must be inspected using the original operation ID. */
  onAction: (action: ParallelAction) => Promise<void>;
  onOpen?: (target: ParallelTarget, view: 'task' | 'changes' | 'pin') => void;
  canPin?: (target: ParallelTarget) => boolean;
  onCompare?: (group: ParallelGroup) => void;
};

export function ParallelOptionsReview(props: ReviewProps) {
  return <Review key={JSON.stringify([props.group.roomId, props.group.batchId])} {...props} />;
}

function Review({ group, roleNames, readOnly, historical, onAction, onOpen, onCompare, canPin }: ReviewProps) {
  const { roomId, batchId, phase, candidates } = group;
  const confirmation = useActionConfirmation();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [missing, setMissing] = useState<Exclude<ParallelAction, { kind: 'decline' }>>();
  const receipt = missing || (phase === 'unknown' || phase === 'applying' ? group.operation : undefined);
  const locked = busy || !!receipt;
  const snapshot = JSON.stringify([group, readOnly, historical]);
  const current = useRef('');
  useLayoutEffect(() => {
    current.current = snapshot;
    return () => { current.current = ''; };
  }, [snapshot]);

  async function send(action: ParallelAction) {
    setBusy(true);
    setFailure('');
    try {
      await onAction(action);
      setMissing(undefined);
    } catch (error) {
      setFailure(errorText(error));
      if (action.kind === 'apply' || action.kind === 'clean') setMissing(action);
    } finally {
      setBusy(false);
    }
  }

  async function decline() {
    const revision = group.declineRevision;
    if (locked || readOnly || !revision || group.winner || group.declined) return;
    if (!await confirmation.confirm({
      title: '两个方案均不采纳？', confirmLabel: '均不采纳', kind: 'risk',
      description: `工作空间「${group.roomName}」 · ${group.goal}\n本批将结束，不能再合回方案 A 或 B。保留两份结果和现有副本。需要删除副本时，请逐份确认清理。`,
    })) return;
    if (current.current !== snapshot) return setFailure('方案已变化，请重新核对后再操作。');
    await send({ roomId, batchId, kind: 'decline', revision, operationId: crypto.randomUUID() });
  }

  async function decide(candidate: ParallelCandidate, kind: Exclude<ParallelAction['kind'], 'inspect' | 'decline'>, checked?: string[]) {
    if (locked || readOnly || !parallelActions(group, candidate)[kind]) return;
    if (kind === 'apply' || kind === 'clean') {
      if (!await confirmation.confirm(parallelConfirmation(group, candidate, kind))) return;
      if (current.current !== snapshot) {
        setFailure('方案已变化，请重新核对后再操作。');
        return;
      }
    }
    const target = { roomId, batchId, candidateId: candidate.id, revision: candidate.revision, operationId: crypto.randomUUID() };
    await send(kind === 'accept' ? { ...target, kind, checked: checked || [] } : { ...target, kind });
  }

  return <section className="parallel-options" aria-label="并行试做结果" onClickCapture={guardDecisionClick}>
    <div className="parallel-heading">
      <strong>{group.goal}</strong>
      {onCompare && candidates.length === 2 && candidates.every(item => item.taskId) &&
        <button type="button" className="secondary-button is-compact" onClick={() => onCompare(group)}>对照结果</button>}
    </div>
    <p>{group.roomName}</p>
    {group.declined && <p role="status">本批均未采纳</p>}
    {phase === 'preparing' && <p role="status">正在准备独立工作树</p>}
    {phase === 'blocked' && !group.error && <p role="status">准备受阻，已创建的副本将保留。</p>}
    {phase === 'applying' && <p role="status">正在合回工作空间</p>}
    {(phase === 'unknown' || missing) && <p role="status">操作结果待确认，请先查回执并核对实际文件。</p>}
    {group.error && <p role="alert">{group.error}</p>}
    {failure && <p role="alert">{failure}</p>}
    {receipt && <button type="button" className="secondary-button is-compact" disabled={busy}
      onClick={() => void send({ roomId, batchId, candidateId: receipt.candidateId, revision: receipt.revision,
        operationId: receipt.operationId, kind: 'inspect' })}>查看操作回执</button>}
    <div className="parallel-pair">{candidates.map(item => {
      const { id, taskId, revision, files, status } = item;
      const target = { roomId, batchId, candidateId: id, revision, taskId };
      const actions = parallelActions(group, item);
      const textOnly = status === 'manual' && !files.length && !item.canVerify;
      return <section key={id} className="parallel-result" data-candidate={id} aria-label={'方案 ' + id}>
        <div className="parallel-heading">
          <strong>方案 {id} · {roleNames?.[item.roleId] || item.roleId}</strong>
          <span role="status">{textOnly ? '仅文字结果' : parallelStatus[status]}</span>
        </div>
        {item.message && <p>{item.message}</p>}
        {item.cleaned && <p>未采纳副本已清理</p>}
        {group.winner === id && <strong>已合回工作空间</strong>}
        {group.winner && group.winner !== id && !item.cleaned && <p>已保留未采纳副本</p>}
        {!!files.length && <details>
          <summary>{files.length} 个变更文件</summary>
          {files.map(file => <code key={file}>{file}</code>)}
        </details>}
        {onOpen && taskId && <div className="parallel-links">
          <button type="button" className="text-button" onClick={() => onOpen(target, 'task')}>查看任务</button>
          {!!files.length && !item.cleaned &&
            <button type="button" className="text-button" onClick={() => onOpen(target, 'changes')}>查看变更</button>}
          {!readOnly && (revision || textOnly) && !item.cleaned && (!canPin || canPin(target)) &&
            <button type="button" className="text-button" onClick={() => onOpen(target, 'pin')}>定位到画板</button>}
        </div>}
        {!readOnly && actions.accept &&
          <ManualAcceptance key={JSON.stringify([taskId, revision, group.criteria])} criteria={group.criteria}
            disabled={locked} onAccept={checked => void decide(item, 'accept', checked)} />}
        {!readOnly && actions.verify && <button type="button" className="secondary-button is-compact" disabled={locked}
          onClick={() => void decide(item, 'verify')}>{status === 'pending' ? '运行验证' : '重新验证'}</button>}
        {!readOnly && actions.apply && <button type="button" className="secondary-button is-compact" disabled={locked}
          onClick={() => void decide(item, 'apply')}>合回方案 {id}</button>}
        {!readOnly && actions.clean && <button type="button" className="secondary-button is-compact is-danger" disabled={locked}
          onClick={() => void decide(item, 'clean')}>清理未采纳副本</button>}
      </section>;
    })}</div>
    {(group.baseline || candidates.some(item => item.revision || item.branch)) && <details>
      <summary>版本与工作树</summary>
      {group.baseline && <p>共同基线 · <code>{group.baseline}</code></p>}
      {candidates.map(item => <div key={item.id}>
        {item.revision && <p>方案 {item.id} · <code>{item.revision}</code></p>}
        {item.branch && group.winner !== item.id && !item.cleaned &&
          <p>方案 {item.id} 工作树 · <code>{item.branch}</code> · {formatFileSize(item.bytes)}</p>}
      </div>)}
    </details>}
    {!readOnly && group.declineRevision && !group.winner && !group.declined &&
      <button type="button" className="secondary-button is-compact" disabled={locked}
        onClick={() => void decline()}>均不采纳</button>}
    {confirmation.dialog}
  </section>;
}
