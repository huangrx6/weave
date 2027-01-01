import { memo, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isComposingKey, menuFocusIndex } from '../../../shared/lib/keyboard-navigation';
import { readPopoverSpacing } from '../../../shared/ui/spacing';
import type { GuideRow } from './guide-model';
import {
  OUTLINE_MAX_SLOTS,
  buildOutlineSlots,
  formatClusterMeta,
  formatOutlineTime,
  outlineItemId,
  previewStart,
  type OutlineSlot,
} from './outline-clusters';
import '../styles/conversation-outline.css';
import './styles/outline-preview.css';

type ConversationOutlineProps = {
  items: readonly GuideRow[];
  activeIndex: number;
  onJump: (index: number) => void;
  onMissing?: () => void;
};

type Preview = {
  position: number;
  start: number;
  ids: (string | number)[];
  enterList: boolean;
};

function describe({ number, question, status, origin, excerpt, timestamp }: GuideRow) {
  const time = formatOutlineTime(timestamp);
  const label = [`第 ${number} 轮`, time, origin, question, status].filter(Boolean).join(' · ');
  return { number, time, question, status, origin, excerpt, label };
}

function ConversationOutlineComponent({ items, activeIndex, onJump, onMissing }: ConversationOutlineProps) {
  const nav = useRef<HTMLElement>(null);
  const previewRef = useRef<HTMLElement>(null);
  const previewId = useId();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [capacity, setCapacity] = useState(0);

  useLayoutEffect(() => {
    const rail = nav.current!;
    const host = rail.parentElement!;
    const observer = new ResizeObserver(() => {
      const height = rail.clientHeight;
      const fits = host.clientWidth >= 400 && height >= 176 && rail.clientWidth >= 12;
      setCapacity(fits ? Math.min(OUTLINE_MAX_SLOTS, Math.floor((height - 16) / 20)) : 0);
      if (!fits) setPreview(null);
    });
    observer.observe(rail);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  const slots = useMemo(() => buildOutlineSlots(items.length, activeIndex, capacity),
    [items.length, activeIndex, capacity]);

  // Streaming can repartition every cluster. Keep just the displayed identities,
  // reread their live text, and never reuse a renumbered row after a deletion.
  const previewIndex = preview ? previewStart(items, preview.start, preview.ids) : -1;
  const shown = preview && previewIndex >= 0 && slots[preview.position] ? preview : null;
  useLayoutEffect(() => {
    if (!preview || shown) return;
    setPreview(null);
    if (previewIndex === -1) onMissing?.();
  }, [preview, shown, previewIndex, onMissing]);

  useLayoutEffect(() => {
    const rail = nav.current;
    const panel = previewRef.current;
    const tick = rail?.querySelector<HTMLElement>('.outline-tick.is-hovered');
    if (!shown || !rail || !panel || !tick) return;
    const place = () => {
      const rect = rail.getBoundingClientRect();
      const anchor = tick.getBoundingClientRect();
      const { inset, menuGap } = readPopoverSpacing();
      const top = Math.max(0, -rect.top) + inset;
      const bottom = Math.min(rect.height, window.innerHeight - rect.top) - inset;
      panel.toggleAttribute('data-compact', bottom - top < 216);
      panel.style.maxWidth = Math.max(0, window.innerWidth - rect.right - menuGap - inset) + 'px';
      panel.style.maxHeight = Math.max(0, bottom - top) + 'px';
      const height = panel.offsetHeight;
      const ideal = anchor.top - rect.top + (anchor.height - height) / 2;
      panel.style.top = Math.max(top, Math.min(ideal, bottom - height)) + 'px';
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    observer.observe(rail);
    if (shown.enterList) {
      const first = panel.querySelector<HTMLButtonElement>('.outline-cluster-row');
      first?.focus({ preventScroll: true });
      first?.scrollIntoView({ block: 'nearest' });
    }
    // A pointer preview can be open while focus remains in the composer.
    const focusOutside = (event: FocusEvent) => {
      if (!rail.contains(event.target as Node)) setPreview(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isComposingKey(event)) return;
      if (document.querySelector('dialog[open]')) return;
      event.preventDefault();
      event.stopPropagation();
      if (panel.contains(document.activeElement)) tick.focus({ preventScroll: true });
      setPreview(null);
    };
    document.addEventListener('focusin', focusOutside);
    window.addEventListener('keydown', escape, true);
    return () => {
      observer.disconnect();
      document.removeEventListener('focusin', focusOutside);
      window.removeEventListener('keydown', escape, true);
    };
  }, [shown]);

  function showSlot(slot: OutlineSlot, position: number, enterList = false) {
    if (shown?.position === position) {
      if (enterList !== shown.enterList) setPreview({ ...shown, enterList });
      return;
    }
    const start = slot.kind === 'dot' ? slot.index : slot.startIndex;
    const end = slot.kind === 'dot' ? slot.index : slot.endIndex;
    setPreview({ position, start, ids: items.slice(start, end + 1).map(outlineItemId), enterList });
  }

  function jumpTo(index: number) {
    if (previewRef.current?.contains(document.activeElement)) {
      nav.current?.querySelector<HTMLButtonElement>('.outline-tick.is-hovered')?.focus({ preventScroll: true });
    }
    onJump(index);
    setPreview(null);
  }

  return (
    <nav ref={nav} className="conversation-outline" aria-label="对话大纲"
      aria-hidden={!slots.length || undefined}
      onMouseLeave={() => {
        if (!previewRef.current?.contains(document.activeElement)) setPreview(null);
      }}
      onKeyDown={event => {
        if (event.defaultPrevented || isComposingKey(event.nativeEvent)) return;
        const host = event.currentTarget;
        const fromList = previewRef.current?.contains(event.target as Node);
        if (fromList && (event.key === 'ArrowLeft' || event.key === 'Tab')) {
          host.querySelector<HTMLButtonElement>('.outline-tick.is-hovered')?.focus({ preventScroll: true });
          if (event.key === 'Tab') return;
        } else {
          const nodes = Array.from(host.querySelectorAll<HTMLElement>(fromList ? '.outline-cluster-row' : '.outline-tick'));
          const current = nodes.indexOf(event.target as HTMLElement);
          if (current === -1) return;
          if (!fromList && event.key === 'ArrowRight' && nodes[current].classList.contains('is-cluster')) {
            showSlot(slots[current], current, true);
          } else {
            const next = menuFocusIndex(event.key, current, nodes.length);
            if (next === null) return;
            nodes[next].focus({ preventScroll: true });
            if (fromList) nodes[next].scrollIntoView({ block: 'nearest' });
          }
        }
        event.preventDefault();
        event.stopPropagation();
      }}
      onBlur={event => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        setFocused(null);
        setPreview(null);
      }}
    >
      <div className="outline-track">
        {slots.map((slot, position) => {
          const isHovered = shown?.position === position;
          const start = slot.kind === 'dot' ? slot.index : slot.startIndex;
          const isActive = slot.kind === 'dot' && start === activeIndex;
          const label = slot.kind === 'dot' ? describe(items[start]).label
            : `第 ${items[start].number} 至 ${items[slot.endIndex].number} 轮（共 ${slot.count} 轮）`;
          return (
            <div key={position} className={`outline-item is-${slot.kind}${isHovered ? ' is-hovered' : ''}`}
              onMouseEnter={() => showSlot(slot, position)}>
              <button type="button" className={`outline-tick is-${slot.kind}${isHovered ? ' is-hovered' : ''}${isActive ? ' is-active' : ''}`}
                aria-label={label} aria-current={isActive ? 'location' : undefined}
                aria-expanded={isHovered} aria-controls={isHovered ? previewId : undefined}
                aria-keyshortcuts={slot.kind === 'cluster' ? 'ArrowRight' : undefined}
                tabIndex={(focused !== null && slots[focused] ? focused === position : isActive) ? 0 : -1}
                onFocus={() => { setFocused(position); showSlot(slot, position); }}
                onClick={() => jumpTo(isHovered ? previewIndex : start)}>
                <span className="outline-line" />
              </button>
            </div>
          );
        })}
      </div>

      {shown && shown.ids.length === 1 && (() => {
        const row = describe(items[previewIndex]);
        return (
          <button id={previewId} ref={previewRef as React.RefObject<HTMLButtonElement>}
            type="button" className="outline-preview" tabIndex={-1} aria-label={row.label}
            onClick={() => jumpTo(previewIndex)}>
            <span className="outline-preview-role">
              第 {row.number} 轮{row.time && ` · ${row.time}`}
              {row.status && <span>{row.status}</span>}
            </span>
            {row.origin && <span className="outline-preview-origin">{row.origin}</span>}
            <span className="outline-preview-text">{row.question}</span>
            {row.excerpt && <span className="outline-preview-answer">{row.excerpt}</span>}
          </button>
        );
      })()}

      {shown && shown.ids.length > 1 && (() => {
        const end = previewIndex + shown.ids.length - 1;
        const first = items[previewIndex];
        const last = items[end];
        const label = `第 ${first.number} – ${last.number} 轮`;
        return (
          <div key={shown.ids[0]} id={previewId} ref={previewRef as React.RefObject<HTMLDivElement>}
            className="outline-preview is-cluster" role="region" aria-label={label}>
            <div className="outline-cluster-head">
              <strong>{label}</strong>
              <span>{formatClusterMeta(first.timestamp, last.timestamp, shown.ids.length)}</span>
            </div>
            <div className="outline-cluster-list">
              {shown.ids.map((id, offset) => {
                const index = previewIndex + offset;
                const row = describe(items[index]);
                return (
                  <button key={id} type="button" tabIndex={-1} className="outline-cluster-row"
                    aria-label={row.label} aria-current={activeIndex === index ? 'location' : undefined}
                    onClick={() => jumpTo(index)}>
                    <span className="outline-cluster-time">#{row.number}</span>
                    <span className="outline-cluster-text">{row.origin && row.origin + ' · '}{row.question}</span>
                    {row.time && <span className="outline-cluster-time">{row.time}</span>}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })()}
    </nav>
  );
}

export const ConversationOutline = memo(ConversationOutlineComponent);
