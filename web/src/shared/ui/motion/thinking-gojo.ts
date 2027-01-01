import type { Pose } from './actors';
import {
  type Ctx, bent, cos, dot, ellipse, facet, fade, haze, heart, lacquer, mix, phase, PI,
  polyline, pulse, sat, seg, sin, sparkStar, T,
} from './brush.ts';
import { inks } from './inks.ts';
import { frost, purple } from './motifs.ts';

const pageTurns = [0.23, 0.58];
const spin = (u: number) => phase(u, 0.12, 0.41) - 1.5 * phase(u, 0.49, 0.84);
const peek = (u: number) => pulse(u, 0.12, 0.29, 0.34, 0.45) + 1.4 * pulse(u, 0.49, 0.65, 0.76, 0.89);
const trace = (u: number) => phase(u, 0.08, 0.82);

export function poseThinkingGojo(p: Pose, action: string, u: number, a: number) {
  if (action === 'read') {
    const nod = pageTurns.reduce((v, t) => v + pulse(u, t, t + 0.11, t + 0.14, t + 0.25), 0);
    p.look += a * (2.4 - 1.65 * nod);
    p.tilt += a * (1.3 + 0.7 * nod);
    p.land += a * (0.21 + 0.23 * nod);
    p.blink = Math.max(p.blink, a * pulse(u, 0.43, 0.45, 0.47, 0.49));
  } else if (action === 'cube') {
    const turn = spin(u);
    p.look += a * (1.6 * turn - 0.8);
    p.tilt -= a * (0.45 + 1.1 * turn);
    p.land += a * 0.32 * pulse(u, 0.35, 0.42, 0.45, 0.55);
  } else if (action === 'sweets') {
    const lean = a * peek(u);
    p.look += 2.05 * lean;
    p.tilt += 2.25 * lean;
    p.land += 0.32 * lean;
    p.blink = Math.max(p.blink, a * pulse(u, 0.37, 0.39, 0.425, 0.46), a * pulse(u, 0.7, 0.74, 0.8, 0.84));
  } else if (action === 'stargaze') {
    const gaze = trace(u);
    p.look -= a * (2.15 + 1.24 * sin(T * gaze * 2));
    p.tilt -= 1.45 * a * sin(PI * gaze);
    p.blink = Math.max(p.blink, a * pulse(u, 0.79, 0.815, 0.84, 0.88));
  }
}

function manual(c: Ctx, u: number, a: number) {
  const lift = pulse(u, 0, 0.16, 0.82, 1);
  bent(c, -12.5, -10.2 - 3.5 * lift, -0.14 + 0.04 * sin(12 * u), 0.75 + 0.25 * lift, () => {
    const paper = fade(c, 0, -4, 0, 5, [frost[0], inks.blue[9], inks.blue[7]]);
    for (const d of [-1, 1]) {
      c.save();
      c.scale(d, 1);
      lacquer(c, 'M0 -2Q4 -5 9 -4V4Q4 3 0 6Z', inks.blue[2], a, frost[2], 0.65);
      lacquer(c, 'M0 -3Q3 -5 8 -4.6V3Q4 2.5 0 4.7Z', paper, a);
      for (const y of [-2, 0, 2]) seg(c, 1.4, y + 0.6, 6.6, y - 0.8, inks.blue[2], 0.55, 0.52 * a);
      c.restore();
    }
    seg(c, -5.5, 2, -5.5, 6.7, inks.cherry[16], 1.35, a);
    for (const start of pageTurns) {
      const v = phase(u, start, start + 0.22);
      if (!v || v === 1) continue;
      const x = 8 * cos(PI * v), y = -5 * sin(PI * v);
      facet(c, [[0, -3], [x, y - 4.6], [x, y + 3], [0, 4.7]], v < 0.5 ? frost[0] : inks.blue[9], a);
      seg(c, 0, -3, x, y - 4.6, inks.blue[6], 0.6, a);
    }
  });
}

function cube(c: Ctx, u: number, a: number) {
  const angle = 0.63 + PI * spin(u), tilt = 0.48 + 0.2 * sin(T * u);
  const x = -16 - 4 * sin(PI * u), y = -22 - 5 * sin(PI * u) + 1.2 * cos(T * 2 * u);
  const line = fade(c, -4, -23, x, y, [frost[0], frost[2], purple[1]]);
  seg(c, -4, -23, x, y, line, 0.65, a * 0.72);
  sparkStar(c, -4, -23, 1.8, frost[0], a);
  haze(c, x, y, 10, 10, frost[2], 0.37 * a);
  // Project the four vertical edges. Only the two near faces and the lid are visible.
  const rim = Array.from({ length: 4 }, (_, i) => angle + i * PI / 2);
  const point = (t: number, h: number) => [x + 6.2 * cos(t), y + 6.2 * sin(t) * sin(tilt) + h * 4.4 * cos(tilt)];
  facet(c, rim.map(t => point(t, -1)), frost[1], a);
  for (const [i, t] of rim.entries()) {
    const next = t + PI / 2;
    polyline(c, [point(t, -1), point(next, -1)], frost[0], 0.62, a);
    if (sin(t + PI / 4) <= 0) continue;
    const corners = [point(t, -1), point(next, -1), point(next, 1), point(t, 1)];
    const light = i % 2 ? purple : frost;
    facet(c, corners, fade(c, x, y - 3, x, y + 6, [light[1], light[3]]), a);
    polyline(c, [...corners, corners[0]], frost[0], 0.58, a);
    polyline(c, [point(t, 0), point(next, 0)], frost[0], 0.42, a * 0.73);
  }
}

function dessert(c: Ctx, u: number, a: number) {
  const lean = peek(u);
  bent(c, -25 + lean * 3, -12 - lean * 1.4, -0.07 + 0.05 * sin(11 * u), 1, () => {
    ellipse(c, 0, 4.1, 9.5, 1.9, inks.blue[7], a, 0, frost[0]);
    lacquer(c, 'M-7 -3L6 -2V4H-7Z', inks.honey[10], a, inks.honey[18], 0.76);
    seg(c, -6.8, 0.4, 5.8, 0.8, inks.cherry[21], 1.4, a);
    lacquer(c, 'M-7 -3L2 -6L6 -3V-1Q4 0 3 -1T-1 -1T-4 -1L-7 -2Z', inks.snow[2], a);
    ellipse(c, 1, -5.6, 2.55, 2.9, inks.cherry[15], a, 0.31, inks.rose[25]);
    dot(c, 0.3, -6.4, 0.77, inks.snow[2], a);
  });
  const v = phase(u, 0.57, 0.95);
  if (v > 0 && v < 1) heart(c, -17 + 2 * sin(PI * v), -22 - 10 * v, 2.7, a * sin(PI * v));
}

function constellation(c: Ctx, u: number, a: number, rank: number) {
  // A little infinity sign, drawn one star at a time.
  const count = 8, path = trace(u) * count;
  const point = (i: number) => [-36 + 20 * cos(T * i / count), -30 - 7 * sin(2 * T * i / count)];
  const tint = fade(c, -56, -30, -16, -30, [purple[1], frost[0], frost[1]]);
  for (let i = 0; i < count; i++) {
    const [x, y] = point(i), [nx, ny] = point(i + 1);
    const light = a * phase(path, i - 0.75, i);
    const v = sat(path - i);
    if (v) seg(c, x, y, mix(x, nx, v), mix(y, ny, v), tint, 0.68, 0.86 * light);
    const flare = pulse(path, i - 0.6, i, i + 0.13, i + 0.9);
    haze(c, x, y, 5.5, 5.5, frost[2], light * (0.42 + flare * 0.5));
    sparkStar(c, x, y, 1.9 + 0.1 * rank + 1.65 * flare, tint, light);
  }
}

export function drawThinkingGojo(c: Ctx, p: Pose, action: string, u: number, a: number, front: boolean) {
  if (action === 'read' && front) manual(c, u, a);
  if (action === 'cube' && front) cube(c, u, a);
  if (action === 'sweets' && !front) dessert(c, u, a);
  if (action === 'stargaze' && !front) constellation(c, u, a, p.rank);
}
