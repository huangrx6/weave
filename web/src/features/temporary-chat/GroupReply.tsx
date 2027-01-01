import { type ReactNode, useCallback, useContext, useId, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowUpRight, AtSign, ChevronDown, ListChecks, Users, X } from 'lucide-react';
import { ActionMenu } from '../../shared/ui/ActionMenu';
import { Disclosure } from '../../shared/ui/useDisclosure';
import type { RoomProgressInfo } from './chat-reply-progress';
import type { ChatGroup, ChatQuote } from '../../types/chat-types';
import { groupAvatars } from './chat-group-members';
import { peekTemporary, subscribeTemporary } from './temporary-chat-store';
import { SubagentAvatar } from '../subagents/SubagentAvatar';
import { ModelPickerContext } from '../models/model-picker-context';
import { useChatSpace } from './chat-space-context';
import { roomWork, roomWorkLabel } from './room-work';
import { quoteOf } from './group-quote';
import { contributionKey, availableMembers, memberLabel, recipients, toggleRecipient } from './group-recipients';
import './styles/group-reply.css';

type RecipientProps = {
  group: ChatGroup;
  ids?: string[];
  onChange: (ids?: string[]) => void;
};

export function RoomRoster({ group }: { group: ChatGroup }) {
  const { history: { activeId, selection }, library, manage, manageGroup } = useChatSpace();
  const subscribe = useCallback((listener: () => void) => subscribeTemporary(activeId, listener), [activeId]);
  const speakingId = useSyncExternalStore(subscribe, () => peekTemporary(activeId)?.speaking?.speaker.id);
  const deciding = useSyncExternalStore(subscribe, () => peekTemporary(activeId)?.considering);
  const reviewing = useSyncExternalStore(subscribe, () => peekTemporary(activeId)?.reviewing);
  const waiting = useSyncExternalStore(subscribe, () => peekTemporary(activeId)?.waitingIds);
  const modelMode = useSyncExternalStore(subscribe, () => peekTemporary(activeId)?.settings.modelMode);
  const { models } = useContext(ModelPickerContext);
  const faces = groupAvatars(group.members);
  const model = selection?.label || selection?.modelRef;
  const roomModel = selection && model && [selection.providerName, model,
    selection.unavailable ? '房间模型不可用' : selection.pending ? '下轮房间模型' : '房间模型'].filter(Boolean).join(' · ');
  return <div className="room-roster" role="group" aria-label="房间成员">
    {group.members.map(member => {
      const name = memberLabel(member, group.members);
      const activity = speakingId === member.id ? '正在发言' : deciding?.includes(member.id) ? (reviewing ? '正在独立核对' : '正在考虑接话')
        : waiting?.includes(member.id) ? '等待发言' : undefined;
      const bot = library.bots.find(item => item.id === member.id);
      const status = bot?.unavailable || member.unavailable;
      const memberModel = bot?.model ? models.find(item => item.id === bot.model)?.name || bot.model : '跟随聊天默认';
      return <button key={member.id} type="button" className="room-member"
        aria-label={'查看资料 · ' + name} aria-haspopup="dialog" title={name}
        data-hint-heading={activity ? name + ' · ' + activity : name} data-hint-summary={status || bot?.description}
        data-hint-engine={modelMode === 'fixed' ? roomModel : bot && !status ? '成员模型 · ' + memberModel : undefined} data-hint-width="auto"
        disabled={!bot} data-speaking={speakingId === member.id || undefined}
        data-pending={activity && speakingId !== member.id || undefined} aria-description={activity}
        onClick={() => manage({ botId: member.id })}>
        <SubagentAvatar id={faces.get(member.id)} name={member.name} still />
      </button>;
    })}
    <button type="button" className="room-manage" aria-label="管理房间成员" title="管理房间成员"
      aria-haspopup="dialog" onClick={manageGroup}>
      <Users aria-hidden />{group.members.length}
    </button>
    <RoomWorkMenu key={activeId} id={activeId} />
  </div>;
}

function RoomWorkMenu({ id }: { id: string }) {
  const subscribe = useCallback((listener: () => void) => subscribeTemporary(id, listener), [id]);
  const messages = useSyncExternalStore(subscribe, () => peekTemporary(id)?.messages);
  const busy = useSyncExternalStore(subscribe, () => peekTemporary(id)?.busy);
  const work = roomWork(messages ?? [], !!busy);
  return work.length ? <TurnWorkMenu key={work[0].requestId} id={id} work={work} /> : null;
}

function TurnWorkMenu({ id, work }: { id: string; work: ReturnType<typeof roomWork> }) {
  const { showSource } = useChatSpace();
  const [anchor, setAnchor] = useState<HTMLElement>();
  const active = work.filter(row => row.state === '进行中').length;
  const label = active ? active + ' 项进行中' : work.length + ' 项协作';
  return <>
    <button type="button" className="room-manage room-work" aria-haspopup="menu" aria-expanded={!!anchor}
      aria-label={'本轮任务 · ' + label} title="查看本轮任务" onClick={event => setAnchor(anchor ? undefined : event.currentTarget)}>
      <ListChecks aria-hidden /><span>{label}</span>
    </button>
    {anchor && <ActionMenu anchor={anchor} placement="below" label="本轮任务" onClose={() => setAnchor(undefined)}
      items={work.map(row => {
        const { key, member, from, state, reply, requestId } = row;
        return {
          id: key, label: roomWorkLabel(row), description: [from, member.name].filter(Boolean).join(' → ') + ' · ' + state,
          iconNode: <SubagentAvatar id={member.avatarId} name={member.name} still />,
          run: () => showSource({ chatId: id, requestId, answer: reply && quoteOf(reply)?.quote }),
        };
      })} />}
  </>;
}

export function RecipientMenu({ group, ids, onChange }: RecipientProps) {
  const [anchor, setAnchor] = useState<HTMLElement>();
  const available = availableMembers(group);
  const selected = recipients(group, ids).length ? ids : undefined;
  const allLabel = group.members.some(member => member.name === '所有人') ? '点名所有成员' : '所有人';
  return <>
    <button className="icon-button" type="button" aria-label="选择回复成员"
      aria-expanded={!!anchor} aria-haspopup="menu" title="选择回复成员"
      onClick={e => setAnchor(anchor ? undefined : e.currentTarget)}>
      <AtSign aria-hidden />
    </button>
    {anchor && <ActionMenu anchor={anchor} placement="above" label="选择回复成员" closeOnSelect={false}
      onClose={() => setAnchor(undefined)} items={[
        { label: allLabel, icon: Users, checked: selected?.length === available.length,
          run: () => { setAnchor(undefined); onChange(available.map(member => member.id)); } },
        ...available.map((member, index) => ({
          id: member.id, label: memberLabel(member, group.members),
          iconNode: <SubagentAvatar id={member.avatarId} name={member.name} still />,
          dividerBefore: index === 0, checked: !!selected?.includes(member.id),
          run: () => onChange(toggleRecipient(selected, member.id)),
        })),
        ...ids ? [{ label: '清除点名', icon: X, dividerBefore: true, run: () => { setAnchor(undefined); onChange(); } }] : [],
      ]} />}
  </>;
}

export function RecipientChips({ group, ids, onChange }: RecipientProps) {
  if (!ids) return null;
  const selected = recipients(group, ids);
  return <div className="group-addresses" role="group" aria-label="本轮回复成员">
    {!selected.length ? <span>请选择回复成员。</span> : selected.map(member =>
      <button key={member.id} type="button" className="group-address ref-chip is-mention" data-overflow-hint="fields"
        aria-label={'取消点名 ' + memberLabel(member, group.members)}
        onClick={() => onChange(toggleRecipient(ids, member.id))}>
        <span className="ref-chip-label" data-hint-text="">{memberLabel(member, group.members)}</span><X aria-hidden />
      </button>)}
    {selected.length !== 1 &&
      <button type="button" className="group-address-clear" onClick={() => onChange()}>清除点名</button>}
  </div>;
}

export function RoomProgress({ group, members, stage, source, speaking, deciding, reviewing, waiting, open, setOpen, onLocate, children }: RoomProgressInfo & {
  open: boolean;
  setOpen: (open: boolean) => void;
  onLocate?: (quote: ChatQuote) => void;
  children: ReactNode;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  const active = speaking?.speaker;
  const faces = active ? [group.members.find(item => item.id === active.id) ?? active] : deciding.slice(0, 3);
  const pending = [...deciding, ...waiting];
  return <div className="chat-room-progress" onKeyDown={event => {
    if (event.key === 'Escape' && open) { event.stopPropagation(); close(); }
  }}>
    <button ref={trigger} type="button" className="room-progress-trigger" aria-expanded={open} aria-controls={id}
      title="本轮发言进度" onClick={() => setOpen(!open)}>
      {!!faces.length && <span className="room-progress-faces" aria-hidden="true">
        {faces.map(bot => <SubagentAvatar key={bot.id} id={bot.avatarId} name={bot.name} still />)}
      </span>}
      {children}
      {!!waiting.length && !open && <span className="room-progress-waiting">{waiting.length} 位待发言</span>}
      {speaking?.total && speaking.total > 1 && <span>{speaking.index}/{speaking.total}</span>}
      <ChevronDown aria-hidden />
    </button>
    <Disclosure id={id} open={open} className="room-progress-details">
      {() => <div>
        {!members.length && !pending.length && <p>根据这条消息和最近的讨论，选择合适的成员发言。</p>}
        {members.map((member, index) => {
          const face = group.members.find(item => item.id === member.id) ?? member;
          const name = memberLabel(member, members);
          const target = onLocate && source(member);
          const current = active && contributionKey(member) === contributionKey(active);
          const content = <>
            <SubagentAvatar name={member.name} id={face.avatarId} still />
            <span className="room-progress-name" data-overflow-hint="fields">
              <span data-hint-text="">{name}</span>
              {member.work && member.work.title !== '协作任务' && <span data-hint-text="">{member.work.title}</span>}
            </span>
            <span role={current ? 'status' : undefined}>{stage(member)}{target && <ArrowUpRight aria-hidden />}</span>
          </>;
          return target ? <button key={contributionKey(member)} type="button" title="查看这条回复"
            aria-label={`查看第 ${index + 1} 条回复 · ${name}`}
            onClick={() => { close(); onLocate?.(target); }}>{content}</button>
            : <div key={contributionKey(member)} data-active={current || undefined}>{content}</div>;
        })}
        {pending.map(member => <div key={'pending:' + member.id} data-active={deciding.includes(member) || undefined}>
          <SubagentAvatar name={member.name} id={member.avatarId} still />
          <span className="room-progress-name" data-overflow-hint="fields">
            <span data-hint-text="">{memberLabel(member, group.members)}</span>
          </span>
          <span>{deciding.includes(member) ? (reviewing ? '正在独立核对' : '考虑接话中') : '等待发言'}</span>
        </div>)}
      </div>}
    </Disclosure>
  </div>;
}
