import type { Pose } from './actors';
import {
  type Ctx, arc, bent, cos, dot, ellipse, fade, heart, lacquer, oval, phase, PI, pulse, seg, sin, T,
} from './brush.ts';
import { inks } from './inks.ts';
import { bloom, bolt } from './motifs.ts';

const rings = [0.1, 0.48];
const tracks = [0.18, 0.38, 0.58];
const sniff = (u: number) => pulse(u, 0.23, 0.32, 0.33, 0.4) + pulse(u, 0.42, 0.52, 0.54, 0.64);
const nod = (u: number) => pulse(u, 0.31, 0.57, 0.66, 0.74);

export function poseThinkingPikachu(p: Pose, action: string, u: number, a: number) {
  if (action === 'listen') {
    // The ear nearest the bell perks up first. The other follows a beat later.
    const perk = (v: number) => pulse(v, 0.1, 0.17, 0.26, 0.42) + pulse(v, 0.48, 0.54, 0.67, 0.82);
    const near = a * perk(u), far = a * perk(u - 0.088);
    p.earLift = [0.69 * near, 0.52 * far - 0.29 * near];
    p.look += 1.55 * near;
    p.tilt += 2.7 * near - 1.46 * far;
    p.tailSwing = -0.34 * far;
    p.blink = Math.max(p.blink, a * pulse(u, 0.39, 0.41, 0.43, 0.46));
  } else if (action === 'sniff') {
    const lean = a * pulse(u, 0.06, 0.29, 0.57, 0.81), breath = a * sniff(u);
    p.look += 1.48 * lean;
    p.tilt += 2.55 * lean + 1.15 * breath;
    p.headDip = 8 * lean - 7 * breath;
    p.land += 0.39 * lean - 0.24 * breath;
    p.earLift = [-0.38 * lean, 0.32 * breath];
    p.blink = Math.max(p.blink, a * pulse(u, 0.27, 0.34, 0.64, 0.71));
    p.yawn = Math.max(p.yawn, a * 0.56 * pulse(u, 0.55, 0.67, 0.75, 0.88));
    p.tailSwing = lean * 0.19 * sin(u * 31);
  } else if (action === 'doze') {
    const dip = a * nod(u), startle = a * pulse(u, 0.67, 0.75, 0.77, 0.91);
    const yawn = a * pulse(u, 0.09, 0.26, 0.33, 0.47);
    p.yawn = Math.max(p.yawn, yawn);
    p.blink = Math.max(p.blink, a * pulse(u, 0.07, 0.24, 0.66, 0.73));
    p.headDip = 19 * dip - 7 * yawn - 5 * startle;
    p.land += 0.76 * dip;
    p.tilt += 3.6 * dip - 1.7 * startle;
    p.earLift = [0.51 * startle - 0.75 * dip, 0.36 * startle - 0.67 * a * nod(u - 0.046)];
    p.tailSwing = -0.7 * dip + 0.25 * startle;
  } else if (action === 'count') {
    const follow = a * pulse(u, 0.04, 0.16, 0.75, 0.94);
    p.look += follow * (0.68 + 1.2 * phase(u, 0.18, 0.68));
    p.tilt += 2.3 * follow;
    for (const at of tracks) {
      const tap = a * pulse(u - at, -0.08, 0.015, 0.042, 0.108);
      p.pointPaw = (p.pointPaw ?? 0) + 0.97 * tap;
      p.headDip = (p.headDip ?? 0) + 9 * tap;
      p.land += 0.31 * tap;
    }
    p.earLift = [-0.31 * follow, 0.23 * follow];
    p.blink = Math.max(p.blink, a * pulse(u, 0.73, 0.77, 0.81, 0.87));
  }
}

export function drawThinkingPikachu(c: Ctx, p: Pose, action: string, u: number, a: number, front: boolean) {
  if (!front) return;
  if (action === 'listen') {
    const swing = rings.reduce((sum, at) => sum + sin((u - at) * 38) * pulse(u - at, -0.06, 0, 0.07, 0.28), 0);
    bent(c, -32, -32, 0.54 * swing, 1, () => {
      oval(c, 0, 0, 0.95, 1.1, bolt[2], a, 0.7);
      dot(c, 0, 7.1, 1.15, bolt[3], a);
      lacquer(c, 'M-4 7Q-3 6 -3 4C-3 0 3 0 3 4Q3 6 4 7Q0 8 -4 7Z',
        fade(c, -3, 0, 3, 0, [bolt[2], bolt[0], bolt[2], inks.amber[11]]), a, bolt[3], 0.45);
      seg(c, -3.5, 6.4, 3.5, 6.4, bolt[0], 0.63, a);
    });
    for (const at of rings) {
      const v = phase(u - at, -0.02, 0.31);
      if (v > 0 && v < 1) bent(c, -32, -27, 0, 1, () => {
        for (const d of [0, PI]) arc(c, 5 + 7 * v, d - 0.59, d + 0.59, bolt[1], 1, a * sin(PI * v));
      });
    }
  } else if (action === 'sniff') {
    const lift = pulse(u, 0, 0.22, 0.73, 1);
    const x = -22 + 5 * lift + 1.65 * sniff(u), y = -5 - 8.6 * lift + 0.62 * sin(p.t * 4);
    seg(c, -22, -1, x, y, inks.honey[9], 0.84, a);
    ellipse(c, -23, -5, 3.3, 1.18, inks.honey[4], a, 0.66, inks.honey[14]);
    bloom(c, x, y, 4.8 * lift, 0.39 * lift, a);
    dot(c, x, y, 1.3 * lift, bolt[2], a);
    const v = phase(u, 0.53, 0.91);
    heart(c, -20 - 4 * v, -19 - 12 * v, 3.2, a * sin(PI * v));
  } else if (action === 'doze') {
    const grow = phase(u, 0.31, 0.66), pop = phase(u, 0.66, 0.77);
    const x = -11 - 7 * grow, y = -12 - 6 * grow;
    const opacity = a * grow * (1 - phase(u, 0.66, 0.69));
    dot(c, x, y, 5.1 * grow, inks.frost[2], 0.32 * opacity);
    oval(c, x, y, 5.1 * grow, 5.2 * grow, inks.frost[6], opacity, 0.66);
    dot(c, x - 2, y - 2, 1.1, inks.snow[2], opacity);
    for (let i = 0; i < 5; i++) {
      const angle = T * i / 5;
      dot(c, x + cos(angle) * (5 + pop * 5), y + sin(angle) * (5 + pop * 5), 0.95, inks.frost[5], a * sin(PI * pop));
    }
  } else if (action === 'count') {
    tracks.forEach((at, i) => {
      const stamp = a * pulse(u - at, 0, 0.043, 0.55 - i * 0.16, 0.72 - i * 0.16);
      if (!stamp) return;
      bent(c, -17 - i * 11, i === 1 ? -11 : -6, -1.34 + 0.22 * i, 0.66 + 0.34 * stamp, () => {
        ellipse(c, 0, 1, 2.7, 1.94, bolt[2], stamp, 0, bolt[0]);
        for (const d of [-1, 0, 1]) dot(c, d * 2.4, -2.8 + d * d, 1.11, bolt[0], stamp);
      });
    });
  }
}
