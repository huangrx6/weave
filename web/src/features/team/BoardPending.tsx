import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, ShieldQuestion } from 'lucide-react';
import { ToolConfirmCard } from '../../shared/ui/ConfirmDialog';
import { PopoverSurface } from '../../shared/ui/PopoverSurface';
import { usePopoverDismiss } from '../../shared/ui/usePopoverDismiss';
import type { TeamThread, TeamThreadEvent } from '../../types/team';
import { useConfirmationInbox } from '../permissions/ConversationConfirmations';
import { watchTeamAttention } from './attention-actions';
import { decisionSummary, memberDecisions, pendingRoster, pendingTool } from './board-pending';
import type { TeamParticipants } from './member-identity';
import { TeamBotAvatar } from './TeamBotAvatar';
import './styles/board-pending.css';

// The room snapshot includes the manager's events, but only summaries of members.
// Subscribe to the same non-streaming changes as the inbox while the board is visible.
function useMemberDecisions(workspace: string, memberIds: string[]) {
  const scope = JSON.stringify(memberIds.sort());
  const [snapshot, setSnapshot] = useState<{ scope: string; items: ReturnType<typeof memberDecisions> }>();
  useEffect(() => {
    const ids = new Set<string>(JSON.parse(scope));
    if (!ids.size) return;
    let revision = 0;
    async function refresh() {
      const ticket = ++revision;
      const next = await window.piApi.teamAttention(workspace).catch(() => undefined);
      if (revision !== ticket) return;
      const items = next?.workspace === workspace ? memberDecisions(workspace, ids, next.needsYou) : [];
      setSnapshot({ scope, items });
    }
    const stop = watchTeamAttention(refresh);
    void refresh();
    return () => { revision++; stop(); };
  }, [workspace, scope]);
  return snapshot?.scope === scope ? snapshot.items : [];
}

type Props = {
  thread: TeamThread;
  members: TeamThread[];
  decisions: TeamThreadEvent[];
  people: TeamParticipants;
  onConversation: (id: string) => void;
  reviewId?: string;
  onReview: (eventId: string) => void;
};

export function BoardPending({ thread, members, decisions, people, onConversation, reviewId, onReview }: Props) {
  const roster = pendingRoster(thread, members);
  const items = useMemberDecisions(thread.workspace, roster.slice(1).map(member => member.id));
  const { requests, respond, locate } = useConfirmationInbox();
  const rows = roster.flatMap(member => {
    const request = pendingTool(member, requests);
    const id = member.id;
    const pending = id === thread.id ? decisions.filter(item => item.threadId === id).flatMap(decisionSummary)
      : items.filter(item => item.threadId === id);
    if (id === thread.id && reviewId) pending.push({ id: reviewId, threadId: id, label: '任务验收' });
    return request || pending.length ? [{ id, request, pending }] : [];
  });
  const count = rows.reduce((n, row) => n + Number(!!row.request) + row.pending.length, 0);
  const trigger = useRef<HTMLButtonElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [open, setOpen] = useState(false);
  usePopoverDismiss(open && count > 0, setOpen, trigger, surface);
  useEffect(() => { if (!count) setOpen(false); }, [count]);
  if (!count) return null;

  return <aside className="board-pending" aria-label="工作空间待确认">
    <button type="button" className="secondary-button is-compact" ref={trigger}
      aria-expanded={open} aria-controls={open ? listId : undefined} onClick={() => setOpen(!open)}>
      <ShieldQuestion size={15} aria-hidden />待确认 {count}<ChevronDown size={14} aria-hidden />
    </button>
    {open && <PopoverSurface ref={surface} id={listId} className="board-pending-list">
      {rows.map(({ id, request, pending }) => {
        const person = people.get(id);
        const name = person?.name || (id === thread.id ? '项目经理' : '团队成员');
        return <section key={id} aria-label={name}>
          <header><TeamBotAvatar name={name} id={person?.avatarId} engineId={person?.engineId} />{name}</header>
          {request && <ToolConfirmCard key={request.renderKey} request={request} sendFailed={request.sendFailed}
            onRespond={result => respond(request, result)} />}
          {pending.map(event => <div className="board-pending-decision" key={event.id}>
            <span>{event.label}</span>
            <button type="button" className="text-button" onClick={() => {
              if (event.id === reviewId) return onReview(reviewId);
              locate({ key: 'thread:' + id, eventId: event.id });
              onConversation(id);
            }}>去对话处理<ChevronRight size={14} aria-hidden /></button>
          </div>)}
        </section>;
      })}
    </PopoverSurface>}
  </aside>;
}
