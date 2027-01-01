import type { TeamRoomBoard } from '../../types/team';

type RoomTask = TeamRoomBoard['tasks'][number];

// Keep the task board, transcript and outline on the same numbering, including cancelled batches.
export function roomBatchNumbers(tasks: readonly RoomTask[] = []) {
  const batches = new Map<string, number>();
  for (const task of tasks) {
    if (!batches.has(task.planId)) batches.set(task.planId, batches.size + 1);
  }
  return batches;
}

export function taskSubject(tasks: readonly { title?: unknown }[]) {
  const names = tasks.map(task => typeof task.title === 'string' ? task.title.trim() : '').filter(Boolean);
  const count = tasks.length;
  if (!names.length) return '';
  if (count === 1) return names[0];
  if (count === 2 && names.length === 2 && names[0] !== names[1] && names.join('').length <= 24) return names.join('、');
  return names[0] + ' 等 ' + count + ' 项';
}

export function roomBatchSubjects(tasks: readonly RoomTask[] = []) {
  const groups = new Map<string, RoomTask[]>();
  for (const task of tasks) {
    const group = groups.get(task.planId) ?? [];
    group.push(task);
    groups.set(task.planId, group);
  }
  return new Map(Array.from(groups, ([id, group], index) => [id, {
    number: groups.size > 1 ? index + 1 : undefined,
    title: taskSubject(group),
  }] as const));
}
