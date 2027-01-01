import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

// Chromium doesn't list ::details-content in getAnimations(). Its chevron
// follows the same timing, including interrupted and reduced-motion toggles.
export function afterDisclosureResize(element: Element, finish: () => void) {
  const native = element instanceof HTMLDetailsElement;
  const surface = native ? element.querySelector(':scope > summary .lucide-chevron-right, :scope > summary .lucide-chevron-down')
    : element.matches('.disclosure-fold') ? element : element.querySelector(':scope > .disclosure-fold') ?? element;
  const transition = surface?.getAnimations().find(animation =>
    animation instanceof CSSTransition && (native
      ? animation.transitionProperty === 'transform'
      : ['height', 'block-size', 'max-height'].includes(animation.transitionProperty)));
  if (!transition && native) {
    // Some native summaries only have a text label. Read the actual duration,
    // which also covers reduced motion and unsupported browsers (zero).
    const duration = parseFloat(getComputedStyle(element, '::details-content').transitionDuration);
    if (duration > 0) {
      const timer = window.setTimeout(finish, duration * 1000);
      return () => window.clearTimeout(timer);
    }
  }
  if (!transition) {
    finish();
    return;
  }
  let active = true;
  void transition.finished.catch(() => {}).then(() => {
    if (active) finish();
  });
  return () => { active = false; };
}

// Keep only the closing branch mounted. Reopening reverses the CSS transition
// from its current height and cancels the pending unmount.
export function useDisclosure(open: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [retained, setRetained] = useState(open);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (open) setRetained(true);
    else if (retained) {
      if (element.closest('details:not([open])')) setRetained(false);
      else return afterDisclosureResize(element, () => setRetained(false));
    }
  }, [open, retained]);
  return {
    present: open || retained,
    props: { ref, className: 'disclosure-fold', 'aria-hidden': !open, ...(!open && { inert: '' }) },
  };
}

export function Disclosure({ open, children, className, id }: {
  open: boolean; children: ReactNode | (() => ReactNode); className?: string; id?: string;
}) {
  const { props, present } = useDisclosure(open);
  return <div {...props} id={id} className={className ? props.className + ' ' + className : props.className}>
    {present && (typeof children === 'function' ? children() : children)}
  </div>;
}

// Hold off bottom-following while the reader opens content. Multiple toggles
// may overlap, so only the last one to settle updates the pin.
const resizing = new WeakMap<HTMLElement, number>();
export function isDisclosureResizing(viewport: HTMLElement | null) {
  return !!viewport && resizing.has(viewport);
}

export function handleDisclosureClick(target: EventTarget, viewport: HTMLElement,
  onPin: (pinned: boolean) => void, region?: Element | null) {
  if (!(target instanceof Element)) return;
  const id = target.closest('[aria-controls]')?.getAttribute('aria-controls');
  const controlled = id && document.getElementById(id);
  const surface = region ?? target.closest('summary')?.parentElement ??
    (controlled && controlled.matches('.disclosure-fold, [data-disclosure-content]') ? controlled
      : target.closest('[data-disclosure-content]'));
  if (!surface) return;
  resizing.set(viewport, (resizing.get(viewport) ?? 0) + 1);
  requestAnimationFrame(() => afterDisclosureResize(surface, () => {
    const pending = (resizing.get(viewport) ?? 1) - 1;
    if (pending) {
      resizing.set(viewport, pending);
      return;
    }
    resizing.delete(viewport);
    // A retained conversation can be hidden before the transition ends.
    // Its zero-sized box says nothing about the reader's position.
    if (viewport.isConnected && viewport.clientHeight) onPin(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 2);
  }));
}
