import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { isComposingKey } from '../../../shared/lib/keyboard-navigation';
import { layoutBoard, overviewTitles, CARD_WIDTH, inView, worldPoint, zoomAt, bounds,
  type Point, type Rect, type Size } from '../layout/board-layout';
import type { BoardDocument, BoardView, BoardGroup, SourceSummary } from './board-contract';
import { SpaceCard, type SpaceActions } from './SpaceCard';
import { materialKey } from './materials';
import { BoardPeople } from './NodeAuthor';
import { TeamBotAvatar } from '../../team/TeamBotAvatar';

type Motion = {
  from: Point; to: Point; pointerId: number; mode: 'pan' | 'box' | 'wire' | 'move'; ids: string[];
  source?: SourceSummary; target?: string; scroll?: Point;
};
type Props = {
  doc: BoardDocument; size: Size; stage: RefObject<HTMLDivElement>; active: string;
  actions: SpaceActions; onView: (view: BoardView) => void; onMove: (ids: string[], delta: Point) => void;
  onGroup: (group: BoardGroup, action: 'fold' | 'ungroup') => void;
  onDrop: (point: Point, target?: string, item?: SourceSummary, from?: string) => void;
  onNew: (point?: Point) => void; onBlank: () => void;
};

const translated = (rect: Rect, view: BoardView, natural = false) => ({
  left: rect.x * view.zoom + view.x, top: rect.y * view.zoom + view.y,
  width: rect.width, height: natural ? undefined : rect.height, transform: 'scale(' + view.zoom + ')',
});
const intersects = (a: Rect, b: Rect) => a.x <= b.x + b.width && b.x <= a.x + a.width &&
  a.y <= b.y + b.height && b.y <= a.y + a.height;

function edgeSpeed(position: number, extent: number) {
  if (position < 0 || position > extent) return 0;
  if (position < 36) return (36 - position) / 3;
  return position > extent - 36 ? (extent - 36 - position) / 3 : 0;
}

export function BoardCanvas({ doc, size, stage, actions, onMove, onGroup, onView, onNew, active, onBlank, onDrop }: Props) {
  const marker = useId().replace(/\W/g, '');
  const people = useContext(BoardPeople);
  const [motion, setMotion] = useState<Motion>();
  const moved = useRef(false);
  const [hover, setHover] = useState('');
  const [heights, setHeights] = useState(new Map<string, number>());
  const { readOnly } = actions.session.snapshot();
  const choosing = actions.context?.choosing;
  const dx = motion ? motion.to.x - motion.from.x : 0, dy = motion ? motion.to.y - motion.from.y : 0;
  const scroll = motion?.mode === 'pan' ? { x: dx, y: dy } : motion?.scroll;
  const view = scroll ? { ...doc.view, x: doc.view.x + scroll.x, y: doc.view.y + scroll.y } : doc.view;
  const { zoom, selected } = view;
  const delta = { x: dx / zoom, y: dy / zoom };
  const drag = motion?.mode === 'move' ? motion : undefined;
  const { positions, edges, owner, frames } = useMemo(() => {
    const cards = drag ? doc.cards.map(c => !c.pinned && drag.ids.includes(c.id)
      ? { ...c, x: c.x + delta.x, y: c.y + delta.y } : c) : doc.cards;
    return layoutBoard({ ...doc, cards }, active, heights, choosing);
  }, [doc.cards, doc.groups, doc.history, drag, zoom, active, heights, choosing]);
  const cards = useMemo(() => new Map(doc.cards.map(c => [c.id, c])), [doc.cards]);
  const chosen = new Set(selected.map(id => owner.get(id) ?? id));
  const highlight = hover && positions.has(hover) && !motion ? new Set([hover]) : chosen;
  const compact = zoom < .45;
  const visible = [...positions].filter(([id,rect]) => id !== active && inView(rect, view, size));
  const labels = compact ? overviewTitles(new Map(visible), new Set([...chosen, ...doc.groups.map(g => g.id)]), choosing) : undefined;
  const rendered = compact ? [] : visible.flatMap(([id]) => cards.has(id) ? [id] : []);
  if (active && positions.has(active)) rendered.push(active);
  if (motion?.source && !rendered.includes(motion.ids[0]) && positions.has(motion.ids[0])) rendered.push(motion.ids[0]);
  const measuredIds = JSON.stringify(rendered);

  // Use unscaled border boxes so that streams and short replies move just
  // their line endpoints. Keep the surrounding graph stationary.
  useLayoutEffect(() => {
    const observer = new ResizeObserver(entries => {
      setHeights(old => {
        let next = old;
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.cardId;
          const h = entry.borderBoxSize[0]?.blockSize;
          if (!id || !h || next.get(id) === h) continue;
          if (next === old) next = new Map(old);
          next.set(id, h);
        }
        return next;
      });
    });
    stage.current?.querySelectorAll('.ws-card[data-active=false]').forEach(el => observer.observe(el));
    return () => observer.disconnect();
  }, [stage, measuredIds, active]);

  const local = (e: {clientX: number; clientY: number}) => {
    const r = stage.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  function start(e: PointerEvent, mode: Motion['mode'], ids: string[] = [], source?: SourceSummary) {
    if (e.button !== 0 || motion || moved.current || (readOnly && ['move','wire'].includes(mode))) return;
    if (mode === 'move' && (e.target as Element).closest('button,input')) return;
    if (mode === 'pan' || mode === 'box' || mode === 'wire') stage.current?.focus({ preventScroll: true });
    const p = local(e);
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    setMotion({ mode, ids, from: p, to: p, source, pointerId: e.pointerId });
  }
  function targetAt(point: Point) {
    const r = stage.current!.getBoundingClientRect();
    const el = document.elementFromPoint(point.x + r.left, point.y + r.top);
    if (!el || !stage.current!.contains(el)) return null;
    if (el === stage.current) return undefined;
    const cardId = el.closest<HTMLElement>('[data-card-id]')?.dataset.cardId;
    const card = cardId && cards.get(cardId);
    if (!card || card.id === motion?.ids[0] || card.invalidated) return null;
    if (card.kind === 'draft' ? card.requestId : card.source?.status !== 'complete') return null;
    return card.id;
  }
  const wire = motion?.mode === 'wire' ? motion : undefined;
  useEffect(() => {
    if (!wire || !moved.current) return;
    const x = edgeSpeed(wire.to.x, size.width), y = edgeSpeed(wire.to.y, size.height);
    if (!x && !y) return;
    const frame = requestAnimationFrame(() => {
      const target = targetAt(wire.to) ?? undefined;
      setMotion(old => old === wire ? { ...wire, target,
        scroll: { x: (wire.scroll?.x ?? 0) + x, y: (wire.scroll?.y ?? 0) + y } } : old);
    });
    return () => cancelAnimationFrame(frame);
  }, [wire, size]);
  useEffect(() => {
    if (!motion) return;
    const cancel = () => { moved.current = true; setMotion(undefined); };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || isComposingKey(e)) return;
      e.stopPropagation(); e.preventDefault(); cancel();
    };
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', escape, true);
    };
  }, [motion?.pointerId]);

  const box = motion?.mode === 'box' ? { x: Math.min(motion.from.x, motion.to.x), y: Math.min(motion.from.y, motion.to.y),
    width: Math.abs(dx), height: Math.abs(dy) } : undefined;
  function end(e: PointerEvent) {
    if (!motion || motion.pointerId !== e.pointerId) return;
    setMotion(undefined);
    if (!moved.current) { if (motion.mode === 'pan') onBlank(); return; }
    if (motion.mode === 'pan') onView(view);
    if (motion.mode === 'move') onMove(motion.ids, delta);
    if (motion.mode === 'wire') {
      const point = local(e);
      const target = targetAt(point);
      if (target === null) return;
      if (motion.scroll) onView(view);
      onDrop(worldPoint(view, point), target, motion.source, motion.ids[0]);
    }
    if (box) {
      const selection = { ...worldPoint(view, box), width: box.width / zoom, height: box.height / zoom };
      onView({ ...view, selected: [...positions].filter(([,rect]) => intersects(rect, selection)).map(([id]) => id) });
    }
  }

  const boardEdges = edges.filter(e => {
    if (labels && ((e.from !== active && !labels.has(e.from)) || (e.to !== active && !labels.has(e.to)))) return false;
    return inView(bounds([positions.get(e.from)!, positions.get(e.to)!]), view, size);
  });
  const blank = (el: EventTarget) => el === stage.current;
  return <div className="ws-stage" ref={stage} tabIndex={0} aria-label="画板画布" data-motion={motion?.mode}
    style={{backgroundPosition: view.x + 'px ' + view.y + 'px', '--ws-zoom': zoom} as CSSProperties}
    onPointerDownCapture={e => {
      // Let the pointerdown bubble to ActionMenu's document listener. Discard
      // this gesture here so dismissing a menu never opens the card below it.
      moved.current = e.button === 0 && e.currentTarget.contains(e.target as Node) &&
        !!document.querySelector('.ws-blank-menu,.ws-card-menu');
      if (moved.current) e.preventDefault();
    }}
    onPointerDown={e => { if (blank(e.target)) start(e, e.shiftKey ? 'box' : 'pan'); }}
    onPointerMove={e => {
      if (!motion || motion.pointerId !== e.pointerId) return;
      const to = local(e);
      if (!moved.current && Math.hypot(to.x - motion.from.x, to.y - motion.from.y) < 4) return;
      moved.current = true;
      setMotion({ ...motion, to, target: wire ? targetAt(to) ?? undefined : undefined });
    }}
    onPointerCancel={() => setMotion(undefined)} onPointerUp={end}
    onClickCapture={e => { if (moved.current && e.detail) { moved.current = false; e.stopPropagation(); e.preventDefault(); } }}
    onKeyDown={e => {
      if (e.target !== stage.current || isComposingKey(e.nativeEvent)) return;
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        e.preventDefault();
        stage.current.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      } else if (e.key.startsWith('Arrow')) {
        e.preventDefault();
        onView({ ...view, x: view.x + (e.key === 'ArrowLeft' ? 72 : e.key === 'ArrowRight' ? -72 : 0),
          y: view.y + (e.key === 'ArrowUp' ? 72 : e.key === 'ArrowDown' ? -72 : 0) });
      }
    }}
    onDoubleClick={e => { if (blank(e.target) && !readOnly) onNew(worldPoint(view, local(e))); }}
    onWheel={e => {
      if (motion || !e.currentTarget.contains(e.target as Node) ||
          (!e.ctrlKey && !e.metaKey && (e.target as Element).closest('.ws-card[data-active=true],.ws-confirm'))) return;
      const zooming = e.ctrlKey || e.metaKey || (!e.shiftKey && !e.deltaX);
      onView(zooming ? zoomAt(view, zoom * Math.exp(-e.deltaY * (e.deltaMode ? 16 : 1) / 300), local(e))
        : { ...view, x: view.x - e.deltaX, y: view.y - e.deltaY });
    }}>
    <svg className="ws-lines" aria-hidden>
      <defs><marker id={marker} orient="auto" markerWidth="8" markerHeight="8" refX="7" refY="4">
        <path d="M1 1 7 4 1 7" fill="none" stroke="context-stroke" />
      </marker></defs>
      <g transform={`translate(${view.x} ${view.y}) scale(${zoom})`}>
        {boardEdges.map(e => {
          const highlighted = highlight.has(e.from) || highlight.has(e.to);
          return <path data-from={e.from} data-to={e.to} key={JSON.stringify([e.from,e.to])} d={e.path}
            data-kind={e.kind} data-active={highlighted} data-dim={(highlight.size > 0 || e.distant) && !highlighted}
            markerEnd={'url(#' + marker + ')'} />;
        })}
      </g>
      {wire && moved.current && <path data-active data-kind="draft" markerEnd={'url(#' + marker + ')'}
        d={`M${wire.from.x + (scroll?.x || 0)} ${wire.from.y + (scroll?.y || 0)} L${wire.to.x} ${wire.to.y}`} />}
    </svg>
    {labels && [...labels].map(([id,ids]) => {
      const r = positions.get(id)!;
      const g = doc.groups.find(group => group.id === id);
      const card = cards.get(id);
      const person = card?.source?.memberId && people?.get(card.source.memberId);
      const pending = (g?.cardIds ?? ids).filter(key => {
        const state = cards.get(key)?.source?.status;
        return state && state !== 'complete';
      }).length;
      const source = choosing && !card?.invalidated && card?.source?.status === 'complete' ? card.source : undefined;
      const checked = source && actions.context?.draft.materials.some(m => materialKey(m) === materialKey(source));
      const label = g ? g.title + ' · ' + g.cardIds.length : card?.title;
      const width = choosing ? Math.min(148, CARD_WIDTH * zoom) : 148;
      return <button type="button" key={id} className="ws-overview"
        role={source ? 'checkbox' : undefined} aria-checked={source ? !!checked : undefined}
        data-selected={chosen.has(id)} data-card-id={card?.id} title={label} aria-label={source ? '作为上下文 ' + label : label}
        style={{left:r.x * zoom + view.x, top:r.y * zoom + view.y, width}}
        onClick={() => source ? actions.context?.toggle(source) : actions.locate(id,card?.kind === 'draft' || card?.kind === 'note')}>
        {source && <span className="ws-context-check" aria-hidden>{checked ? '✓' : '○'}</span>}
        {person && width >= 80 && <TeamBotAvatar name={person.name} id={person.avatarId} />}
        <span>{label}</span>
        {pending > 0 && <small className="ws-pending" aria-label={pending + ' 轮待处理'}>{pending}</small>}
        {ids.length > 1 && <small>+{ids.length - 1}</small>}
      </button>;
    })}
    {!compact && doc.groups.map(g => {
      const r = frames.get(g.id) ?? positions.get(g.id);
      if (!r || !inView(r, view, size)) return null;
      const pending = g.cardIds.filter(id => ['running','queued','paused'].includes(cards.get(id)?.source?.status || '')).length;
      return <section key={g.id} className="ws-group" data-group-id={g.id} data-collapsed={g.collapsed}
        style={translated(r,view)} data-highlight={chosen.has(g.id)}>
        <header onPointerDown={e => start(e, 'move', g.cardIds)}>
          <button type="button" className="ws-title" aria-expanded={!g.collapsed} onClick={() => onGroup(g,'fold')}>
            {g.collapsed ? <ChevronRight /> : <ChevronDown />}{g.title} · {g.cardIds.length} 轮
            {pending > 0 && ' · ' + pending + ' 轮未结束'}</button>
          {!readOnly && !g.collapsed &&
            <button type="button" className="text-button" onClick={() => onGroup(g,'ungroup')}>解除折叠</button>}
        </header>
      </section>;
    })}
    {rendered.map(id => {
      const c = cards.get(id)!;
      const rect = positions.get(c.id)!;
      const editing = active === c.id;
      const density = editing || zoom >= .8 ? 'full' : 'summary';
      const narrow = editing && !choosing && size.width < CARD_WIDTH + 32;
      return <article key={c.id} className="ws-card" data-card-id={c.id} data-kind={c.kind}
        data-state={c.source?.status} data-active={editing} data-selected={chosen.has(c.id)} data-density={density}
        data-drop={wire?.target === c.id ? c.kind === 'draft' ? '加入上下文' : '引用两轮追问' : undefined}
        aria-label={c.title} style={narrow ? { inset: 8 } : translated(rect, view, !editing)}
        onPointerEnter={() => setHover(id)} onPointerLeave={() => setHover('')}
        onPointerDown={e => {
          if (!moved.current && !choosing && e.shiftKey && !(e.target as Element).closest('textarea,button,input,[contenteditable]')) actions.toggle(c.id);
        }}>
        <SpaceCard card={c} actions={actions} active={editing}
          move={e => start(e, 'move', chosen.has(c.id) ? selected : [c.id])} wire={(e,item) => start(e, 'wire', [c.id], item)} />
      </article>;
    })}
    {box && <div className="ws-box" style={{ left: box.x, top: box.y, width: box.width, height: box.height }} />}
  </div>;
}
