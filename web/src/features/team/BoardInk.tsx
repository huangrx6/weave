import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import rough from 'roughjs';
import { InkMark } from './BoardMarks';
import { PencilGlyph } from './BoardDrawingPen';
import './styles/board-ink.css';

const generator = rough.generator();

// Layout owns the endpoints. Only the visible connecting stroke is sketched.
export function inkConnector(path: string, seed: number) {
  const connector = generator.path(path, {
    seed, roughness: 0.9, disableMultiStroke: true, preserveVertices: true,
  });
  return generator.toPaths(connector)[0]?.d ?? path;
}

const inkContent = '.reading-answer-body, .studio-openui, .ink-progress, .ink-caption, .board-sketch';
const ignored = '.reading-previous, [aria-hidden=true], [hidden], .answer-drawing, .ink-pen, .answer-flow-tools, .answer-flow-detail, .progress-drawer, .katex-mathml, .sketch-check > div, .sketch-cite, .sketch-ref, .sketch-full:not([open]), .report-draft:not([open])';

function lastWriting(node: Node): Text | undefined {
  if (node.nodeType === Node.TEXT_NODE) {
    const el = node.parentElement;
    return node.textContent?.trim() && el?.closest(inkContent) && !el.closest(ignored) ? node as Text : undefined;
  }
  if (!(node instanceof Element) || node.matches(ignored)) return;
  for (let i = node.childNodes.length - 1; i >= 0; i--) {
    const result = lastWriting(node.childNodes[i]);
    if (result) return result;
  }
}

// The pen lives in board coordinates. Observe actual text commits, including
// lazy OpenUI children and edits to earlier cells, not the end of the card.
export function BoardInkPen() {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const pen = ref.current;
    const page = pen?.parentElement;
    if (!pen || !page) return;
    let writing: Text | undefined;
    let contour: SVGPathElement | undefined;
    let frame = 0;
    let hide = 0;
    const position = () => {
      frame = 0;
      if (!writing?.isConnected || !writing.length || !page.offsetWidth) return;
      const box = page.getBoundingClientRect();
      if (!box.width || !box.height) return;
      const scale = page.offsetWidth / box.width;
      // Use the stroke's own clock so a reflow or a zoom cannot separate
      // the tip from the line. A new text mutation interrupts it immediately.
      if (contour?.isConnected) {
        const animation = contour.getAnimations().find(a => a instanceof CSSAnimation && a.animationName === 'ink-trace');
        const progress = animation?.effect?.getComputedTiming().progress;
        const matrix = contour.getScreenCTM();
        if (matrix && progress != null && progress < 1 && animation?.playState === 'running') {
          const point = contour.getPointAtLength(contour.getTotalLength() * progress).matrixTransform(matrix);
          pen.dataset.active = 'true';
          pen.dataset.tracing = 'true';
          pen.style.transform = 'translate3d(' + (point.x - box.left) * scale + 'px,' + (point.y - box.top) * scale + 'px,0)';
          frame = window.requestAnimationFrame(position);
          return;
        }
      }
      contour = undefined;
      delete pen.dataset.tracing;
      const range = document.createRange();
      range.selectNodeContents(writing);
      const rects = range.getClientRects();
      const end = rects[rects.length - 1];
      if (!end?.height) return;
      const x = Math.min(page.offsetWidth - 6, (end.right - box.left) * scale + 2);
      const y = (end.bottom - box.top) * scale - 3;
      pen.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
      pen.dataset.active = 'true';
      window.clearTimeout(hide);
      hide = window.setTimeout(() => { delete pen.dataset.active; }, 1300);
    };
    const follow = (node: Node) => {
      const next = lastWriting(node);
      if (!next) return;
      writing = next;
      contour = node instanceof Element ? Array.from(node.querySelectorAll<SVGPathElement>('.ink-contour')).at(-1) : undefined;
      if (!frame) frame = window.requestAnimationFrame(position);
    };
    const changes = new MutationObserver(records => {
      const strikes: Element[] = [];
      for (const record of records) {
        if (record.type === 'characterData') follow(record.target);
        else record.addedNodes.forEach(node => {
          follow(node);
          if (node instanceof Element && node.matches('.sketch-cross')) strikes.push(node);
        });
      }
      // Old value and replacement are committed together. Follow the
      // strike first, then land on the corrected value in that same cell.
      const edited = strikes.at(-1)?.parentElement;
      if (edited) follow(edited);
    });
    changes.observe(page, { subtree: true, childList: true, characterData: true });
    // Track the same glyph while the table contracts or grows under it.
    const realign = (event: TransitionEvent) => {
      if (event.propertyName === 'grid-template-columns' && pen.dataset.active && !frame) {
        frame = window.requestAnimationFrame(position);
      }
    };
    page.addEventListener('transitionend', realign);
    follow(page);
    return () => {
      changes.disconnect();
      page.removeEventListener('transitionend', realign);
      window.cancelAnimationFrame(frame);
      window.clearTimeout(hide);
    };
  }, []);
  return <span className="ink-pen" aria-hidden="true" ref={ref}><PencilGlyph /></span>;
}

// Badge for corrected items: visibly highlights the revision for 5 seconds then
// fades out, while keeping the prior value inspectable on hover at all times.
export function RevisedBadge({ before }: { before: string }) {
  const [faded, setFaded] = useState(false);
  useEffect(() => {
    setFaded(false);
    const timer = window.setTimeout(() => setFaded(true), 5000);
    return () => window.clearTimeout(timer);
  }, [before]);
  return (
    <span className="sketch-revised-badge" data-faded={faded || undefined} title={`原值：${before}`}>
      已更正
    </span>
  );
}

// Strikethrough is reserved strictly for negated/retracted items (value == null).
// Corrections (value != null) render the new value cleanly with a fading "已更正"
// badge and expose the old value on hover.
export function Revision({ before, value }: { before?: string; value?: string }) {
  if (!before) return <>{value}</>;
  if (value == null) {
    return (
      <del key={before} className="sketch-cross" title="已否定">
        <InkMark kind="crossed-off">{before}</InkMark>
      </del>
    );
  }
  return (
    <span className="sketch-revised" title={`原值：${before}`}>
      <ins key={value} className="sketch-replacement">{value}</ins>
      <RevisedBadge before={before} />
    </span>
  );
}
