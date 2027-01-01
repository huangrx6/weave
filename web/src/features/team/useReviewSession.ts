import { useEffect, useState } from 'react';
import type { TeamThread } from '../../types/team';
import type { ReportPosition } from './useReportPosition';

export type RevisionDraft = { version: number; quote: string; feedback: string; collapsed?: boolean };
export type ReviewSession = ReturnType<typeof useReviewSession>;

export function hasReviewDraft(draft?: RevisionDraft) {
  return !!(draft?.quote || draft?.feedback.trim());
}

// Owned by the lead's workspace. No report bodies or drafts are written to disk.
export function useReviewSession(membersById: ReadonlyMap<string, TeamThread>) {
  const [selected, select] = useState('');
  const [positions] = useState(() => new Map<string, ReportPosition>());
  const [drafts, setDrafts] = useState(() => new Map<string, RevisionDraft>());

  useEffect(() => {
    for (const id of positions.keys()) if (!membersById.has(id)) positions.delete(id);
    setDrafts(previous => {
      let next = previous;
      for (const id of previous.keys()) {
        const member = membersById.get(id);
        if (member && !member.groupMerged && member.displayState !== 'settled') continue;
        if (next === previous) next = new Map(previous);
        next.delete(id);
      }
      return next;
    });
  }, [membersById, positions]);

  function edit(id: string, value?: RevisionDraft) {
    setDrafts(previous => {
      // A send can finish after the user has already opened another draft.
      if (!value && previous.get(id) !== drafts.get(id)) return previous;
      const next = new Map(previous);
      if (value) next.set(id, value);
      else next.delete(id);
      return next;
    });
  }

  return { selected, select, positions, drafts, edit };
}
