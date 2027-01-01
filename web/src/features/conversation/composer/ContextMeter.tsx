import { useRef } from 'react';
import { useMotionCanvas, type MotionFrame } from '../../../shared/ui/motion/useMotionCanvas';
import { compactTokens } from './context-usage';

const mix = (a: number, b: number, k: number) => a + (b - a) * k;
function ease(k: number) {
  const t = Math.max(0, Math.min(1, k));
  return t * t * (3 - 2 * t);
}

// One slat per cell. The travelling fold is independent of capacity. Only
// measured changes move the boundary between occupied and free space.
function drawMeter({ ctx, width, height, now, ink, surface }: MotionFrame, ratio: number, lift: number) {
  const count = 64;
  const step = (width - 18) / count;
  const h = height * .16;
  const time = now * .0036;
  ctx.translate(9, height / 2);
  ctx.fillStyle = ink;
  ctx.globalAlpha = .1;
  for (let i = 0; i < count; i++) {
    ctx.beginPath();
    ctx.roundRect(step * (i + .12), -h, step * .76, h * 2, step * .3);
    ctx.fill();
  }
  const occupied = ratio * count;
  for (let i = 0; i < occupied; i++) {
    const u = i / Math.max(1, occupied - 1);
    const turn = ease((lift - u * .22) / .78);
    const phase = u * 5.9 - time;
    const twist = Math.cos(phase);
    const crest = turn * (.74 + .25 * Math.cos(phase - 1.1));
    const high = h * (1 + crest * (1.44 + .34 * twist));
    const y = turn * (3.5 * Math.sin(phase) + 2.6 * Math.sin(u * 9 + time));
    const x = step * (i + .5) + turn * (2 - u * 4);
    const tilt = turn * (1.6 + 4 * twist);
    const breadth = step * (.76 + turn * (1.35 + .94 * Math.sin(phase)));
    const depth = turn * (-4 - 3 * twist);
    const a = x - tilt - step * .38, b = y - high;
    const c = x + tilt - step * .38, d = y + high;
    const opacity = Math.min(1, occupied - i);
    ctx.globalAlpha = opacity;
    if (turn < .005) {
      ctx.fillStyle = ink;
      ctx.globalAlpha *= .84;
      ctx.beginPath();
      ctx.roundRect(a, b, breadth, d - b, step * .3);
      ctx.fill();
      continue;
    }
    const face = ctx.createLinearGradient(a, b, c + breadth, d + depth);
    face.addColorStop(0, ink);
    face.addColorStop(.16 + .11 * twist, surface);
    face.addColorStop(.34 + .11 * twist, ink);
    face.addColorStop(1, surface);
    ctx.beginPath();
    ctx.moveTo(a, b);
    ctx.lineTo(c, d);
    ctx.lineTo(c + breadth, d + depth);
    ctx.lineTo(a + breadth, b + depth);
    ctx.closePath();
    ctx.fillStyle = surface;
    ctx.fill();
    ctx.globalAlpha = opacity * mix(.84, .38 + .28 * crest, turn);
    ctx.fillStyle = face;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(a + breadth, b + depth);
    ctx.lineTo(a, b);
    ctx.lineTo(c, d);
    ctx.lineWidth = .9;
    ctx.strokeStyle = ink;
    ctx.stroke();
  }
}

export function ContextMeter({ used, capacity, compacting, tone }: {
  used: number; capacity: number; compacting: boolean; tone: string;
}) {
  const value = useRef<HTMLSpanElement>(null);
  const tokens = useRef<HTMLSpanElement>(null);
  const state = useRef({ from: used, target: used, shown: used, since: 0, level: 0, at: 0 });
  const percent = (amount: number) => Math.min(100, amount / capacity * 100);
  const ref = useMotionCanvas(frame => {
    const s = state.current;
    if (used !== s.target) {
      s.from = s.shown;
      s.target = used;
      s.since = frame.now;
    }
    const dt = Math.min(80, frame.now - s.at);
    s.at = frame.now;
    const progress = frame.still ? 1 : ease((frame.now - s.since) / 480);
    s.shown = Math.round(mix(s.from, used, progress));
    s.level = frame.still ? 0 : Math.max(0, Math.min(1, s.level + (compacting ? dt / 470 : -dt / 560)));
    if (value.current) value.current.textContent = formatPct(percent(s.shown));
    if (tokens.current) tokens.current.textContent = compactTokens(s.shown);
    drawMeter(frame, percent(s.shown) / 100, s.level);
    return compacting || s.level > 0 || progress < 1;
  });
  return <>
    <canvas ref={ref} className="context-fold" aria-hidden="true" />
    <div className="context-usage-hero">
      <strong className={'context-usage-hero-pct is-' + tone}>已使用 <span ref={value}>{formatPct(percent(used))}</span></strong>
      <span className="context-usage-hero-ratio"><span ref={tokens}>{compactTokens(used)}</span> / {compactTokens(capacity)}</span>
    </div>
  </>;
}

export function formatPct(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0.0%';
  if (value >= 99.95) return '100%';
  return value.toFixed(1) + '%';
}
