import { useLayoutEffect, useRef, useState } from 'react';
import { Select } from '../../shared/ui/Select';
import { DetailDialog, DetailHeader } from '../../shared/ui/DetailDialog';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import type { TeamDeliveryDraft, TeamThread } from '../../types/team';
import type { BoardScope, HandoffClient, HandoffDraft as Draft, HandoffTarget as Target, SourceRef } from '../board/space/board-contract';
import { materialKey } from '../board/space/materials';
import { validMember } from './workspace-navigation';
import { isRemoteThread } from './remote-member';
import type { TeamParticipants } from './member-identity';

export type Transfer = { refs: SourceRef[]; target: 'conversation' | 'team' };
type Binding = { boardId: string; handoffId: string; digest: string };
export function handoffMaterial({ title, text }: Draft['items'][number]) {
  return !title || text === title || text.startsWith(title + '\n') ? text : title + '\n' + text;
}

export function verifyHandoffReceipt(client: HandoffClient, roomId: string, binding: Binding, team: boolean,
  warning: (message: string) => void) {
  return async (id: string) => {
    try {
      const result = await client.resolveHandoff({ roomId, boardId: binding.boardId, handoffId: binding.handoffId });
      if (result.handoffId !== binding.handoffId || result.digest !== binding.digest || result.state !== 'sent' ||
          (team ? result.receipt?.batchId : result.receipt?.messageId) !== id) {
        throw Error('交接回链待核对，请勿重复发送。');
      }
    } catch (cause) { warning(errorText(cause)); }
  };
}

type Pending = { binding: Binding; text: string; materials: string[]; record: (id: string) => void; confirm: () => Promise<boolean> };
const pending = new Map<string, Pending>();
const sent = new Map<string, Pick<Pending, 'binding' | 'record' | 'materials'>>();
export function messageHandoff(id: string) {
  const current = sent.get(id);
  return current ? { boardHandoff: current.binding } : {};
}
const plans = new Map<string, Pick<Pending, 'binding' | 'record'>>();
export function rememberPlanHandoff(roomId: string, planId: string, binding: Binding, record: Pending['record']) {
  plans.set(JSON.stringify([roomId, planId]), { binding, record });
}
export function planHandoff(roomId: string, planId: string) {
  const current = plans.get(JSON.stringify([roomId, planId]));
  return current ? { boardHandoff: current.binding } : {};
}
export function recordPlanHandoff(roomId: string, planId: string) {
  const key = JSON.stringify([roomId, planId]);
  plans.get(key)?.record(planId);
  plans.delete(key);
}

// Only the synchronized recipient may inspect its own composer. Wait until it
// mounts, recheck after confirmation, and leave the original message editable.
export function useWorkspaceHandoff(id: string, text: string,
  append: (change: (previous: string) => string) => void, enabled: boolean) {
  useLayoutEffect(() => {
    // Replacing the whole draft should not attach an unrelated message to the board.
    const binding = sent.get(id);
    if (enabled && binding) {
      const content = text.replace(/\s+/g, ' ').trim();
      if (!binding.materials.every(part => content.includes(part))) sent.delete(id);
    }
    const transfer = pending.get(id);
    if (!enabled || !transfer) return;
    let current = true;
    void (async () => {
      const accepted = !text || await transfer.confirm();
      if (!current || pending.get(id) !== transfer) return;
      pending.delete(id);
      if (!accepted) return;
      append(previous => [previous, transfer.text].filter(Boolean).join('\n\n'));
      sent.set(id, { binding: transfer.binding, record: transfer.record, materials: transfer.materials });
    })();
    return () => { current = false; };
  }, [id, enabled, text, append]);
  return (messageId?: string) => {
    if (!messageId) return;
    sent.get(id)?.record(messageId);
    sent.delete(id);
  };
}

type Props = {
  thread: TeamThread; members: TeamThread[]; people: TeamParticipants; client: HandoffClient;
  confirm: ReturnType<typeof useActionConfirmation>['confirm'];
  transfer: Transfer; onClose: () => void; onMember: (memberId: string) => void;
  onPlan?: (text: string) => Promise<string>; onLeaderEvent: (id: string) => void;
  onDelivery?: (draft: TeamDeliveryDraft) => void;
};

export function WorkspaceHandoff({ confirm, thread, members, people, transfer, client, onClose, onMember, onPlan, onDelivery, onLeaderEvent }: Props) {
  const roomId = thread.id;
  const team = transfer.target === 'team';
  const title = team ? '交给团队' : '带回对话';
  const [recipientId, setRecipient] = useState(roomId);
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<{ scope: BoardScope; draft: Draft }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const current = useRef(true);
  const toast = useToast();
  useLayoutEffect(() => { current.current = true; return () => { current.current = false; }; }, []);
  const options = [{ value: roomId, label: '项目经理' }, ...members.filter(member =>
    validMember(thread, member) && !isRemoteThread(member) && !member.groupMerged)
    .map(member => ({ value: member.id, label: people.get(member.id)?.name || member.title }))];
  const valid = options.some(option => option.value === recipientId) && (!team || !!onPlan);
  async function proceed(delivery = false) {
    if (busy || !valid) return;
    setBusy(true);
    setError('');
    try {
      const { boardId, readOnly, roomId: owner } = await client.open({ roomId });
      if (!current.current) return;
      if (!boardId || owner !== roomId || readOnly) throw Error('当前画板不可交接。');
      const scope = { roomId, boardId };
      const target: Target = { roomId, recipientId, kind: team ? 'batch' : 'message' };
      const draft = preview ? await client.resolveHandoff({ ...scope, handoffId: preview.draft.handoffId }) :
        await client.prepareHandoff({ ...scope, target, operationId: crypto.randomUUID(), text, materials: transfer.refs });
      if (!current.current) return;
      if (!draft.handoffId || !draft.digest || draft.state !== 'draft' || draft.target.roomId !== roomId || draft.target.recipientId !== recipientId ||
        draft.target.kind !== target.kind || draft.items.length !== transfer.refs.length || draft.text !== text ||
        draft.items.some((item, i) => materialKey(item.ref) !== materialKey(transfer.refs[i])) ||
        (preview && (preview.scope.boardId !== boardId || preview.draft.handoffId !== draft.handoffId || preview.draft.digest !== draft.digest))) {
        throw Error('交接目标或材料已变化，请重新预览。');
      }
      if (!preview) return setPreview({ scope, draft });
      const content = [text, ...draft.items.map(handoffMaterial)].filter(Boolean).join('\n\n');
      const binding = { boardId, handoffId: draft.handoffId, digest: draft.digest };
      const record = verifyHandoffReceipt(client, roomId, binding, team, toast.warning);
      if (team && delivery && onDelivery) {
        onDelivery({ goal: text, scope: '', acceptanceCriteria: '', boardHandoff: binding });
      } else if (team && onPlan) {
        const id = await onPlan(content);
        rememberPlanHandoff(roomId, id, binding, record);
        if (current.current) onLeaderEvent(id);
      } else {
        pending.set(recipientId, {
          binding, text: content, record,
          materials: draft.items.map(item => item.text.replace(/\s+/g, ' ').trim()),
          confirm: () => confirm({
            title: '追加到已有草稿？', description: '保留原来的内容，把画板材料加到末尾。', confirmLabel: '追加',
          }),
        });
        onMember(recipientId);
      }
      onClose();
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }
  return <DetailDialog size="md" label={title} onClose={onClose} dismissable={!busy}>{close => <>
      <DetailHeader title={title} onClose={close} closeDisabled={busy} />
      <div className="detail-body workspace-transfer" data-scroll>
        {team ? <strong>项目经理 · 分工草案</strong> :
          <Select label="接收成员" value={recipientId} options={options} disabled={busy}
            onChange={id => { setRecipient(id); setPreview(undefined); }} />}
        <textarea aria-label="交接要求" placeholder="补充要求…" rows={3} value={text} disabled={busy}
          onChange={event => { setText(event.target.value); setPreview(undefined); }} />
        {preview?.draft.items.map(item => <section key={materialKey(item.ref)}><strong>{item.title}</strong><p>{item.text}</p></section>)}
        {!valid && <p role="status">{team ? '请先处理当前分工或未完成的任务。' : '接收成员已不可用。'}</p>}
        {error && <p role="alert">{error}</p>}
      </div>
      <footer className="detail-footer">
        <button type="button" className="secondary-button" disabled={busy} onClick={close}>取消</button>
        {team && preview && onDelivery && <button type="button" className="secondary-button" disabled={busy || !valid}
          onClick={() => void proceed(true)}>打开自动交付草稿</button>}
        <button type="button" className="primary-button" disabled={busy || !valid} onClick={() => void proceed()}>
          {preview ? team ? '打开分工草案' : '打开消息草稿' : '预览交接材料'}
        </button>
      </footer>
    </>}</DetailDialog>;
}
