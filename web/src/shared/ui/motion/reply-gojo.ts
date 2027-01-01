import type { Pose } from './actors';
import {
  type Ctx, bent, cos, dot, ellipse, fade, haze, mix, oval, phase, pulse, rnd, seg, sin, sparkStar, T, wave,
} from './brush.ts';
import { inks } from './inks.ts';
import { frost, gem, purple } from './motifs.ts';

export function poseGojo(p: Pose, action: string, u: number, a: number) {
  if (action === 'blindfold') {
    const lift = pulse(u, 0.14, 0.33, 0.69, 0.88);
    p.uncover = a * lift;
    // The blindfold rests on the face for a beat before the hand lifts it.
    p.up *= 1 - Math.min(1, a + 2 * p.uncover);
    p.look += p.uncover * (1.1 + 0.85 * sin(13 * u));
    p.tilt += p.uncover * sin(9 * u);
    p.blink = Math.max(p.blink, a * pulse(u, 0.53, 0.55, 0.565, 0.595));
  } else if (action === 'infinity') {
    const stop = a * pulse(u, 0.13, 0.34, 0.54, 0.64);
    p.fire = Math.max(p.fire, a * 0.88 * pulse(u, 0.53, 0.64, 0.73, 0.88));
    p.up = Math.max(p.up, Math.min(1, p.fire * 3));
    p.load = Math.max(p.load, 0.24 * stop);
    p.tilt += 0.9 * stop - 1.3 * p.fire;
    p.land += 0.37 * stop + a * 0.28 * pulse(u, 0.77, 0.81, 0.83, 0.9);
  } else if (action === 'domain') {
    const seal = a * pulse(u, 0.06, 0.22, 0.28, 0.49);
    p.up = mix(p.up, 1, a);
    p.blink = Math.max(p.blink, seal);
    p.land += 0.33 * seal;
    p.load = Math.max(p.load, 0.25 * seal);
    p.look -= 1.45 * a * pulse(u, 0.28, 0.44, 0.58, 0.83);
  }
}

function butterfly(c: Ctx, p: Pose, u: number, a: number) {
  // The butterfly slows and folds its wings just as the eye opens.
  const visit = pulse(u, 0, 0.42, 0.62, 1);
  const x = -65 + 49 * visit + 2.1 * sin(23 * u);
  const y = -12 - 17 * phase(u, 0, 0.32) + 6 * visit + 2.6 * sin(17 * u);
  const span = 0.24 + 0.76 * wave(p.t * 18 + 3 * u);
  const glint = a * pulse(u, 0.32, 0.39, 0.41, 0.53) * (1 - p.blink);
  haze(c, -3, -25, 8, 3, frost[1], glint);
  sparkStar(c, -3, -25, 2.4, frost[0], glint);
  haze(c, x, y, 11, 9, frost[2], 0.58 * a);
  bent(c, x, y, 0.48 * cos(19 * u), 0.95 + 0.06 * p.rank, () => {
    for (const d of [-1, 1]) {
      ellipse(c, d * 2.6 * span, -1.65, 3.3 * span, 1.55, frost[1], a, -0.67 * d, frost[0]);
      ellipse(c, d * 1.9 * span, 1.6, 2.2 * span, 1.3, purple[1], a, 0.74 * d);
      dot(c, d * 3.3 * span, -2.4, 0.65, frost[0], a);
    }
    seg(c, 0, -1.25, 0, 2.4, frost[0], 0.8, a);
  });
  for (let i = 0; i < 5; i++) {
    sparkStar(c, x - i * 3.8, y + 5 + 2 * sin(i + p.t), 1.35, frost[0], a * wave(i * 4 + p.t * 4));
  }
}

function infinity(c: Ctx, p: Pose, u: number, a: number) {
  const release = phase(u, 0.58, 0.88);
  const stop = a * pulse(u, 0.13, 0.32, 0.58, 0.88);
  const edge = -17 - 43 * release;
  haze(c, edge, -19, 8, 20, frost[1], stop * 0.57);
  for (let i = 0; i < 3; i++) {
    oval(c, edge - i * 2.6, -19, 3 + 1.4 * release, 15 - i, frost[i], stop / (1 + i), 0.68);
  }
  // Each shard brakes at a slightly different distance from the barrier.
  const count = 6 + p.rank;
  for (let i = 0; i < count; i++) {
    const travel = phase(u, 0.14 * rnd(i), 0.31 + 0.13 * rnd(i + 3));
    const depth = rnd(9 + i);
    const x = mix(-82, -22 - 17 * depth, travel) - 51 * release;
    const y = -32 + (26 * i) / (count - 1) + sin(p.t * 2 + i);
    const opacity = a * pulse(u, 0, 0.22, 0.68, 0.91);
    seg(c, x, y, x + 15 * (release - 1 + travel), y, frost[1], 0.74, 0.7 * opacity);
    gem(c, x, y, 1.7 + depth, i % 3 ? frost : purple, opacity, i + travel * 2 + release * 6 + 0.2 * sin(p.t));
  }
}

function domain(c: Ctx, p: Pose, u: number, a: number) {
  const open = pulse(u, 0.19, 0.48, 0.64, 0.95);
  const sky = a * open;
  if (!sky) return;
  haze(c, 0, -17, 86 * open, 28, inks.indigo[0], sky);
  const belt = fade(c, -60, 0, 60, 0, [frost[2], purple[0], purple[2]]);
  for (let i = 0; i < 3; i++) {
    oval(c, 0, -4, (56 - i * 11) * open, 3.5 - 0.67 * i, belt, sky * (0.88 - i * 0.23), 0.66);
  }
  for (let i = 0; i < 32 + p.rank * 6; i++) {
    const angle = rnd(i) * T + u * (1 + rnd(i + 1));
    const x = cos(angle) * (22 + 52 * rnd(i + 11)) * open;
    const y = -20 + sin(angle) * 12 - 0.1 * x + 6 * (rnd(i + 7) - 0.5);
    sparkStar(c, x, y, i % 6 ? 0.83 : 2, i % 2 ? frost[1] : purple[0], sky * wave(p.t * 4 + i));
  }
  bent(c, 32 * open, -23, -0.24, open, () => {
    haze(c, 0, 0, 19, 17, purple[2], sky);
    oval(c, 0, 0, 8.4, 8.4, purple[1], sky, 1.6);
    dot(c, 0, 0, 8, inks.indigo[0], sky);
    oval(c, 0, 0, 16, 1.9, frost[1], sky, 0.61);
    sparkStar(c, 8 * cos(T * u), 8 * sin(T * u), 3.3, frost[0], sky);
  });
}

export function drawGojoReply(c: Ctx, p: Pose, action: string, u: number, a: number, front: boolean) {
  if (action === 'blindfold' && front) butterfly(c, p, u, a);
  if (action === 'infinity' && front) infinity(c, p, u, a);
  if (action === 'domain') {
    if (!front) domain(c, p, u, a);
    else sparkStar(c, -4, -20, 3.6, frost[0], a * pulse(u, 0.14, 0.26, 0.29, 0.51));
  }
}
