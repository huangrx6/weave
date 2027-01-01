import { createContext, useContext } from 'react';
import { ArrowRight, FileText, MessageCircle, NotebookPen, Sparkles } from 'lucide-react';
import type { TeamParticipants } from '../../team/member-identity';
import { TeamBotAvatar } from '../../team/TeamBotAvatar';
import type { BoardCard, SourceSummary } from './board-contract';
import { sourceKinds } from './source-index';

export const BoardPeople = createContext<TeamParticipants | undefined>(undefined);

export function NodeAuthor({ source, card }: { source?: SourceSummary; card?: BoardCard }) {
  const people = useContext(BoardPeople);
  const draft = card?.kind === 'draft';
  const note = card?.kind === 'note';
  const explanation = source?.kind === 'explanation';
  const anchor = explanation ? card?.materials[0] : undefined;
  const memberId = draft ? card.recipientId : source?.memberId;
  const member = memberId ? people?.get(memberId) : undefined;
  const answerer = !note && !explanation && memberId && (member?.name || source?.author);
  const asker = source?.asker || '你';
  const Icon = note ? NotebookPen : draft ? MessageCircle : explanation ? Sparkles : FileText;
  const name = answerer || (note ? '笔记' : draft ? '新问题' : explanation ? card?.title || '讲解' :
    source ? sourceKinds[source.kind] : '材料');
  return <span className="ws-node-author" data-overflow-hint="fields">
    {answerer ? <>
      {asker !== '你' && <><span className="ws-asker" data-hint-text={asker}>{asker}</span>
        <ArrowRight aria-label="提问给" /></>}
      <TeamBotAvatar name={answerer} id={member?.avatarId} />
    </> : <Icon aria-hidden />}
    <strong data-hint-text={name}>{name}</strong>
    {source?.turn ? <small>第 {source.turn} 轮</small> : null}
    {anchor?.ranges && <small>{anchor.turn ? '摘自第 ' + anchor.turn + ' 轮' : '来自选段'}</small>}
    {draft && answerer && <small>草稿</small>}
    {source?.ranges && <small>摘录</small>}
  </span>;
}
