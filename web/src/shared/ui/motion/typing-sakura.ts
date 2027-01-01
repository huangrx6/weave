import type { Pose } from './actors';
import type { TypingMotion } from './typing-motion';
import {
  type Ctx, bent, dot, ellipse, facet, fade, fil, heart, lacquer, petal, phase, pulse, sin, sparkStar, wave,
} from './brush.ts';
import { inks } from './inks.ts';
import { bloom, rose } from './motifs.ts';

function bounce(m: TypingMotion) {
  // Give the rabbit time on the ground between hops.
  return m.fast * wave(m.cycle * 0.72 - 0.45) ** 1.6 + 0.52 * m.beat;
}

export function poseTypingSakura(p: Pose, m: TypingMotion, a: number) {
  const follow = m.fast * wave(m.cycle * 0.36);
  const curious = m.pause * pulse(m.rest, 0, 0.4, 1.5, 2.9);
  const fold = m.erase + m.paste;
  p.look += a * (0.78 + 0.52 * m.beat + 0.64 * follow + 1.28 * curious - 0.92 * m.resume);
  p.tilt += a * (0.39 * m.beat + 0.35 * follow + 1.87 * curious - 1.05 * m.resume - 0.86 * m.erase);
  p.wingFold = a * (0.1 * m.beat - m.fast * (0.12 + 0.13 * wave(m.cycle * 0.72)) - 0.31 * m.resume + 0.18 * fold);
  p.headDip = a * (5 * m.beat + 4 * follow + 6 * curious + 9 * fold - 9 * m.resume);
  p.land += a * (0.13 * m.beat + 0.24 * m.paste);
  p.blink = Math.max(p.blink, a * m.resume, a * m.pause * pulse(m.rest, 0.55, 0.63, 0.71, 0.84));
}

// The little rabbit folds flat on backspace. Its ears lag a beat behind the jump.
function paperRabbit(c: Ctx, m: TypingMotion, a: number) {
  const gaze = m.pause * (1 - phase(m.rest, 1.6, 3.2));
  const hop = bounce(m);
  const x = -21 - 5 * m.fast + 2.7 * gaze + 3 * m.paste;
  const y = -3.5 - 5.2 * hop - 7 * m.resume;
  const fold = m.erase;
  ellipse(c, x, -1, 5 - hop, 0.93, rose[4], a * (0.45 - 0.29 * hop));
  bent(c, x, y, 0.09 * m.beat - 0.19 * gaze - 0.21 * m.resume, 1, () => {
    c.scale(1 + 0.16 * fold, 1 - 0.49 * fold);
    const white = inks.honey[19];
    const shade = fade(c, -6, -6, 5, 2, [white, rose[1], inks.cherry[25]]);
    facet(c, [[-4, -1], [-8.8, -4], [-7, 0]], white, a);
    lacquer(c, 'M-7 1L-4 -5L1 -6L5 2H-5Z', shade, a, inks.cherry[17], 0.46);
    facet(c, [[-6, 1], [-1, -2], [2, 2]], white, a);
    const angle = -0.43 - 0.4 * m.fast * wave(m.cycle * 0.72 - 1.1) + 0.34 * gaze - 0.92 * fold;
    for (const d of [-1, 1]) {
      bent(c, 2 + d, -6, angle + d * 0.36, 1, () => {
        lacquer(c, 'M-1.8 1L-1 -5L1 -8L1.4 -3L1 0Z', white, a, inks.cherry[17], 0.44);
        facet(c, [[-1, 0], [0.57, -6.2], [0.7, -1]], rose[2], a);
      });
    }
    lacquer(c, 'M-1 -4L2 -8L5 -7L7 -3L4 -1L0 -1Z', white, a, inks.cherry[17], 0.46);
    facet(c, [[-1, -4], [1, -3], [4, -1], [0, -1]], rose[1], a);
    dot(c, 4.3, -4.8, 0.83, rose[4], a);
    dot(c, 6.7, -3.2, 0.52, rose[2], a);
    dot(c, 2.9, -3.45, 0.77, rose[1], a);
  });
  if (m.resume) heart(c, -16, -24 - 3 * m.resume, 2.8, a * m.resume);
}

export function drawTypingSakura(c: Ctx, _p: Pose, m: TypingMotion, a: number, front: boolean) {
  if (!front) {
    for (let i = 0; i < 5; i++) {
      const v = m.cycle * 0.11 + i / 5;
      const u = v - Math.floor(v);
      petal(c, -26 - 33 * u, -5 - (12 + 2.4 * sin(i)) * sin(Math.PI * u) + 2 * sin(i + v),
        2.4, 11 * v, a * m.fast * sin(Math.PI * u));
    }
    return;
  }
  paperRabbit(c, m, a);
  sparkStar(c, -12, -10 - 2 * m.beat, 2.15, rose[0], a * m.beat);
  if (m.paste > 0.01) {
    const alpha = a * m.paste;
    bent(c, -6 + 6 * m.paste, -11 + 4 * m.paste, -0.16, 1, () => {
      lacquer(c, 'M-6 -3H6V4H-6Z', rose[0], alpha, rose[3], 0.68);
      fil(c, 'M-6 -3L0 1L6 -3', rose[2], 0.71, alpha);
      bloom(c, 0, 0.9, 2, 0, alpha);
    });
  }
}
