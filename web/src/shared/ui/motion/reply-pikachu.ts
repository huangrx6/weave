import type { Pose } from './actors';
import {
  type Ctx, bent, cos, ease, ellipse, fade, haze, lacquer, phase, PI, pulse, sat, seg, sin, sparkStar,
} from './brush.ts';
import { inks } from './inks.ts';
import { bolt, ray } from './motifs.ts';

const nibble = (u: number) => pulse(u, 0.38, 0.47, 0.49, 0.56) + pulse(u, 0.57, 0.66, 0.68, 0.74);
const windup = (u: number) => pulse(u, 0.06, 0.33, 0.36, 0.46);
const strike = 0.46;
const touch = 0.51;

export function posePikachu(p: Pose, action: string, u: number, a: number) {
  if (action === 'apple') {
    const bite = nibble(u), watch = 1 - phase(u, 0.15, 0.32);
    p.look += a * watch;
    p.tilt += a * (2.5 * watch - 1.4 * bite);
    p.holdFruit = a * (0.68 * pulse(u, 0.16, 0.28, 0.68, 0.79) + 0.32 * bite);
    p.land += a * (0.65 * pulse(u, 0.25, 0.31, 0.33, 0.39) + 0.3 * bite);
    p.yawn = Math.max(p.yawn, a * nibble(u + 0.04));
    p.blink = Math.max(p.blink, a * bite);
    p.pet = Math.max(p.pet, a * pulse(u, 0.72, 0.8, 0.86, 0.97));
  } else if (action === 'tail') {
    const charge = windup(u), tap = pulse(u, 0.37, strike, 0.49, 0.63);
    p.load = Math.max(p.load, charge * a * 0.82);
    p.tailSwing = a * (0.41 * charge - 1.16 * tap + 0.22 * pulse(u, 0.52, 0.65, 0.67, 0.83));
    p.land += a * (0.34 * charge + 0.89 * pulse(u, 0.41, strike, 0.5, 0.59));
    p.tilt += a * (2.1 * charge - 2.8 * tap);
    p.blink = Math.max(p.blink, a * pulse(u, 0.42, strike, 0.49, 0.54));
    p.yawn = Math.max(p.yawn, a * pulse(u, 0.43, 0.51, 0.58, 0.68));
  } else if (action === 'chase') {
    const hop = pulse(u, 0.39, touch, 0.52, 0.64);
    p.look -= a * pulse(u, 0, 0.14, 0.71, 0.92);
    p.tilt += a * (-3.3 * pulse(u, 0.05, 0.21, 0.27, 0.46) + 1.9 * sin(15 * u) * hop);
    p.land += a * (0.88 * pulse(u, 0.24, 0.35, 0.37, 0.45) + 0.8 * pulse(u, 0.58, 0.65, 0.67, 0.76));
    p.reach = a * hop;
    p.yawn = Math.max(p.yawn, a * hop);
    p.blink = Math.max(p.blink, a * pulse(u, 0.49, 0.52, 0.55, 0.59));
    p.tailSwing = a * (0.24 * hop - 0.42 * pulse(u, 0.57, 0.68, 0.7, 0.83));
  }
}

export function drawPikachuReply(c: Ctx, p: Pose, action: string, u: number, a: number, front: boolean) {
  if (action === 'apple' && front) {
    // The fruit drops into both paws, then gets smaller on each bite.
    const fall = sat(u / 0.3), bite = nibble(u);
    const size = 1 - 0.31 * phase(u, 0.48, 0.53) - 0.69 * phase(u, 0.66, 0.72);
    if (!size) return;
    // Keep the falling arc clear of the eyes, curving inward at paw height.
    const x = -32 * (1 - fall ** 3), y = -31 + 23 * fall * fall - 3.9 * bite;
    bent(c, x, y, (fall - 1) * 1.4 - 0.24 * bite, size, () => {
      seg(c, 0, -2, -0.85, -5.1, inks.coral[0], 0.74, a);
      ellipse(c, 1.2, -4.5, 1.85, 0.81, inks.honey[5], a, -0.47, inks.amber[1]);
      lacquer(c, 'M0 -3C-6 -5.3 -5.3 2.4 -2 3.6Q0 3 1.6 3.6C5.1 3 6 -5.4 0 -3Z',
        fade(c, -1, -3, 1, 4, [inks.red[8], inks.red[2], inks.rose[9]]), a, inks.cherry[0], 0.37);
      ellipse(c, -2.2, -1.4, 0.55, 1.04, inks.honey[18], a, 0.53);
    });
    for (const d of [-1, 1]) {
      ellipse(c, d * 3.5 * size, y + 1.1, 1.49, 1.14, inks.lemon[3],
        a * pulse(u, 0.27, 0.32, 0.66, 0.71), -d * 0.76, inks.amber[1]);
    }
  } else if (action === 'tail' && !front) {
    const charge = a * windup(u);
    haze(c, 12, -18, 13, 16, bolt[2], 0.73 * charge);
    ray(c, p.t, 9, -15, 16, -27, 2.8, bolt, charge, 0.6);
    const hit = a * pulse(u, 0.43, strike, 0.49, 0.62);
    haze(c, 24, -2, 17, 7, bolt[1], hit);
    sparkStar(c, 24, -3, 7, bolt[0], hit);
    for (const d of [-1, 1]) {
      const v = phase(u, strike, 0.89), end = 24 + (d * 78 - 24) * v;
      const intensity = a * pulse(v, 0, 0.12, 0.63, 1);
      ray(c, p.t, 24, -1, end, -3, 2.6, bolt, intensity, 0.65, d, false);
      sparkStar(c, end, -3, 3 + p.rank * 0.4, bolt[0], intensity);
    }
  } else if (action === 'chase' && front) {
    const travel = phase(u, 0.04, touch), pop = phase(u, touch, 0.86);
    const x = 60 - 48 * travel, y = -16 - 15 * travel - 7 * sin(travel * PI * 2);
    const light = a * (1 - phase(u, touch, 0.57));
    haze(c, x, y, 9, 9, bolt[2], 0.74 * light);
    bent(c, x, y, u * 7, 1, () => sparkStar(c, 0, 0, 4.8 + sin(19 * u), bolt[1], light));
    for (let i = 0; i < 5; i++) {
      const angle = i * PI * 0.4, r = 15 * ease(pop);
      sparkStar(c, x + r * cos(angle), y + r * 0.52 * sin(angle) + 12 * pop ** 2,
        2.3 - pop, i % 2 ? inks.frost[2] : bolt[0], a * sin(PI * pop));
    }
  }
}
