import type { Companion } from './suites';
import { inks } from './inks.ts';
import {
  type Ctx,
  sin,
  cos,
  PI,
  T,
  sat,
  wave,
  rnd,
  clamp,
  phase,
  seg,
  dot,
  haze,
  oval,
  facet,
  fade,
  sparkStar,
  lacquer,
  fil,
  bent,
  polyline,
  arc,
} from './brush.ts';
export const films: Record<Companion, { back: number[]; hues: string[] }> = {
  pikachu: { back: [0, 0, 1536, 319], hues: [inks.honey[3], inks.lemon[7], inks.frost[1]] },
  gojo: { back: [0, 342, 1536, 292], hues: [inks.blue[5], inks.frost[5], inks.lilac[12]] },
  sakura: { back: [0, 647, 1536, 317], hues: [inks.rose[20], inks.rose[24], inks.cherry[28]] },
};
export function gem(c: Ctx, x: number, y: number, r: number, p: string[], a = 1, twist = 0) {
  if (r <= 0 || a < 0.003) return;
  c.save();
  c.translate(x, y);
  c.rotate(twist);
  c.scale(r, r);
  lacquer(c, 'M0 -1.1L.84 -.14L.73 .25L0 1.1L-.73 .25L-.84 -.14Z', fade(c, -0.7, -1, 0.47, 1, p), a, p[0], 0.079);
  lacquer(c, 'M-.8 -.14L0 -1L-.27 -.13L0 .79L-.7 .24Z', p[0], a * 0.75);
  lacquer(c, 'M.79 -.13L.3 -.1L0 .97L.68 .22Z', p[3], a * 0.8);
  lacquer(c, 'M.79 -.14L0 -.98L.29 -.09L0 .07Z', p[1], a);
  lacquer(c, 'M-.32 -.1L0 -.65L.31 -.1L0 .61Z', p[1], a * 0.85);
  seg(c, -0.37, -0.41, -0.09, -0.85, p[0], 0.11, a);
  c.restore();
}

export function crane(c: Ctx, time: number, x: number, y: number, k: number, a: number, dir: number, tilt: number) {
  bent(c, x, y, tilt, k, () => {
    c.scale(dir, 1);
    const h = 0.34 + 0.69 * wave(time * 5.4 + x * 0.014);
    facet(
      c,
      [
        [-0.52, 0.65],
        [-2.3, -h * 4.5],
        [2.6, -1.4],
        [1, 1],
      ],
      inks.coral[22],
      a,
    );
    facet(
      c,
      [
        [-2.8, 1.4],
        [4.73, -3.81],
        [2.3, 1.47],
      ],
      inks.red[8],
      a,
    );
    facet(
      c,
      [
        [1, 0.9],
        [-6, -2.04],
        [-2.46, 1.78],
      ],
      inks.coral[20],
      a,
    );
    facet(
      c,
      [
        [-3, 0.82],
        [0.1, 2.25],
        [3, 0.16],
      ],
      inks.cherry[12],
      a,
    );
    facet(
      c,
      [
        [-3, 0.82],
        [0.1, 2.25],
        [-0.19, 0.4],
      ],
      inks.honey[12],
      a,
    );
    facet(
      c,
      [
        [2.18, 0.21],
        [4.63, -3.65],
        [2.3, 1.47],
      ],
      inks.honey[13],
      a,
    );
    facet(
      c,
      [
        [3.87, -2.87],
        [4.73, -3.81],
        [6.3, -2.09],
      ],
      inks.cherry[16],
      a,
    );
    c.save();
    c.rotate(-0.51 + 0.47 * sin(time * 5.4 + x * 0.014));
    lacquer(
      c,
      'M-2 .55L-3.76 -5L.64 -1.09L.3 1Z',
      fade(c, -2, -4, 0, 0.4, [inks.red[10], inks.honey[18], inks.coral[24]]),
      a,
      inks.coral[14],
      0.11,
    );
    fil(c, 'M-3.6 -4.8L-.9 .4', inks.coral[18], 0.18, a);
    c.restore();
  });
}
export function bloom(c: Ctx, x: number, y: number, r: number, angle: number, a: number) {
  bent(c, x, y, angle, r, () => {
    const fill = fade(c, 0, 0, 0, -1.1, [inks.rose[19], inks.rose[23], inks.red[13], inks.honey[18]]);
    for (let j = 0; j < 5; j++) {
      c.rotate(T / 5);
      lacquer(
        c,
        'M0 .03C-.58 -.5 -.44 -.91 -.11 -1.03L0 -.87L.16 -1.04C.52 -.88 .52 -.42 0 .03Z',
        fill,
        a,
        inks.cherry[24],
        0.032,
      );
      seg(c, 0, 0, 0, -0.39, inks.amber[24], 0.052, a);
      dot(c, 0, -0.41, 0.052, inks.lemon[11], a);
    }
    dot(c, 0, 0, 0.14, inks.lemon[11], a);
  });
}
export function fan(c: Ctx, a: number, t: number) {
  if (a < 0.005) return;
  const n = 16,
    angle = 1.48 * (0.33 + a * 0.67);
  c.save();
  c.translate(0, -1.5);
  c.rotate(0.038 * sin(t * 1.44));
  for (let j = 0; j < n; j++) {
    const f = j / n,
      ang = angle * (f * 2 - 1);
    const r = 30.5 + 2.82 * cos(ang * 1.62),
      s = (2 * angle) / n;
    c.save();
    c.rotate(ang);
    const point = (x: number, v: number): [number, number] => [sin(s * x) * r * v, -cos(s * x) * r * v];
    const p = fade(c, 0, -r, 0, -r * 0.46, [inks.rose[14], inks.cherry[24], inks.lemon[13], inks.red[10], inks.cherry[13]]);
    facet(c, [point(0, 1), point(1, 1), point(1, 0.43), point(0, 0.43)], p, a * 0.95);
    facet(c, [point(0, 1), point(0.52, 1), point(0.52, 0.44), point(0, 0.44)], inks.lemon[13], a * 0.37);
    seg(c, 0, 0, 0, -r, inks.cherry[1], 0.45, a);
    seg(c, 0.13, 0, 0.13, -r, inks.amber[22], 0.18, a);
    for (const v of [0.45, 0.49, 0.88, 0.96, 1])
      seg(c, 0, -r * v, ...point(1, v), inks.lemon[10], v === 1 ? 0.58 : 0.23, a);
    if (j % 2 === 0) bloom(c, ...point(0.59, j % 3 ? 0.7 : 0.82), 2.72, 0.26, a);
    c.restore();
  }
  c.restore();
}
export const frost = [inks.snow[3], inks.frost[4], inks.blue[6], inks.indigo[8], inks.blue[2]];
export const sun = [inks.lemon[15], inks.honey[13], inks.amber[19], inks.coral[8], inks.rose[8]];
export const rose = [inks.honey[18], inks.cherry[30], inks.cherry[19], inks.rose[14], inks.rose[6]];
export const bolt = [inks.lemon[14], inks.lemon[6], inks.honey[2], inks.coral[3], inks.lilac[4]],
  purple = [inks.lilac[18], inks.lilac[16], inks.indigo[10], inks.indigo[7], inks.indigo[5]],
  red = [inks.honey[18], inks.cherry[29], inks.cherry[15], inks.rose[9], inks.rose[3]];
export function ray(
  c: Ctx,
  time: number,
  x: number,
  y: number,
  X: number,
  Y: number,
  amp: number,
  p: string[],
  alpha = 1,
  w = 1,
  seed = 0,
  branch = true,
) {
  if (alpha < 0.012 || w < 0.025) return;
  const dx = X - x,
    dy = Y - y,
    D = Math.hypot(dx, dy);
  if (D < 1) return;
  const n = clamp(Math.ceil(D / 9), 5, 45),
    a = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n,
      me = sin(PI * u) ** 0.64,
      A = seed * 17 + i * 1.207 + 21 * rnd(seed * 27 + i * 7);
    const d =
      me *
      (0.46 * sin(A + time * 8) +
        0.38 * sin(8.2 * A - time * 11) +
        0.31 * sin(A * 0.61 + time * 4) +
        0.53 * sin(i * 0.57 + time * 6 + seed)) *
      amp;
    const v = u + (0.74 * me * sin(3 * A + time * 4 + seed)) / n;
    a.push([x + dx * v - (d * dy) / D, y + dy * v + (d * dx) / D]);
  }
  polyline(c, a, p[2], w * 8.2, 0.091 * alpha);
  polyline(c, a, p[2], w * 3, 0.47 * alpha);
  polyline(c, a, p[1], w * 1.82, 0.95 * alpha);
  polyline(c, a, p[0], w, alpha);
  if (branch && D > 30) {
    for (let i = 2; i < n - 1; i += 6) {
      const [u, v] = a[i],
        b = rnd(i + seed) > 0.5 ? 1 : -1;
      ray(
        c,
        time,
        u,
        v,
        u + dx * 0.12 - (dy / D) * amp * 1.8 * b,
        v + dy * 0.12 + (dx / D) * amp * 1.8 * b,
        amp * 0.35,
        p,
        alpha * 0.75,
        w * 0.53,
        seed + i,
        false,
      );
    }
  }
}
export function voltage(c: Ctx, x: number, y: number, r: number, p: string[] = bolt, a = 1, tilt = 0) {
  bent(c, x, y, tilt, r, () => {
    lacquer(
      c,
      'M.06 -1L.69 -1 .26 -.23 .77 -.23 -.46 1 -.09 .13 -.71 .13Z',
      fade(c, 0, -1, 0, 1, [p[0], p[1], p[2]]),
      a,
      p[3],
      0.09,
    );
    fil(c, 'M.18 -.89L-.5 .02L.02 .02', p[0], 0.09, a);
  });
}
export function sphere(c: Ctx, time: number, x: number, y: number, r: number, p: string[], a = 1, hole = false) {
  if (a <= 0.01 || r <= 0.1) return;
  haze(c, x, y, r * 2.96, r * 2.1, p[2], 0.46 * a);
  const g = c.createRadialGradient(x - 0.12 * r, y - 0.14 * r, 0, x, y, r);
  const cols = hole ? [inks.indigo[1], inks.indigo[3], p[3], p[2], p[0]] : [p[0], p[0], p[1], p[2], p[1]];
  for (const [i, z] of cols.entries()) g.addColorStop([0, 0.42, 0.74, 0.94, 1][i], z);
  dot(c, x, y, r, g, a);
  oval(c, x, y, r, r, p[0], 0.89 * a, r * 0.045);
  bent(c, x, y, 0.45 * time, r, () => {
    for (let i = 0; i < 4; i++) {
      arc(
        c,
        1.1 + i * 0.07,
        time * 0.93 + i * 2.24,
        time * 0.93 + i * 2.24 + 0.92,
        p[i % 2],
        i === 0 ? 0.08 : 0.034,
        0.9 * a,
      );
    }
    sparkStar(c, 0.85, -0.55, 0.29, p[0], a);
  });
}
export function pokeBall(c: Ctx, x: number, y: number, r: number, turn: number) {
  bent(c, x, y, turn, r / 20, () => {
    dot(c, 0, 0, 20.4, inks.indigo[4]);
    dot(c, 0, 0, 19.4, fade(c, 0, 0, 0, 19, [inks.snow[2], inks.snow[1], inks.blue[8], inks.indigo[9]]));
    lacquer(
      c,
      'M-19.4 0A19.4 19.4 0 0 1 19.4 0Z',
      fade(c, -5, -18, 7, 2, [inks.amber[23], inks.red[7], inks.cherry[2], inks.rose[7]]),
    );
    fil(c, 'M-16 -6Q-11 -15 -4 -16', inks.lemon[13], 2.25, 0.84);
    fil(c, 'M-17 7Q-8 20 9 15', inks.lemon[15], 1.36, 0.84);
    seg(c, -18, 0, 18, 0, inks.indigo[4], 4);
    dot(c, 0, 0, 8.6, inks.indigo[4]);
    dot(c, 0, 0, 5.7, inks.blue[10]);
    oval(c, 0, 0, 4, 4, inks.indigo[11], 0.9, 0.76);
    dot(c, -1, -1, 3.12, inks.snow[2]);
  });
}
export function fragments(
  c: Ctx,
  X: number,
  Y: number,
  r: number,
  age: number,
  duration: number,
  p: string[],
  num: number,
  kind = 0,
  weight = 1,
) {
  const v = age / duration;
  if (v < 0 || v >= 1 || weight < 0.015) return;
  for (let i = 0; i < num; i++) {
    const a = i * 2.399 + rnd(i) * 0.4,
      j = sat((v - rnd(i + 7) * 0.12) * 1.18),
      s = weight * (1 - phase(j, 0.21, 0.94));
    const R = r * (0.29 + 0.76 * rnd(i * 3 + 8)) * (0.08 + 0.92 * (1 - (1 - j) ** 2));
    const x = X + cos(a) * R,
      y = Y + sin(a) * R * 0.76 + (0.32 + kind * 0.19) * j * j * r;
    const len = r * (0.04 + 0.25 * rnd(i + 32)) * (1 - j);
    if (kind && i % 3 === 0) {
      rubble(c, x, y, r * (0.014 + 0.044 * rnd(i + 8)), j * 6 + i, p, s);
    } else if (i % 3) {
      const fx = cos(a) * len,
        fy = sin(a) * len;
      facet(
        c,
        [
          [x - fx, y - fy],
          [x - 0.92 * fy * 0.12, y + 0.12 * fx],
          [x + fx * 0.16, y + fy * 0.16],
          [x + 0.12 * fy, y - 0.12 * fx],
        ],
        i % 2 ? p[1] : p[0],
        s,
      );
    } else sparkStar(c, x, y, len * 0.28, p[1], s);
  }
}
export function rubble(c: Ctx, x: number, y: number, r: number, a: number, p: string[], opacity: number) {
  if (opacity < 0.01) return;
  bent(c, x, y, a, r, () => {
    facet(
      c,
      [
        [-1, 0.3],
        [-0.57, -0.63],
        [0.33, -1],
        [0.91, 0.15],
        [0.25, 1],
      ],
      inks.indigo[4],
      opacity,
    );
    facet(
      c,
      [
        [-1, 0.3],
        [-0.57, -0.63],
        [0.33, -1],
        [0.06, -0.1],
      ],
      p[2],
      opacity,
    );
    facet(
      c,
      [
        [0.25, 1],
        [0.91, 0.15],
        [0.33, -1],
        [0.06, -0.1],
      ],
      p[3],
      opacity,
    );
    polyline(
      c,
      [
        [-1, 0.3],
        [-0.57, -0.63],
        [0.33, -1],
      ],
      p[1],
      0.15,
      opacity,
    );
  });
}
