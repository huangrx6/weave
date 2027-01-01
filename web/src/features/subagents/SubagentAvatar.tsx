import { memo } from 'react';
import { avatarSrc } from './role-avatars';
import { defaultPorcelain, parsePorcelain } from './porcelain-avatars';
import { PorcelainAvatar } from './PorcelainAvatar';
import './styles/subagent-avatar.css';

export const SubagentAvatar = memo(function SubagentAvatar({ id, name, className = 'subagent-avatar', still, playful }: {
  id?: string; name?: string; className?: string; still?: boolean; playful?: boolean;
}) {
  const src = avatarSrc(id);
  if (!src) return <PorcelainAvatar {...(parsePorcelain(id) ?? defaultPorcelain(name))} className={className} still={still} playful={playful} />;
  return <img className={className} src={src} alt="" width={36} height={36} decoding="async" draggable={false} />;
});
