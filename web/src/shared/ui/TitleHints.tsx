import { readPopoverSpacing } from './spacing';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isKeyboardFocusNavKey } from '../lib/keyboard-navigation';
import { HintPreview, previewAttributes } from './HintPreview';
import { HintText } from './HintText';

type Hint = { anchor: HTMLElement; text: string };

function clipped(label: HTMLElement) {
  return label.clientWidth > 0 && (label.scrollWidth > label.clientWidth || label.scrollHeight > label.clientHeight + 1);
}

// Measure only the current row. A clamped summary can overflow vertically.
function hintText(anchor: HTMLElement, title: string) {
  if (anchor.hasAttribute('data-hint-text')) {
    if (!clipped(anchor)) return '';
    if (anchor instanceof HTMLInputElement && anchor.type === 'text') return anchor.value.trim();
    return anchor.textContent?.trim() ?? '';
  }
  // Keep icon descriptions and shortcuts, but don't echo a fully visible label.
  if (!anchor.dataset.hintHeading && title && anchor.textContent?.trim() === title.trim()
    && anchor.innerText.trim() === title.trim() && !clipped(anchor)
    && !Array.from(anchor.children).some(child => child instanceof HTMLElement && clipped(child))) return '';
  if (!anchor.hasAttribute('data-overflow-hint')) return title;
  const labels = anchor.querySelectorAll<HTMLElement>('[data-hint-text]');
  const full = Array.from(labels).filter(clipped).map(label => label.textContent?.trim()).filter(Boolean).join('\n');
  if (!full) return title;
  if (!title || full.includes(title)) return full;
  return title.includes(full) ? title : `${full}\n${title}`;
}

function TitleHint({ anchor, text }: Hint) {
  const ref = useRef<HTMLDivElement>(null);
  const preview = !!anchor.dataset.hintHeading;
  useLayoutEffect(() => {
    const tip = ref.current!;
    if (!anchor.isConnected) return;
    tip.showPopover();
    // Resource headings use a stretched ::after hit area covering the whole card.
    const target = (anchor.matches('.resource-open') && anchor.closest('.resource-item')) || anchor;
    const rail = preview ? anchor.closest('[data-hint-rail]') : null;
    const preferredWidth = rail ? parseFloat(getComputedStyle(tip).getPropertyValue('--hint-preview-width')) : 0;
    function place() {
      const box = target.getBoundingClientRect();
      const { gap } = readPopoverSpacing();
      const below = innerHeight - box.bottom - gap * 2;
      const above = box.top - gap * 2;
      const edge = rail?.getBoundingClientRect();
      // Open outside a navigation rail, never across its next row when space permits.
      const sideX = edge && innerWidth - edge.right >= preferredWidth + gap * 2 ? edge.right + gap
        : edge && edge.left >= preferredWidth + gap * 2 ? edge.left - gap - preferredWidth : undefined;
      if (sideX !== undefined) {
        tip.style.removeProperty('--hint-row-width');
        tip.style.removeProperty('--hint-space');
      } else if (preview) {
        // Row previews stay inside their column. Icon triggers need the full preview width.
        if (anchor.dataset.hintWidth !== 'auto') {
          const visibleWidth = Math.min(box.right, innerWidth - gap) - Math.max(box.left, gap);
          tip.style.setProperty('--hint-row-width', Math.max(0, visibleWidth) + 'px');
        }
        tip.style.setProperty('--hint-space', Math.max(0, above, below) + 'px');
      }
      const { width, height } = tip.getBoundingClientRect();
      const left = sideX ?? box.left + (box.width - width) / 2;
      const top = sideX !== undefined ? box.top + (box.height - height) / 2
        : height <= below || below >= above ? box.bottom + gap : box.top - height - gap;
      tip.style.left = Math.max(gap, Math.min(left, innerWidth - width - gap)) + 'px';
      tip.style.top = Math.max(gap, Math.min(top, innerHeight - height - gap)) + 'px';
    }
    place();
    // A lazily loaded Markdown preview may change size after first paint.
    const observer = new ResizeObserver(place);
    observer.observe(tip);
    observer.observe(target);
    if (rail) observer.observe(rail);
    return () => {
      observer.disconnect();
      tip.style.removeProperty('--hint-row-width');
      tip.style.removeProperty('--hint-space');
      tip.hidePopover();
    };
  }, [anchor, preview]);

  return createPortal(
    <div ref={ref} {...{ popover: 'manual' }} role="tooltip" className="title-hint hint-surface" data-preview={preview || undefined}>
      <HintText text={text} literal={anchor.matches('[data-overflow-hint], [data-hint-text]')}>
        {preview ? <HintPreview anchor={anchor} text={text} /> : null}
      </HintText>
    </div>,
    anchor.closest('dialog') ?? document.body,
  );
}

/** Empty titles suppress inherited browser tips. Watch only the current trigger
 * so React can update or remove its title without a stale value being restored. */
function maskNativeTitle(node: HTMLElement, onChange: (text: string) => void) {
  let text = node.title;
  let cleared = false;
  const aria = node.matches('button, a, [role="button"]') && !node.textContent?.trim()
    && !node.matches('[aria-label], [aria-labelledby]') ? 'aria-label' : 'aria-description';
  const describe = !node.hasAttribute(aria) && !node.hasAttribute('aria-describedby')
    && node.getAttribute('aria-label') !== text && node.textContent?.trim() !== text;
  const observer = new MutationObserver(records => {
    if (!records.some(record => record.attributeName === 'title')) {
      onChange(text);
      return;
    }
    const next = node.title;
    if (next) mask(next);
    else cleared = true;
    onChange(next);
  });
  function mask(value: string) {
    text = value;
    node.title = '';
    observer.takeRecords();
    if (describe) node.setAttribute(aria, text);
  }
  observer.observe(node, { attributeFilter: ['title', ...previewAttributes] });
  mask(text);
  return () => {
    const changed = observer.takeRecords().some(record => record.attributeName === 'title');
    observer.disconnect();
    if (!changed && !cleared && node.getAttribute('title') === '') node.title = text;
    if (describe && node.getAttribute(aria) === text) node.removeAttribute(aria);
  };
}

/** Delegate native title hints, including dynamically mounted controls and React portals. */
export function TitleHints() {
  const [hint, setHint] = useState<Hint | null>(null);
  useEffect(() => {
    const events = new AbortController();
    const capture = { capture: true, signal: events.signal };
    let active: HTMLElement | null = null;
    let popupOpener: HTMLElement | null = null;
    let timer: number | undefined;
    let hideTimer: number | undefined;
    let restore: (() => void) | undefined;
    let fromKeyboard = false;
    let navigating = false;
    let warmUntil = 0;

    function dismiss() {
      window.clearTimeout(timer);
      window.clearTimeout(hideTimer);
      setHint(null);
    }

    function leave(allowTransfer = false) {
      if (!active) return;
      window.clearTimeout(timer);
      const visible = document.querySelector('.title-hint:popover-open');
      if (visible && allowTransfer) warmUntil = performance.now() + 350;
      // Let the pointer cross the small gap to scroll a long preview.
      if (allowTransfer && visible?.hasAttribute('data-scrollable')) {
        window.clearTimeout(hideTimer);
        hideTimer = window.setTimeout(() => setHint(null), 220);
      } else {
        dismiss();
      }
      restore?.();
      restore = undefined;
      active = null;
      fromKeyboard = false;
    }

    function inPreview(target: EventTarget | null) {
      return target instanceof Element && target.closest('.title-hint');
    }

    function trigger(target: EventTarget | null, keyboard = false) {
      if (!(target instanceof Element)) return null;
      const node = target.closest('[title], [data-overflow-hint], .hint-trigger');
      if (!(node instanceof HTMLElement) || node.matches('.hint-trigger, iframe, option')) return null;
      // Card whitespace and already readable fields should stay quiet.
      if (!keyboard && node.dataset.overflowHint === 'fields') return target.closest<HTMLElement>('[data-hint-text]');
      return node;
    }

    function enter(anchor: HTMLElement | null, keyboard = false) {
      if (active === anchor && fromKeyboard === keyboard) return;
      leave();
      if (!anchor || anchor.closest('.monaco-editor')) return;
      let text = hintText(anchor, anchor.title);
      if (!text.trim() && !anchor.title) return;
      active = anchor;
      fromKeyboard = keyboard;
      const refresh = (value: string) => {
        text = hintText(anchor, value);
        if (!value && !text) return leave();
        if (!text) return dismiss();
        setHint(current => current?.anchor === anchor ? { anchor, text } : current);
      };
      const unmask = anchor.title ? maskNativeTitle(anchor, refresh) : undefined;
      // Live summaries can change while the pointer is stationary.
      const content = unmask ? undefined : new MutationObserver(() => refresh(''));
      content?.observe(anchor, { childList: true, characterData: true, subtree: true });
      const size = new ResizeObserver(() => {
        if (!anchor.isConnected || !anchor.getClientRects().length) leave();
        else if (content && !hintText(anchor, '')) leave();
      });
      size.observe(anchor);
      restore = () => {
        size.disconnect();
        content?.disconnect();
        unmask?.();
      };
      if (!keyboard && anchor === popupOpener) return;
      timer = window.setTimeout(() => {
        if (text.trim() && anchor.isConnected && anchor.matches(keyboard ? ':focus-visible' : ':hover') && !anchor.matches('[aria-haspopup][aria-expanded="true"]')) {
          window.clearTimeout(hideTimer);
          setHint({ anchor, text });
        }
      }, keyboard ? 0 : anchor.dataset.hintHeading ? 450 : performance.now() < warmUntil ? 90 : 320);
    }
    window.addEventListener('pointerover', event => {
      if (event.pointerType === 'touch' || event.buttons) return;
      if (inPreview(event.target)) {
        window.clearTimeout(hideTimer);
        return;
      }
      const anchor = trigger(event.target);
      // A dialog can generate a second pointerover on its opener when it
      // closes, even without pointer movement. Wait for a new hover instead.
      if (popupOpener && anchor !== popupOpener && (!popupOpener.isConnected || popupOpener.getAttribute('aria-expanded') !== 'true')) {
        popupOpener = null;
      }
      enter(anchor);
    }, capture);
    window.addEventListener('pointerout', event => {
      if (inPreview(event.target)) {
        if (!inPreview(event.relatedTarget)) dismiss();
      } else if (active && !fromKeyboard && trigger(event.relatedTarget) !== active) {
        leave(true);
      }
    }, capture);
    function dismissOutside(event: Event) {
      if (!inPreview(event.target)) dismiss();
    }
    window.addEventListener('pointerdown', event => {
      navigating = false;
      warmUntil = 0;
      const anchor = trigger(event.target);
      popupOpener = anchor?.hasAttribute('aria-haspopup') ? anchor : null;
      dismissOutside(event);
    }, capture);
    // A menu can close while the pointer is already outside its trigger. In
    // that case the next pointerover is a genuine re-entry, not a close echo.
    window.addEventListener('pointermove', event => {
      if (!popupOpener || !(event.target instanceof Node) || popupOpener.contains(event.target)) return;
      popupOpener = null;
    }, capture);
    window.addEventListener('keydown', event => {
      navigating = isKeyboardFocusNavKey(event, event.target instanceof Element && event.target.matches(':read-write'));
      warmUntil = 0;
      dismiss();
    }, capture);
    window.addEventListener('keyup', () => { navigating = false; }, capture);
    window.addEventListener('focusin', event => {
      // A dialog restoring focus, or typing in an editor, must not open a hint.
      if (!navigating || !(event.target instanceof HTMLElement) || event.target.matches(':read-write, [data-pointer-dismiss]')) return;
      if (trigger(event.target, true) === event.target) enter(event.target, true);
    }, capture);
    window.addEventListener('focusout', () => { if (fromKeyboard) leave(); }, capture);
    window.addEventListener('scroll', event => {
      if (inPreview(event.target)) return;
      // A scroll notification can arrive just after pointerover. Hide the
      // visible tip, but let the pending hover recheck its anchor at reveal.
      if (!fromKeyboard && active?.matches(':hover')) setHint(null);
      else dismiss();
    }, capture);
    window.addEventListener('resize', dismiss, capture);
    function reset() { popupOpener = null; navigating = false; warmUntil = 0; leave(); dismiss(); }
    window.addEventListener('blur', reset, { signal: events.signal });
    return () => { events.abort(); reset(); };
  }, []);

  return hint && <TitleHint {...hint} />;
}
