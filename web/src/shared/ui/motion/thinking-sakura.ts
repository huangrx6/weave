import type { Pose } from './actors';
import {
  type Ctx, bent, dot, ellipse, fade, fil, lacquer, petal, phase, PI, polyline,
  pulse, seg, sin, sparkStar, T,
} from './brush.ts';
import { inks } from './inks.ts';
import { bloom, rose } from './motifs.ts';

const unroll = (u: number) => pulse(u, 0.07, 0.3, 0.72, 0.94);
const wind = (u: number) => pulse(u, 0.08, 0.28, 0.37, 0.85) * sin(5 * PI * (u - 0.14));
const lift = (u: number) => pulse(u, 0.09, 0.33, 0.71, 0.9);
const blow = (u: number) => pulse(u, 0.32, 0.43, 0.47, 0.59);
const pen = (u: number) => phase(u, 0.17, 0.75);

export function poseThinkingSakura(p: Pose, action: string, u: number, a: number) {
  if (action === 'scroll') {
    // Scan from the inscription to the little painted landscape and back.
    const open = a * unroll(u);
    const scan = phase(u, 0.24, 0.45) - phase(u, 0.45, 0.51) + phase(u, 0.52, 0.72);
    p.look += (scan * 2 - 1) * 1.6 * open;
    p.tilt += (scan - 0.5) * 1.4 * open;
    p.headDip = open * (8 + 6 * phase(u, 0.45, 0.51));
    p.blink = Math.max(p.blink, a * pulse(u, 0.435, 0.458, 0.472, 0.5));
    p.wingFold = -0.19 * open;
  } else if (action === 'ink') {
    const lean = a * pulse(u, 0.06, 0.29, 0.71, 0.93);
    const dab = lean * sin(pen(u) * T * 3);
    p.tilt += 1.51 * lean + dab * 0.27;
    p.look += (1.8 - pen(u)) * lean;
    p.headDip = 11 * lean + 5 * dab;
    p.land += 0.21 * lean + 0.09 * dab;
    p.wingFold = 0.23 * lean;
    p.blink = Math.max(p.blink, a * pulse(u, 0.76, 0.79, 0.82, 0.86));
  } else if (action === 'bell') {
    const listen = a * pulse(u, 0.16, 0.33, 0.62, 0.91);
    p.look -= 1.9 * listen;
    p.tilt -= (1.6 + 0.58 * wind(u)) * listen;
    p.wingFold = -0.29 * a * wind(u - 0.04);
    p.blink = Math.max(p.blink, a * pulse(u, 0.42, 0.51, 0.63, 0.71));
  } else if (action === 'tea') {
    const sip = a * pulse(u, 0.53, 0.62, 0.68, 0.79);
    p.headDip = a * 9 * lift(u) - 14 * sip;
    p.tilt += 0.76 * a * blow(u) - 0.51 * sip;
    p.wingFold = a * 0.22 * lift(u);
    p.blink = Math.max(p.blink, a * pulse(u, 0.33, 0.42, 0.73, 0.83));
    p.land += 0.25 * a * pulse(u, 0.72, 0.81, 0.84, 0.92);
  }
}

function scroll(c: Ctx, u: number, a: number) {
  const open = unroll(u);
  const w = 2 + 10.8 * open;
  bent(c, 0, -6.5 - 1.35 * open, 0.04 * sin(T * u), 1, () => {
    c.fillStyle = fade(c, -w, 0, w, 0, [inks.amber[18], rose[0], inks.honey[16], inks.amber[18]]);
    c.globalAlpha = a;
    c.fillRect(-w, -4.1, w * 2, 8.2);
    for (const d of [-1, 1]) {
      seg(c, -w, 3.5 * d, w, 3.5 * d, rose[2], 0.48, a);
      seg(c, w * d, -5.6, w * d, 5.6, rose[4], 2, a);
      seg(c, w * d, -4.4, w * d, 4.4, inks.cherry[19], 1.6, a);
      for (const k of [-1, 1]) dot(c, w * d, 5.5 * k, 1, inks.honey[9], a);
      ellipse(c, d * (w - 0.3), 1, 1.2, 1.7, inks.coral[25], a, 0.32 * d, inks.cherry[17]);
    }
    const mark = a * phase(open, 0.65, 1);
    dot(c, -0.36 * w, -1.1, 1.5, inks.cherry[19], mark);
    lacquer(c, 'M-7 2L-3 -.8L-1 1L2 -2L5 2Z', inks.rose[17], mark * 0.8);
    fil(c, 'M-6 2L-3 1L-1 2L2 0L4 2', rose[0], 0.55, mark);
    for (let i = 0; i < 2; i++) {
      const x = w * (0.66 - i * 0.15);
      seg(c, x, -2, x, 1.8 - i * 1.6, inks.rose[5], 0.73, mark);
    }
    bloom(c, -0.7 * w, 0, 2.3, 0.2, mark);
  });
}

// The nib and the flowering branch share the same curve, including on interruption.
function ink(c: Ctx, u: number, a: number) {
  const v = pen(u);
  const point = (t: number) => [-35 + 24 * t, -6.5 - 3.7 * t - 1.8 * sin(T * t)];
  const [x, y] = point(v);
  bent(c, -23, -8, -0.1, 1, () => {
    lacquer(c, 'M-15 -5L15 -5L14 5Q-2 4 -14 5Z',
      fade(c, -15, 0, 15, 0, [inks.honey[14], rose[0], inks.coral[24]]), a, rose[3], 0.55);
    seg(c, -14, 3.7, 13, 3.7, inks.amber[18], 0.48, a);
  });
  polyline(c, Array.from({ length: 25 }, (_, i) => point(v * i / 24)), inks.rose[5], 0.9, a);
  for (const t of [0.17, 0.47, 0.81]) {
    const [px, py] = point(t);
    const flower = phase(v, t, t + 0.12);
    if (flower) bloom(c, px, py, 2.5 * flower, t, a);
  }
  bent(c, x, y - 6 * (1 - pulse(u, 0.06, 0.17, 0.75, 0.87)), 0.49 + 0.18 * sin(3 * T * v), 1, () => {
    seg(c, 0, -4, 0, -15, rose[4], 1.8, a);
    seg(c, 0, -4, 0, -6, inks.honey[8], 1.85, a);
    lacquer(c, 'M0 0Q-3 -4 0 -4Q2 -4 0 0', inks.lilac[1], a, inks.amber[18], 0.45);
    dot(c, 0, -15, 1, rose[2], a);
  });
}

function bell(c: Ctx, u: number, a: number) {
  const swing = wind(u);
  bent(c, 24, -39 + 6 * (1 - a), 0.24 * swing, 1, () => {
    seg(c, 0, -1, 0, 10, inks.amber[21], 0.7, a);
    bloom(c, 0, 2, 3.3, 0.2 + swing * 0.4, a);
    lacquer(c, 'M-6 14Q-6 5 0 5Q6 5 6 14Q0 16 -6 14Z',
      fade(c, 0, 5, 0, 14, [rose[0], rose[1], rose[2]]), a, inks.cherry[17], 0.5);
    fil(c, 'M-3 10Q-3 8 -1 8M-5 13Q0 15 5 13', inks.honey[18], 0.92, a);
    bent(c, 0, 14, 0.57 * wind(u - 0.06), 1, () => {
      seg(c, 0, 0, 0, 5, inks.honey[11], 0.58, a);
      dot(c, 0, 1.2, 1.35, inks.honey[7], a);
      lacquer(c, 'M-2 4H2L3 14L-1 15Z', rose[3], a, rose[0], 0.45);
      bloom(c, 0.44, 9, 1.6, 0, a);
    });
  });
  for (const t of [0.2, 0.41]) {
    const f = phase(u, t, t + 0.37);
    if (f > 0 && f < 1) {
      petal(c, 30 + 24 * f, -26 - 7 * sin(PI * f) + 9 * f, 2.7, T * f, a * sin(PI * f));
      sparkStar(c, 33 + 9 * f, -28 + 6 * f, 3, rose[0], a * sin(PI * f));
    }
  }
}

function tea(c: Ctx, u: number, a: number) {
  const sip = pulse(u, 0.53, 0.62, 0.68, 0.79);
  const y = -6.8 - 4.5 * lift(u) - 1.9 * sip;
  for (const d of [-1, 1]) {
    const steam = Array.from({ length: 14 }, (_, i) => {
      const v = i / 13;
      const drift = 1.6 * sin(9 * v - u * 18 + d);
      return [d * 1.4 + drift + v * (7 + 9 * blow(u)), y - 2 - 6 * v + d * v + 0.6 * drift];
    });
    polyline(c, steam, rose[0], 0.78, 0.56 * a * (1 - sip));
  }
  bent(c, 0, y, -0.19 * sip, 1, () => {
    lacquer(c, 'M-5 -2Q-5 3 -1.8 3V4H1.8V3Q5 3 5 -2Z',
      fade(c, -5, 0, 5, 0, [inks.cherry[25], rose[0], rose[1]]), a, inks.cherry[17], 0.62);
    ellipse(c, 0, -2, 4.9, 1.31 - sip * 0.7, inks.amber[5], a, 0, inks.honey[16]);
    bloom(c, 0, 0.8, 1.8, 0, a);
    for (const d of [-1, 1]) ellipse(c, 4.3 * d, 1, 1.23, 1.55, inks.coral[25], a, 0.4 * d, inks.cherry[17]);
  });
}

export function drawThinkingSakura(c: Ctx, _p: Pose, action: string, u: number, a: number, front: boolean) {
  if (!front) return;
  if (action === 'scroll') scroll(c, u, a);
  else if (action === 'ink') ink(c, u, a);
  else if (action === 'bell') bell(c, u, a);
  else if (action === 'tea') tea(c, u, a);
}
