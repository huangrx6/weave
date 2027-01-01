import type { PermissionConfirmRequest } from '../../types/permission-types';
import type { TeamAttentionNeedsYouItem, TeamThread, TeamThreadEvent } from '../../types/team';
import { attentionLabels } from './attention-actions.ts';
import { validMember } from './workspace-navigation.ts';

export function pendingRoster(root: TeamThread, members: readonly TeamThread[]) {
  if (!root.id || !root.workspace || root.parentThreadId || root.roomId !== root.id || root.displayState === 'settled') return [];
  return [root, ...members.filter(member => member.id && member.id !== root.id &&
    member.displayState !== 'settled' && validMember(root, member))];
}

// Never substitute a request's working tree for the conversation's project.
// Return the original object so the inbox can reject a replaced or closed head.
export function pendingTool<T extends PermissionConfirmRequest>(member: TeamThread, requests: readonly T[]) {
  return requests.find(({ id, owner }) => id && owner?.key === 'thread:' + member.id && owner.cwd === member.workspace);
}

// Business decisions stay with their full editors. Retain no event text, options or tool arguments.
export function decisionSummary(item: TeamThreadEvent | TeamAttentionNeedsYouItem) {
  if (!item.id || ('resolved' in item && item.resolved)) return [];
  const { id, threadId, kind, payload } = item;
  if (kind !== 'plan_proposal' && kind !== 'permission_request' && kind !== 'escalation') return [];
  const tasks = kind === 'plan_proposal' && Array.isArray(payload?.nodes) ? payload.nodes.length : 0;
  const label = kind === 'plan_proposal' && payload?.manualAssignment ? '待分配' : attentionLabels[kind];
  return [{ id, threadId, label: tasks ? label + ' · ' + tasks + ' 项任务' : label }];
}

export function memberDecisions(workspace: string, memberIds: ReadonlySet<string>, items: readonly TeamAttentionNeedsYouItem[]) {
  return items.filter(item => item.workspace === workspace && memberIds.has(item.threadId)).flatMap(decisionSummary);
}
