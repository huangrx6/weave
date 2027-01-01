import { ArrowLeft, ChevronRight, UserMinus } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { errorText } from '../../shared/lib/error-text';
import { LoadingState } from '../../shared/ui/LoadingState';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import type { TeamThread } from '../../types/team';
import { TeamBotAvatar } from './TeamBotAvatar';
import type { TeamParticipants } from './member-identity';
import { removedMemberMessages } from './removed-member-history';
import { formatRelativeTime } from './team-display';
import './styles/removed-member-history.css';

const BasicMarkdown = lazy(() => import('../../shared/markdown/BasicMarkdown'));

function HistoryTranscript({ member, people }: { member: TeamThread; people: TeamParticipants }) {
  // The keyed reader holds a settled conversation, independent of any live
  // updates that replace the active roster while this tab is open.
  const [source] = useState({ member, people });
  const [attempt, setAttempt] = useState(0);
  const [messages, setMessages] = useState<ReturnType<typeof removedMemberMessages>>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void window.piApi.teamThreadGet(source.member.id).then(detail => {
      if (active) setMessages(removedMemberMessages(source.member, detail, source.people));
    }).catch(cause => { if (active) setError(errorText(cause)); });
    return () => { active = false; };
  }, [source, attempt]);

  if (error) return <div role="alert" className="removed-member-error">{error}
    <button type="button" className="secondary-button is-compact"
      onClick={() => { setError(''); setAttempt(value => value + 1); }}>重试</button>
  </div>;
  if (!messages) return <LoadingState variant="section">正在读取历史对话…</LoadingState>;
  if (!messages.length) return <p className="t2-muted" role="status">该成员没有历史消息。</p>;
  return <Suspense fallback={<LoadingState variant="section">正在显示历史对话…</LoadingState>}>
    {messages.map(message => <article key={message.id} className="panel-block removed-member-message">
      <header><strong>{message.author}</strong>
        <time title={new Date(message.time).toLocaleString()}>{formatRelativeTime(message.time)}</time></header>
      {message.answer ? <BasicMarkdown>{message.text}</BasicMarkdown> : <p>{message.text}</p>}
    </article>)}
  </Suspense>;
}

export function RemovedMemberHistory({ members, people, onClose }: {
  members: TeamThread[];
  people: TeamParticipants;
  onClose: () => void;
}) {
  const [id, setId] = useState<string>();
  const selected = members.find(member => member.id === id);
  return <SideDrawer label="已移除成员" icon={UserMinus} onClose={onClose} itemKey={selected?.id}
    beforeEscape={() => { if (!selected) return false; setId(undefined); return true; }}>
    {selected && <div className="panel-toolbar removed-member-toolbar">
      <button type="button" className="icon-button is-compact" aria-label="返回已移除成员" title="返回已移除成员"
        onClick={() => setId(undefined)}><ArrowLeft aria-hidden /></button>
      <strong>{people.get(selected.id)?.name || selected.title}</strong><span>只读</span>
    </div>}
    <div className="panel-body-scroll panel-stack" key={selected?.id ?? 'list'} data-panel-content="">
      {selected ? <HistoryTranscript member={selected} people={people} /> : members.length > 0 && <div className="panel-block panel-list">{members.map(member => {
        const person = people.get(member.id);
        const name = person?.name || member.title;
        return <button type="button" className="removed-member-row" key={member.id} onClick={() => setId(member.id)}>
          <TeamBotAvatar id={person?.avatarId} name={name} engineId={member.engineId} />
          <span><strong>{name}</strong><small>{member.title} · #{member.seqNo}</small></span>
          <ChevronRight aria-hidden />
        </button>;
      })}</div>}
      {!members.length && <p className="t2-muted" role="status">没有已移除的成员。</p>}
    </div>
  </SideDrawer>;
}
