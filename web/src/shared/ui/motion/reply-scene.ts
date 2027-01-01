import type { Frame } from './animation';
import type { Pose } from './actors';
import {
  type Ctx, abs, bent, cos, dot, ease, facet, fade, frac, haze, oval, petal,
  PI, polyline, pulse, rnd, sat, seg, sin, sparkStar,
} from './brush';
import { inks } from './inks';
import { bloom, bolt, crane, fan, frost, purple, ray, red, rose, sphere, voltage } from './motifs';
import { drawSakuraReply } from './reply-sakura';
import { drawPikachuReply } from './reply-pikachu';
import { drawGojoReply } from './reply-gojo';
import { drawThinkingSakura } from './thinking-sakura';
import { drawThinkingPikachu } from './thinking-pikachu';
import { drawThinkingGojo } from './thinking-gojo';

const drawRoutine = { sakura: drawSakuraReply, pikachu: drawPikachuReply, gojo: drawGojoReply };
const drawThought = { sakura: drawThinkingSakura, pikachu: drawThinkingPikachu, gojo: drawThinkingGojo };

// Fixed scenery belongs to the landscape, never to the actor's facing direction.
export function replyBackdrop(c: Ctx, m: Frame, w: number, ground: number) {
  const a = m.reply.visible;
  if (!a || m.choice !== 'sakura' || m.level < 3) return;
  const r = Math.min(w * 0.062, 10.7);
  const x = w * 0.32, y = ground - 28 + 9 * (1 - a);
  haze(c, x, y, r * 2.2, r * 2.2, inks.amber[20], 0.27 * a);
  dot(c, x, y, r, fade(c, x, y - r, x, y + r, [rose[0], inks.coral[21], rose[2]]), a * 0.91);
  for (let i = 1; i <= 2; i++) oval(c, x, y, r + i * 1.4, r + i * 1.4, inks.amber[18], 0.54 * a / i, 0.45);
  for (let i = 0; i < 4; i++) {
    const dx = 2 * sin(m.time + i * 1.4);
    seg(c, x - r + dx, y + i * 1.7, x + r + dx, y + i * 1.7, rose[0], 0.55, 0.66 * a);
  }
}

// Draw in a 174 × 44 stage with the origin at the centre of the input edge.
// Small props travel into the landscape while the actor remains readable.
export function replyScene(c: Ctx, m: Frame, p: Pose, w: number, y: number, front: boolean) {
  const { reply, time: t, level, choice } = m;
  const weight = reply.visible * (1 - p.run) * (1 - p.nap);
  if (!p.replying || weight < 0.005) return;
  const { action, progress, amount, side, signature, thought, thoughtAmount } = reply;
  c.save();
  c.translate(w / 2, y);
  c.scale(w / 174, 1);
  if (thoughtAmount) drawThought[choice](c, p, thought.action, thought.progress, weight * thoughtAmount, front);
  if (!reply.writing) {
    c.restore();
    return;
  }
  const { flight, focus, release } = reply.beat();
  const writing = signature ? amount : 0;
  const alpha = weight * reply.ambient;
  const charge = writing * focus + (1 - writing) * (0.42 + 0.26 * sin(t * 2.5));
  const a = alpha * writing;
  if (!signature && amount) drawRoutine[choice](c, p, action, progress, weight * amount, front);
  if (alpha < 0.005) {
    c.restore();
    return;
  }
  if (choice === 'sakura') {
    if (!front) {
      if (level >= 2) bent(c, 0, -4, 0.06 * sin(t * 2), 0.5 + 0.14 * charge, () => fan(c, alpha * 0.8, t));
      for (let i = 0; i < 3 + level; i++) {
        const u = frac(t * 0.13 + rnd(i + 4));
        petal(c, 68 - 137 * u, -36 + rnd(i) * 9 + u * 22 + 4 * sin(u * 11 + i),
          1.3 + rnd(i), t * 2 + i, 0.89 * alpha * sin(PI * u));
      }
    } else {
      // Fold two halves at the hands, then let the bird follow a rising arc.
      const fold = (1 - writing) * 0.65 + writing * pulse(flight, -0.78, -0.4, -0.11, 0.22);
      const paper = 3 + 1.5 * charge;
      const foldY = -7 - 1.8 * charge;
      haze(c, 0, foldY, 10, 7, rose[0], fold * alpha * 0.64);
      for (const d of [-1, 1]) {
        facet(c, [[0, foldY + 2], [d * paper, foldY - charge * 3], [0, foldY - 2.6]],
          d > 0 ? rose[0] : rose[2], alpha * fold);
      }
      const count = level === 4 ? 3 : level >= 2 ? 2 : 1;
      for (let i = 0; i < count; i++) {
        const age = flight - i * 0.32;
        const opacity = a * pulse(age, -0.14, 0.14, 2.02, 2.55);
        if (opacity < 0.01) continue;
        const pos = (u: number) => [
          side * (13 + u * (59 - i * 6)),
          -14 - (16 - i * 4) * sin(PI * u) - 4 * u + 2.6 * sin(2 * PI * u + i),
        ];
        const u = sat(age / 2.55);
        const [x, yy] = pos(u);
        const trail = Array.from({ length: 11 }, (_, j) => pos(Math.max(0, u - j * 0.029)));
        polyline(c, trail, rose[2], 1.6, opacity * 0.32);
        polyline(c, trail, rose[0], 0.54, opacity * 0.86);
        crane(c, t + i, x, yy, (i ? 0.79 : 1.29) * (0.54 + 0.46 * ease(age / 0.3)), opacity, side, -side * 0.3 * cos(u * PI));
        sparkStar(c, trail[6][0], trail[6][1], 1.55, rose[0], opacity);
      }
      const flower = a * pulse(flight, 1.97, 2.36, 2.59, 3.18);
      if (flower) bloom(c, side * 66, -22, 4.3 * flower, 0.55 * flight, flower);
    }
  } else if (choice === 'pikachu') {
    if (!front) {
      const glow = alpha * (0.24 + charge * 0.56);
      haze(c, 0, -9, 30, 17, bolt[2], glow);
      for (const d of [-1, 1]) {
        ray(c, t, d * 6, -13, d * (15 + charge * 12), -15 - 6 * sin(t * 3 + d), 2, bolt, glow, 0.51, d);
      }
    } else {
      const throwTime = sat(flight / 1.6);
      const spin = (u: number) => [side * (10 + 57 * u), -13 + 9 * u - 20 * abs(sin(u * 1.85 * PI)) * (1 - 0.52 * u)];
      const [x, yy] = spin(throwTime);
      const ball = a * pulse(flight, -1, -0.28, 1.25, 1.62);
      if (ball) {
        for (let i = 1; i <= 3; i++) {
          const [xx, y0] = spin(sat(throwTime - i * 0.045));
          sparkStar(c, xx, y0, 3.1 - 0.58 * i, bolt[0], ball * release);
        }
        sphere(c, t, x, yy, (3.3 + level * 0.56) * ball, bolt, ball);
      }
      const flare = a * pulse(flight, 1.25, 1.6, 1.78, 2.34);
      if (flare) {
        ray(c, t, side * 66, -10, side * 49, -25, 3.6, bolt, flare, 0.78);
        voltage(c, side * 49, -25, 6.3, bolt, flare, side * 0.25);
      }
    }
  } else if (front) {
    // Converging blue and red lights change depth as they orbit the raised hand.
    const color = level === 4 ? purple : level === 3 ? red : frost;
    const pull = writing * pulse(flight, -1.58, -0.02, 0.75, 2.68);
    const cx = -25 - 8 * pull, cy = -20 + 1.8 * sin(1.9 * t);
    const angle = 1.85 * t + 2.7 * pull;
    const radius = 13.5 * (1 - pull);
    for (const d of [-1, 1]) {
      const col = d === 1 && level >= 3 ? red : frost;
      const orbit = (u: number) => [cx + d * radius * cos(u), cy + d * radius * 0.68 * sin(u)];
      const trail = Array.from({ length: 14 }, (_, j) => orbit(angle - 0.12 * j));
      polyline(c, trail, col[1], 0.82, alpha * 0.77);
      sphere(c, t, trail[0][0], trail[0][1], (2.75 + d * sin(angle)) * (1 - pull), col, alpha);
    }
    sphere(c, t, cx, cy, (3.2 + 0.85 * level) * pull, color, alpha, level === 4);
    for (let j = 0; j < 3; j++) {
      const u = sat((flight - 0.21 * j) / 1.65);
      if (!u || u === 1) continue;
      oval(c, cx - 36 * u, cy, 1 + u * 5, 5 + u * 13, color[1], a * sin(PI * u), 0.8);
    }
    sparkStar(c, -5 - 3 * release, -19, 1.45 + 2.6 * charge, color[0], alpha);
  }
  c.restore();
}
