import { memo, useLayoutEffect, useRef, type ReactNode } from 'react';
import { mark, stroke, type Mark } from 'weave-ink';
import { useCanvasStyle } from '../../shared/sketch/useCanvasStyle';
import './styles/board-marks.css';

// SketchUI Badge and SketchBorder (Sanjoy Paul, MIT) adapted for the zoomable
// canvas. https://sketchui.sanjoydev.com/docs/components/badge
// Keep native button/heading semantics and let the theme supply all pigments.
function inkPath(d: string, width: number, color = 'currentColor', filled = false) {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d);
  path.setAttribute('stroke-width', String(width));
  path.setAttribute('stroke', filled ? 'none' : color);
  path.setAttribute('fill', filled ? color : 'none');
  return path;
}

export const SketchBadge = memo(function SketchBadge({ number }: { number: number }) {
  const [rim] = mark('circle', { x: 9, y: 8, w: 22, h: 24 }, 83 + number);
  const shading = Array.from({ length: 9 }, (_, i) => {
    const a = (i - 4) * 2.4, b = Math.sqrt(16 ** 2 / 2 - a * a);
    return ['M', 20 + a - b, 20 + a + b, 'l', b * 2, -b * 2].join(' ');
  }).join(' ');
  return <span className="ink-badge">
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="20" r="16" fill="var(--badge-paper)" />
      <path d={stroke(shading, 17 + number, .5)} fill="none" stroke="var(--badge-hatch)" strokeWidth={1.45} />
      <path d={rim} fill="none" stroke="currentColor" strokeWidth={1.55} />
    </svg>
    {number}
  </span>;
});

// Use a real-size drawing instead of stretching a square viewBox across a row.
type Shape = 'outline' | 'button';
export function InkOutline({ seed = 23, shape = 'outline' }: { seed?: number; shape?: Shape }) {
  const style = useCanvasStyle();
  const ref = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    const draw = () => {
      const w = svg.clientWidth - 6, h = svg.clientHeight - 6;
      if (w <= 0 || h <= 0) return;
      const r = Math.min(7, w / 3, h / 3);
      const button = shape === 'button';
      const path = button ? `M0 1L${w} 0L${w - 1} ${h}L1 ${h - 1}Z`
        : `M${r} 0 H${w - r} Q${w} 0 ${w} ${r} V${h - r} Q${w} ${h} ${w - r} ${h} H${r} Q0 ${h} 0 ${h - r} V${r} Q0 0 ${r} 0Z`;
      const border = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      border.append(inkPath(stroke(path, seed, button ? 1.04 : .78), button ? 1.45 : 1.25));
      border.setAttribute('transform', 'translate(3 3)');
      svg.replaceChildren(border);
    };
    const observer = new ResizeObserver(draw);
    observer.observe(svg);
    draw();
    return () => observer.disconnect();
  }, [style, seed, shape]);
  return style === 'sketch' ? <svg ref={ref} className="ink-outline" data-shape={shape} aria-hidden="true" /> : null;
}

// Measure before zoom so text and ink stay aligned while the canvas scales.
export function InkMark({ kind, children }: { kind: Mark; children: ReactNode }) {
  const style = useCanvasStyle();
  const text = useRef<HTMLSpanElement>(null);
  const ink = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const el = text.current, svg = ink.current;
    // ResizeObserver does not report line breaks on inline elements.
    let block = el?.parentElement?.parentElement;
    while (block && getComputedStyle(block).display === 'inline') block = block.parentElement;
    if (!svg || !el || !block) return;
    let last = '';
    const draw = () => {
      // The marker SVG is one CSS pixel wide. Its screen width gives us
      // the board zoom without a separate SVG transformation query.
      const origin = svg.getBoundingClientRect();
      const scale = origin.width;
      if (!scale || !el.isConnected) return;
      const lines = Array.from(el.getClientRects()).filter(r => r.width && r.height).map(r => ({
        x: (r.left - origin.left) / scale, y: (r.top - origin.top) / scale,
        w: r.width / scale, h: r.height / scale,
      }));
      // One bracket groups all the lines in a source.
      if (kind === 'bracket' && lines.length > 1) {
        const first = lines[0];
        const lastLine = lines[lines.length - 1];
        first.h = lastLine.y + lastLine.h - first.y;
        lines.length = 1;
      }
      const key = JSON.stringify(lines);
      if (key === last) return;
      last = key;
      svg.replaceChildren();
      for (const [index, line] of lines.entries()) {
        const type = (kind === 'circle' || kind === 'box') && lines.length > 1 ? 'underline' : kind;
        if (type === 'highlight') {
          line.y += line.h * .39;
          line.h *= .65;
        }
        for (const d of mark(type, line, 53 + index)) {
          svg.append(inkPath(d, type === 'underline' ? 2.3 : 1.7, 'currentColor', type === 'highlight'));
        }
      }
      // Stagger only fresh paths within one annotation.
      Array.from(svg.children).forEach((path, i) => {
        path.setAttribute('pathLength', '1');
        (path as SVGElement).style.animationDelay = Math.min(i, 5) * .12 + 's';
      });
    };
    draw();
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width) draw();
    });
    observer.observe(block);
    return () => observer.disconnect();
  }, [kind, children, style]);
  if (style !== 'sketch') return <>{children}</>;
  return <span className="ink-mark" data-mark={kind}>
    <svg ref={ink} aria-hidden="true" />
    <span ref={text}>{children}</span>
  </span>;
}
