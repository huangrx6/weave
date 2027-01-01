import type { RoomTraceStep } from './room-trace-text.ts';
import { isSubagentStep } from './direct-subagent-run.ts';

type Note = Extract<RoomTraceStep, { kind: 'text' | 'compaction' }>;
export type RoomWorkRun = {
  kind: 'work';
  id: string;
  steps: Exclude<RoomTraceStep, Note>[];
  tools: number;
  failed: number;
};

// Keep prose and compactions at their own position. Only adjacent calls of
// the same kind share a disclosure. All retries and failures stay inspectable.
export function roomProgress(steps: readonly RoomTraceStep[], standalone?: ReadonlySet<string>) {
  const parts: (Note | RoomWorkRun)[] = [];
  for (const step of steps) {
    if (step.kind === 'text' || step.kind === 'compaction') {
      parts.push(step);
      continue;
    }
    let run = parts.at(-1);
    if (run?.kind !== 'work' || standalone?.has(run.id) || standalone?.has(step.id)
        || isSubagentStep(step) !== isSubagentStep(run.steps[0])) {
      run = { kind: 'work', id: step.id, steps: [], tools: 0, failed: 0 };
      parts.push(run);
    }
    run.steps.push(step);
    if (step.kind === 'tool') {
      run.tools++;
      if (step.status === 'failed') run.failed++;
    }
  }
  return parts;
}

type Action = {
  kind: 'inspect' | 'read' | 'search' | 'edit' | 'command' | 'web' | 'desktop' | 'agent' | 'task' | 'verify' | 'other';
  target?: string;
  file?: string;
  status?: 'running' | 'failed' | 'completed';
};

const verbs = {
  inspect: '检查工作区', read: '读取', search: '搜索', edit: '编辑', command: '执行命令',
  web: '访问网页', desktop: '操作电脑', agent: '协作', task: '更新任务', verify: '验证', other: '调用工具',
};

// The collapsed row describes the current action, or a brief account of the
// finished passage. Count calls, never infer a file count from shell commands.
export function roomActionSummary(actions: Action[], streaming: boolean) {
  const active = streaming ? actions.filter(a => a.status === 'running') : [];
  const current = active.length ? active : actions.filter(a => a.status === 'completed');
  const lead = current.length ? current : actions;
  const prefix = active.length ? '正在' : current.length ? '已' : '';
  const counts = new Map<Action['kind'], number>();
  for (const { kind } of lead) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const subjects = Array.from(counts, ([kind, count]) => {
    if (kind === 'command') return `执行 ${count} 条命令`;
    if (kind === 'other') return `调用 ${count} 次工具`;
    if (kind === 'read' || kind === 'edit' || kind === 'search') {
      if (count === 1) {
        const target = lead.find(a => a.kind === kind)?.target;
        if (target) return verbs[kind] + (kind === 'search' ? '「' + target + '」' : ' ' + target);
      }
      if (kind !== 'search') {
        const files = lead.filter(a => a.kind === kind).map(a => a.file);
        if (files.every(Boolean) && new Set(files).size === count) return verbs[kind] + ' ' + count + ' 个文件';
      }
      return verbs[kind] + ' ' + count + ' 次';
    }
    return verbs[kind] + (count > 1 ? ' ' + count + ' 次' : '');
  });
  const kind = lead[0]?.kind ?? 'other';
  return { kind, active: !!active.length,
    label: prefix + subjects.slice(0, 2).join('，') };
}
