import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { SourceRef } from '../board/space/board-contract';
import { continueReading, emptyReading, invalidateReading, pushReading, type ReadingTarget, type ReturnPoint } from './workspace-navigation';

export function useWorkspaceReading() {
  const [history, update] = useState(emptyReading);
  const sequence = useRef(0);
  const reset = useCallback(() => { sequence.current++; update(emptyReading); }, []);
  const back = useCallback(() => {
    sequence.current++;
    update(prev => prev.depth ? { ...prev, depth: prev.depth - 1 } : prev);
  }, []);
  const forward = useCallback(() => {
    sequence.current++;
    update(prev => prev.depth < prev.entries.length ? { ...prev, depth: prev.depth + 1 } : prev);
  }, []);
  const resumed = useCallback((previous: number, ref: SourceRef) => {
    const id = ++sequence.current;
    update(prev => continueReading(prev, previous, id, ref));
  }, []);
  const remove = useCallback((id: number) => {
    sequence.current++;
    update(prev => invalidateReading(prev, id));
  }, []);
  const open = useCallback((target: ReadingTarget, origin: ReturnPoint) => {
    const id = ++sequence.current;
    const focus = document.activeElement;
    if (focus instanceof HTMLElement && focus !== document.body) {
      focus.dataset.readingFocus = String(id);
      origin = { ...origin, focusId: String(id),
        boardId: focus.closest<HTMLElement>('[data-board-id]')?.dataset.boardId,
        cardId: focus.closest<HTMLElement>('[data-card-id]')?.dataset.cardId,
        blockId: focus.closest<HTMLElement>('[data-block-id]')?.dataset.blockId };
    }
    const entry = { sequence: id, target, origin };
    update(prev => pushReading(prev, entry));
  }, []);

  const previous = useRef(history);
  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = history;
    if (history === emptyReading || old.depth <= history.depth) return;
    const origin = old.entries[history.depth]?.origin;
    if (!origin) return;
    const focus = origin.focusId && document.querySelector<HTMLElement>('[data-reading-focus="' + origin.focusId + '"]');
    if (focus && focus.getClientRects().length) {
      const feed = focus.closest<HTMLElement>('.ws-round-body, [data-thread-feed]');
      if (feed && origin.memberId && feed.closest<HTMLElement>('[data-thread-feed]')?.dataset.threadFeed === origin.memberId) {
        if (origin.offset !== undefined) feed.scrollTop += focus.getBoundingClientRect().top - feed.getBoundingClientRect().top - origin.offset;
        else if (origin.scrollTop !== undefined) feed.scrollTop = origin.scrollTop;
      }
      focus.focus({ preventScroll: true });
    }
  }, [history]);
  const controls = useMemo(() => ({
    canBack: history.depth > 0, canForward: history.depth < history.entries.length,
    onBack: back, onForward: forward,
  }), [back, forward, history.depth, history.entries.length]);
  return { ...history, controls, sequence, reset, back, open, resumed, remove };
}

export type WorkspaceReading = ReturnType<typeof useWorkspaceReading>;
