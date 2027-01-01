import { useState } from 'react';
import { ChevronDown, Plus } from 'lucide-react';
import type { TeamThread } from '../../types/team';
import { roomLeaderAvatar, type TeamParticipants } from './member-identity';
import { SubagentAvatar } from '../subagents/SubagentAvatar';
import { TeamBotAvatar } from './TeamBotAvatar';
import { RoomPickerDialog, type RoomControls } from './RoomPickerDialog';
import './styles/room-members.css';

export function RoomWelcome({ controls, leaderAvatar, members, people, onCompose }: {
  controls: RoomControls | null;
  leaderAvatar?: string;
  members: TeamThread[];
  people: TeamParticipants;
  onCompose: () => void;
}) {
  // Keep the first teammates next to the lead as the group grows.
  const group = [...members].sort((a, b) => a.seqNo - b.seqNo).slice(0, 4);
  function portrait(index: number) {
    const member = group[index];
    const person = member && people.get(member.id);
    return person && <TeamBotAvatar key={member.id} id={person.avatarId} name={person.name} engineId={person.engineId}
      className={index < 2 ? 'room-companion' : 'room-companion is-outer'} />;
  }
  return <section className="t2-chat-empty room-welcome" aria-label="工作空间">
    <div className="room-welcome-faces">
      {portrait(2)}{portrait(0)}
      <button type="button" className="room-welcome-lead" aria-label="开始输入消息" onClick={onCompose}>
        <SubagentAvatar id={leaderAvatar} name="项目经理" playful />
      </button>
      {portrait(1)}{portrait(3)}
    </div>
    <h2>{members.length ? `${members.length} 位成员已加入` : '今天想做点什么？'}</h2>
    {controls && <LeaderPicker key={controls.thread.id} {...controls} members={members} />}
  </section>;
}

function LeaderPicker(props: RoomControls & { members: TeamThread[] }) {
  const { thread, bots } = props;
  const [open, setOpen] = useState(false);
  const actor = bots.find(bot => bot.id === thread.botPresetId);
  const name = actor?.name || (thread.botPresetId ? '请重新选择' : '默认项目经理');
  return <>
    <button type="button" className="room-picker-trigger"
      aria-label={'选择项目经理，' + name} aria-haspopup="dialog" aria-expanded={open}
      title={'选择项目经理 · ' + name} onClick={() => setOpen(true)}>
      <SubagentAvatar id={roomLeaderAvatar(thread, actor)} name={name} />
      <span>{name}</span><ChevronDown size={12} aria-hidden />
    </button>
    {open && <RoomPickerDialog {...props} leader title="选择项目经理" onClose={() => setOpen(false)} />}
  </>;
}

export function RoomInviteButton({ disabledReason, open, onOpen }: {
  disabledReason?: string;
  open: boolean;
  onOpen: () => void;
}) {
  return <button type="button" className="collab-nav-add" aria-label="添加成员" aria-haspopup="dialog" aria-expanded={open}
    title={disabledReason || '邀请协作'} aria-description={disabledReason} disabled={!!disabledReason} onClick={onOpen}>
    <Plus size={15} aria-hidden /><span>邀请协作</span>
  </button>;
}
