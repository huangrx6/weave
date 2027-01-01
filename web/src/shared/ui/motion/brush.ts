import { inks } from './inks.ts';
export type Ctx = CanvasRenderingContext2D;
export type Paint = string | CanvasGradient;
export const { sin, cos, exp, pow, sqrt, abs, PI, atan2 } = Math,
  T = 2 * PI;
export const sat = (x: number) => Math.max(0, Math.min(1, x)),
  wave = (x: number) => 0.5 + 0.5 * sin(x),
  frac = (x: number) => x - Math.floor(x);
export const rnd = (i: number) => frac(sin(19.673 * i + 5.33) * 23182.998),
  bell = (x: number) => exp(-x * x);
export const ease = (x: number) => 1 - pow(1 - sat(x), 3),
  soft = (x: number) => sat(x) ** 2 * (3 - 2 * sat(x));
export const mix = (a: number, b: number, v: number) => a + (b - a) * v;
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(v, b));
export const phase = (a: number, x: number, y: number) => soft((a - x) / (y - x));
export const pulse = (a: number, x: number, y: number, z: number, w: number) => phase(a, x, y) * (1 - phase(a, z, w));

export function stroke(c: Ctx, col: Paint, width: number, opacity = 1) {
  c.strokeStyle = col;
  c.lineWidth = width;
  c.globalAlpha = sat(opacity);
  c.stroke();
}
export function seg(c: Ctx, x: number, y: number, X: number, Y: number, col: Paint, b = 1, a = 1) {
  c.beginPath();
  c.moveTo(x, y);
  c.lineTo(X, Y);
  stroke(c, col, b, a);
}
export function dot(c: Ctx, x: number, y: number, r: number, col: Paint, a = 1) {
  if (r < 0.04 || a < 0.01) return;
  c.fillStyle = col;
  c.globalAlpha = sat(a);
  c.beginPath();
  c.arc(x, y, r, 0, T);
  c.fill();
}
export function haze(c: Ctx, x: number, y: number, rx: number, ry: number, col: string, a: number) {
  if (a < 0.005 || rx <= 0 || ry <= 0) return;
  c.save();
  c.translate(x, y);
  c.scale(rx, ry);
  const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
  g.addColorStop(0, col);
  // Canvas interpolates RGB as well as alpha. Keep the palette swatch's RGB
  // at the clear edge so a glow never fades through black on a light surface.
  g.addColorStop(1, col.slice(0, 7) + '00');
  c.globalAlpha = sat(a);
  c.fillStyle = g;
  c.fillRect(-1, -1, 2, 2);
  c.restore();
}
export function oval(c: Ctx, x: number, y: number, rx: number, ry: number, col: Paint, a: number, b = 0.8) {
  c.beginPath();
  c.ellipse(x, y, rx, ry, 0, 0, T);
  stroke(c, col, b, a);
}
export function facet(c: Ctx, points: number[][], col: Paint, a: number) {
  c.beginPath();
  for (const pt of points) c.lineTo(pt[0], pt[1]);
  c.closePath();
  c.globalAlpha = sat(a);
  c.fillStyle = col;
  c.fill();
}
export function fade(c: Ctx, x: number, y: number, X: number, Y: number, cols: string[]) {
  const g = c.createLinearGradient(x, y, X, Y);
  cols.forEach((col, i) => g.addColorStop(i / (cols.length - 1), col));
  return g;
}
export function sparkStar(c: Ctx, x: number, y: number, r: number, col: Paint, a = 1) {
  if (a < 0.02) return;
  c.save();
  c.translate(x, y);
  c.beginPath();
  c.moveTo(0, -r);
  for (let i = 0; i < 4; i++) {
    c.quadraticCurveTo(0.12 * r, -0.1 * r, r, 0);
    c.rotate(PI / 2);
  }
  c.closePath();
  c.fillStyle = col;
  c.globalAlpha = sat(a);
  c.fill();
  dot(c, 0, 0, r * 0.23, inks.lemon[15], a * 0.95);
  c.restore();
}
const shapes = new Map<string, Path2D>();
export function shape(d: string) {
  if (!shapes.has(d)) shapes.set(d, new Path2D(d));
  return shapes.get(d)!;
}
export function pigment(c: Ctx, d: string, col: Paint, a = 1) {
  c.save();
  c.globalAlpha = a;
  c.fillStyle = col;
  c.fill(shape(d));
  c.restore();
}
export function pivot(c: Ctx, x: number, y: number, rot: number, dx = 0, dy = 0) {
  c.translate(x + dx, y + dy);
  c.rotate(rot);
  c.translate(-x, -y);
}
export function except(c: Ctx, d: string) {
  const mask = new Path2D();
  mask.rect(-10, -10, 1470, 1110);
  mask.addPath(shape(d));
  c.clip(mask, 'evenodd');
}
export function naturalBlink(age: number) {
  if (age < 0 || age > 0.305) return 0;
  if (age < 0.084) return soft(age / 0.084);
  return 1 - soft((age - 0.155) / 0.15);
}
export function ellipse(
  c: Ctx,
  x: number,
  y: number,
  rx: number,
  ry: number,
  color: Paint,
  a = 1,
  angle = 0,
  edge: Paint | null = null,
) {
  c.beginPath();
  c.ellipse(x, y, rx, ry, angle, 0, T);
  c.globalAlpha = a;
  c.fillStyle = color;
  c.fill();
  if (edge) stroke(c, edge, 0.72, a);
}

export function heart(c: Ctx, x: number, y: number, r: number, a: number) {
  c.save();
  c.translate(x, y);
  c.scale(r, r);
  c.globalAlpha = sat(a);
  c.beginPath();
  c.moveTo(0, 0.9);
  c.bezierCurveTo(-2, -0.25, -0.8, -1.65, 0, -0.6);
  c.bezierCurveTo(0.8, -1.65, 2, -0.25, 0, 0.9);
  c.fillStyle = fade(c, 0, -1, 0, 1, [inks.red[11], inks.cherry[21]]);
  c.fill();
  dot(c, -0.42, -0.52, 0.16, inks.snow[2], a);
  c.restore();
}
export function petal(c: Ctx, x: number, y: number, r: number, angle: number, a: number) {
  c.save();
  c.translate(x, y);
  c.rotate(angle);
  c.scale(r, r);
  c.globalAlpha = sat(a);
  c.beginPath();
  c.moveTo(0, -0.65);
  c.quadraticCurveTo(-1.19, -1.31, -0.19, 0.96);
  c.quadraticCurveTo(1.24, -0.45, 0.28, -1);
  c.closePath();
  c.fillStyle = fade(c, 0, -1, 0, 1, [inks.cherry[27], inks.rose[25], inks.cherry[25]]);
  c.fill();
  c.restore();
}
export function lacquer(c: Ctx, d: string, fill: Paint | null, a = 1, line: Paint | null = null, w = 0.2) {
  const p = shape(d);
  c.globalAlpha = sat(a);
  if (fill) {
    c.fillStyle = fill;
    c.fill(p);
  }
  if (line) {
    c.lineWidth = w;
    c.strokeStyle = line;
    c.stroke(p);
  }
}
export function fil(c: Ctx, d: string, line: Paint, w: number, a = 1) {
  lacquer(c, d, null, a, line, w);
}
export function bent(c: Ctx, x: number, y: number, angle: number, k: number, draw: () => void) {
  c.save();
  c.translate(x, y);
  c.rotate(angle);
  c.scale(k, k);
  draw();
  c.restore();
}
export function polyline(c: Ctx, points: number[][], paint: Paint, w = 1, a = 1) {
  if (a < 0.005 || w < 0.01) return;
  c.beginPath();
  c.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) c.lineTo(points[i][0], points[i][1]);
  stroke(c, paint, w, a);
}
export function arc(c: Ctx, r: number, a: number, b: number, ink: Paint, w: number, op = 1) {
  c.beginPath();
  c.arc(0, 0, r, a, b);
  stroke(c, ink, w, op);
}

export function shaded(c: Ctx, x: number, y: number, r: number, colors: string[]) {
  const g = c.createRadialGradient(x, y, 0, x, y, r);
  for (let j = 0; j < colors.length; j++) g.addColorStop(j / (colors.length - 1), colors[j]);
  return g;
}
