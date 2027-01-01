import { useState } from 'react';
import type { ChatQuote } from '../../types/chat-types';
import { NarrativeLiveStatus } from '../conversation/transcript/NarrativeWorkstream';
import { SubagentAvatar } from '../subagents/SubagentAvatar';
import { RoomProgress } from './GroupReply';
import { chatReplyProgress, type ReplyProgressInput } from './chat-reply-progress';

type Speaker = { name: string; avatarId?: string };

export function ChatSpeaker({ speaker, onSelect }: { speaker: Speaker; onSelect?: () => void }) {
  const face = <>
    <SubagentAvatar className="chat-bot-speaker" name={speaker.name} id={speaker.avatarId} still />
    <span className="assistant-turn-name" title={speaker.name}>{speaker.name}</span>
  </>;
  return onSelect ? <button type="button" className="group-speaker" aria-label={'请' + speaker.name + '回复下一条'}
    title="点名回复下一条" onClick={onSelect}>{face}</button> : face;
}

// One status per request, independent of the number of assistant messages.
// Keep the timer and the room disclosure mounted when speakers change.
export function ChatReplyProgress(props: ReplyProgressInput & { startedAt?: number; onLocate?: (quote: ChatQuote) => void }) {
  const [expanded, setExpanded] = useState(false);
  const { subject, label, room } = chatReplyProgress(props, expanded);
  const status = <NarrativeLiveStatus subject={subject} label={label} startedAt={props.startedAt} />;
  return <div className="composer-reply-progress">
    {room ? <RoomProgress {...room} open={expanded} setOpen={setExpanded} onLocate={props.onLocate}>{status}</RoomProgress> : status}
  </div>;
}
