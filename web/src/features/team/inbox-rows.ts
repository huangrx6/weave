import type { PermissionConfirmRequest } from '../../types/permission-types';
import type { TeamAttentionNeedsYouItem as Request, TeamAttentionReadyItem as Review,
  TeamAttentionSnapshot } from '../../types/team';
import { attentionLabels, remoteAttentionLabel } from './attention-actions.ts';
import { workspaceLabel } from './team-display.ts';

export const inboxGroups = { all: '全部', respond: '待回应', resume: '待恢复', review: '待审阅' } as const;
export type InboxGroup = keyof typeof inboxGroups;
const groups: Record<Request['kind'] | 'confirmation' | 'review', Exclude<InboxGroup, 'all'>> = {
  confirmation: 'respond', permission_request: 'respond', escalation: 'respond',
  failed: 'resume', interrupted: 'resume', relay_cap: 'resume',
  review: 'review', plan_proposal: 'review',
};

function rowFor(item: Request | Review | PermissionConfirmRequest) {
  if (!('threadId' in item)) {
    const owner = item.owner;
    const temporary = owner?.key.startsWith('temporary:');
    return {
      item, id: 'confirmation:' + item.id, kind: 'confirmation' as const,
      label: '待授权', title: owner?.title || (temporary ? '聊天空间' : '项目对话'),
      project: temporary ? '聊天空间' : owner?.cwd ? workspaceLabel(owner.cwd) : '项目对话',
      member: '',
    };
  }
  const request = 'threadTitle' in item;
  return {
    item, id: request ? 'request:' + item.id : 'review:' + item.threadId,
    kind: request ? item.kind : 'review' as const,
    label: request ? remoteAttentionLabel(item) || attentionLabels[item.kind] : '代码审阅',
    title: request ? item.threadTitle : item.title,
    seq: request ? item.threadSeqNo : item.seqNo,
    time: request ? item.createdAt : item.updatedAt,
    project: workspaceLabel(item.workspace),
    member: item.botName || '',
  };
}

function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase();
}

export function inboxRows(snapshot: TeamAttentionSnapshot | null, prompts: PermissionConfirmRequest[] = []) {
  const owned = prompts.filter(item => /^(thread|temporary):.+/.test(item.owner?.key ?? ''));
  return [...owned, ...(snapshot?.needsYou ?? []), ...(snapshot?.readyForReview ?? [])].map(item => {
    const row = rowFor(item);
    const group = groups[row.kind];
    // Only index visible source metadata. Never search tool arguments or private prompts.
    const index = normalize([row.title, row.project, row.member, row.label, inboxGroups[group],
      row.seq != null ? '#' + row.seq : ''].join(' '));
    return { ...row, group, index };
  });
}

export type InboxRow = ReturnType<typeof inboxRows>[number];

export function filterInbox(rows: InboxRow[], group: InboxGroup, query: string) {
  const words = normalize(query).replaceAll('临时对话', '聊天空间').split(/\s+/).filter(Boolean);
  if (group === 'all' && !words.length) return rows;
  return rows.filter(row => (group === 'all' || row.group === group) && words.every(word => row.index.includes(word)));
}
