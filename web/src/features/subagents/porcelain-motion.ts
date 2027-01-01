import { localMotionEnabled, onMotionInterrupted } from '../../shared/lib/motion';

// Only visible faces share a pointer sample. Keep the animation outside React
// so mouse movement never re-renders the roster, conversation or editor.
function createTracker() {
  const mounted = new Map<Element, SVGGElement>();
  const visible = new Map<Element, SVGGElement>();
  let frame = 0;
  let x = 0;
  let y = 0;

  function center() {
    cancelAnimationFrame(frame);
    frame = 0;
    for (const gaze of visible.values()) gaze.style.removeProperty('transform');
  }

  function update() {
    frame = 0;
    if (!localMotionEnabled()) return;
    // Batch reads before writes. Distant row avatars glance more subtly.
    const positions = Array.from(visible, ([face, gaze]) => {
      const rect = face.getBoundingClientRect();
      const dx = x - rect.left - rect.width * .5;
      const dy = y - rect.top - rect.height * .52;
      const preview = face.hasAttribute('data-playful');
      const distance = Math.hypot(dx, dy);
      const reach = preview ? 1 : Math.max(.36, Math.min(1, 160 / Math.max(1, distance)));
      const ratio = reach / Math.hypot(distance, preview ? 72 : 39);
      return { gaze, dx: (dx * ratio * 5).toFixed(1), dy: (dy * ratio * 3.5).toFixed(1) };
    });
    for (const { gaze, dx, dy } of positions) gaze.style.transform = `translate(${dx}%, ${dy}%)`;
  }

  function move(event: PointerEvent) {
    if (!event.isPrimary || !visible.size) return;
    x = event.clientX;
    y = event.clientY;
    if (!frame) frame = requestAnimationFrame(update);
  }

  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      const gaze = mounted.get(target);
      if (!gaze) continue;
      target.toggleAttribute('data-awake', isIntersecting);
      if (isIntersecting) visible.set(target, gaze);
      else {
        visible.delete(target);
        gaze.style.removeProperty('transform');
      }
    }
  });
  const stop = onMotionInterrupted(center);
  window.addEventListener('pointermove', move, { passive: true, capture: true });
  document.documentElement.addEventListener('pointerleave', center);
  window.addEventListener('blur', center);

  return (face: HTMLElement, gaze: SVGGElement) => {
    mounted.set(face, gaze);
    face.style.setProperty('--blink-cycle', (3800 + Math.random() * 2800) + 'ms');
    observer.observe(face);
    return () => {
      observer.unobserve(face);
      mounted.delete(face);
      visible.delete(face);
      face.removeAttribute('data-awake');
      gaze.style.removeProperty('transform');
      if (mounted.size) return;
      center();
      observer.disconnect();
      stop();
      window.removeEventListener('pointermove', move, true);
      document.documentElement.removeEventListener('pointerleave', center);
      window.removeEventListener('blur', center);
      track = undefined;
    };
  };
}

let track: ReturnType<typeof createTracker> | undefined;

export function watchPorcelainFace(face: HTMLElement, gaze: SVGGElement, playful: boolean) {
  track ??= createTracker();
  const unwatch = track(face, gaze);
  const button = playful && face.closest('button');
  if (!button) return unwatch;

  let timer = 0;
  function settle() {
    window.clearTimeout(timer);
    face.removeAttribute('data-smiling');
  }
  function smile() {
    if (!localMotionEnabled()) return;
    face.setAttribute('data-smiling', '');
    window.clearTimeout(timer);
    timer = window.setTimeout(settle, 770);
  }
  const stop = onMotionInterrupted(settle);
  button.addEventListener('click', smile);
  return () => {
    settle();
    unwatch();
    stop();
    button.removeEventListener('click', smile);
  };
}
