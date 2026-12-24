import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { capturePassage, restorePassage } from './round-reading';
import { layoutRoundTree, type LayoutRound, type RoundDirection } from './round-layout';
import type { projectRounds } from './thread-rounds';

type Camera = { zoom: number; direction: RoundDirection; compact: boolean };
const initial: Camera = { zoom: 1, direction: 'down', compact: false };
const clampZoom = (value: number) => Math.max(0.15, Math.min(1.6, Math.round(value * 100) / 100));

export function useRoundCanvas(
  threadId: string, active: boolean, feed: RefObject<HTMLDivElement | null>,
  transcript: ReturnType<typeof projectRounds>, target: string | undefined,
) {
  const stage = useRef<HTMLDivElement>(null);
  const [camera, setCamera] = useState(initial);
  const [view, setView] = useState({ width: 0, height: 0 });
  const [heights, setHeights] = useState(new Map<string, number>());
  const [folded, setFolded] = useState(new Set<string>());
  const [locate, setLocate] = useState('');
  const [fit, setFit] = useState(false);
  const { zoom, direction, compact } = camera;
  // The tree changes only when a node or parent changes, not on every token.
  const signature = active ? JSON.stringify(transcript.rounds.map(({id, parentId, contextAnswerIds}) => ({
    id, parentId, sources: contextAnswerIds?.flatMap(answer => transcript.byId.get(answer)?.id ?? []),
  }))) : '[]';
  const tree = useMemo(() => JSON.parse(signature) as LayoutRound[], [signature]);
  // Changing the number of siblings or streaming more text must not resize
  // existing cards. Only a deliberate expansion or a small viewport can do so.
  // Reading is a viewport choice. It cannot change the outgoing branch.
  const [readerId, setReaderId] = useState('');
  const reader = active && readerId ? transcript.byId.get(readerId)?.id ?? '' : '';
  const width = Math.max(240, Math.min(compact ? 330 : 576, view.width ? view.width - 60 : 576));
  const cardHeight = view.height ? Math.max(260, Math.min(408, view.height - 56)) : 408;
  const afterFocus = useRef<(() => void) | undefined>(undefined);
  const layout = useMemo(() => {
    const sizes = new Map<string, number>();
    for (const {id} of tree) {
      // Size a new card before its first paint. Collapsed previews and pending
      // decisions in the overview are the only content-dependent heights.
      sizes.set(id, compact || folded.has(id) ? heights.get(id) || cardHeight
        : cardHeight);
    }
    return layoutRoundTree(tree, sizes, width, direction);
  }, [tree, heights, width, direction, folded, compact, cardHeight]);
  const pointer = useRef<{ x: number; y: number; left: number; top: number; oldZoom: number } | null>(null);
  const pending = useRef('');
  const previous = useRef('');
  const current = target || tree.at(-1)?.id || '';

  useLayoutEffect(() => {
    setCamera(initial);
    setReaderId('');
    setLocate('');
    afterFocus.current = undefined;
    setHeights(new Map());
    setFolded(new Set());
    setFit(false);
    previous.current = '';
    pending.current = '';
  }, [threadId]);

  useLayoutEffect(() => {
    const host = stage.current;
    const pane = feed.current;
    if (!active || !host || !pane) return;
    const nodes = reader ? [] : Array.from(host.querySelectorAll<HTMLElement>(':scope > [data-round-id]'));
    const observer = new ResizeObserver(entries => {
      const updates = new Map<string, number>();
      for (const entry of entries) {
        const element = entry.target as HTMLElement;
        if (element === pane) {
          const width = pane.clientWidth;
          const height = pane.clientHeight;
          if (width && height) setView(old => old.width === width && old.height === height ? old : {width, height});
        } else if (element.dataset.roundId && element.offsetHeight) {
          updates.set(element.dataset.roundId, element.offsetHeight);
        }
      }
      if (updates.size) setHeights(old => {
        let next = old;
        for (const [id, height] of updates) {
          if (old.get(id) === height) continue;
          if (next === old) next = new Map(old);
          next.set(id, height);
        }
        return next;
      });
    });
    observer.observe(pane);
    for (const node of nodes) observer.observe(node, {box: 'border-box'});
    return () => observer.disconnect();
  }, [active, feed, tree, reader]);

  const fullZoom = Math.min(1, (view.width - 48) / layout.width, (view.height - 48) / layout.height);
  const scale = fit ? clampZoom(fullZoom) : zoom;

  function zoomAt(value: number, x?: number, y?: number) {
    const pane = feed.current;
    const host = stage.current;
    if (!pane || !host) return;
    const box = host.getBoundingClientRect();
    const viewport = pane.getBoundingClientRect();
    const px = x ?? viewport.left + pane.clientWidth / 2;
    const py = y ?? viewport.top + pane.clientHeight / 2;
    pointer.current = { x: px, y: py, left: px - box.left, top: py - box.top, oldZoom: scale };
    setFit(false);
    setCamera(prev => ({ ...prev, zoom: clampZoom(value) }));
  }

  useLayoutEffect(() => {
    const pane = feed.current;
    if (!active || !pane || reader) return;
    const zoomWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomAt(scale * Math.exp(-e.deltaY * 0.008), e.clientX, e.clientY);
    };
    let drag: { startX: number; startY: number; x: number; y: number; id: number } | undefined;
    function begin(e: PointerEvent) {
      if (!pane || e.button !== 0 || !(e.target instanceof Element)
          || !e.target.matches('.t2-chat-feed, .t2-chat-feed-inner, .round-plane, .round-tree')) return;
      drag = { startX: e.clientX, startY: e.clientY, x: pane.scrollLeft, y: pane.scrollTop, id: e.pointerId };
      pane.setPointerCapture(e.pointerId);
      pane.classList.add('is-dragging');
    }
    function move(e: PointerEvent) {
      if (drag?.id === e.pointerId) pane?.scrollTo(drag.x + drag.startX - e.clientX, drag.y + drag.startY - e.clientY);
    }
    function finish() {
      drag = undefined;
      pane?.classList.remove('is-dragging');
    }
    pane.addEventListener('wheel', zoomWheel, { passive: false });
    pane.addEventListener('pointerdown', begin);
    pane.addEventListener('pointermove', move);
    pane.addEventListener('lostpointercapture', finish);
    return () => {
      finish();
      pane.removeEventListener('wheel', zoomWheel);
      pane.removeEventListener('pointerdown', begin);
      pane.removeEventListener('pointermove', move);
      pane.removeEventListener('lostpointercapture', finish);
    };
  }, [active, scale, feed, reader]);

  useLayoutEffect(() => {
    const pane = feed.current;
    const host = stage.current;
    if (!active || !pane || !host) {
      if (!active) {
        previous.current = '';
        pending.current = '';
        afterFocus.current = undefined;
      }
      return;
    }
    if (reader) {
      // This is the same scrollport as the panned tree. The only offset in
      // the reader belongs to the inner article, never the old canvas.
      pane.scrollTo({left: 0, top: 0, behavior: 'instant'});
      previous.current = current;
      pointer.current = null;
      pending.current = '';
      if (locate && transcript.byId.get(locate)?.id === reader) {
        setLocate('');
        const done = afterFocus.current;
        afterFocus.current = undefined;
        done?.();
      }
      return;
    }
    const anchor = pointer.current;
    pointer.current = null;
    if (anchor) {
      const box = host.getBoundingClientRect();
      pane.scrollBy(box.left + anchor.left * scale / anchor.oldZoom - anchor.x, box.top + anchor.top * scale / anchor.oldZoom - anchor.y);
    }
    if (fit && scale <= fullZoom + 0.005) pane.scrollTo(0, 0);
    if (previous.current !== current) {
      previous.current = current;
      if (!fit && !pending.current) pending.current = current;
    }
    const id = locate || pending.current;
    if (!id || !view.width || !layout.positions.has(id)) return;
    const node = Array.from(host.children).find(el => (el as HTMLElement).dataset.roundId === id) as HTMLElement | undefined;
    if (!node) return;
    // Do not center against fallback heights during the first measurement.
    if (tree.some(n => !heights.has(n.id)) || node.offsetHeight !== heights.get(id)) return;
    pending.current = '';
    if (locate) setLocate('');
    const frame = pane.getBoundingClientRect();
    const rect = node.getBoundingClientRect();
    pane.scrollBy(rect.left - frame.left - (pane.clientWidth - rect.width) / 2,
      rect.top - frame.top - Math.max(20, (pane.clientHeight - rect.height) / 2));
    const done = afterFocus.current;
    afterFocus.current = undefined;
    done?.();
  }, [active, tree, current, heights, locate, fit, layout, view, scale, feed, camera, reader]);

  function focus(id: string, done?: () => void) {
    if (reader) {
      openReader(id, done);
      return;
    }
    showCard(id, done);
  }

  function retainPassage(id: string) {
    const turnId = transcript.byId.get(id)?.turnId;
    const message = turnId && document.getElementById('turn-' + turnId);
    const body = message && message.closest<HTMLElement>('.conversation-round .round-content');
    if (!body || !body.scrollTop || !message) return;
    const passage = capturePassage(body, message);
    if (passage) return () => restorePassage(body, message, passage);
  }

  function showCard(id: string, done?: () => void) {
    setReaderId('');
    afterFocus.current = done ?? (reader === id ? retainPassage(id) : undefined);
    setFit(false);
    setCamera(prev => ({ ...prev, compact: false, zoom: 1 }));
    setFolded(prev => { const next = new Set(prev); next.delete(id); return next; });
    setLocate(id);
  }

  function openReader(id: string, done?: () => void) {
    if (!id) return;
    afterFocus.current = done ?? (!reader ? retainPassage(id) : undefined);
    setReaderId(id);
    setLocate(id);
    setFit(false);
    setCamera(prev => ({ ...prev, compact: false }));
  }

  function toggleFold(id: string) {
    if (compact) { focus(id); return; }
    setFolded(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
    setLocate(id);
  }

  function toggleOverview() {
    if (compact) { focus(current); return; }
    setReaderId('');
    setLocate('');
    afterFocus.current = undefined;
    setFit(true);
    setCamera(prev => ({ ...prev, compact: true }));
  }

  function rotate() {
    setCamera(prev => ({ ...prev, direction: prev.direction === 'down' ? 'right' : 'down' }));
    if (!fit) setLocate(current);
  }

  return { stage, layout, cardHeight, reader, openReader, showCard, scale, direction, compact, folded, current, focus, zoomAt, toggleFold, toggleOverview, rotate };
}

export type RoundCanvas = ReturnType<typeof useRoundCanvas>;
