import { memo } from 'react';
import { SubagentAvatar } from '../subagents/SubagentAvatar';
import { TeamEngineIcon } from './TeamEngineBadge';
import './styles/team-bot-avatar.css';

export const TeamBotAvatar = memo(function TeamBotAvatar({ id, name, engineId, className = '' }: {
  id?: string; name?: string; engineId?: string; className?: string;
}) {
  const cls = className ? `team-bot-avatar ${className}` : 'team-bot-avatar';
  if (id === '' && engineId) return <TeamEngineIcon engineId={engineId} className={cls} />;
  return <SubagentAvatar id={id} name={name} className={cls} />;
});
