import { readPopoverSpacing } from './spacing';
import { Fragment, type ReactElement, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSurfaceActive } from '../lib/surface-visibility';
import { Check, ChevronLeft, ChevronRight, type LucideIcon } from 'lucide-react';
import { PopoverSurface, popoverPortalTarget, scrollMovedAnchor } from './PopoverSurface';
import { isComposingKey, menuFocusIndex, restoreDismissedFocus } from '../lib/keyboard-navigation';
export type MenuAction = {
  label: string; description?: string; run: () => void; icon?: LucideIcon; destructive?: boolean; disabled?: boolean; checked?: boolean;
  id?: string; dividerBefore?: boolean; sectionLabel?: string; navigation?: 'forward' | 'back';
  iconUrl?: string; iconNode?: ReactElement; shortcut?: string[];
};
export type MenuEntry = MenuAction | (Omit<MenuAction, 'run' | 'navigation'> & {
  id: string; submenu: MenuAction[]; submenuLabel?: string;
});
export type MenuPosition =
  | { x: number; y: number; anchor?: HTMLElement; placement?: never }
  | { anchor: HTMLElement; placement: 'above' | 'below'; x?: never; y?: never };

export type ActionMenuBounds = { left: number; top: number; right: number; bottom: number };

export function ActionMenu({ x, y, items, align = 'start', anchor, placement, bounds, className = '', id, label, hint, maxHeight = Infinity, initialFocus, topLayer, closeOnSelect = true, onClose }: MenuPosition & {
  align?: 'start' | 'end'; items: MenuEntry[]; bounds?: ActionMenuBounds; className?: string; id?: string; label?: string; hint?: string; maxHeight?: number; initialFocus?: string; topLayer?: boolean; closeOnSelect?: boolean; onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const submenuId = useId();
  const [branch, setBranch] = useState<{ id: string; trigger: HTMLButtonElement; focus: boolean }>();
  const entry = branch && items.find(item => item.id === branch.id && !item.disabled);
  const expanded = entry && 'submenu' in entry ? entry : undefined;
  const dismissTimer = useRef<number | undefined>(undefined);
  const keepOpen = () => window.clearTimeout(dismissTimer.current);
  function closeBranch() {
    keepOpen();
    if (submenuRef.current?.contains(document.activeElement)) branch?.trigger.focus({ preventScroll: true });
    setBranch(undefined);
  }
  function leaveBranch() {
    // Allow the pointer to cross the gap or move diagonally into the list.
    keepOpen();
    dismissTimer.current = window.setTimeout(closeBranch, 240);
  }
  useLayoutEffect(() => () => window.clearTimeout(dismissTimer.current), []);
  const active = useSurfaceActive();
  const closeRef = useRef(onClose); closeRef.current = onClose;
  const previousRef = useRef<HTMLElement | null>(null);
  const skipRestore = useRef(false);
  const [portalTarget] = useState(() => popoverPortalTarget(anchor ?? document.activeElement));
  useLayoutEffect(() => { if (!active) closeRef.current(); }, [active]);
  useLayoutEffect(() => {
    if (!active) return;
    const previous = anchor ?? (document.activeElement as HTMLElement | null);
    previousRef.current = previous;
    const menu = ref.current!;
    const openingRect = anchor?.getBoundingClientRect();
    function positionMenu() {
      const { edge, menuGap } = readPopoverSpacing();
      const minLeft = bounds ? bounds.left : edge;
      const maxRight = bounds ? bounds.right : innerWidth - edge;
      const minTop = bounds ? bounds.top : edge;
      const maxBottom = bounds ? bounds.bottom : innerHeight - edge;
      if (bounds) {
        menu.style.maxWidth = Math.max(120, Math.floor(maxRight - minLeft)) + 'px';
      }
      const w = menu.offsetWidth;
      let left: number, top: number;
      if (placement) {
        const rect = openingRect!;
        const above = Math.max(0, rect.top - menuGap - minTop);
        const below = Math.max(0, maxBottom - rect.bottom - menuGap);
        const preferAbove = placement === 'above';
        const fullHeight = Math.min(maxHeight, menu.scrollHeight + menu.offsetHeight - menu.clientHeight);
        const fits = fullHeight <= (preferAbove ? above : below);
        const showAbove = fits ? preferAbove : above >= below;
        menu.dataset.above = String(showAbove);
        menu.style.maxHeight = Math.min(maxHeight, showAbove ? above : below) + 'px';
        if (align === 'end') {
          left = rect.right - w >= minLeft || rect.left + w > maxRight ? rect.right - w : rect.left;
        } else {
          left = rect.left + w <= maxRight || rect.right - w < minLeft ? rect.left : rect.right - w;
        }
        top = showAbove ? rect.top - menuGap - menu.offsetHeight : rect.bottom + menuGap;
      } else {
        const availableH = Math.max(0, maxBottom - minTop);
        menu.style.maxHeight = Math.min(maxHeight, availableH) + 'px';
        const measuredH = menu.offsetHeight;
        if (align === 'end') {
          left = x - w >= minLeft || x + w > maxRight ? x - w : x;
        } else {
          left = x + w <= maxRight || x - w < minLeft ? x : x - w;
        }
        top = y + measuredH <= maxBottom || y - measuredH < minTop ? y : y - measuredH;
      }
      menu.style.left = Math.max(minLeft, Math.min(left, maxRight - w)) + 'px';
      menu.style.top = Math.max(minTop, Math.min(top, maxBottom - menu.offsetHeight)) + 'px';
    }
    positionMenu();
    const resize = placement ? new ResizeObserver(positionMenu) : null;
    resize?.observe(menu);
    const first = menu.querySelector<HTMLButtonElement>('button:not(:disabled)');
    const selected = menu.querySelector<HTMLButtonElement>('[data-initial-focus]:not(:disabled)');
    (selected ?? first ?? menu).focus({ preventScroll: true });
    selected?.scrollIntoView({ block: 'nearest' });
    const outside = (event: PointerEvent) => {
      if (!menu.contains(event.target as Node) && !anchor?.contains(event.target as Node)) { skipRestore.current = true; closeRef.current(); }
    };
    const close = () => closeRef.current();
    // A WebContentsView can deliver the opening resize after the initial measurement.
    const width = innerWidth, height = innerHeight;
    const onResize = () => { if (innerWidth !== width || innerHeight !== height) close(); };
    const onScroll = (event: Event) => {
      if (anchor && openingRect && scrollMovedAnchor(event, anchor, openingRect)) close();
    };
    document.addEventListener('pointerdown', outside); window.addEventListener('resize', onResize);
    if (anchor) document.addEventListener('scroll', onScroll, true);
    return () => {
      resize?.disconnect();
      document.removeEventListener('pointerdown', outside); window.removeEventListener('resize', onResize);
      if (anchor) document.removeEventListener('scroll', onScroll, true);
      const active = document.activeElement;
      if (!skipRestore.current && previous?.isConnected && (active === document.body || menu.contains(active))) {
        restoreDismissedFocus(previous);
      }
    };
  }, [x, y, align, anchor, placement, bounds, active, initialFocus, maxHeight]);
  useLayoutEffect(() => {
    const panel = submenuRef.current;
    if (!panel || !branch || !ref.current) return;
    const parent = ref.current.getBoundingClientRect();
    const row = branch.trigger.getBoundingClientRect();
    const { edge, menuGap } = readPopoverSpacing();
    const { left, right, top, bottom } = bounds ?? { left: edge, right: innerWidth - edge, top: edge, bottom: innerHeight - edge };
    const after = right - parent.right - menuGap;
    const before = parent.left - left - menuGap;
    const room = Math.max(before, after);
    if (room >= parseFloat(getComputedStyle(panel).minWidth) && panel.offsetWidth > room) {
      panel.style.maxWidth = Math.floor(room) + 'px';
    }
    panel.style.maxHeight = Math.min(maxHeight, bottom - top) + 'px';
    const start = after >= panel.offsetWidth || after >= before
      ? parent.right + menuGap : parent.left - menuGap - panel.offsetWidth;
    panel.style.left = Math.max(left, Math.min(start, right - panel.offsetWidth)) + 'px';
    const first = panel.querySelector('button');
    panel.style.top = Math.max(top, Math.min(row.top - (first?.offsetTop ?? 0), bottom - panel.offsetHeight)) + 'px';
    if (branch.focus) (panel.querySelector<HTMLButtonElement>('button:enabled') ?? panel).focus({ preventScroll: true });
  }, [branch, expanded?.id, bounds, maxHeight]);
  function renderItem(item: MenuEntry, index: number) {
    const submenu = 'submenu' in item;
    const navigation = submenu ? 'forward' : item.navigation;
    const open = submenu && expanded === item;
    function show(trigger: HTMLButtonElement, focus: boolean) {
      if (!submenu || trigger.disabled) return;
      keepOpen();
      trigger.focus({ preventScroll: true });
      setBranch({ id: item.id, trigger, focus });
    }
    const Icon = navigation === 'back' ? ChevronLeft : item.icon ?? null;
    return <Fragment key={item.id ?? item.label}>
      {item.dividerBefore && index > 0 && <div className="popover-divider" role="separator" />}
      {item.sectionLabel && <span className="action-menu-section" aria-hidden="true">{item.sectionLabel}</span>}
      <button type="button" className={item.destructive ? 'is-danger' : undefined} tabIndex={-1}
      role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={item.checked} disabled={item.disabled}
      data-overflow-hint={item.description ? 'fields' : undefined}
      data-navigation={navigation} aria-haspopup={navigation === 'forward' ? 'menu' : undefined}
      data-initial-focus={initialFocus && item.id === initialFocus ? true : undefined}
      aria-expanded={submenu ? open : undefined} aria-controls={open ? submenuId : undefined}
      onPointerEnter={submenu ? event => {
        if (event.pointerType !== 'touch') show(event.currentTarget, false);
      } : undefined}
      onPointerLeave={submenu ? leaveBranch : undefined}
      onClick={event => {
        if (submenu) return show(event.currentTarget, true);
        if (closeOnSelect && !navigation) closeRef.current();
        item.run();
      }}>
      {item.iconNode ?? (item.iconUrl ? <img src={item.iconUrl} alt="" /> : Icon && <Icon aria-hidden="true" />)}
      {item.description ? (
        <span className="action-menu-copy">
          <span className="action-menu-label" data-hint-text="">{item.label}</span>
          <small className="action-menu-desc">{item.description}</small>
        </span>
      ) : <span>{item.label}</span>}
      {item.shortcut && <kbd aria-hidden="true">{item.shortcut.join(' ')}</kbd>}
      {item.checked && <Check aria-hidden="true" />}
      {navigation === 'forward' && <ChevronRight aria-hidden="true" />}
    </button></Fragment>;
  }
  if (!active) return null;
  return createPortal(<PopoverSurface ref={ref} topLayer={Boolean(topLayer || portalTarget.matches('dialog, .settings-overlay') || anchor?.closest?.('[popover]'))} id={id}
    onScroll={expanded ? closeBranch : undefined}
    className={`action-menu ${className}`.trim()} role="menu" aria-description={hint} aria-label={label ?? (anchor?.getAttribute('aria-label') || undefined)} tabIndex={-1} onKeyDown={event => {
    if (isComposingKey(event.nativeEvent)) return;
    if (expanded && (event.key === 'Escape' || event.key === 'ArrowLeft')) {
      event.preventDefault(); event.stopPropagation(); closeBranch(); return;
    }
    const back = items.find((item): item is MenuAction => 'navigation' in item && item.navigation === 'back');
    if (event.key === 'Escape' || (event.key === 'ArrowLeft' && back)) {
      event.preventDefault(); event.stopPropagation(); (back?.run ?? closeRef.current)(); return;
    }
    if (event.key === 'ArrowRight' && document.activeElement instanceof HTMLButtonElement && document.activeElement.dataset.navigation === 'forward') {
      event.preventDefault(); event.stopPropagation(); document.activeElement.click(); return;
    }
    if (event.key === 'Tab') {
      // Return to the opener before the native default moves to its logical neighbour.
      previousRef.current?.focus({ preventScroll: true });
      skipRestore.current = true;
      closeRef.current();
      return;
    }
    const scope = submenuRef.current?.contains(event.target as Node) ? submenuRef.current : ref.current!;
    const buttons = [...scope.querySelectorAll<HTMLButtonElement>(':scope > button:not(:disabled)')];
    const next = menuFocusIndex(event.key, buttons.indexOf(document.activeElement as HTMLButtonElement), buttons.length, true);
    if (next !== null) {
      event.preventDefault();
      if (expanded && scope === ref.current) closeBranch();
      buttons[next]?.focus();
      buttons[next]?.scrollIntoView({ block: 'nearest' });
    }
  }}>
    {hint && <small aria-hidden="true" className="action-menu-hint" title={hint}>{hint}</small>}
    {items.map(renderItem)}
    {expanded && <PopoverSurface topLayer ref={submenuRef} id={submenuId} className="action-menu" role="menu"
      aria-label={expanded.submenuLabel ?? expanded.label} tabIndex={-1}
      onPointerEnter={keepOpen} onPointerLeave={leaveBranch}>
      {expanded.submenu.map(renderItem)}
    </PopoverSurface>}
  </PopoverSurface>, portalTarget);
}
