import type { RoomChoice } from '../../team/room-choices.ts';
import type { ParallelCandidate, ParallelDraft, ParallelGroup } from '../../../types/team.ts';
export type { ParallelAction, ParallelCandidate, ParallelDraft, ParallelGroup, ParallelTarget } from '../../../types/team.ts';

export function createParallelDraft(goal = ''): ParallelDraft {
  return {
    goal, criteria: [],
    candidates: (['A', 'B'] as const).map(id => ({
      id, roleId: '', requirement: '', writePaths: [], independent: true,
    })),
  };
}

// A previous member binding would reuse a session. Only offer local role presets.
export function parallelRoles(choices: RoomChoice[]) {
  return choices.filter(({ value, bot }) => value === 'bot:' + bot.id &&
    (!bot.executionHostId || bot.executionHostId === 'local'))
    .map(({ bot, label, engineId, model }) => ({
      value: bot.id, label, description: [engineId, model].filter(Boolean).join(' · '),
    }));
}

export const parallelStatus = {
  queued: '等待执行', running: '执行中', pending: '等待验证', passed: '验证通过', failed: '验证失败',
  manual: '待人工验收', accepted: '人工验收通过', error: '执行失败', cancelled: '已取消',
} satisfies Record<ParallelCandidate['status'], string>;

// The service grants these capabilities. A partially refreshed snapshot may only narrow them.
export function parallelActions(group: ParallelGroup, candidate: ParallelCandidate) {
  const { status, revision, files, cleaned } = candidate;
  const current = !cleaned && !!revision && group.candidates.includes(candidate);
  const verify = !group.declined && current && !!files.length && candidate.canVerify && !group.winner &&
    (group.phase === 'running' || group.phase === 'finished');
  return {
    accept: verify && status === 'manual' && !!group.criteria.length,
    verify: verify && ['pending', 'passed', 'failed'].includes(status),
    apply: !group.declined && current && candidate.canApply && !!files.length && !group.winner && group.phase === 'finished' &&
      (status === 'passed' || status === 'accepted') &&
      group.candidates.length === 2 && group.candidates.some(item => item.id !== candidate.id) &&
      group.candidates.every(item => !['queued', 'running', 'pending'].includes(item.status)),
    clean: current && candidate.canClean && group.winner !== candidate.id &&
      ['blocked', 'finished', 'applied'].includes(group.phase),
  };
}

export function parallelConfirmation(group: ParallelGroup, candidate: ParallelCandidate, kind: 'apply' | 'clean') {
  const { id, revision, files, branch, status } = candidate;
  const target = `工作空间「${group.roomName}」 · 方案 ${id}\n版本 ${revision}`;
  const list = files.length ? files.join('\n') : '无';
  if (kind === 'clean') return {
    title: '清理未采纳副本？',
    description: `${target}\n临时分支 · ${branch || '无'}\n未合入文件\n${list}\n\n将删除这份副本及其临时分支，保留历史回执。`,
    confirmLabel: '确认清理', tone: 'danger' as const,
  };
  const other = group.candidates.find(item => item.id !== id)!;
  return {
    title: '确认合回工作空间',
    description: `${target}\n${parallelStatus[status]}\n变更文件\n${list}\n\n本组只能合回一次。保留方案 ${other.id} 的副本。仅应用到当前空间，不提交或推送到项目分支。`,
    confirmLabel: `合回方案 ${id}`, kind: 'risk' as const,
  };
}
