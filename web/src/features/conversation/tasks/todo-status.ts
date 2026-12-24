import type { TodoHistoryPlan, TodoTask } from '../../../types/chat-types';

export const taskStatusNames = {
  active: '进行中',
  pending: '待开始',
  blocked: '阻塞',
  completed: '已完成',
  unfinished: '结束时未完成',
} as const;

export type TaskStatus = keyof typeof taskStatusNames;
export type TaskFilter = TaskStatus | 'all' | 'incomplete';

/** Tool entries still appear if no checklist snapshot was emitted, or the call failed. */
export function taskToolLabel(
  args: Record<string, unknown>,
  running: boolean,
  completed: boolean,
  progress?: string,
) {
  const count = Array.isArray(args.items) && args.items.length ? `${args.items.length} 项` : undefined;
  const target = typeof args.id === 'number' ? `#${args.id}` : undefined;
  const prefix = running ? '正在' : completed ? '已' : '';
  switch (args.action) {
    case 'sync':
      return { prefix: prefix + '更新任务清单', detail: progress || count };
    case 'createMany':
      return { prefix: prefix + '规划任务步骤', detail: count || progress };
    case 'start':
      return { prefix: prefix + '开始任务', detail: target || progress };
    case 'complete':
    case 'finish':
      return { prefix: prefix + '完成任务', detail: [target, progress].filter(Boolean).join(' · ') || undefined };
    default: {
      const subject = typeof args.subject === 'string' ? args.subject.trim().replace(/\s+/g, ' ') : '';
      return { prefix: prefix + '更新任务计划', detail: subject.length > 36 ? subject.slice(0, 35) + '…' : subject || progress };
    }
  }
}

export function taskIsBlocked(task: TodoTask, tasks: TodoTask[]) {
  return task.blockedBy?.some(id => tasks.some(other => other.id === id && other.status !== 'deleted'
    && !other.archivedAt && !other.closedAt && other.status !== 'completed')) ?? false;
}

export function historyTaskStatus(plan: TodoHistoryPlan, task: TodoTask): TaskStatus {
  if (task.status === 'completed') return 'completed';
  if (task.closedAt || plan.lifecycle === 'ended') return 'unfinished';
  if (task.status === 'in_progress') return 'active';
  return taskIsBlocked(task, plan.tasks) ? 'blocked' : 'pending';
}

export function matchesStatus(status: TaskStatus, filter: TaskFilter) {
  return filter === 'all' || status === filter || (filter === 'incomplete' && status !== 'completed');
}

export function matchesTaskQuery(plan: TodoHistoryPlan, task: TodoTask, query: string) {
  return !query || task.subject.toLowerCase().includes(query) || plan.title.toLowerCase().includes(query);
}

export function matchesTaskFilter(plan: TodoHistoryPlan, filter: TaskFilter, query = '') {
  return plan.tasks.some(task => task.status !== 'deleted' && !task.archivedAt
    && matchesTaskQuery(plan, task, query)
    && (filter === 'all' || matchesStatus(historyTaskStatus(plan, task), filter)));
}
