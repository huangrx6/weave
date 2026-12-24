import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { readableComposerReferences } from '../composer/references';
import type { OutlineItem } from './outline-model';
import {
  OUTLINE_MAX_SLOTS,
  buildOutlineSlots,
  formatClusterMeta,
  formatOutlineTime,
  type OutlineSlot,
} from './outline-clusters';
import '../styles/conversation-outline.css';

type ConversationOutlineProps = {
  items: OutlineItem[];
  /** Kept for caller compatibility; slot layout now derives directly from items + activeIndex. */
  samples?: number[];
  activeIndex: number;
  onJump: (index: number) => void;
};

type HoverState = {
  key: string;
  anchorTop: number;
  enterList: boolean;
};

const POPOVER_EDGE_INSET = 12;

/** Shrink the rail in split views, keeping the active turn and the clustered history in reach. */
function ConversationOutlineComponent({
  items,
  activeIndex,
  onJump,
}: ConversationOutlineProps) {
  const nav = useRef<HTMLElement>(null);
  const previewRef = useRef<HTMLElement>(null);
  const [hover, setHover] = useState<HoverState | null>(null);
  const [popoverTop, setPopoverTop] = useState<number | null>(null);

  const [capacity, setCapacity] = useState(OUTLINE_MAX_SLOTS);
  useLayoutEffect(() => {
    if (!nav.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const height = entry.contentRect.height;
      if (!height) return;
      setCapacity(Math.min(OUTLINE_MAX_SLOTS, Math.max(6, Math.floor((height - 16) / 20))));
      setHover(null);
    });
    observer.observe(nav.current);
    return () => observer.disconnect();
  }, []);

  const slots = useMemo(
    () => buildOutlineSlots(items.length, activeIndex, capacity),
    [items.length, activeIndex, capacity],
  );

  const hoveredSlot: OutlineSlot | null = useMemo(() => {
    if (!hover) return null;
    return slots.find((slot) => slot.key === hover.key) ?? null;
  }, [hover, slots]);

  // 根据浮窗实际高度把 top 钳制在容器内，确保悬停顶部/底部胶囊时不会裁出视口。
  useLayoutEffect(() => {
    if (!hover || !hoveredSlot || !nav.current || !previewRef.current) {
      setPopoverTop(null);
      return;
    }
    const navHeight = nav.current.clientHeight;
    const popHeight = previewRef.current.offsetHeight;
    const ideal = hover.anchorTop - popHeight / 2;
    const maxTop = Math.max(POPOVER_EDGE_INSET, navHeight - popHeight - POPOVER_EDGE_INSET);
    setPopoverTop(Math.max(POPOVER_EDGE_INSET, Math.min(ideal, maxTop)));
  }, [hover, hoveredSlot]);

  useLayoutEffect(() => {
    if (hover?.enterList) previewRef.current?.querySelector<HTMLButtonElement>('.outline-cluster-row')?.focus();
  }, [hover]);

  function showSlot(slot: OutlineSlot, node: HTMLElement, enterList = false) {
    const tick = node.getBoundingClientRect();
    const host = nav.current?.getBoundingClientRect();
    const anchorTop = tick.top - (host?.top ?? 0) + tick.height / 2;
    setHover({ key: slot.key, anchorTop, enterList });
  }

  function hidePreview() {
    setHover(null);
    setPopoverTop(null);
  }

  function jumpTo(index: number) {
    onJump(index);
    hidePreview();
  }

  const resolvedTop = popoverTop ?? Math.max(POPOVER_EDGE_INSET, (hover?.anchorTop ?? 0) - 44);

  return (
    <nav
      ref={nav}
      className="conversation-outline"
      aria-label="对话大纲"
      onMouseLeave={() => {
        if (!previewRef.current?.contains(document.activeElement)) hidePreview();
      }}
      onKeyDown={event => {
        const host = event.currentTarget;
        const fromList = previewRef.current?.contains(event.target as Node);
        const focus = (el?: HTMLElement | null) => {
          if (!el) return;
          event.preventDefault();
          event.stopPropagation();
          el.focus();
        };
        if (event.key === 'Escape' && hoveredSlot) {
          event.stopPropagation();
          if (fromList) focus(host.querySelector<HTMLButtonElement>('.outline-tick.is-hovered'));
          hidePreview();
        } else if (event.key === 'ArrowLeft' && fromList) {
          focus(host.querySelector<HTMLButtonElement>('.outline-tick.is-hovered'));
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          const nodes = Array.from(host.querySelectorAll<HTMLElement>(fromList ? '.outline-cluster-row' : '.outline-tick'));
          const current = nodes.indexOf(event.target as HTMLElement);
          if (current !== -1) focus(nodes[Math.max(0, Math.min(nodes.length - 1, current + (event.key === 'ArrowUp' ? -1 : 1)))]);
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) hidePreview();
      }}
    >
      <div className="outline-track">
        {slots.map((slot) => {
          const isHovered = hoveredSlot?.key === slot.key;
          if (slot.kind === 'dot') {
            const isActive = slot.index === activeIndex;
            return (
              <div
                key={slot.key}
                className={`outline-item is-dot${isHovered ? ' is-hovered' : ''}`}
                onMouseEnter={(event) => showSlot(slot, event.currentTarget)}
              >
                <button
                  type="button"
                  className={`outline-tick is-dot${isActive ? ' is-active' : ''}`}
                  aria-label={`跳转到第 ${slot.index + 1} 条提问`}
                  aria-current={isActive ? 'location' : undefined}
                  onFocus={(event) => showSlot(slot, event.currentTarget)}
                  onClick={() => jumpTo(slot.index)}
                >
                  <span className="outline-line" />
                </button>
              </div>
            );
          }

          return (
            <div
              key={slot.key}
              className={`outline-item is-cluster${isHovered ? ' is-hovered' : ''}`}
              onMouseEnter={(event) => showSlot(slot, event.currentTarget)}
            >
              <button
                type="button"
                className={`outline-tick is-cluster${isHovered ? ' is-hovered' : ''}`}
                aria-label={`第 ${slot.startIndex + 1} 至 ${slot.endIndex + 1} 条提问（共 ${slot.count} 轮）`}
                onFocus={(event) => showSlot(slot, event.currentTarget)}
                aria-expanded={isHovered}
                aria-keyshortcuts="ArrowRight"
                onKeyDown={event => {
                  if (event.key !== 'ArrowRight') return;
                  event.preventDefault();
                  event.stopPropagation();
                  showSlot(slot, event.currentTarget, true);
                }}
                onClick={() => jumpTo(slot.startIndex)}
              >
                <span className="outline-line" />
              </button>
            </div>
          );
        })}
      </div>

      {hoveredSlot?.kind === 'dot' && items[hoveredSlot.index] && (() => {
        const hovered = items[hoveredSlot.index];
        const previewText = readableComposerReferences(hovered.text).trim() || '附件消息';
        return (
          <button
            ref={previewRef as React.RefObject<HTMLButtonElement>}
            type="button"
            className="outline-preview"
            tabIndex={-1}
            style={{ top: resolvedTop }}
            aria-label={`跳转到第 ${hoveredSlot.index + 1} 条提问：${previewText.slice(0, 100)}`}
            onClick={() => jumpTo(hoveredSlot.index)}
          >
            <span className="outline-preview-role">
              你{hovered.timestamp ? ` · ${formatOutlineTime(hovered.timestamp)}` : ''}
              <span>{hoveredSlot.index + 1} / {items.length}</span>
            </span>
            <span className="outline-preview-text">{previewText}</span>
          </button>
        );
      })()}

      {hoveredSlot?.kind === 'cluster' && (() => {
        const first = items[hoveredSlot.startIndex];
        const last = items[hoveredSlot.endIndex];
        const meta = formatClusterMeta(first?.timestamp, last?.timestamp, hoveredSlot.count);
        return (
          <div
            ref={previewRef as React.RefObject<HTMLDivElement>}
            className="outline-preview is-cluster"
            style={{ top: resolvedTop }}
            role="region"
            aria-label={`第 ${hoveredSlot.startIndex + 1} 至 ${hoveredSlot.endIndex + 1} 轮提问`}
          >
            <div className="outline-cluster-head">
              <strong>第 {hoveredSlot.startIndex + 1} – {hoveredSlot.endIndex + 1} 轮</strong>
              <span>{meta}</span>
            </div>
            <div className="outline-cluster-list">
              {items.slice(hoveredSlot.startIndex, hoveredSlot.endIndex + 1).map((item, offset) => {
                const index = hoveredSlot.startIndex + offset;
                const time = formatOutlineTime(item.timestamp);
                const text = readableComposerReferences(item.text).trim() || '附件消息';
                return (
                  <button
                    key={item.sourceIndex}
                    type="button"
                    className="outline-cluster-row"
                    onClick={() => jumpTo(index)}
                  >
                    <span className="outline-cluster-time">{time || `#${index + 1}`}</span>
                    <span className="outline-cluster-text">{text}</span>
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
