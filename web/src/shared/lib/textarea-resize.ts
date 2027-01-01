// Keep the native resize affordance, but track the pointer from the initial
// press. A centred dialog can move under the pointer as its textarea grows.
const gripSize = 16;

export function installTextareaResize() {
  function start(event: PointerEvent) {
    const field = event.target;
    if (!(field instanceof HTMLTextAreaElement) || !event.isPrimary || event.button !== 0 || event.defaultPrevented) return;
    const rect = field.getBoundingClientRect();
    if (rect.right - event.clientX > gripSize || rect.bottom - event.clientY > gripSize) return;
    if (field.matches(':read-only, [aria-hidden=true]') || getComputedStyle(field).resize !== 'vertical') return;

    event.preventDefault();
    field.setPointerCapture(event.pointerId);
    field.dataset.resizing = '';
    const drag = new AbortController();
    let moved = false;
    const resize = (move: PointerEvent) => {
      if (move.pointerId !== event.pointerId || (!moved && move.clientY === event.clientY)) return;
      moved = true;
      field.style.height = Math.max(0, Math.round(rect.height + move.clientY - event.clientY)) + 'px';
    };
    field.addEventListener('pointermove', resize, { signal: drag.signal });
    field.addEventListener('pointerup', resize, { signal: drag.signal });
    field.addEventListener('lostpointercapture', () => {
      delete field.dataset.resizing;
      drag.abort();
    }, { once: true });
  }

  document.addEventListener('pointerdown', start);
  return () => document.removeEventListener('pointerdown', start);
}
