import { Quote, Server, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { DetailDialog, DetailHeader } from '../../shared/ui/DetailDialog';
import { useToast } from '../../shared/ui/Toast';
import type { TeamRemoteMember, TeamThread, TeamThreadEvent } from '../../types/team';
import { RemoteHostSettingsDialog } from './RemoteHostSettingsDialog';
import { RemoteExcerptPicker, RemoteMemberRecord } from './RemoteMemberMaterials';
import { ENGINE_META } from './TeamEngineBadge';
import { TeamRichComposer, type TeamComposerSubmitPayload, type TeamRichComposerHandle } from './TeamRichComposer';
import type { TeamParticipants } from './member-identity';
import {
  needsRemoteConfirmation, remoteMaterials, remoteMessage, remoteReceipt, remoteRetryDraft, remoteStateLabels, type RemoteDraft,
} from './remote-member';
import './styles/remote-member.css';

type Props = {
  progress?: ReactNode;
  thread: TeamThread;
  remote: TeamRemoteMember;
  scope: string;
  active: boolean;
  name: string;
  people: TeamParticipants;
  busy: string;
  synced: boolean;
  task?: boolean;
  events: TeamThreadEvent[];
  latestTurn?: TeamThreadEvent;
  draft: RemoteDraft;
  changeDraft: (draft: RemoteDraft) => void;
  run: (key: string, action: () => Promise<unknown>) => Promise<boolean>;
  refresh: () => void;
};

function engine(target: TeamRemoteMember['target']) {
  return ENGINE_META[target.engineId]?.shortName || target.engineId;
}

export function RemoteMemberComposer({ progress, thread, remote, scope, active, name, people, busy, synced, task,
  events, latestTurn, draft, changeDraft, run, refresh }: Props) {
  const { target, issue, pending, candidate } = remote;
  const [dialog, setDialog] = useState<'preview' | 'excerpt' | 'settings' | 'record'>();
  const composer = useRef<TeamRichComposerHandle>(null);
  const confirmation = useActionConfirmation();
  const toast = useToast();
  const restored = useRef<string>();
  const confirming = useRef(false);
  const editable = synced && !busy;
  const ready = editable && !task && !pending && !issue && !candidate &&
    (thread.displayState === 'ready' || thread.displayState === 'needs_you');
  const empty = !draft.text && !draft.excerpts?.length;
  const retry = empty && !task && !pending && remoteReceipt(latestTurn)?.state === 'failed' &&
    remoteRetryDraft(events, latestTurn);

  // Another window can explicitly rebind this member while this pane is
  // hidden. A draft for the old destination needs its own confirmation.
  function edit(next: RemoteDraft) {
    changeDraft({ ...next, targetVersion: next.text || next.excerpts?.length ? draft.targetVersion || target.version : undefined });
  }

  useEffect(() => {
    if (!active) { composer.current?.blur(); setDialog(undefined); }
  }, [active]);

  useEffect(() => {
    if (!editable || !latestTurn || restored.current === latestTurn.id || !empty ||
        remoteReceipt(latestTurn)?.state !== 'not_sent') return;
    const previous = remoteRetryDraft(events, latestTurn);
    if (!previous) return;
    restored.current = latestTurn.id;
    changeDraft(previous);
  }, [editable, empty, events, latestTurn, changeDraft]);

  async function submit({ text, images, referencedFiles }: TeamComposerSubmitPayload) {
    if (!ready || confirming.current || images.length || referencedFiles.length) return false;
    const content = { ...draft, text };
    const message = remoteMessage(remote, content, crypto.randomUUID());
    if (!message) return false;
    if (text.length > 32000) {
      toast.error('远程消息不能超过 32000 字。');
      return false;
    }
    confirming.current = true;
    try {
      if (needsRemoteConfirmation(remote, content) && !await confirmation.confirm({
        title: '确认发送到远程主机', kind: 'risk', description: remoteMaterials(target, content, engine(target)),
        confirmLabel: '确认发送', cancelLabel: '返回编辑',
      })) return false;
      return await run('send', () => window.piApi.teamThreadSend(thread.id, message));
    } finally {
      confirming.current = false;
    }
  }

  async function rebind() {
    if (!candidate || pending || !editable) return;
    const confirmed = await confirmation.confirm({
      title: '重新绑定远程会话', kind: 'risk', confirmLabel: '确认绑定',
      description: [
        '原目标\n' + target.hostName + '\n' + target.workdir,
        '新目标\n' + candidate.hostName + '\n' + candidate.workdir + '\n' + engine(candidate) + ' · ' + (candidate.model || '远端默认模型'),
        '旧消息保留在这里。下一次发送会新建远端会话，不会把原会话历史发送到新目标。',
      ].join('\n\n'),
    });
    if (confirmed) await run('rebind', () => window.piApi.teamThreadRemoteRebind(thread.id, candidate.version));
  }

  async function discardOutput() {
    if (pending?.state !== 'output_incomplete' || !editable) return;
    const confirmed = await confirmation.confirm({
      title: '放弃读取此次输出？', kind: 'risk', confirmLabel: '放弃读取', cancelLabel: '保留记录',
      description: [
        target.hostName + ' · ' + target.workdir,
        '远程进程已退出。放弃后无法再从这条消息读取输出，主机记录和远程文件仍会保留。',
        task ? '这项分工将标为受阻，依赖它的任务继续等待。重新执行可能重复产生变更。'
          : '后续对话将使用新会话。重新执行可能重复产生变更。',
      ].join('\n\n'),
    });
    if (confirmed) await run('discard', () => window.piApi.teamThreadRemoteCheck(thread.id, pending.answerEventId, true));
  }

  const closeDialog = () => setDialog(undefined);
  return <>
    {confirmation.dialog}
    {active && dialog === 'settings' && <RemoteHostSettingsDialog onClose={() => { closeDialog(); refresh(); }} />}
    {active && dialog === 'record' && pending && <RemoteMemberRecord target={target} pending={pending} onClose={closeDialog} />}
    {active && dialog === 'excerpt' && thread.roomId && <RemoteExcerptPicker roomId={thread.roomId} people={people}
      onAdd={item => edit({ ...draft, excerpts: [...(draft.excerpts || []), item] })} onClose={closeDialog} />}
    {active && dialog === 'preview' && <DetailDialog className="remote-member-dialog" size="md"
      label="远程执行位置和发送材料" onClose={closeDialog}>
      {close => <>
        <DetailHeader title="远程执行位置和发送材料" onClose={close} />
        <div className="detail-body">
          <p className="remote-member-preview">{remoteMaterials(target, draft, engine(target))}</p>
        </div>
      </>}
    </DetailDialog>}
    {(pending || issue || task || retry || candidate) && <div className="collab-pane-target collab-remote-status" role="status">
      {pending && <>
        <span>{remoteStateLabels[pending.state]}{pending.reason && ' · ' + pending.reason}</span>
        <button type="button" className="secondary-button is-compact" disabled={!editable}
          onClick={() => void run('check', () => window.piApi.teamThreadRemoteCheck(thread.id, pending.answerEventId))}>
          {busy === 'check' ? '正在核查…' : pending.state === 'output_incomplete' ? '重新读取' : '检查状态'}</button>
        <button type="button" className="secondary-button is-compact" onClick={() => setDialog('record')}>查看主机记录</button>
        {pending.state === 'output_incomplete' && <button type="button" className="secondary-button is-compact" disabled={!editable}
          onClick={() => void discardOutput()}>放弃读取</button>}
        {pending.state === 'running' && <button type="button" className="secondary-button is-compact" disabled={!editable}
          onClick={() => void run('stop', () => window.piApi.teamThreadStop(thread.id, { answerEventId: pending.answerEventId }))}>
          {busy === 'stop' ? '正在停止…' : '停止'}</button>}
      </>}
      {issue && <><span>{issue}</span><button type="button" className="secondary-button is-compact"
        onClick={() => setDialog('settings')}>前往远程主机设置</button></>}
      {candidate && !pending && !task && <button type="button" className="secondary-button is-compact" disabled={!editable}
        onClick={() => void rebind()}>重新绑定</button>}
      {!pending && task && <span>分工期间仅发送已批准的材料，任务结束后可继续对话。</span>}
      {retry && <button type="button" className="secondary-button is-compact" disabled={!editable}
        onClick={() => { changeDraft(retry); composer.current?.focus(); }}>恢复消息以重试</button>}
    </div>}
    {!!draft.excerpts?.length && <div className="collab-pane-target">
      {draft.excerpts.map(({ text }, index) => <span key={index} className="remote-member-excerpt">
        <span title={text}>摘录 {index + 1} · {text}</span>
        <button type="button" className="icon-button" aria-label={'移除摘录 ' + (index + 1)} disabled={!editable}
          onClick={() => edit({ ...draft, excerpts: draft.excerpts?.filter((_, i) => i !== index) })}>
          <X size={14} aria-hidden />
        </button>
      </span>)}
    </div>}
    {progress}
    <TeamRichComposer ref={composer} scope={scope} value={draft.text} textOnly cliRole showDictation={false}
      onAttachmentBlocked={() => toast.info('远程对话仅支持文字和手选摘录，不能添加文件或图片。')}
      onChange={(text, reason) => edit(reason === 'sent' ? { text: '' } : { ...draft, text })}
      tools={<>
        <button type="button" className="weave-composer-tool-btn remote-member-host" aria-haspopup="dialog"
          aria-label="核对远程执行位置和发送材料" onClick={() => setDialog('preview')}>
          <Server aria-hidden size={15} /><span title={target.workdir}>远程 · {target.hostName}</span>
        </button>
        <button type="button" className="weave-composer-tool-btn" aria-label="选取可分享摘录" title="从本工作空间选取可分享摘录"
          disabled={!editable || (draft.excerpts?.length ?? 0) >= 8} aria-haspopup="dialog" onClick={() => setDialog('excerpt')}>
          <Quote aria-hidden size={15} />摘录
        </button>
      </>}
      ariaLabel={'给' + name + '发消息'} placeholder={'给' + name + '发消息，仅支持文字和手选摘录…'}
      canSubmit={ready} disabled={!editable} submitting={busy === 'send'} onSubmit={submit} />
  </>;
}
