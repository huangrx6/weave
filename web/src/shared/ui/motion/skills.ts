import { inks } from './inks.ts';
import {
  shaded,
  type Ctx,
  sin,
  cos,
  abs,
  PI,
  T,
  sat,
  wave,
  frac,
  rnd,
  ease,
  soft,
  mix,
  clamp,
  phase,
  pulse,
  seg,
  dot,
  haze,
  oval,
  facet,
  fade,
  sparkStar,
  petal,
  bent,
  polyline,
  arc,
} from './brush';
import { type Pose } from './actors';
import { type Frame } from './animation';
import { rubble, films, crane, bloom, fan, frost, bolt, purple, red, ray, fragments } from './motifs';
function aura(c: Ctx, x: number, y: number, r: number, p: string[], t: number, a = 1, mode = 0) {
  if (a < 0.01 || r < 0.2) return;
  haze(c, x, y, r * 3.4, r * 3.4, p[2], a * 0.46);
  haze(c, x, y, r * 2.05, r * 2.05, p[1], a * 0.47);
  const palette =
    mode === 1
      ? [inks.indigo[0], inks.blue[0], inks.blue[1], inks.blue[4], inks.frost[3], inks.frost[7]]
      : mode === 2
        ? [inks.snow[2], inks.lilac[17], inks.lilac[14], inks.lilac[9], inks.lilac[6], inks.lilac[15]]
        : [inks.lemon[15], inks.lemon[13], p[1], p[2], p[0]];
  dot(c, x, y, r, shaded(c, x, y, r, palette), a);
  c.save();
  c.translate(x, y);
  for (let i = 0; i < 6; i++) {
    const v = t * (i % 2 === 0 ? 2.83 : -2.6) + i * 2.4;
    arc(
      c,
      r * (0.88 + rnd(i) * 0.41),
      v,
      v + 0.66 + 1.62 * rnd(i),
      i % 2 ? p[1] : p[0],
      r * (0.024 + 0.034 * rnd(5 + i)),
      a * (0.55 + 0.45 * rnd(i + 7)),
    );
  }
  for (let i = 0; i < 4; i++) {
    const v = -t * 3.6 + 1.57 * i;
    const u = r * (0.96 + 0.17 * cos(t * 9 + i));
    sparkStar(c, sin(v) * u, cos(v) * u, r * 0.2, p[0], a);
  }
  if (mode === 2) {
    for (let j = 0; j < 4; j++) {
      c.save();
      c.rotate(j * 1.57 + t * 2.8);
      ray(c, t, 0, -0.95 * r, 0.45 * r, 0.46 * r, 0.18 * r, j % 2 ? purple : frost, 0.79 * a, r * 0.035, 5 + j, false);
      c.restore();
    }
  }
  c.restore();
}
function strikeEnd(c: Ctx, x: number, y: number, a: number, r: number, p: string[], kind = 0, op = 1) {
  if (a < 0 || a > 1) return;
  const u = sat(a / 0.62),
    v = op * (1 - soft(u));
  const R = r * (0.13 + 0.95 * ease(u));
  haze(c, x, y, R * 1.4, R, p[2], v * 0.69);
  haze(c, x, y, R, R * 0.66, p[1], v * 0.7);
  oval(c, x, y, R * 0.43, R, p[1], v * 0.97, 2.38 * (1 - u) + 0.03);
  oval(c, x, y, R * 0.38, R * 0.91, p[0], v, 0.89);
  sparkStar(c, x, y, r * 0.73 * v, p[0], v);
  fragments(c, x, y, r * 1.74, a, 0.88, p, 37, kind, op);
}
function flashPath(c: Ctx, points: number[][], weight: number, a: number, p: string[]) {
  if (a < 0.01) return;
  polyline(c, points, p[2], weight * 5.4, a * 0.095);
  polyline(c, points, p[2], weight * 2.8, a * 0.28);
  polyline(c, points, p[1], weight * 1.56, a * 0.88);
  polyline(c, points, inks.lime[0], weight * 0.7, a);
}
function drawElectricStream(
  c: Ctx,
  t: number,
  X: number,
  Y: number,
  x: number,
  y: number,
  start: number,
  end: number,
  width: number,
  a: number,
  seed: number,
) {
  const path = [],
    N = 35;
  for (let i = 0; i <= N; i++) {
    const u = mix(start, end, i / N),
      v = rnd(i + seed) * 0.88 + 0.15;
    const amp = width * (0.24 + 1.65 * sin(u * PI)) * (i === 0 || i === N ? 0 : 1);
    const h = amp * (0.61 * sin(i * 1.62 + t * 19 + seed) + 1.5 * (v - 0.55) + 0.59 * sin(u * 17 + t * 12 + seed));
    const ax = mix(X, x, u) + amp * 0.64 * sin(i * 1.67 + t * 5),
      ay = mix(Y, y, u) + h - 8 * sin(u * PI);
    path.push([ax, ay]);
    if (i % 5 === 3) {
      const d = rnd(i + seed + 2) > 0.51 ? 1 : -1;
      ray(
        c,
        t,
        ax,
        ay,
        ax + width * 4.3,
        ay + d * width * (1.8 + 2.7 * v),
        width * 0.63,
        i % 3 ? bolt : frost,
        0.83 * a,
        (0.88 * width) / 7,
        i + seed,
        false,
      );
    }
  }
  flashPath(c, path, width * 0.68, a, bolt);
}
function ballSpot(a: number, q: number) {
  const holdAngle = -0.088 + 0.051 * sin(a * 4.5) + 0.036 * sin(a * 8.6) - 0.08 + phase(q, 0.38, 0.61) * 0.44;
  const x = -21 - 48 * cos(holdAngle) + 168 * sin(holdAngle);
  const y = -28 - 48 * sin(holdAngle) - 168 * cos(holdAngle);
  return [(x * 150) / 202, ((y - 5) * 150) / 202];
}
function ballFlight(castAt: number, age: number, far: number) {
  const q = sat((age - 0.55) / 0.67),
    u = 0.69 * q + 0.31 * q * q;
  const [x, y] = ballSpot(castAt + 0.55, 0.55);
  return [mix(x, far, u), mix(y, -50, u) - 35 * sin(PI * u)];
}
function pikaMoves(c: Ctx, frame: Frame, p: Pose, a: number, far: number, post: boolean) {
  const { time: t, level, cast: castAt } = frame,
    h = frame.grand ? 1 : 0;
  if (!level || p.nap > 0.3 || p.run > 0.42) return;
  const dormant = !frame.active;
  if (level === 3) return;
  const glow = sat(p.load + p.fire + frame.energy);
  if (!post) {
    if (level === 4) {
      haze(c, 0, -65, 102, 101, inks.lemon[2], 0.7 * glow);
      for (let j = 0; j < 15; j++) {
        const i = (j * T) / 15 + 0.08 * sin(t * 10 + j),
          a = 55 + wave(t * 10 + j) * 18;
        const L = 20 + 27 * rnd(j);
        facet(
          c,
          [
            [a * cos(i - 0.09), -70 + a * sin(i - 0.09)],
            [(a + L) * cos(i), -70 + (a + L) * sin(i)],
            [(a - 3) * cos(i + 0.14), -70 + a * sin(i + 0.14)],
          ],
          j % 2 ? inks.lemon[9] : inks.honey[0],
          glow * 0.69,
        );
      }
    }
    return;
  }
  const sh = level === 1 ? 0.38 : level === 4 ? 0.56 : 0.42;
  if (level === 1 || level === 4) {
    const dis = dormant ? 0.5 : sat(0.09 + 0.13 * wave(t * 3) + glow);
    for (let d of [-1, 1]) {
      const x = 32 * d,
        y = -68;
      haze(c, x, y, 19, 15, inks.lemon[5], 0.7 * dis);
      sparkStar(c, x, y, 7 * dis, inks.honey[19], dis);
      if (dis > 0.19) {
        ray(c, t, x, y, x + 20 * d, y - 10 - 24 * wave(t * 6 + d), 6, d > 0 ? bolt : frost, dis, 1.02, d * 9);
        if (level === 4 && glow > 0.08) ray(c, t, x, y, x + 8 * d, y + 49, 8, bolt, glow, 0.96, d * 12);
      }
    }
    if (dormant) return;
    const major = level === 4,
      reach = major ? far : Math.min(far, 195),
      endY = major ? -37 : -54;
    const timer = a - sh,
      dur = major ? 0.67 + 0.22 * h : 0.34;
    const front = ease(timer / (major ? 0.29 : 0.2)),
      back = phase(timer, dur - 0.05, dur + 0.23);
    const alpha = pulse(timer, 0, 0.079, dur, dur + 0.23);
    if (alpha > 0.012) {
      if (major) {
        const v = front * reach;
        haze(c, v * 0.5, -56, Math.max(1, v * 0.67), 31, inks.honey[2], 0.44 * alpha);
        drawElectricStream(c, t, 31, -68, reach, endY, back, front, 7 + 2 * h, alpha, 17);
        drawElectricStream(c, t, 34, -61, reach, endY, back, front, 3.6, alpha * 0.83, 43);
      } else {
        ray(
          c,
          t,
          mix(32, reach, back),
          mix(-68, endY, back),
          mix(32, reach, front),
          mix(-68, endY, front),
          9,
          bolt,
          alpha,
          1.9,
          81,
        );
      }
    }
    const delta = timer - (major ? 0.24 : 0.17);
    strikeEnd(c, reach, endY, delta, major ? 44 + 9 * h : 20, bolt);
    if (major && delta >= 0 && delta < dur + 0.25) {
      for (let i = 0; i < 6; i++) {
        const angle = i * 1.05 + 0.3 * sin(i + t * 3),
          R = (46 + 20 * rnd(i * 9)) * ease(delta / 0.22);
        ray(
          c,
          t,
          reach,
          endY,
          reach + R * cos(angle),
          endY + R * sin(angle),
          7,
          i % 3 ? bolt : frost,
          (1 - phase(delta, dur - 0.16, dur + 0.19)) * 0.94,
          1.24,
          i * 9,
        );
      }
    }
  } else if (level === 2) {
    if (dormant || a < 0 || a > 2.09) return;
    const launched = a >= 0.55,
      q = sat((a - 0.55) / 0.67),
      active = pulse(a, 0.08, 0.48, 1.21, 1.32);
    const [X, Y] = launched ? ballFlight(castAt, a, far) : ballSpot(t, a);
    const R = 17.6 * active;
    if (launched && active > 0.04) {
      for (let j = 0; j < 3; j++) {
        const points = [];
        for (let k = 0; k <= 21; k++) {
          const u = k / 21;
          const [x, y] = ballFlight(castAt, Math.max(0.55, a - 0.21 * (1 - u)), far);
          points.push([x, y + sin(u * 4.1 + t * 7 + j * 2.1) * 7 * (1 - u)]);
        }
        polyline(
          c,
          points,
          j === 0 ? inks.amber[12] : j === 1 ? inks.lemon[15] : inks.lemon[4],
          j === 0 ? 7.6 : j === 1 ? 2.8 : 1.4,
          active * q * (j === 0 ? 0.48 : 0.95),
        );
      }
    }
    aura(c, X, Y, R, bolt, t, active);
    if (active > 0.04)
      for (let i = 0; i < 5; i++) {
        const v = i * 1.256 + t * 3.52;
        ray(
          c,
          t,
          X + cos(v) * R * 0.64,
          Y + sin(v) * R * 0.64,
          X + cos(v + 0.41) * R * 1.51,
          Y + sin(v + 0.41) * R * 1.51,
          4.5,
          bolt,
          active,
          1.19,
          i * 7,
          false,
        );
      }
    strikeEnd(c, far, -50, a - 1.22, 37, bolt);
  }
}
function gojoMoves(c: Ctx, frame: Frame, p: Pose, a: number, far: number, post: boolean) {
  const { time: t, level } = frame,
    h = frame.grand ? 1 : 0;
  if (!level || p.nap > 0.1 || p.run > 0.3) return;
  const air = !frame.active || a > 2.32 || a < 0;
  const shade = level === 4 ? purple : level === 3 ? red : frost;
  if (!post) {
    const v = air ? 0 : pulse(a, 0.06, 0.46, 1.03, 1.61);
    haze(c, 0, -81, 95, 113, shade[2], 0.42 * v);
    return;
  }
  if (air) {
    if (level === 1 || level === 2) {
      const k = level === 1 ? 0.74 : 0.56;
      oval(c, 63, -74, 4.9, 36 + 4 * sin(t * 2.1), shade[1], 0.45 * k, 0.73);
      for (let j = 0; j < 5; j++)
        rubble(
          c,
          71 + 8 * sin(t + j * 7),
          -114 + j * 17 + 3 * sin(t * 2 + j),
          1 + rnd(7 + j) * 1.86,
          t * 0.5 + j,
          shade,
          0.71 * k,
        );
    }
    if (level >= 2) {
      haze(c, 16, -96, 10, 9, shade[2], 0.71);
      sparkStar(c, 16, -96, 3.5 + 1.25 * wave(t * 3), shade[0]);
    }
    return;
  }
  if (level === 1) {
    const v = pulse(a, 0.06, 0.44, 1.46, 2.19);
    for (let i = 0; i < 13; i++) {
      const u = sat((a - rnd(i) * 0.49) / 1.2),
        y = -118 + 87 * rnd(i + 29);
      const x = 55 + (1 - u) ** 4 * (far - 59);
      const veil = phase(u, 0, 0.28) * v;
      rubble(c, x, y + 24 * phase(a, 1.48 + i * 0.016, 2.11), 2.4 + 3.6 * rnd(i + 1), i + 1.69 * u, frost, veil);
      seg(c, x + 5, y, x + 6 + (1 - u) ** 3 * 54, y, inks.frost[7], 0.97, veil);
    }
    oval(c, 47, -81, 4, 56, inks.blue[7], v * 0.76, 1.26);
    oval(c, 48, -81, 9, 65, inks.frost[7], v * 0.53, 0.8);
  } else if (level === 2) {
    const X = Math.min(0.49 * far, 155),
      Y = -80;
    const a0 = pulse(a, 0.13, 0.52, 1.3, 1.61),
      r = 21 * a0;
    for (let i = 0; i < 46; i++) {
      const u = sat((a - 0.09 - 0.43 * rnd(i)) / 0.95),
        angle = i * 2.39 + u * u * 2.61;
      const rad = 17 + (1 - u ** 2) * (49 + 91 * rnd(i + 77)),
        x = X + cos(angle) * rad,
        y = Y + sin(angle) * rad * 0.54;
      const alpha = sin(PI * u) ** 0.51;
      if (x < 42 || alpha < 0.012) continue;
      const v = angle - 0.055 - 0.18 * u,
        end = rad + 8 + 12 * u;
      seg(c, x, y, X + cos(v) * end, Y + sin(v) * end * 0.54, frost[1], 1.6, alpha * 0.78);
      if (i % 3 === 0) rubble(c, x, y, 6.2 * (1 - u) + 1, angle, frost, alpha);
      else sparkStar(c, x, y, 2.2, frost[0], alpha);
    }
    if (r > 0.01) {
      bent(c, X, Y, -0.22 + 0.1 * sin(t * 3), 1, () => {
        for (let j = 0; j < 3; j++) {
          oval(c, 0, 0, r * (1.41 + 0.29 * j), r * 0.44 + j * 1.06, frost[2], a0 * 0.72, 4.4);
          oval(c, 0, 0, r * (1.41 + 0.29 * j), r * 0.44 + j * 1.06, frost[0], a0, 0.86);
        }
      });
      aura(c, X, Y, r, frost, t, a0, 1);
    }
    sparkStar(c, X, Y, 17, frost[0], pulse(a, 1.46, 1.56, 1.58, 1.83));
  } else if (level === 3) {
    const x = 62,
      y = -89,
      u = sat((a - 0.49) / 0.91),
      v = pulse(a, 0.23, 0.48, 0.58, 0.84);
    aura(c, x, y, 12 * v, red, t, v);
    const front = ease(u);
    if (u > 0 && u < 1) {
      const X = mix(x, far, front);
      for (let i = 0; i < 3; i++) {
        const r = clamp((front - i * 0.086) * 74, 1, 80);
        oval(c, X - i * 16 * front, y, r * 0.29, r, red[2], (1 - u) * 0.8, 5 - i);
        oval(c, X - i * 16 * front, y, r * 0.27, r, red[0], (1 - u) * 0.95, 1.07);
      }
    }
    for (let i = 0; i < 24; i++) {
      const k = rnd(3 * i),
        v = phase(u, 0, 0.52 + 0.42 * k);
      const X = x + 27 + mix(12 + 42 * k, far - x - 33, v) * (0.52 + 0.58 * k),
        Y = y + (2 * rnd(i + 31) - 1) * (23 + v * 57);
      if (X < far + 6) rubble(c, X, Y, 1 + 4 * rnd(i), i + 5 * v, red, pulse(a, 0.14, 0.4, 0.82, 1.45));
      if (u > 0) seg(c, X, Y, X - 34 * rnd(i * 7) * (1 - u), Y, red[1], 0.94, sin(PI * u));
    }
    strikeEnd(c, x + 9, y, a - 0.5, 37, red, 1, 0.93);
  } else {
    const origin = 83,
      Y = -89;
    const meet = phase(a, 0.22, 0.643),
      charge = pulse(a, 0.08, 0.32, 0.58, 0.699);
    const progress = sat((a - 0.805) / 0.57),
      shot = progress * (0.63 + 0.37 * progress);
    const X = mix(origin, far, shot),
      swell = pulse(a, 0.598, 0.824, 1.377, 1.51);
    const push = phase(a, 0.813, 0.955) * (1 - phase(a, 1.34, 1.57));
    if (charge > 0.02)
      for (const d of [-1, 1]) {
        const p = d < 0 ? frost : red;
        const x = origin + 21 * d * (1 - meet),
          y = Y + 39 * d * (1 - meet);
        aura(c, x, y, 12.3 * charge, p, t, charge);
        for (let j = 0; j < 7; j++) {
          const angle = t * 3.2 * d + j * 0.91;
          const r = (17 + rnd(j + d) * 16) * (1 - meet);
          sparkStar(c, x + r * cos(angle), y + r * sin(angle), 1.9, p[1], charge);
        }
      }
    if (push > 0.01) {
      const tail = mix(56, far, phase(a, 1.07, 1.55)),
        r = 27 + 6 * h;
      const wash = fade(c, 0, Y - r, 0, Y + r, [
        inks.glaze[0],
        inks.glaze[3],
        inks.lilac[11],
        inks.snow[2],
        inks.lilac[13],
        inks.glaze[1],
        inks.glaze[2],
      ]);
      facet(
        c,
        [
          [tail, Y - 2],
          [X, Y - r],
          [X, Y + r],
          [tail, Y + 2],
        ],
        wash,
        push * 0.89,
      );
      for (let i = 0; i < 5; i++) {
        const s = i % 2 === 0 ? 1 : -1;
        ray(c, t, tail, Y, X, Y + (4 + 3 * i) * s, 7, i % 2 ? purple : frost, push * 0.71, 1.14, i + 21, false);
      }
      for (let i = 0; i < 26; i++) {
        const u = rnd(i),
          k = 1 - phase(a, 1.25, 1.54);
        const y = Y + (i % 2 === 0 ? 1 : -1) * (11 + 42 * rnd(4 + i));
        seg(c, mix(tail, X, u), y, mix(tail, X, u * 0.65), y + 2, shade[i % 3], 1.61, k * push * 0.78);
      }
    }
    const R = (24 + 7 * h + 11 * shot) * swell;
    aura(c, X, Y, R, purple, t, swell, 2);
    if (swell > 0.01)
      for (let i = 0; i < 3; i++) {
        const rad = R * (1.2 + i * 0.26);
        oval(c, X, Y, rad * (0.42 + 0.18 * abs(sin(t * 3 + i))), rad, purple[1], swell * 0.63, 0.95);
      }
    const shock = pulse(a, 0.595, 0.672, 0.7, 0.78);
    if (shock > 0.05) {
      haze(c, origin, Y, 84, 22, inks.lilac[10], shock * 0.74);
      sparkStar(c, origin, Y, 25 * shock, inks.snow[2], shock);
      facet(
        c,
        [
          [origin - 23, Y],
          [origin, Y - 1.7],
          [origin + 77, Y],
          [origin, Y + 1.7],
        ],
        inks.snow[2],
        shock,
      );
    }
    strikeEnd(c, far, Y, a - 1.37, 50 + 11 * h, purple, 1);
    fragments(c, far, -23, 79, a - 1.35, 0.77, purple, 21, 1);
  }
}
export function paintSkill(
  c: Ctx,
  frame: Frame,
  W: number,
  H: number,
  x: number,
  y: number,
  d: number,
  p: Pose,
  post: boolean,
) {
  const s = frame,
    { time: t, level, choice } = frame,
    a = frame.active ? t - s.cast : 8;
  const shake = (1 - p.run) * (1 - p.nap);
  const grand = s.grand ? 1 : 0;
  const maxTime = s.grand ? 2.23 : 1.72;
  const ignite = pulse(a, 0.16, 0.41, maxTime - 0.64, maxTime) * shake;

  const heat = sat(ignite + p.load * 0.54);
  const range = Math.min(Math.max(16, (d > 0 ? W - x : x) - H * 0.33), H * ((level === 4 ? 3.84 : 2.67) + 0.5 * grand));
  const R = H / 150;
  const far = range / R;
  const active = level !== 0 ? shake : 0;
  const F = level === 4;
  if (H < 1 || (!level && s.nap >= 0 && s.sleep > 0.3)) return;
  const snow = films[choice].hues;
  c.save();
  c.translate(x, y);
  c.scale(d * R, R);

  if (!post) {
    if (frame.dark) haze(c, 0, -69, 114 + 48 * heat, 114, snow[0], (0.12 + 0.18 * heat) * active);
    if (s.energy > 0.06) {
      for (let j = 0; j < 20; j++) {
        const f = frac(t * 1.32 + rnd(j)),
          a = j * 2.4 + t * 0.55;
        const r = 120 * (1 - f) + 34;
        sparkStar(c, r * cos(a), -56 + r * 0.69 * sin(a), 6 * f, snow[j % 3], sin(PI * f) * s.energy);
      }
    }
  }
  if (choice === 'sakura') {
    if (!post) {
      if (level >= 2) {
        const fanScale = level === 2 ? 2.66 + 0.95 * heat : 2.04 + 0.46 * heat;
        bent(c, 0, -27, 0.13 * sin(t * 1.2) + 0.19 * ignite, fanScale, () => fan(c, (0.61 + 0.39 * heat) * active, t));
      }
      if (level === 3 || level === 4) {
        const u = Math.min(170, 0.51 * far),
          v = -88 + 6 * sin(t * 0.9),
          m = 40 + 8 * heat;
        if (frame.dark) haze(c, u, v, m * 2.1, m * 2.1, inks.amber[20], 0.32 * active);
        dot(c, u, v, m, fade(c, u, v - m, u, v + m, [inks.honey[18], inks.coral[21], inks.cherry[11]]), 0.91 * active);
        for (let j = 0; j < 3; j++)
          oval(c, u, v, m + 4 + 4 * j, m + 4 + 4 * j, inks.amber[18], active * (0.85 - 0.25 * j), 1.2);
        for (let j = 0; j < 7; j++)
          seg(
            c,
            u - 43 + 12 * sin(j * 2 + t),
            v + 4 + j * 5,
            u + 40 + 14 * cos(j * 3 + t),
            v + 4 + j * 5,
            inks.honey[18],
            1 + j * 0.33,
            0.65 * active,
          );
      }
      if (F)
        for (let j = 0; j < 2; j++) {
          const pts = [];
          for (let i = 0; i <= 60; i++) {
            const u = i / 60;
            pts.push([u * far, -22 - (42 + 22 * j) * sin(PI * u) - 16 * sin(7 * u + t * 1.8 + j)]);
          }
          polyline(c, pts, inks.cherry[23], 6.4, 0.34 * active);
          polyline(c, pts, inks.honey[14], 1.14, 0.87 * active);
        }
    } else {
      if (level > 0) {
        const many = [0, 1, 2, 3, 7][level] + grand * 4;
        for (let i = 0; i < many; i++) {
          const j = i / many;
          const flight = sat((a - 0.29 - j * 0.48) / 1.19);
          const u = frame.active ? flight : 0.19 + j * 0.76;
          const fadeOff = frame.active ? pulse(flight, 0, 0.09, 0.82, 1) : 1;
          const X = 41 + (far - 37) * u,
            Y = -54 - 39 * sin(u * PI) - 22 * sin(t * 1.4 + i * 2.48) - j * 8;
          const k = (i === 0 ? 4.12 : 1.92 + 1.4 * rnd(i + 43)) * (1 + 0.26 * ignite);
          if (fadeOff > 0.01) crane(c, t, X, Y, k, active * fadeOff, 1, 0.16 * sin(i + 2 * t));
          if (frame.active && a > 1.29) {
            const travel = frac(0.158 * (a - 1.32) - j);
            const z = phase(a, 1.33 + j * 0.69, 2 + j * 0.46) * sin(travel * PI) ** 0.54;
            crane(
              c,
              t,
              42 + (far - 37) * travel,
              -48 - 46 * sin(travel * PI) + 23 * sin(t * 1.7 + i * 2.2),
              k,
              z * active,
              1,
              0.13 * sin(i + t),
            );
          }
          if (i % 2 === 0) sparkStar(c, X + 13, Y - 13, 3.1, inks.lemon[11], active * fadeOff);
        }
      }
      for (let i = 0; i < 6 + level * 5; i++) {
        const u = frac(rnd(i) + 0.17 * t),
          v = sin(PI * u);
        const x = 22 + u * far,
          y = -16 - (22 + 104 * rnd(i + 13)) * v + 12 * sin(u * 7 + i + t * 2);
        if (i % 5 === 0) bloom(c, x, y, 4.1 + 3.65 * ignite, t + i, v * active);
        else petal(c, x, y, 2.35 + 4.5 * rnd(i * 9), t * 3 + i, v * active);
      }
    }
  } else {
    if (choice === 'pikachu') pikaMoves(c, frame, p, a, far, post);
    else gojoMoves(c, frame, p, a, far, post);
  }
  c.restore();
}
