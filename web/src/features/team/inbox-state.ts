import type { TeamAttentionNeedsYouItem, TeamAttentionSnapshot } from '../../types/team';
import type { Draft } from './InboxDetails';
import { stillPending } from './attention-actions.ts';

export type InboxState = {
  snapshot: TeamAttentionSnapshot | null;
  drafts: Record<string, Draft>;
  changed: boolean;
};

/** Apply a snapshot and its valid selections in the same render, even if typing overlapped the read. */
export function reconcileInbox(state: InboxState, snapshot: TeamAttentionSnapshot, completed?: Set<string>): InboxState {
  const drafts: InboxState['drafts'] = {};
  let changed = !completed && state.changed;
  for (const item of state.snapshot?.needsYou ?? []) {
    const draft = state.drafts[item.id];
    if (!draft?.choice && !draft?.text && !draft?.savedText) continue;
    if (completed?.has(item.id)) continue;
    if (stillPending(item, snapshot)) drafts[item.id] = draft;
    else changed = true;
  }
  return { snapshot, drafts, changed };
}

/** A queued edit may be replayed after a newer snapshot replaced the question under the same id. */
export function editInboxDraft(state: InboxState, seen: InboxState['snapshot'], item: TeamAttentionNeedsYouItem, draft: Draft): InboxState {
  if (seen !== state.snapshot && (!state.snapshot || !stillPending(item, state.snapshot))) {
    return { ...state, changed: true };
  }
  return { ...state, changed: false, drafts: { ...state.drafts, [item.id]: draft } };
}
