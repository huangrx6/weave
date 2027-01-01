import type { Pose } from './actors';
import type { TypingMotion } from './typing-motion';
import { type Ctx, bent, dot, fade, fil, haze, lacquer, phase, pulse, seg, sin, sparkStar, wave } from './brush.ts';
import { inks } from './inks.ts';
import { bolt, ray, voltage } from './motifs.ts';

// A single keystroke presses the near key. Both paws take turns at speed.
function press(m: TypingMotion, near: boolean) {
  const swing = wave(m.cycle);
  return near ? m.beat * (1 - m.fast) + m.fast * swing : m.fast * (1 - swing);
}

export function poseTypingPikachu(p: Pose, m: TypingMotion, a: number) {
  const sway = m.fast * sin(0.35 * m.cycle);
  const curious = m.pause * (1 - 0.54 * phase(m.rest, 0.83, 2.1));
  const lean = 1 - m.pause;
  p.pawPress = [a * press(m, true), a * press(m, false)];
  p.pointPaw = a * (0.06 * lean + 0.48 * m.resume + 0.2 * m.paste);
  p.headDip = a * (3.2 * m.beat + 3 * m.fast - 4 * curious - 9 * m.resume + 6 * m.paste);
  p.land += a * (0.12 * m.beat + 0.3 * m.erase);
  p.tilt += a * (0.32 * sway + 4.6 * curious - 2.4 * m.erase - 1.1 * m.resume);
  p.look += a * (0.66 * lean + 1.4 * curious - 2.6 * m.erase + 0.65 * m.paste);
  p.earLift = [
    a * (0.1 * m.beat + 0.56 * curious + 0.41 * m.resume - 0.12 * m.fast + 0.07 * sway),
    a * (-0.56 * curious + 0.43 * m.resume - 0.16 * m.fast - 0.07 * sway),
  ];
  p.tailSwing = a * (0.1 * m.beat - 0.08 * sway - 0.31 * curious + 0.23 * m.resume - 0.85 * m.erase);
  p.load = Math.max(p.load, a * m.fast * 0.21);
  p.blink = Math.max(p.blink, a * m.resume, a * m.pause * pulse(m.rest, 0.7, 0.8, 0.89, 1.03));
  p.yawn = Math.max(p.yawn, a * (0.33 * curious + 0.62 * m.resume + 0.28 * m.paste));
}

function keys(c: Ctx, m: TypingMotion, a: number) {
  const edge = inks.coral[1];
  const cap = fade(c, 0, -1, 0, 1, [inks.honey[18], inks.amber[24], inks.amber[19]]);
  bent(c, 0, -2.2, 0, 1, () => {
    lacquer(c, 'M-8 -1H8L9 1Q9 2 8 2H-8Q-9 2 -9 1Z', inks.amber[7], a, edge, 0.55);
    for (const side of [-1, 1]) {
      const down = press(m, side < 0);
      bent(c, side * 4, -1.47 + 1.19 * down, -0.05 * side * down, 1, () => {
        lacquer(c, 'M-3.1 -1.3H3.1L3.6 1H-3.6Z', cap, a, edge, 0.48);
        seg(c, -2.6, -0.84, 2.6, -0.84, bolt[0], 0.54, a);
        haze(c, 0, 0, 5, 3, bolt[1], a * down * 0.8);
        sparkStar(c, side * 4.8, -2.5, 1.8, bolt[0], a * down);
      });
    }
  });
}

export function drawTypingPikachu(c: Ctx, p: Pose, m: TypingMotion, a: number, front: boolean) {
  if (!front) {
    for (const d of [-1, 1]) {
      const flicker = wave(m.cycle * 0.57 + d);
      ray(c, p.t, d * 7, -14, d * (16 + 5 * flicker), -14 - 5 * flicker, 1.8, bolt,
        a * m.fast * (0.52 + 0.34 * flicker), 0.54, d);
    }
    return;
  }
  keys(c, m, a * (1 - 0.56 * m.pause));
  const question = a * m.pause * (1 - phase(m.rest, 1.12, 1.86));
  if (question > 0.01) {
    bent(c, -21, -27 - 2 * question, -0.2 + 0.1 * sin(m.rest * 7), 0.64 + 0.36 * question, () => {
      const hook = 'M-3 -2.6C-2.6 -7.5 5 -6.6 3 -2.5C2 -0.6 0 -1 0 1.4';
      fil(c, hook, inks.coral[1], 3, question);
      fil(c, hook, bolt[1], 1.94, question);
      dot(c, 0, 4.7, 1.65, inks.coral[1], question);
      dot(c, 0, 4.7, 1.15, bolt[1], question);
    });
  }
  if (m.erase) {
    const x = 17 + 10 * m.erase;
    bent(c, x, -16 + 8 * m.erase, -0.36, 1, () => {
      for (const dx of [-2, 2]) bent(c, dx, 0, 0, 1, () => {
        fil(c, 'M1 -3L-1.8 0L1 3', bolt[3], 2.4, a * m.erase);
        fil(c, 'M1 -3L-1.8 0L1 3', bolt[0], 1.4, a * m.erase);
      });
    });
  }
  if (m.paste) {
    const alpha = a * m.paste;
    bent(c, -23 + 6 * m.paste, -19 + 9 * m.paste, -0.18, 1, () => {
      lacquer(c, 'M-2 -6H5V3H-2Z', inks.amber[18], alpha, bolt[3], 0.64);
      lacquer(c, 'M-5 -4H2V5H-5Z', inks.honey[18], alpha, bolt[3], 0.64);
      voltage(c, -1.5, 0.5, 3.3, bolt, alpha);
    });
  }
  if (m.resume) for (const d of [-1, 1]) {
    sparkStar(c, d * (15 + 5 * m.resume), -21 - 5 * m.resume, 3.4, bolt[1], a * m.resume);
  }
}
