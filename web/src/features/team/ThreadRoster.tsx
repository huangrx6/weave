import {
  Activity, CheckCheck, CircleAlert, CircleCheck, CircleDashed, Clock3, Ellipsis, FolderGit2,
  ListChecks, LoaderCircle, LocateFixed, Pencil, Square, UserMinus, UserRoundPlus,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ActionMenu, type MenuAction, type MenuPosition } from '../../shared/ui/ActionMenu';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { ReplyCardMark } from '../../shared/ui/ReplyCard';
import { MemoryIcon } from '../../shared/ui/studio-icons';
import { useToast } from '../../shared/ui/Toast';
import { useConfirmationInbox } from '../permissions/ConversationConfirmations';
import type { TeamBot, TeamPlanNode, TeamRoomBoard, TeamThread, TeamThreadDisplayState } from '../../types/team';
import { TeamBotAvatar } from './TeamBotAvatar';
import { ENGINE_META } from './TeamEngineBadge';
import { roomLeaderAvatar, visibleDraftMembers, type TeamParticipants } from './member-identity';
import { DISPLAY_STATE_LABEL, roomIdleLabel, SUBSTATE_LABEL } from './team-display';
import { isRemoteThread, remoteStateLabels } from './remote-member';
import { rosterControls } from './thread-roster';
import { currentRoomReview, memberReviewLabel } from './room-review';
import './styles/thread-roster.css';

type Row = {
  id: string;
  name: string;
  avatarId?: string;
  engineId: string;
  label: string;
  state: TeamThreadDisplayState;
  substate?: string;
  task?: string;
  remote?: string;
  member?: TeamThread;
};

const icons = { pending: CircleDashed, running: LoaderCircle, needs_you: CircleAlert, ready: CircleCheck, settled: CheckCheck };

function statusIcon(state: TeamThreadDisplayState, substate?: string) {
  switch (substate) {
    case 'assigning': return <Pencil />;
    case 'invited': return <UserRoundPlus />;
    case 'awaiting_plan': case 'awaiting_plan_approval': return <ReplyCardMark name="plan" />;
    case 'awaiting_permission': return <ReplyCardMark name="permission" />;
    case 'awaiting_answer': case 'awaiting_human_reply': return <ReplyCardMark name="question" />;
    case 'paused': case 'stopped': case 'relay_cap': return <ReplyCardMark name="pause" />;
    case 'failed': case 'interrupted': case 'output_incomplete': case 'not_sent': return <ReplyCardMark name="error" />;
    case 'waiting_task': case 'queued': case 'waiting_deps': case 'summary_queued': return <Clock3 />;
    case 'draft': return <CircleDashed />;
    case 'completed': return <CircleCheck />;
    case 'in_review': case 'ready_for_review': return <ListChecks />;
  }
  const Icon = icons[state];
  return <Icon />;
}

function threadRow(member: TeamThread, name: string, avatarId?: string): Row {
  return {
    id: member.id, member, name, avatarId, engineId: member.engineId, task: member.title,
    remote: isRemoteThread(member) ? ['远程', member.remote?.target.hostName].filter(Boolean).join(' · ') : undefined,
    label: roomIdleLabel(member) || SUBSTATE_LABEL[member.internalSubstate] || DISPLAY_STATE_LABEL[member.displayState],
    state: member.displayState, substate: member.internalSubstate,
  };
}

export type RosterAction = 'todo' | 'calls' | 'memory' | 'stop' | 'location';

type Props = {
  taskBoard: boolean;
  leadName: string;
  thread: TeamThread;
  bots: Record<string, TeamBot>;
  members: TeamThread[];
  people: TeamParticipants;
  proposed?: TeamPlanNode[];
  manualAssignment?: boolean;
  invite?: ReactNode;
  selectedId?: string;
  roomBoard?: TeamRoomBoard;
  deliveryActive?: boolean;
  managerAnswer?: boolean;
  readOnly?: boolean;
  onAction: (member: TeamThread, action: RosterAction) => void;
  onRefresh: () => Promise<void>;
  onChoose: (id: string) => void;
  onReview: (id: string) => void;
  onEdit: (key: string) => void;
  onRelay: () => void;
};

export function ThreadRoster({ taskBoard, thread, leadName, bots, members, people, proposed, manualAssignment,
  selectedId, roomBoard, deliveryActive, managerAnswer, readOnly, onAction, onRefresh, onChoose, onReview, onEdit, onRelay, invite }: Props) {
  const [menu, setMenu] = useState<{ id: string; position: MenuPosition }>();
  const [removing, setRemoving] = useState(false);
  const confirmation = useActionConfirmation();
  const toast = useToast();
  const { requests, locate } = useConfirmationInbox();
  const heads = new Map(requests.map(request => [request.owner?.key, request.id]));
  function attention(member: TeamThread) {
    if (manualAssignment && member.id === thread.id) return;
    const requestId = heads.get('thread:' + member.id);
    if (requestId) return { label: '待授权', requestId };
    if (member.remote?.pending && member.remote.pending.state !== 'running') {
      return { label: remoteStateLabels[member.remote.pending.state] };
    }
    if (member.displayState === 'needs_you' && member.internalSubstate?.startsWith('awaiting_')) {
      return { label: SUBSTATE_LABEL[member.internalSubstate] || '待处理' };
    }
  }
  const roster = [thread, ...members];
  const waiting = new Map(roster.flatMap(member => {
    const item = attention(member);
    return item ? [[member.id, item] as const] : [];
  }));
  const rows = members.map(member => {
    const person = people.get(member.id);
    return threadRow(member, person?.name || '团队成员', person?.avatarId);
  });
  const leadAvatarId = roomLeaderAvatar(thread, bots[thread.botPresetId]);
  const drafts = members.length && !thread.roomId ? []
    : visibleDraftMembers(proposed || [], bots, thread, members, people, ENGINE_META).filter(group => !group.memberId);
  const heading = taskBoard ? '团队' : '成员';

  function openMember(id: string) {
    setMenu(undefined);
    const prompt = waiting.get(id);
    if (prompt) locate({ key: 'thread:' + id, requestId: prompt.requestId });
    onChoose(id);
  }

  async function removeMember(member: TeamThread, name: string) {
    if (removing || !await confirmation.confirm({
      title: '从此工作空间移除「' + name + '」？',
      description: '移除后，该成员不再接收新任务。历史对话可在「更多」的「已移除成员」中查看，任务记录和 Bot 记忆会保留。',
      confirmLabel: '移除成员', tone: 'danger',
    })) return;
    setRemoving(true);
    try {
      await window.piApi.teamRoomRemoveMember(thread.id, member.id);
      await onRefresh();
      toast.success('已从此工作空间移除「' + name + '」');
    } catch (error) {
      toast.error(error);
    } finally {
      setRemoving(false);
    }
  }

  function actions(member: TeamThread, name: string) {
    const controls = rosterControls(thread, member, roomBoard, readOnly, managerAnswer);
    const blocked = deliveryActive ? '请等待本批自动交付结束' :
      controls.removeReason || (waiting.has(member.id) ? '请先处理待确认请求' : '');
    const items: MenuAction[] = [
      { label: '任务清单', icon: ListChecks, run: () => onAction(member, 'todo') },
      { label: '调用记录', icon: Activity, run: () => onAction(member, 'calls') },
    ];
    if (controls.memory) items.push({ label: '查看 Bot 记忆', icon: MemoryIcon, run: () => onAction(member, 'memory') });
    if (controls.location) items.push({ label: '工作目录与分支', icon: FolderGit2, run: () => onAction(member, 'location') });
    if (waiting.has(member.id)) items.push({
      label: '定位到待处理请求', icon: LocateFixed, run: () => openMember(member.id),
    });
    const review = currentRoomReview(roomBoard);
    if (review?.state === 'pending' && memberReviewLabel(member.id, thread.id, roomBoard)) items.push({
      label: '查看验收', icon: ListChecks, run: () => onReview(review.eventId),
    });
    const manager = !!thread.roomId && member.id === thread.id;
    if (controls.stop) {
      items.push({ label: manager ? '停止本轮回答' : '停止运行', icon: Square, run: () => onAction(member, 'stop') });
    }
    if (controls.removeReason !== undefined) items.push({
      label: '从此工作空间移除', icon: UserMinus, dividerBefore: true, destructive: true,
      disabled: removing || !!blocked, description: blocked || undefined,
      run: () => void removeMember(member, name),
    });
    return items;
  }

  function row(item: Row, kind: 'lead' | 'child' | 'draft') {
    const selected = kind !== 'draft' && selectedId === item.id;
    const engine = ENGINE_META[item.engineId]?.shortName || item.engineId;
    const engineLabel = engine !== item.name.replace(/ \d+$/, '') ? engine : undefined;
    const prompt = kind === 'draft' ? undefined : waiting.get(item.id);
    const editing = manualAssignment && kind === 'lead';
    const review = !editing && !prompt && item.member && item.state === 'ready'
      ? memberReviewLabel(item.id, thread.id, roomBoard) : undefined;
    const status = editing ? '分配中' : prompt ? prompt.label : review || item.label;
    const state = prompt || review ? 'needs_you' : item.state;
    const substate = editing ? 'assigning' : prompt?.requestId ? 'awaiting_permission'
      : review ? review === '待验收' ? 'in_review' : 'output_incomplete'
      : item.member?.remote?.pending?.state ?? item.substate;
    const meta = [item.remote, status].filter(Boolean).join(' · ');
    const label = [item.name, engineLabel, meta].filter(Boolean).join(' · ');
    const hint = item.task && item.task !== item.name ? label + ' · ' + item.task : label;
    const choose = <button type="button" key={kind + item.id} data-thread-id={kind === 'draft' ? undefined : item.id} aria-current={selected ? 'page' : undefined}
      className={'collab-nav-row ' + (kind === 'lead' ? 'collab-leader' : 'collab-choose')}
      title={hint} aria-label={label} data-state={state} data-draft={kind === 'draft' || undefined}
      data-hint-heading={item.name} data-hint-summary={item.task} data-hint-meta={meta}
      data-hint-engine={engineLabel}
      onClick={() => kind === 'draft' ? onEdit(item.id) : openMember(item.id)}>
      <TeamBotAvatar id={item.avatarId} name={item.name} engineId={item.engineId} />
      <span className="collab-nav-name">{item.name}</span>
      <span className="collab-nav-status" data-substate={substate} title={meta} aria-hidden="true">
        {statusIcon(state, substate)}
      </span>
    </button>;
    // Draft assignments have no member menu.
    if (!item.member) return choose;
    const open = menu?.id === item.id;
    return <div className="collab-nav-item" key={kind + item.id} data-open={open || undefined}
      onContextMenu={event => {
        event.preventDefault();
        const anchor = (event.target as Element).closest('button') ?? event.currentTarget.querySelector('button')!;
        setMenu({ id: item.id, position: { anchor, x: event.clientX, y: event.clientY } });
      }}
      onKeyDown={event => {
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
        event.preventDefault();
        setMenu({ id: item.id, position: { anchor: event.target as HTMLElement, placement: 'below' } });
      }}>
      {choose}
      <button type="button" className="icon-button is-compact collab-nav-more" aria-label={item.name + '的更多操作'}
        title="更多操作" aria-haspopup="menu" aria-expanded={open}
        onClick={event => setMenu(open ? undefined : { id: item.id, position: { anchor: event.currentTarget, placement: 'below' } })}>
        <Ellipsis aria-hidden />
      </button>
    </div>;
  }

  const target = menu && roster.find(member => member.id === menu.id);
  const targetName = target?.id === thread.id ? leadName : (target && people.get(target.id)?.name) || '团队成员';
  return <nav className="collab-nav" aria-label={heading}>
    <div className="collab-nav-heading">{heading}{invite}</div>
    {row(threadRow(thread, leadName, leadAvatarId), 'lead')}
    <div className="collab-nav-members">
      {rows.map(item => row(item, 'child'))}
      {thread.roomId && drafts.length > 0 && <div className="collab-nav-heading">待加入</div>}
      {drafts.map(({ node, taskKeys, name, avatarId, engineId, unresolved }) => row({
        id: node.key, name, avatarId, engineId, task: taskKeys.length > 1 ? taskKeys.length + ' 项任务' : node.title,
        state: unresolved ? 'needs_you' : 'pending', substate: unresolved ? undefined : 'invited',
        label: unresolved ? '点击调整分工' : '待批准，点击调整分工',
      }, 'draft'))}
      {thread.internalSubstate === 'relay_cap' &&
        <button type="button" className="secondary-button" onClick={onRelay}>继续自动接力</button>}
    </div>
    {menu && target && <ActionMenu key={target.id} {...menu.position} label={targetName + '的操作'} hint={targetName}
      items={actions(target, targetName)} onClose={() => setMenu(undefined)} />}
    {confirmation.dialog}
  </nav>;
}
