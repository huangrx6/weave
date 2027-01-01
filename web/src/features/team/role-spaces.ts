import type { RoleSpace } from '../../types/role-spaces';
import type { TeamBot } from '../../types/team';

export function groupRoleSpaces(spaces: readonly RoleSpace[]) {
  const result = new Map<string, RoleSpace[]>();
  for (const space of spaces) {
    const group = result.get(space.roleId);
    if (group) group.push(space);
    else result.set(space.roleId, [space]);
  }
  return result;
}

export function matchingRoles(bots: TeamBot[], grouped: Map<string, RoleSpace[]>, query: string) {
  const terms = query.toLowerCase().trim().split(/\s+/);
  if (!terms[0]) return bots;
  return bots.filter(bot => {
    const spaces = grouped.get(bot.id) || [];
    const haystack = [bot.name, bot.title, bot.description, bot.engineId === 'pi-studio' ? 'Weave' : bot.engineId,
      ...spaces.flatMap(space => [space.title, space.project])].join(' ').toLowerCase();
    return terms.every(term => haystack.includes(term));
  });
}
