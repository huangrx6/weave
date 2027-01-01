import type { TeamAttentionNeedsYouItem, TeamAttentionSnapshot, TeamPermissionDecision } from '../../types/team';
import { SUBSTATE_LABEL } from './team-display.ts';

export type AttentionChoice =
  | { kind: 'permission'; decision: TeamPermissionDecision; label: string }
  | { kind: 'reply'; label: string }
  | { kind: 'retry' | 'relay'; label: string };

export type AttentionTarget = { item: TeamAttentionNeedsYouItem; choice: AttentionChoice };

// A team update may be followed by its badge in the same burst. Neither
// streaming text nor review progress changes the list of actionable items.
export function watchTeamAttention(refresh: () => void) {
  let timer: number | undefined;
  const schedule = () => {
    if (timer !== undefined) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      refresh();
    }, 100);
  };
  const offTeam = window.piApi.onTeamStateChanged?.(event => {
    if (!event?.streaming && !event?.reviewProgress) schedule();
  });
  const offBadge = window.piApi.onAttentionBadgeChanged?.(schedule);
  return () => {
    window.clearTimeout(timer);
    offTeam?.();
    offBadge?.();
  };
}

export function stillPending(item: TeamAttentionNeedsYouItem, next: TeamAttentionSnapshot) {
  return next.needsYou.some(candidate => candidate.id === item.id && candidate.kind === item.kind
    && candidate.createdAt === item.createdAt && candidate.content === item.content && candidate.threadId === item.threadId
    && candidate.workspace === item.workspace && candidate.engineId === item.engineId
    && candidate.botName === item.botName && JSON.stringify(candidate.payload) === JSON.stringify(item.payload));
}

// Remote failures must be reviewed in the member pane. Replaying a generic
// retry here could duplicate a dispatch whose receipt is still missing.
export function remoteAttentionLabel(item: TeamAttentionNeedsYouItem) {
  const state = item.payload?.internalSubstate;
  if (typeof state === 'string' && ['start_unknown', 'stop_unknown', 'output_incomplete'].includes(state)) {
    return SUBSTATE_LABEL[state];
  }
  if (item.payload?.remoteMember === true) return state === 'stopped' ? '已停止' : attentionLabels[item.kind];
}

export function attentionChoices(item: TeamAttentionNeedsYouItem): AttentionChoice[] {
  if (remoteAttentionLabel(item)) return [];
  switch (item.kind) {
    case 'permission_request':
      if (item.payload?.canAllowOnce === false) return [{ kind: 'permission', decision: 'deny', label: '拒绝' }];
      return [
        { kind: 'permission', decision: 'allow_once', label: '仅本次允许' },
        { kind: 'permission', decision: 'allow_turn', label: '本轮允许' },
        { kind: 'permission', decision: 'allow_always', label: '此对话始终允许' },
        { kind: 'permission', decision: 'deny', label: '拒绝' },
      ];
    case 'plan_proposal':
      // Review the full proposal and dependencies in the conversation before approving.
      return [];
    case 'relay_cap': return [{ kind: 'relay', label: '继续接力' }];
    case 'failed': return [{ kind: 'retry', label: '重新执行' }];
    case 'interrupted': return [{ kind: 'retry', label: '恢复执行' }];
    case 'escalation': {
      const raw = Array.isArray(item.payload?.options) ? item.payload.options : [];
      const labels = raw.filter((value): value is string => typeof value === 'string' && !!value.trim());
      return [...new Set([...labels, '由智能体决定并继续'])].map(label => ({ kind: 'reply', label }));
    }
  }
}

export const attentionLabels: Record<TeamAttentionNeedsYouItem['kind'], string> = {
  permission_request: '权限确认', plan_proposal: '计划待审', escalation: '等待回复',
  relay_cap: '接力暂停', failed: '执行失败', interrupted: '执行中断',
};

export function retryAttentionItem(item: TeamAttentionNeedsYouItem) {
  if (remoteAttentionLabel(item)) throw new Error('请在成员对话中核对远程任务状态。');
  const expectedRoomTaskId = item.payload?.expectedRoomTaskId;
  if (expectedRoomTaskId === undefined) return window.piApi.teamThreadDispatch(item.threadId);
  if (expectedRoomTaskId !== null && typeof expectedRoomTaskId !== 'string') throw new Error('请刷新后重试。');
  return window.piApi.teamThreadDispatch(item.threadId, { expectedRoomTaskId });
}

export async function submitAttentionChoice(item: TeamAttentionNeedsYouItem, choice: AttentionChoice) {
  const api = window.piApi;
  switch (choice.kind) {
    case 'permission': return api.teamThreadResolvePermission(item.threadId, item.id, choice.decision);
    case 'reply': return api.teamThreadReplyEscalation(item.threadId, item.id, { reply: choice.label, resume: true });
    case 'relay': return api.teamThreadContinueRelay(item.threadId);
    case 'retry': return retryAttentionItem(item);
  }
}

/** Check the whole selection before sending anything. Each response can invalidate a later one. */
export async function submitAttentionBatch(targets: AttentionTarget[], completed: Set<string>) {
  let snapshot = await window.piApi.teamAttention();
  if (targets.some(({ item }) => !stillPending(item, snapshot))) return { snapshot, stale: true };
  for (const { item, choice } of targets) {
    if (completed.size && (completed.has(item.id) || !stillPending(item, snapshot))) return { snapshot, stale: true };
    try {
      await submitAttentionChoice(item, choice);
    } catch (cause) {
      // The answer may already be recorded when resuming the thread fails.
      // Re-read the queue without retrying the action or losing the original error.
      const latest = await window.piApi.teamAttention().catch(() => snapshot);
      return { snapshot: latest, stale: false, failure: { cause } };
    }
    completed.add(item.id);
    snapshot = await window.piApi.teamAttention();
  }
  return { snapshot, stale: false };
}
