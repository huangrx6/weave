import { useEffect, useState } from 'react';
import { DetailDialog, DetailHeader } from '../../shared/ui/DetailDialog';
import { Select } from '../../shared/ui/Select';
import { LoadingState } from '../../shared/ui/LoadingState';
import type { TeamRemoteMember } from '../../types/team';
import type { RemotePlacementState, RemotePlacementSummary } from '../../types/remote-hosts';
import type { TeamParticipants } from './member-identity';
import { remoteStateLabels, shareableReplies, type RemoteExcerpt } from './remote-member';

// Load a member's public answers only after the user chooses that person.
// No auto-selection of text, even when there's just one eligible answer.
export function RemoteExcerptPicker({ roomId, people, onAdd, onClose }: {
  roomId: string;
  people: TeamParticipants;
  onAdd: (excerpt: RemoteExcerpt) => void;
  onClose: () => void;
}) {
  const [member, setMember] = useState('');
  const [answers, setAnswers] = useState<ReturnType<typeof shareableReplies>>();
  const [answerId, setAnswerId] = useState('');
  const [selection, setSelection] = useState('');
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const source = answers?.find(answer => answer.answerEventId === answerId);
  useEffect(() => {
    if (!member) return;
    let alive = true;
    setFailed(false);
    void window.piApi.teamThreadGet(member).then(detail => {
      if (!alive) return;
      const entries = shareableReplies(detail, roomId, member);
      setAnswers(entries);
      setAnswerId(entries[0]?.answerEventId || '');
    }).catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [roomId, member, reload]);

  const title = '从本工作空间选取摘录';
  return <DetailDialog size="md" label={title} className="remote-member-dialog" onClose={onClose}>
    {close => <>
      <DetailHeader title={title} onClose={close} />
      <div className="detail-body">
        <Select label="摘录来源" placeholder="选择成员" value={member}
          options={Array.from(people, ([value, { name }]) => ({ value, label: name }))}
          onChange={id => { if (id !== member) { setSelection(''); setAnswers(undefined); setMember(id); } }} />
        {member && (failed ? <div role="alert">无法读取回答。<button type="button" className="secondary-button is-compact"
          onClick={() => setReload(prev => prev + 1)}>重试</button></div> : !answers ? <LoadingState variant="row">读取回答</LoadingState> :
          !answers.length ? <p>该成员尚无可分享的完整回答。</p> : <>
            <Select label="选择已完成的回答" value={answerId}
              options={answers.map(item => ({ value: item.answerEventId, label: '第 ' + item.turn + ' 轮 · ' + item.text.slice(0, 70) }))}
              onChange={id => { setSelection(''); setAnswerId(id); }} />
            <label>选中要发送的文字。仅所选原文随消息发往远端。
              <textarea key={answerId} readOnly rows={9} value={source?.text || ''} aria-label="回答原文"
                onSelect={event => {
                  const el = event.currentTarget;
                  setSelection(el.value.slice(el.selectionStart, el.selectionEnd));
                }} />
            </label>
            <p role="status">{selection.length > 4000 ? '摘录不能超过 4000 字' : '已选 ' + selection.length + ' 字'}</p>
          </>)}
      </div>
      <footer className="detail-footer">
        <button type="button" className="secondary-button" onClick={close}>取消</button>
        <button type="button" className="primary-button" disabled={!source || !selection.trim() || selection.length > 4000}
          onClick={() => { onAdd({ answerEventId: answerId, text: selection }); close(); }}>加入摘录</button>
      </footer>
    </>}
  </DetailDialog>;
}

const hostStateLabels: Partial<Record<RemotePlacementState, string>> = {
  reserved: '准备中', dispatching: '启动中', accepted: '已启动', stopping: '停止中', exited: '已退出',
  abandoned: '已放弃跟踪', fenced: '已由其他设备接管',
};

export function RemoteMemberRecord({ target, pending, onClose }: {
  target: TeamRemoteMember['target']; pending: NonNullable<TeamRemoteMember['pending']>; onClose: () => void;
}) {
  const [record, setRecord] = useState<RemotePlacementSummary | null>();
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let alive = true;
    setRecord(undefined);
    void window.piApi.remotePlacementsList(target.hostId).then(entries => {
      if (alive) setRecord(entries.find(item => item.hostId === target.hostId && item.requestKey === pending.requestKey) ?? null);
    }).catch(() => { if (alive) setRecord(null); });
    return () => { alive = false; };
  }, [target.hostId, pending.requestKey, reload]);
  return <DetailDialog label="主机记录" onClose={onClose} className="remote-member-dialog">
    {close => <>
      <DetailHeader title="主机记录" context={target.hostName} onClose={close} />
      <div className="detail-body">
        {record === undefined ? <LoadingState variant="panel">读取主机记录</LoadingState> : !record ?
          <div role="alert">当前派发的记录不可用。<button type="button" className="secondary-button is-compact"
            onClick={() => setReload(prev => prev + 1)}>重试</button></div> :
          <dl className="detail-list">
            <div><dt>主机</dt><dd>{target.hostName}</dd></div>
            <div><dt>执行目录</dt><dd>{record.workdir}</dd></div>
            <div><dt>尝试次数</dt><dd>{pending.attempt}</dd></div>
            <div><dt>派发编号</dt><dd>{record.dispatchId}</dd></div>
            <div><dt>状态</dt><dd>{hostStateLabels[record.state] || remoteStateLabels[record.state]}</dd></div>
            <div><dt>最近更新</dt><dd>{new Date(record.updatedAt).toLocaleString()}</dd></div>
            {record.exitCodeHint != null && <div><dt>退出码</dt><dd>{record.exitCodeHint}</dd></div>}
          </dl>}
      </div>
    </>}
  </DetailDialog>;
}
