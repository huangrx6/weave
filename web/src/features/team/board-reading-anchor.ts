// The camera scales the card, while scrollTop is measured in CSS pixels.
// Only sample public reading blocks, never hidden quotes or the transcript.
const blocks = '.answer-map .map-proof, .answer-comparison td[data-exact], .answer-drawing [data-excerpt], .answer-graph text, :is(.reading-answer-body,.paper-paragraph) .markdown :is(h1,h2,h3,h4,p,li,pre,table), .paper-region :is(.cast-title,.cast-entry-text,.cast-pairs > li,.cast-cases tbody tr)';
const key = (el: Element) => el.matches('summary') && el.parentElement?.dataset.answerAt !== undefined
  ? 'source@' + el.parentElement.dataset.answerAt
  : (el.textContent || '').replace(/[\s：:，,]/gu, '').slice(0, 64);
type Landmark = { node: Element; text: string; top: number };
export type ReadingAnchor = { top: number; marks: Landmark[] };

export function readingAnchor(host: HTMLElement, heading?: HTMLElement): ReadingAnchor | undefined {
  const box = host.getBoundingClientRect();
  if (!box.height) return;
  const scale = host.offsetHeight / box.height;
  if (heading) {
    const top = (heading.getBoundingClientRect().top - box.top) * scale;
    return { top: host.scrollTop, marks: [{ node: heading, text: key(heading), top }] };
  }

  const marks: Landmark[] = [];
  const guide = host.querySelector('.board-guide');
  const pen = host.querySelector('.board-writing');
  const top = guide && getComputedStyle(guide).position === 'sticky'
    ? Math.max(box.top, guide.getBoundingClientRect().bottom) : box.top;
  const bottom = pen ? Math.min(box.bottom, pen.getBoundingClientRect().top) : box.bottom;
  for (const node of host.querySelectorAll(blocks)) {
    const rect = node.getBoundingClientRect();
    if (!rect.height || rect.bottom <= top + 3 || rect.top >= bottom
      || node.closest('details:not([open]), [hidden]')) continue;
    const text = key(node);
    if (!text) continue;
    marks.push({ node, text, top: (rect.top - box.top) * scale });
    // The next visible block can survive a retracted or redrawn paragraph.
    if (marks.length === 3) break;
  }
  if (marks.length) return { top: host.scrollTop, marks };
}

// Return the actual clamped offset so our own scroll event cannot resume
// following. When React replaces the Markdown tree, only accept a unique
// text match. Repeated labels are not a reliable address.
export function restoreReading(host: HTMLElement, anchor: ReadingAnchor | undefined, finishing = false) {
  if (!anchor) return;
  const box = host.getBoundingClientRect();
  if (!box.height) return;
  let candidates: Element[] | undefined;
  for (const mark of anchor.marks) {
    if (!host.contains(mark.node) || key(mark.node) !== mark.text) {
      candidates ??= Array.from(host.querySelectorAll(blocks + ', .answer-reference[open] > summary'));
      const matches = candidates.filter(node => key(node) === mark.text && node.getClientRects().length);
      if (matches.length !== 1) continue;
      mark.node = matches[0];
    }
    const rect = mark.node.getBoundingClientRect();
    if (!rect.height) continue;
    const delta = (rect.top - box.top) * host.offsetHeight / box.height - mark.top;
    if (Math.abs(delta) >= 0.75) {
      const target = host.scrollTop + delta;
      host.scrollTop = target;
      // The writing lane disappears at handover. Reserve only the shortfall
      // until the reader is back inside the natural scroll range.
      const lost = target - host.scrollTop;
      const page = host.firstElementChild;
      // A single large response can finish before the first screen has
      // scrolled past its sticky guide. Negative scroll is impossible.
      // Carry the remaining distance forward from the same visible line.
      if (finishing && lost < -1 && -lost < host.clientHeight / 2 && page instanceof HTMLElement &&
          !reducedMotion() && host.scrollTop === 0) {
        const settle = page.animate([{ translate: '0 ' + (-lost) + 'px' }, { translate: '0 0' }],
          { duration: Math.max(110, Math.min(300, -lost * 2)), easing: 'ease-out' });
        return () => settle.cancel();
      }
      if (finishing && lost > 1 && lost < host.clientHeight / 2 && page instanceof HTMLElement) {
        const original = page.style.paddingBottom;
        const reserve = Math.ceil(lost);
        page.style.paddingBottom = parseFloat(getComputedStyle(page).paddingBottom) + reserve + 'px';
        host.scrollTop = target;
        anchor.top = host.scrollTop;
        const release = () => {
          observer.disconnect();
          host.removeEventListener('scroll', check);
          page.style.paddingBottom = original;
        };
        const check = () => {
          if (host.scrollTop <= Math.max(0, host.scrollHeight - host.clientHeight - reserve)) release();
        };
        const observer = new ResizeObserver(check);
        observer.observe(host);
        observer.observe(page);
        host.addEventListener('scroll', check, { passive: true });
        return release;
      }
    }
    anchor.top = host.scrollTop;
    return;
  }
}

function untilReaderInput(host: HTMLElement, stop: () => void, signal: AbortSignal) {
  const surface = host.closest('.turn-surface') ?? host;
  for (const event of ['wheel', 'pointerdown', 'touchstart', 'keydown', 'click']) {
    surface.addEventListener(event, stop, { capture: true, passive: true, signal });
  }
}

function reducedMotion() {
  return matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.reducedMotion === 'true';
}

// The final packet can arrive while the pen is still catching up. Complete
// that same forward movement only as far as the answer, never into files,
// provenance or the closed transcript. Leave an already visible ending alone.
export function finishFollowing(host: HTMLElement) {
  const body = host.querySelector<HTMLElement>('.board-paper .paper-illustrations, .reading-answer-body .answer-drawing');
  if (!body || !body.offsetHeight) return;
  const viewport = host.getBoundingClientRect();
  if (!viewport.height) return;
  const clipped = (body.getBoundingClientRect().bottom - viewport.bottom) * host.offsetHeight / viewport.height;
  if (clipped <= 1 || clipped > host.clientHeight) return;
  const target = Math.min(host.scrollHeight - host.clientHeight, host.scrollTop + clipped + 12);
  if (reducedMotion()) {
    host.scrollTop = target;
    return;
  }
  const input = new AbortController();
  let frame = 0;
  let previous = performance.now();
  let reached = host.scrollTop;
  function stop() {
    cancelAnimationFrame(frame);
    input.abort();
  }
  const advance = (now: number) => {
    if (host.scrollTop !== reached || !host.contains(body)) return stop();
    const gap = target - reached;
    if (gap <= .5) return stop();
    const elapsed = Math.max(8, Math.min(now - previous, 32));
    previous = now;
    host.scrollTop = reached + followStep(gap, elapsed);
    if (host.scrollTop === reached) return stop();
    reached = host.scrollTop;
    frame = requestAnimationFrame(advance);
  };
  untilReaderInput(host, stop, input.signal);
  frame = requestAnimationFrame(advance);
  return stop;
}

export function followStep(gap: number, elapsed: number) {
  return gap <= 2 ? gap : Math.min(1.4 * elapsed, Math.max(1, gap * (1 - Math.exp(-elapsed / 80))));
}

// Follow an explicitly chosen target across late image, outline and table
// layout. Release on the very next reading gesture, even while streaming.
export function watchReadingTarget(host: HTMLElement, target: HTMLElement, align: () => void) {
  const input = new AbortController();
  const refresh = () => {
    if (!host.contains(target)) stop();
    else align();
  };
  const observer = new ResizeObserver(refresh);
  const frame = requestAnimationFrame(refresh);
  function stop() {
    cancelAnimationFrame(frame);
    observer.disconnect();
    input.abort();
  }
  untilReaderInput(host, stop, input.signal);
  observer.observe(host);
  observer.observe(target);
  if (host.firstElementChild) observer.observe(host.firstElementChild);
  return stop;
}
