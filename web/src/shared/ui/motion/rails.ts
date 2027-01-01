import { inks } from './inks.ts';
import {
  type Ctx,
  type Paint,
  sin,
  cos,
  abs,
  PI,
  T,
  sat,
  wave,
  frac,
  rnd,
  bell,
  ease,
  mix,
  clamp,
  phase,
  pulse,
  stroke,
  seg,
  dot,
  haze,
  oval,
  facet,
  fade,
  sparkStar,
  ellipse,
  petal,
  lacquer,
  fil,
  bent,
  polyline,
  arc,
} from './brush';
import { films, gem, crane, bloom, frost, sun, rose, bolt, purple, red, ray, voltage, sphere, pokeBall } from './motifs';
import { type Frame } from './animation';

interface Rail {
  W: number;
  X: number;
  t: number;
  u: number;
  q: number;
  A: number;
  B: number;
  C: number;
  D: number;
  press: number;
  bounce: number;
  drift: number;
  waveIn: number;
  hot: number;
  hover: number;
  frame: Frame;
}
function ribbon(c: Ctx, x: number, l: number, r: number, y0: number, y1: number, p: Paint, a = 1) {
  c.beginPath();
  c.roundRect(x, y0, l, y1 - y0, r);
  c.globalAlpha = sat(a);
  c.fillStyle = p;
  c.fill();
}
function pearl(c: Ctx, x: number, y: number, r: number, p: string[], a = 1) {
  if (r < 0.06 || a < 0.01) return;
  const g = c.createRadialGradient(x - r * 0.34, y - r * 0.51, 0, x, y, r);
  g.addColorStop(0, inks.snow[2]);
  g.addColorStop(0.38, p[1]);
  g.addColorStop(0.75, p[2]);
  g.addColorStop(1, p[3]);
  dot(c, x, y, r, g, a);
  dot(c, x - r * 0.34, y - r * 0.42, r * 0.24, inks.snow[2], a);
}
function metal(c: Ctx, d: number, p: string[]) {
  return fade(c, 0, -d, 0, d, [p[3], p[0], p[1], p[2], p[3], p[2], p[0], p[2]]);
}
function goldTrim(c: Ctx, r: number) {
  return fade(c, -r * 0.66, -r * 0.88, r * 0.66, r, [
    inks.coral[2],
    inks.amber[19],
    inks.lemon[13],
    inks.amber[20],
    inks.coral[5],
    inks.honey[12],
    inks.lemon[15],
    inks.amber[15],
    inks.coral[10],
  ]);
}
function silk(
  c: Ctx,
  lo: number,
  hi: number,
  w: number | ((x: number) => number),
  y: (x: number) => number,
  p: Paint,
  shade: Paint,
  op = 1,
  stitch: number | boolean = 0,
) {
  if (hi <= lo || op < 0.018) return;
  const n = Math.max(8, Math.ceil((hi - lo) / 3));
  const up = [],
    bot = [];
  for (let i = 0; i <= n; i++) {
    const x = mix(lo, hi, i / n),
      v = y(x),
      width = typeof w === 'function' ? w(x) : w;
    up.push([x, v - width * 0.5]);
    bot.push([x, v + width * 0.5]);
  }
  facet(c, [...up, ...bot.slice().reverse()], p, op);
  polyline(c, up, inks.honey[15], 0.89, op * 0.88);
  polyline(c, bot, shade, 1.26, op * 0.86);
  if (stitch) {
    c.setLineDash([1.3, 2.9]);
    polyline(
      c,
      up.map(([x, h]) => [x, h + 1.96]),
      inks.honey[10],
      0.78,
      op * 0.9,
    );
    polyline(
      c,
      bot.map(([x, h]) => [x, h - 1.9]),
      inks.honey[10],
      0.78,
      op * 0.94,
    );
    c.setLineDash([]);
  }
}
function knot(c: Ctx, x: number, y: number, r: number, a: number) {
  if (a < 0.01) return;
  bent(c, x, y, 0, r / 10, () => {
    const red = fade(c, 0, -8, 0, 8, [inks.coral[21], inks.cherry[9], inks.coral[18], inks.rose[11]]);
    for (const d of [-1, 1]) {
      c.save();
      c.scale(d, 1);
      const path = 'M0 4Q-7 2 -6 -5C-5 -15 12 3 15 -4C18 -10 9 -10 4 1Q2 6 6 10';
      fil(c, path, inks.rose[11], 3.78, a);
      fil(c, path, red, 3.04, a);
      fil(c, path, inks.amber[23], 0.8, a * 0.81);
      c.restore();
    }
    pearl(c, 0, 0, 3, sun, a);
  });
}
function plumeLeaf(c: Ctx, x: number, y: number, k: number, ang: number, a: number, shade = 0) {
  bent(c, x, y, ang, k, () => {
    const g = fade(
      c,
      0,
      0,
      13,
      -6,
      shade ? [inks.amber[6], inks.honey[11], inks.lemon[15]] : [inks.cherry[4], inks.coral[16], inks.amber[26]],
    );
    lacquer(c, 'M0 0Q2 -8 16 -6Q11 3 0 0Z', g, a, inks.coral[8], 0.39);
    fil(c, 'M0 0Q7 -4 15 -6', inks.honey[16], 0.72, a);
  });
}
function tassel(c: Ctx, x: number, y: number, len: number, t: number, angle: number, a: number) {
  bent(c, x, y, angle, 1, () => {
    seg(c, 0, 0, 0, len, inks.amber[23], 1, a);
    ellipse(c, 0, len - 3, 1.38, 1.95, inks.lemon[13], a);
    pearl(c, 0, len, 2.6, rose, a);
    for (let j = 0; j < 6; j++) {
      const x = j - 2.5,
        s = 1.3 * sin(3 * t + j * 0.34);
      c.beginPath();
      c.moveTo(x * 0.38, len + 1);
      c.quadraticCurveTo(x + s, len + 6, x + s * 1.6, len + 14 + 0.99 * cos(j * 3));
      stroke(c, j % 2 ? inks.rose[18] : inks.coral[21], 1.5, a);
    }
    seg(c, -1.67, len + 3, 1.8, len + 3, inks.lemon[11], 1.45, a);
  });
}
function hairpin(c: Ctx, o: Rail) {
  const { t, q, A, B, C, D, X, press, bounce, drift, waveIn } = o;
  const p = rose,
    S = sun;
  c.save();
  c.translate(X, -2 - press * 4);
  c.scale(bounce, bounce);
  const R = 10 + 6 * A + 4.4 * B + 3.1 * C + 2.2 * D;
  haze(c, 0, 0, R + 22, R + 21, p[2], 0.2 + 0.23 * B);
  if (C > 0.01) {
    const alpha = 0.21 + C * 0.59 + 0.38 * D;
    c.save();
    c.translate(0, 4);
    c.rotate(0.03 + drift * 0.11);
    const n = 12;
    for (let j = 0; j < n; j++) {
      const start = alpha * (-1 + (2 * j) / n);
      c.save();
      c.rotate(start);
      const r = 34 + 8 * D + 1.2 * cos(j * 4),
        d = (alpha * 2) / n;
      const xy = (m: number, v: number): [number, number] => [sin(d * m) * r * v, -cos(d * m) * r * v];
      const g = fade(c, 0, -r, 0, -r * 0.45, [
        inks.cherry[5],
        inks.coral[13],
        inks.lemon[10],
        inks.honey[12],
        inks.cherry[13],
        inks.rose[11],
      ]);
      facet(c, [xy(0, 1), xy(1, 1), xy(1, 0.45), xy(0, 0.45)], g, C);
      facet(c, [xy(0.55, 1), xy(1, 1), xy(1, 0.45), xy(0.55, 0.45)], inks.lemon[15], 0.34 * C);
      seg(c, ...xy(0, 1), ...xy(0, 0.4), inks.cherry[3], 0.86, C);
      for (const l of [0.84, 0.97, 1]) seg(c, ...xy(0, l), ...xy(1, l), S[0], l === 1 ? 1 : 0.56, C);
      if (j % 2 === 0) bloom(c, ...xy(0.65, 0.79), 2.19, t * 0.16, C);
      c.restore();
    }
    c.restore();
  }
  if (B > 0.01) {
    for (let d of [-1, 1]) {
      c.save();
      c.scale(d, 1);
      plumeLeaf(c, 9, 3, 1.4, 0.57, B, 1);
      plumeLeaf(c, 8, 3, 2.03, 0.17, D, 1);
      plumeLeaf(c, 11, 6, 1.86, 0.96, D);
      c.restore();
    }
    tassel(c, 16, 8, 12.3, t, 0.19 - drift * 0.68 + 0.142 * sin(t * 2.8), B);
    tassel(c, -18, 10, 18, t, -0.26 - drift * 0.68 + 0.12 * sin(t * 2.7 + 0.45), C);
    if (D > 0.01) tassel(c, 23, 12, 14, t, -0.24 - drift * 0.78 + 0.135 * sin(t * 2.5 + 1.82), D);
  }
  if (D > 0.01) {
    for (let d of [-1, 1]) {
      c.save();
      c.scale(d, 1);
      c.rotate(-0.28 + 0.1 * sin(t * 1.3));
      bloom(c, 32, 4, 8.96, t * 0.31, D);
      bloom(c, 35, 16, 6.7, -t * 0.48, D);
      pearl(c, 32, 4, 2, S, D);
      c.restore();
    }
  }
  c.save();
  c.rotate(0.71 * q - 0.21 + 0.035 * sin(1.83 * t) + 0.63 * drift);
  const petalPath = 'M0 -2C-14 -6 -15 -22 -4.7 -25Q-1 -24.6 0 -20Q2 -24.9 6.2 -25C17 -20 12 -6 0 -2Z';
  const paint = fade(c, 0, -26, 0, -3, [inks.lemon[13], inks.coral[24], inks.rose[22], inks.rose[16], inks.rose[9]]);
  const deep = fade(c, -10, -17, 9, -8, [inks.honey[11], inks.coral[15], inks.rose[15], inks.cherry[21]]);
  for (let i = 0; i < 5; i++) {
    c.rotate(T / 5);
    c.save();
    c.rotate(PI / 5);
    c.scale(R / 22.8, R / 22.8);
    lacquer(c, petalPath, deep, B, inks.honey[7], 1.05);
    fil(c, 'M0 -4Q-4 -11 -6 -18M0 -4L0 -17M0 -4Q4 -12 6 -19', S[0], 0.57, B * 0.86);
    c.restore();
  }
  for (let i = 0; i < 5; i++) {
    c.rotate(T / 5);
    c.save();
    const f = R / 25;
    c.scale(f * (0.88 + 0.12 * A), f * (1 + 0.042 * wave(t * 2.42 + i)));
    lacquer(c, petalPath, paint, 1, inks.coral[12], 1.08);
    fil(c, petalPath, S[0], 0.52, 0.92);
    fil(c, 'M-4 -6Q-14 -16 -6 -23M0 -5L0 -17M-1 -4Q-3 -14 -6 -16M2 -4Q6 -12 8 -16', inks.honey[17], 0.89, 0.72);
    for (let j = -1; j < 2; j++) {
      seg(c, 0, 0, j * 3, -12 - 2 * cos(j * 2), S[1], 0.62, A);
      dot(c, j * 3, -12 - 2 * cos(j * 2), 0.81, S[0], A);
    }
    c.restore();
  }
  c.restore();
  pearl(c, 0, 0, R * 0.34, S);
  pearl(c, 0, 0, R * 0.23, p);
  sparkStar(c, -R * 0.13, -R * 0.19, 3.8 + 2 * sin(2.3 * t) + 3 * waveIn, S[0], A);
  c.restore();
}
function gardenRail(c: Ctx, o: Rail) {
  const { dark, stops, trailing } = o.frame;
  const { W, X, q, A, B, C, D, t, drift, hover } = o;
  const p = rose,
    S = sun;
  const ink = dark ? inks.coral[17] : inks.cherry[8];
  const thread = fade(c, 0, -9, 0, 11, [inks.coral[19], inks.rose[14], inks.cherry[20], inks.cherry[14], inks.rose[14]]);
  const gold = metal(c, 11, S);
  const plain = fade(c, 0, -4, 0, 4, [inks.red[3], inks.coral[23], inks.amber[27], inks.coral[11]]);
  const driftY = (x: number) =>
    (1.3 + 1.2 * D) * sin((8 * PI * x) / W) + drift * 6 * sin((5 * PI * (X - x)) / W) * bell((x - X) * 0.013);
  silk(c, 0, W, 4.26, driftY, plain, ink, 0.63);
  if (X > 1) {
    haze(c, X * 0.48, 0, 0.62 * X, 28, p[2], 0.08 + 0.27 * D);

    const tails = (x: number, d: number) =>
      d * (6 + 7 * C + 6 * D) * sin((4 * PI * x) / W - 0.37 + 0.2 * cos(x * 0.03 - t * 0.89)) + driftY(x) - 0.41;
    if (C > 0.01) {
      for (const sign of [-1, 1]) {
        const f = (x: number) => tails(x, sign);
        silk(c, 0, X, (x) => 2.6 + 5 * D + sin((x / W) * PI * 8) * 1.5, f, sign === -1 ? gold : thread, p[3], C);
        silk(c, 0, X, 1.44, (x) => f(x) + 4.1, gold, p[2], 0.91 * C);
      }
    }
    if (B > 0.01) {
      const riseX = Math.min(X + 0.1, W * trailing + 15);
      const bridge = (x: number) => -7 - 6 * B - 6 * sin(x * 0.021 - t * 0.83) - 5 * cos((10 * PI * x) / W);
      for (let j = 0; j < 4; j++) {
        const x = (W * j) / 4,
          end = Math.min(x + W / 4, riseX);
        if (x > end) break;
        const bend = (s: number) => -13 * sin((PI * (s - x)) / (W / 4)) + bridge(s) * 0.57;
        const h = j % 2 ? -1 : 1;
        silk(c, x, end, 1.47, (s) => bend(s) * (h === 1 ? 1 : -0.67), gold, ink, B * 0.69);
        const points = [0.16, 0.47, 0.74, 0.86];
        points.forEach((f, index) => {
          const z = x + (W * (f + 0.02 * cos(j * 4 + index))) / 4,
            l = h === 1 ? 1 : -0.67;
          const a = phase(riseX - z, 0.01, 15) * B;
          if (a < 0.01) return;
          const y = bend(z) * l,
            ang = index + t * 0.25;
          plumeLeaf(c, z, y, 0.73, -h * 0.08 + 0.16 * sin(3 * t + z), a, 1);
          const r = index % 2 ? 5.2 + 3.91 * D : 3.7 + 0.6 * C;
          if (index === 0 || index === 2) plumeLeaf(c, z, y, 0.64, -2.47 + h * 0.58, a);
          bloom(c, z, y, r * ease(a), ang, a);
          if (D > 0.02 && index === 1) {
            bloom(c, z + 10, y - 5 * l, 5.24, -t * 0.39, D * a);
            sparkStar(c, z - 4, y + 1, 3.5 * wave(t * 2 + j), S[0], D * a);
          }
        });
      }
    }
    const h = 3 + 1.6 * A + 2.65 * B + 1.83 * C + 2.23 * D;
    const loop = (x: number) => driftY(x) + 0.72 * D * cos(t * 1.32 + x * 0.11);
    const luster = fade(c, 0, 0, W, 0, [
      inks.cherry[12],
      inks.coral[19],
      inks.rose[13],
      inks.cherry[24],
      inks.cherry[10],
      inks.coral[19],
      inks.cherry[6],
      inks.cherry[26],
      inks.rose[12],
    ]);
    silk(c, 0, X, 2 * h, loop, luster, inks.rose[10], 1, B > 0.25);
    for (let j = 0; j < 21; j++) {
      const z = ((j + 0.5) * W) / 21;
      if (z > X - 3) break;
      const y = loop(z);
      if (j % 3 === 1 && C > 0.02) bloom(c, z, y, 4.9, t * 0.24 + j, 0.66 * C);
      else for (let side of [-1, 1]) seg(c, z - side * 4, y - h * 0.64, z + side * 4, y + h * 0.64, S[0], 0.48, 0.63);
    }
    const n = 16,
      span = W / n;
    for (let i = 0; i < n; i++) {
      const x = i * span,
        z = Math.min(X, x + span);
      if (x >= X) break;
      const s = i % 2 === 0 ? 1 : -1;
      const path = (v: number) => loop(v) + s * (h * 0.62) * cos((PI * (v - x)) / span);
      silk(c, x, z, 1.68, path, gold, S[2], 0.96);
    }
    if (D > 0.01) {
      const v = frac(t * 0.108);
      const x = v * X,
        y = -18 - 11 * sin(v * PI);
      crane(
        c,
        t,
        x,
        y,
        1.73,
        0.98 * D * phase(v, 0.025, 0.13) * (1 - phase(v, 0.81, 0.96)),
        1,
        -0.13 + 0.28 * sin(t * 3.7),
      );
      for (let i = 1; i < 6; i++) dot(c, x - i * 4, y + 3 * sin(i + t * 3), 1.19 - i * 0.14, S[1], D * sin(v * PI));
    }
  }
  for (const [i, stop] of stops.entries()) {
    const x = stop * W,
      a = phase(X - x, -9, 12) * A,
      f = hover * bell((o.frame.hover - stop) * 12);
    if (abs(X - x) < 9) continue;
    if (a > 0.01) {
      knot(c, x, 0, 8.11 + 2.1 * D, a);
      bloom(c, x, 0, 6.7 + 3.3 * B, t * 0.19 + i, a);
      pearl(c, x, 0, 1.68, S, a);
    } else {
      plumeLeaf(c, x + 1, 0, 0.54, -0.54, 0.76, 1);
      bent(c, x, 0, -0.5 + f * 0.43, 0.77 + i * 0.06, () => {
        lacquer(
          c,
          'M0 5Q-9 1 -4 -6L0 -4L3 -7Q10 1 0 5Z',
          fade(c, -4, -6, 1, 5, [inks.lemon[15], inks.cherry[27], inks.cherry[7]]),
          0.9,
          inks.red[5],
          0.6,
        );
        fil(c, 'M-4 -6Q2 -1 0 5L3 -2', inks.honey[13], 1, 0.83);
        if (f > 0.03) bloom(c, 0, 0, f * 10.5, 1.1, f);
      });
    }
  }
  for (let j = 0; j < 8 + q * 4; j++) {
    const f = frac(rnd(37 + j) + t * (0.18 + 0.14 * rnd(j)));
    const y = -40 + 78 * f,
      x = X * rnd(91 + j) + 6 * sin(f * 7 + j);
    petal(c, x, y, 1.35 + rnd(j + 13) * 3.7, f * 5.76 + j, sin(PI * f) * 0.92 * A);
  }
  hairpin(c, o);
}
function electricRail(c: Ctx, o: Rail) {
  const { dark, stops } = o.frame;
  const { W, X, t, A, B, C, D, drift, bounce } = o;
  const u = 7 + 2.8 * A + 3 * B + 3 * C + 2 * D;
  const metal = fade(c, 0, -u / 2, 0, u / 2, [
    inks.amber[2],
    inks.lemon[11],
    inks.amber[17],
    inks.lilac[2],
    inks.indigo[2],
    inks.indigo[6],
    inks.amber[13],
    inks.lemon[12],
    inks.amber[1],
  ]);
  ribbon(c, 0, W, 5, -2.5, 2.5, dark ? inks.amber[0] : inks.amber[25]);
  if (X > 1) {
    haze(c, X * 0.55, 0, 0.57 * X, 12 + 14 * C, inks.honey[1], A * 0.42);
    ribbon(c, 0, X, u / 2, -u / 2, u / 2, metal);
    for (let i = 0; i < X - 4; i += 13) {
      const z = wave(t * 5 - i * 0.05);
      facet(
        c,
        [
          [i - 1, 2],
          [i + 2, -2],
          [i + 9, -2],
          [i + 6, 2],
        ],
        z > 0.7 && B > 0.3 ? inks.frost[6] : inks.lemon[3],
        0.27 + A * z * 0.62,
      );
    }
    for (const d of [-1, 1]) {
      if (B > 0.01) {
        const pts = [];
        for (let x = 1; x < X; x += 3) {
          const a = d * (9 + 5 * cos(x * 0.037 + t * 2) + 3 * D) + 4 * drift * sin(0.15 * x);
          pts.push([x, a * sin((PI * x) / X) ** 0.39]);
        }
        polyline(c, pts, d < 0 ? inks.honey[8] : inks.frost[1], 2.5, 0.79 * B);
        polyline(c, pts, inks.lemon[14], 0.84, 0.87 * B);
      }
      if (C > 0.02) ray(c, t, X, 0, 0, 0, 6 + 5 * D, d === 1 ? frost : bolt, 0.71 * C, 0.76 + 0.2 * D, 14 + d);
    }
    for (let i = 0; i < 24; i++) {
      const v = frac(t * 0.78 + rnd(i + 65)),
        d = i % 2 ? -1 : 1;
      sparkStar(
        c,
        X * v,
        (10 + 22 * rnd(i)) * d * sin(v * PI),
        (0.8 + 3 * rnd(71 + i)) * B,
        i % 3 ? inks.lemon[10] : inks.frost[5],
        sin(v * PI) * B,
      );
    }
  }
  for (const stop of stops) {
    const x = W * stop,
      on = x < X,
      hover = bell((o.frame.hover - stop) * 11) * o.hover;
    if (abs(X - x) < 9) continue;
    bent(c, x, 0, PI / 4, 1 + hover * 0.3, () => {
      ribbon(c, -7, 14, 3, -7, 7, on ? goldTrim(c, 7) : inks.amber[5]);
      ribbon(c, -5.7, 11.4, 2, -5.7, 5.7, on ? inks.lilac[3] : dark ? inks.snow[0] : inks.honey[19]);
    });
    voltage(c, x, 0, on ? 7 : 5, bolt, on ? 1 : 0.8);
  }
  c.save();
  c.translate(X, 0);
  c.scale(bounce, bounce);
  const R = 10 + 4 * A + 2 * B + 3 * C + 2 * D;
  haze(c, 0, 0, R * 3.3, R * 2.3, inks.honey[5], 0.28 + 0.42 * D);
  if (B > 0.02)
    for (const d of [-1, 1]) {
      c.save();
      c.scale(d, 1);
      lacquer(c, 'M7 -11L32 -24L27 -12L47 -16L18 8L24 -4L9 2Z', goldTrim(c, 24), B, inks.amber[1], 1);
      fil(c, 'M21 -8L36 -12L22 1', inks.lemon[13], 2.18, B);
      if (C > 0.02) ray(c, t, 13, 0, 40 + 9 * D, 22 * sin(t * 3 + d * 4), 7, d < 0 ? bolt : frost, C, 1.45, d * 24);
      c.restore();
    }
  if (A > 0.02) {
    oval(c, 0, 0, R + 2, R + 2, goldTrim(c, R), A, 3.7);
    for (let i = 0; i < 8; i++) {
      const a = (i * PI) / 4 + 0.13 * t;
      arc(c, R + 5, a, a + 0.6, i % 2 ? inks.frost[2] : inks.honey[6], 1.5, C);
      if (D > 0.01) sparkStar(c, (R + 9) * sin(a), (R + 9) * cos(a), 2 + 3.7 * wave(t * 3 + i), inks.lemon[11], D);
    }
  }
  pokeBall(c, 0, 0, R, o.u * T * 2 + drift * 0.94);
  if (D > 0.01) voltage(c, 0, 0, 11, bolt, D);
  c.restore();
}
function gravityRail(c: Ctx, o: Rail) {
  const { dark, stops, level } = o.frame;
  const { W, X, A, B, C, D, t, drift, bounce } = o;
  const p = level === 4 ? purple : level === 3 ? red : frost;
  const z = 3 + 4 * A + 4 * B + 3 * C;
  ribbon(c, 0, W, 3, -2, 2, dark ? inks.blue[3] : inks.blue[9]);
  if (X > 0) {
    haze(c, X * 0.5, 0, X * 0.62, 12 + 15 * D, p[2], 0.37 + 0.18 * C);
    ribbon(
      c,
      0,
      X,
      z / 2,
      -z * 0.5,
      z * 0.5,
      fade(c, 0, -z * 0.5, 0, z * 0.5, [p[1], p[3], inks.indigo[1], inks.indigo[1], p[3], p[1]]),
    );
    for (let j = 0; j < 66; j++) {
      const a = frac(rnd(j + 44) + t * 0.062 * (j % 2 ? 1 : -1));
      dot(c, a * X, (rnd(77 + j) - 0.5) * z, rnd(12 + j) * 1.01, inks.snow[3], 0.3 + 0.64 * wave(j + 3 * t));
    }
    for (const d of [-1, 1]) {
      const m = d < 0 ? frost : C > 0.5 ? red : purple;
      for (let j = 0; j < 3; j++) {
        const pts = [];
        for (let i = 0; i <= 90; i++) {
          const u = i / 90,
            x = u * X;
          const turn = (4 + 2 * B) * PI * u - t * (1.96 + drift) + j * 0.39;
          pts.push([x, d * (3 + j + 4 * B + 7 * C + 6 * D) * sin(PI * u) ** 0.49 * cos(turn)]);
        }
        polyline(c, pts, m[2], j === 0 ? 5.4 : 1.86, A * (j ? 0.74 : 0.5));
        polyline(c, pts, m[0], j === 0 ? 1.04 : 0.5, A * (j ? 0.53 : 0.92));
      }
    }
    for (let i = 0; i < 22; i++) {
      const a = frac(rnd(i + 9) + (level === 3 ? -1 : 1) * t * (0.25 + 0.21 * rnd(i)));
      const y = sin(PI * a) * sin(i + 5 * a) * 30;
      gem(c, X * a, y, 1.12 + rnd(32 + i) * 2.6, i % 2 ? frost : p, sin(PI * a) * B, t * 0.66);
    }
  }
  for (const [j, stop] of stops.entries()) {
    const x = W * stop;
    if (abs(x - X) < 8) continue;
    const m = [frost, frost, frost, red, purple][Math.round(stop * 4)];
    const a = x < X ? 1 : 0.76;
    bent(c, x, 0, j * 0.48 - t * 0.18, 1, () => {
      oval(c, 0, 0, 8.1, 8.1, m[2], a, 1.4);
      arc(c, 10, 1, 4, m[1], 1, a);
      gem(c, 0, 0, 6.82, m, a, j * 0.54);
    });
  }
  const R = (9 + 4 * A + 3 * B + 2 * C + 3 * D) * bounce;
  for (let i = 0; i < 2; i++) {
    const d = i ? 1 : -1,
      m = i ? red : frost;
    bent(c, X, 0, d * (0.45 + 0.15 * sin(t * 2)) + 0.25 * drift, 1, () => {
      const r = R + 7 + 13 * D;
      oval(c, 0, 0, r, 7, m[2], A * 0.42, 4.83);
      oval(c, 0, 0, r, 7, m[1], A, 0.98);
      const a = d * 2.1 * t;
      sphere(c, t, cos(a) * r, sin(a) * 7, 2 + 4 * C, m, B);
    });
  }
  sphere(c, t, X, 0, R, p, 1, level === 4 || level === 1);
  bent(c, X, 0, t * 0.41, 1, () => {
    for (let j = 0; j < 12; j++) {
      c.rotate(PI / 6);
      arc(c, R + 5, 0.04, 0.47, j % 3 ? p[2] : p[0], j % 3 ? 1 : 2.62, B);
      gem(c, R + 10, 0, 3.8, purple, D, 0.9);
    }
  });
  if (level === 4) {
    oval(c, X, 0, 6.7, 6.7, p[1], 0.93, 1.2);
    sparkStar(c, X, 0, 8, p[0], 0.94);
  }
}
export function paintRail(c: Ctx, w: number, y: number, k: number, frame: Frame) {
  const { active, choice, ratio, trailing, time: t, hold, stops } = frame;
  // A model may expose a subset of the five tiers, or introduce extra stops.
  const u = ratio,
    q = frame.grade;
  const W = (w * 0.8) / k,
    X = W * u;
  const A = phase(q, 0.025, 0.95),
    B = phase(q, 1.05, 1.99),
    C = phase(q, 2.01, 3),
    D = phase(q, 3.01, 3.99);
  const press = active && hold ? 1 : 0,
    age = t - frame.changed;
  const focus = frame.hover < 0 ? 0 : 1;
  const waveIn = active ? pulse(age, 0, 0.26, 0.34, 0.96) : 0;
  const drift = active ? clamp(3 * (ratio - trailing), -1, 1) : 0;
  const cursor = focus * bell((u - frame.hover) * 10);
  const hot = frame.energy;
  const bounce = 1 + 0.046 * cursor + 0.074 * waveIn - 0.078 * press + 0.023 * hot * sin(t * 16);
  const o = { W, X, t, u, q, A, B, C, D, press, drift, waveIn, hot, bounce, hover: focus, frame };
  c.save();
  c.translate(w * 0.1, y);
  c.scale(k, k);
  if (choice === 'gojo') gravityRail(c, o);
  else if (choice === 'pikachu') electricRail(c, o);
  else gardenRail(c, o);
  if (active) {
    const shine = films[choice].hues;
    if (hold && hot > 0.02) {
      for (let j = 0; j < 6; j++) {
        const ang = t * 3 + (j * PI) / 3;
        const x = X + cos(ang) * (46 - 10 * hot),
          y = sin(ang) * (36 - 5 * hot);
        if (choice === 'sakura') bloom(c, x, y, 4.5 * hot, ang, hot);
        if (choice === 'pikachu') voltage(c, x, y, 6.5 * hot, bolt, hot, ang - 0.3);
        if (choice === 'gojo') sphere(c, t, x, y, 4.6 * hot, j % 2 ? red : frost, hot);
      }
    }
    if (frame.grand) {
      const dt = t - frame.cast;
      for (const i of stops.keys()) {
        const v = sat((dt - 0.48 - i * 0.14) / 0.84),
          x = W * stops[stops.length - i - 1];
        const a = sin(PI * v);
        if (a < 0.01) continue;
        oval(c, x, 0, 5 + 23 * v, 4 + 13 * v, shine[1], a, 1.15);
        if (choice === 'sakura') crane(c, t, x + sin(v * PI) * 16, -12 - v * 68, 2.3 * a, a, 1, -0.37);
        if (choice === 'pikachu')
          ray(c, t, x, 0, x + (i % 2 ? -15 : 12), -12 - 67 * v, 9, i % 2 ? frost : bolt, a, 1.21, 43 + i);
        if (choice === 'gojo') sphere(c, t, x, -12 - 65 * v, 9 * a, purple, a, true);
      }
    }
    if (hold || abs(frame.pos - u) > 0.025) {
      const x = frame.pos * W;
      const col = films[choice].hues[0];
      if (abs(x - X) > 7) {
        c.beginPath();
        c.moveTo(x, -14);
        c.quadraticCurveTo((x + X) / 2, -10 - Math.min(46, abs(x - X) / 4), X, 0);
        stroke(c, col, 0.97, 0.96);
        sparkStar(c, x, -14, 4.73, col);
      }
    }
  }
  c.restore();
}
