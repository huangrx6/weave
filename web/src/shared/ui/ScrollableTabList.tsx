import { Children, useLayoutEffect, useRef, type KeyboardEventHandler, type ReactNode } from 'react';
import '../styles/scrollable-tab-list.css';

export function ScrollableTabList({ activeId, children, className, label, role = 'tablist', visible = true, onKeyDown }: {
  activeId?: string; children: ReactNode; className: string; label: string;
  role?: 'navigation' | 'tablist'; visible?: boolean; onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
}) {
  const List = role === 'navigation' ? 'nav' : 'div';
  const listRef = useRef<HTMLDivElement>(null);
  const tabCount = Children.count(children);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!visible || !list) return;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      const limit = list.scrollWidth - list.clientWidth;
      if (event.deltaY < 0 ? list.scrollLeft <= 0 : list.scrollLeft >= limit) return;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? list.clientWidth
        : event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
      event.preventDefault();
      list.scrollBy({ left: event.deltaY * unit, behavior: 'instant' });
    };
    list.addEventListener('wheel', wheel, { passive: false });
    return () => list.removeEventListener('wheel', wheel);
  }, [visible, role]);

  useLayoutEffect(() => {
    const list = listRef.current;
    const slot = list?.querySelector(':scope > [data-current-tab]');
    if (!visible || !list || !slot) return;
    const reveal = () => {
      const bounds = list.getBoundingClientRect(), tab = slot.getBoundingClientRect();
      const style = getComputedStyle(list);
      const delta = Math.min(0, tab.left - bounds.left - parseFloat(style.paddingLeft))
        || Math.max(0, tab.right - bounds.right + parseFloat(style.paddingRight));
      if (Math.abs(delta) >= 1) list.scrollBy({ left: delta });
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(slot);
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeId, visible, role, tabCount]);

  return <div className="scrollable-tab-strip">
    <List ref={listRef} className={'scrollable-tab-list workbench-tabs ' + className} role={role} aria-label={label}
      onKeyDown={onKeyDown}>{children}</List>
  </div>;
}
