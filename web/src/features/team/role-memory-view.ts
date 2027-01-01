import type { RoleMemoryItem } from '../../types/role-memory.ts';
import type { RoleSpace } from '../../types/role-spaces.ts';

// A reply describes the revision sent at that point in time. Never substitute
// today's edited value or reconstruct missing memories from the transcript.
export function referencedMemories(items: readonly RoleMemoryItem[], ids: readonly string[], revisions?: readonly number[]) {
  const byId = new Map(items.map(item => [item.id, item]));
  return ids.flatMap((id, index) => {
    const item = byId.get(id);
    if (!item) return [];
    if (revisions) return item.status === 'active' && item.revision === revisions[index] ? [item] : [];
    return item.status === 'pending' ? [item] : [];
  });
}

export function projectFilters(items: readonly Pick<RoleMemoryItem, 'projectKey' | 'project'>[]) {
  const unique = new Map(items.map(item => [item.projectKey, item.project]));
  const counts = new Map<string, number>();
  for (const label of unique.values()) counts.set(label, (counts.get(label) || 0) + 1);
  return Array.from(unique, ([value, label]) => ({
    value, label: counts.get(label) === 1 ? label : label + ' · ' + value.slice(-6),
  })).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
}

export function filterMemories(items: readonly RoleMemoryItem[], key: string) {
  const scoped = items.filter(item => !key || item.projectKey === key);
  return {
    project: scoped.filter(item => item.status === 'active' && !item.shared),
    team: scoped.filter(item => item.status === 'active' && item.shared),
    pending: scoped.filter(item => item.status === 'pending'),
  };
}

// Keep the space label when a task matches, but don't imply sibling tasks
// matched the query. Filtering never changes the source for a later export.
export function searchSpaces(spaces: readonly RoleSpace[], query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return spaces;
  const matches = (value: string) => value.toLowerCase().includes(needle);
  return spaces.flatMap(space => {
    if ([space.project, space.title, space.state].some(matches)) return [space];
    const tasks = space.tasks.filter(task => matches(task.title) || matches(task.state));
    return tasks.length ? [{ ...space, tasks }] : [];
  });
}

export function memorySource(item: RoleMemoryItem) {
  if (item.readOnly) return '团队提供';
  return item.sourceTitle || (item.sourceEventId ? '来自对话' : '手动添加');
}

export function searchMemories(items: readonly RoleMemoryItem[], query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return items;
  return items.filter(item =>
    [item.project, memorySource(item), item.redacted ? '' : item.text]
      .some(value => value.toLowerCase().includes(needle)));
}
