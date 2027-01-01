import type { Pose } from './actors';
import {
  type Ctx, bent, cos, dot, ellipse, fade, haze, mix, oval, petal, phase,
  PI, polyline, pulse, seg, sin, sparkStar, T,
} from './brush.ts';
import { inks } from './inks.ts';
import { bloom, fan, rose } from './motifs.ts';

export function poseSakura(p: Pose, action: string, u: number, a: number) {
  if (action === 'petals') {
    // Follow a falling blossom, hold still for a beat, then shake it loose.
    const watch = pulse(u, 0, 0.23, 0.5, 0.69);
    const shake = pulse(u, 0.51, 0.59, 0.62, 0.76);
    p.look -= a * 1.55 * watch;
    p.tilt += a * (1.55 * watch + 2.4 * shake * sin(51 * u));
    p.blink = Math.max(p.blink, a * pulse(u, 0.43, 0.49, 0.6, 0.69));
    p.reach = a * shake * 0.52;
    p.land += a * (0.48 * pulse(u, 0.37, 0.47, 0.54, 0.61) + 0.25 * pulse(u, 0.65, 0.72, 0.73, 0.8));
  } else if (action === 'fan') {
    const sway = sin(T * (u - 0.18));
    p.tilt += 1.55 * a * sway;
    p.look -= a * sway;
    p.reach = a * (0.42 + 0.23 * cos(4 * PI * u));
    p.blink = Math.max(p.blink, a * pulse(u, 0.41, 0.46, 0.5, 0.56));
  } else if (action === 'wish') {
    const bow = a * pulse(u, 0.04, 0.24, 0.59, 0.89);
    p.prayer = a * pulse(u, 0.14, 0.29, 0.62, 0.78);
    p.tilt += bow * 0.72;
    p.blink = Math.max(p.blink, a * pulse(u, 0.07, 0.16, 0.75, 0.84));
    p.land += bow * 0.54;
    p.load += bow * 0.28;
  }
}

function petals(c: Ctx, u: number, a: number) {
  const land = phase(u, 0, 0.41), drift = phase(u, 0.57, 0.95);
  const x = mix(49, 11, land) + 7 * sin(land * T) + 32 * drift;
  const y = -37 + 20 * land - 17 * sin(PI * drift) + 6 * drift;
  bloom(c, x, y, 3.8, 1.9 * land + drift * 3.2, a);
  for (let i = 0; i < 5; i++) {
    const v = phase(u, 0.55 + i * 0.012, 0.88 + i * 0.025);
    if (v > 0 && v < 1) petal(c, 9 + (21 + i * 7) * v, -16 - (5 + 3 * i) * sin(PI * v) + 8 * v,
      2.5, 7 * v + i, a * sin(PI * v));
  }
}

function dance(c: Ctx, u: number, a: number) {
  const open = pulse(u, 0.02, 0.25, 0.75, 0.98);
  // Dip to waist height when crossing the face, then flare open by the sleeve.
  const sweep = (v: number) => {
    const side = sin(T * (v - 0.18));
    return [15 * side, -4 - 5 * side ** 2];
  };
  const [x, y] = sweep(u);
  const ribbon = Array.from({ length: 19 }, (_, i) => sweep(Math.max(0, u - 0.012 * i)));
  polyline(c, ribbon, rose[2], 2.4, a * open * 0.66);
  polyline(c, ribbon, rose[0], 0.64, a * open);
  bent(c, x, y, 0.045 * x, 0.21 + 0.1 * (x / 15) ** 2, () => fan(c, a * open, u * 5));
  sparkStar(c, x, y, 2.2, rose[0], open * a);
  for (const d of [-1, 1]) {
    const v = phase(u, d < 0 ? 0.09 : 0.42, d < 0 ? 0.6 : 0.94);
    if (v > 0 && v < 1) bloom(c, d * (15 + 31 * v), -7 - 16 * sin(PI * v), 3.6, 4 * v, a * sin(PI * v));
  }
}

function wish(c: Ctx, p: Pose, u: number, a: number) {
  for (let i = 0; i < 2 + p.rank; i++) {
    const v = phase(u, 0.08 + i * 0.05, 0.79 + i * 0.04);
    if (!v || v === 1) continue;
    const x = (i % 2 ? -1 : 1) * (22 + i * 8 + 4 * sin(6 * v + i));
    const y = -4 - 32 * v;
    const light = a * pulse(v, 0, 0.19, 0.68, 1);
    bent(c, x, y, 0.12 * sin(i + p.t * 3), 1.12 - 0.095 * i, () => {
      haze(c, 0, 0, 11, 12, inks.amber[20], 0.47 * light);
      ellipse(c, 0, 0, 3.4, 4.3, fade(c, 0, -4, 0, 4, [rose[3], rose[0], rose[2]]), light);
      for (const d of [-1, 1]) seg(c, -1.9, d * 3.7, 1.9, d * 3.7, rose[4], 0.8, light);
      seg(c, 0, 4, 0, 6, rose[1], 0.65, light);
      dot(c, 0, 0.5, 1.15, rose[0], light);
    });
    oval(c, x, -1.3, 1 + v * 9, 0.9, rose[1], light * (1 - v), 0.48);
  }
}

export function drawSakuraReply(c: Ctx, p: Pose, action: string, u: number, a: number, front: boolean) {
  if (action === 'petals' && front) petals(c, u, a);
  if (action === 'fan' && front) dance(c, u, a);
  if (action === 'wish' && !front) wish(c, p, u, a);
}
