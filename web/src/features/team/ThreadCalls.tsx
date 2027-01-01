import { useMemo } from 'react';
import type { TeamThread, TeamThreadEvent } from '../../types/team';
import { ThreadRequestEventsDrawer } from '../usage/ThreadRequestEventsDrawer';
import type { TeamParticipants } from './member-identity';

export function ThreadCalls({ thread, events, members, people, onClose }: {
  thread: TeamThread;
  events: TeamThreadEvent[];
  members?: TeamThread[];
  people: TeamParticipants;
  onClose: () => void;
}) {
  const team = members !== undefined;
  const sources = useMemo(() => [thread, ...(members || [])].map(item => ({
    id: item.id,
    name: people.get(item.id)?.name || item.title,
    conversationId: item.durableConversationId,
  })), [thread, members, people]);

  // CLI completions don't emit native request-recorded notifications.
  // Parallel turns can finish out of order, without changing the latest ID.
  const revision = JSON.stringify([
    events.filter(event => event.kind === 'agent_turn' && event.resolved).map(event => event.id),
    members?.map(member => [member.id, member.displayState, member.settledAt]),
  ]);

  return <ThreadRequestEventsDrawer key={thread.id} thread={thread} events={events} sources={sources} team={team} revision={revision}
    threadTitle={team ? thread.title : sources[0].name} onClose={onClose} />;
}
