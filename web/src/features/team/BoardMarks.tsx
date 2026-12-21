import { memo, useLayoutEffect, useRef, type ReactNode } from 'react';
import rough from 'roughjs';
import type { RoughAnnotationType } from 'rough-notation/lib/model.js';
import { renderAnnotation } from 'rough-notation/lib/render.js';
import { useCanvasStyle } from '../../shared/sketch/useCanvasStyle';
import './styles/board-marks.css';

// SketchUI Badge and SketchBorder (Sanjoy Paul, MIT) adapted for the zoomable
// canvas. https://sketchui.sanjoydev.com/docs/components/badge
// Keep native button/heading semantics and let the theme supply all pigments.
const pencil = rough.generator();

export const SketchBadge = memo(function SketchBadge({ number }: { number: number }) {
  const badge = pencil.circle(20, 20, 32, {
    seed: 83 + number, roughness: 1.12, bowing: 0.48, strokeWidth: 1.55,
    fill: 'var(--badge-hatch)', fillStyle: 'hachure', hachureGap: 3.8, hachureAngle: -38,
    fillWeight: 1.45, stroke: 'currentColor',
  });
  return <span className="ink-badge">
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="20" r="16" fill="var(--badge-paper)" />
      {pencil.toPaths(badge).map(({ d, stroke, strokeWidth }, i) =>
        <path key={i} d={d} fill="none" stroke={stroke} strokeWidth={strokeWidth} />)}
    </svg>
    {number}
  </span>;
});

// Use a real-size drawing instead of stretching a square viewBox across a row.
type Shape = 'outline' | 'button' | 'paper' | 'table';
export function InkOutline({ seed = 23, shape = 'outline' }: { seed?: number; shape?: Shape }) {
  const style = useCanvasStyle();
  const ref = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    const heading = shape === 'table' ? svg.parentElement?.querySelector(':scope > table > thead') : null;
    const draw = () => {
      const w = svg.clientWidth - 6, h = svg.clientHeight - 6;
      if (w <= 0 || h <= 0) return;
      const r = Math.min(7, w / 3, h / 3);
      const fold = Math.min(19, w / 4, h / 3);
      const button = shape === 'button';
      const path = shape === 'paper' ? `M0 0H${w - fold}L${w} ${fold}V${h}H0Z`
        : button ? `M0 1L${w} 0L${w - 1} ${h}L1 ${h - 1}Z`
        : `M${r} 0 H${w - r} Q${w} 0 ${w} ${r} V${h - r} Q${w} ${h} ${w - r} ${h} H${r} Q0 ${h} 0 ${h - r} V${r} Q0 0 ${r} 0Z`;
      const canvas = rough.svg(svg);
      const options = {
        seed, stroke: 'currentColor', strokeWidth: button ? 1.45 : 1.25,
        roughness: button ? 1.04 : .78, bowing: .36, preserveVertices: true,
        disableMultiStroke: !button,
      };
      const border = canvas.path(path, options);
      if (shape === 'paper') {
        border.append(canvas.path(`M${w - fold} 0l1 ${fold - 1}L${w} ${fold}`, options));
      }
      if (heading) {
        // Measure after wrapping, before the board zoom transform. Limit the
        // vertical deviation to a couple of pixels, even for very wide tables.
        const y = heading.clientHeight + 1;
        const rule = canvas.path(`M0 ${y} Q${w * .24} ${y - 2} ${w * .54} ${y} T${w} ${y - .5}`, {
          ...options, seed: seed + 5, stroke: 'var(--table-accent)', strokeWidth: 1.65,
        });
        border.append(rule);
      }
      border.setAttribute('transform', 'translate(3 3)');
      svg.replaceChildren(border);
    };
    const observer = new ResizeObserver(draw);
    observer.observe(svg);
    if (heading) observer.observe(heading);
    draw();
    return () => observer.disconnect();
  }, [style, seed, shape]);
  return style === 'sketch' ? <svg ref={ref} className="ink-outline" data-shape={shape} aria-hidden="true" /> : null;
}

// Rough Notation's DOM helper draws in screen pixels. Use its seeded renderer
// in local coordinates, so zooming after layout scales the text and ink together.
export function InkMark({ kind, children }: { kind: RoughAnnotationType; children: ReactNode }) {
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
        renderAnnotation(svg, line, {
          type, animate: false, brackets: 'left',
          padding: type === 'circle' ? [3, 6] : type === 'box' ? [2, 5] : type === 'bracket' ? [1, 5] : 1,
          iterations: type === 'strike-through' ? 2 : 1,
          strokeWidth: type === 'underline' ? 2.3 : 1.7,
        }, 0, 0, 53 + index);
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
