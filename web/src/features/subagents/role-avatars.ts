import catalog from '../../../../assets/settings/agent-avatars.json' with { type: 'json' };
import { colors, DEFAULT_AVATAR, eyes, materials, parsePorcelain, shapes } from './porcelain-avatars';

const portraits = import.meta.glob<string>('./avatars/*.svg', { eager: true, import: 'default' });
export const avatars: Record<string, string> = catalog;
export const avatarEntries = Object.entries(avatars);
export { DEFAULT_AVATAR };

export function avatarId(value?: string) {
  if (value && (Object.hasOwn(avatars, value) || parsePorcelain(value))) return value;
  return DEFAULT_AVATAR;
}

export function avatarSrc(value?: string) {
  return value && Object.hasOwn(avatars, value) ? portraits[`./avatars/${value}.svg`] : undefined;
}

export function avatarTitle(value: string) {
  const avatar = parsePorcelain(value);
  if (avatar) return [colors[avatar.color], shapes[avatar.shape], eyes[avatar.eyes], materials[avatar.material]].join(' · ');
  return avatars[avatarId(value)] || '默认头像';
}
