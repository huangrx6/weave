import type { ComponentProps } from 'react';
import type { TeamRoute } from '../../types/team';
import { TeamThreadCanvas } from './TeamThreadCanvas';
import './styles/team-canvas.css';
import './styles/team-threads.css';

export type { TeamRoute };

// The project gallery owns creation. Attention and role management are
// handled by the shell, so this mount can only represent an existing thread.
type Props = Omit<ComponentProps<typeof TeamThreadCanvas>, 'cwd' | 'threadId' | 'activeTab'> & {
  route: Extract<TeamRoute, { view: 'thread' }>;
};

export function TeamCanvas({ route, ...props }: Props) {
  return (
    <main className="team-canvas" aria-label="多智能体协作工作台">
      <TeamThreadCanvas {...props} cwd={route.cwd} threadId={route.threadId} activeTab={route.tab || 'chat'} />
    </main>
  );
}
