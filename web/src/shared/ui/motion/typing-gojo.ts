import type { Pose } from './actors';
import type { TypingMotion } from './typing-motion';
import {
  type Ctx, bent, cos, dot, fade, haze, lacquer, mix, PI, polyline, pulse,
  seg, sin, sparkStar, T, wave,
} from './brush.ts';
import { frost, purple } from './motifs.ts';

export function poseTypingGojo(p: Pose, motion: TypingMotion, a: number) {
  const { beat, fast, pause, rest, resume, erase, paste, cycle } = motion;
  const glance = pause * pulse(rest, 0.15, 0.63, 1.3, 2.2);
  // Stay in the writing pose. The quill leads and the gaze follows slowly.
  p.look += a * (1.15 + 0.56 * cos(cycle * 0.34) * fast - 3.9 * glance - 1.5 * erase);
  p.tilt += a * (0.34 * beat + 1.1 * fast - 2.1 * glance + 1.7 * resume - 1.4 * erase + 0.8 * paste);
  p.land += a * (0.12 * beat + 0.36 * resume + 0.22 * paste);
  p.blink = Math.max(p.blink, a * pause * pulse(rest, 0.17, 0.25, 0.32, 0.44));
}

function quill(c: Ctx, x: number, y: number, angle: number, a: number) {
  bent(c, x, y, angle, 1, () => {
    const plume = fade(c, 0, -15, 0, -2, [frost[0], frost[1], frost[2], purple[2]]);
    lacquer(c, 'M0 -2C-4 -6 -2 -11 2 -15Q4 -12 3 -9L1 -7L3 -8Q3 -5 0 -2Z',
      plume, a, frost[0], 0.48);
    seg(c, 0, 0, 1.1, -12, frost[3], 0.59, a);
    seg(c, -0.92, -3.1, 1.1, -3, frost[0], 0.83, a);
  });
}

export function drawTypingGojo(c: Ctx, p: Pose, motion: TypingMotion, a: number, front: boolean) {
  if (!front) return;
  const { beat, fast, pause, resume, erase, paste } = motion;
  const cycle = motion.cycle * 0.74;
  const fingerX = -4 - p.tilt * 0.39;
  const fingerY = -23 + p.land * 2;
  const x = -24 - 5 * fast + 2 * cos(cycle) + 3 * pause;
  const y = -17 + 2 * beat - 4 * pause - 2 * resume + 1.45 * sin(cycle);

  // A suspended thread follows the hand. Backspace draws the nib back along it.
  const thread = (u: number) => [
    mix(fingerX, x, u),
    mix(fingerY, y, u) - (1.8 + sin(cycle)) * sin(PI * u),
  ];
  const tint = fade(c, fingerX, fingerY, x, y, [frost[0], frost[2], purple[1]]);
  const length = 1 - 0.68 * erase;
  polyline(c, Array.from({ length: 11 }, (_, i) => thread(i / 10 * length)), tint, 0.62, a * 0.71);
  sparkStar(c, fingerX, fingerY, 1.3 + 1.5 * beat + resume, frost[0], a);
  const [nx, ny] = thread(length);
  haze(c, nx, ny, 6.8, 5.4, frost[2], a * (0.42 + 0.25 * beat));
  sparkStar(c, nx, ny, 2 + beat + 2.2 * resume, frost[0], a);

  // Both lines meet at the tip. They separate into a helix as the tempo rises.
  const span = (16 + 25 * fast + 9 * paste) * (1 - 0.89 * erase);
  const line = fade(c, nx, ny, nx - span, ny, [frost[0], frost[1], frost[2], purple[1]]);
  const ink = a * (1 - pause) * (1 - erase);
  for (const d of [-1, 1]) {
    const strength = ink * (d === 1 ? 1 : fast * 0.77);
    if (strength < 0.01) continue;
    const points = Array.from({ length: 25 }, (_, i) => {
      const u = i / 24;
      return [nx - span * u, ny + d * (2 + 4.5 * fast) * sin(PI * u) * sin(1.7 * T * u + cycle)];
    });
    polyline(c, points, line, 0.91, strength);
    for (const i of [6, 14, 22]) {
      sparkStar(c, points[i][0], points[i][1], 1.1 + wave(cycle + i) * 1.46, frost[0], strength);
    }
  }

  if (pause > 0) {
    for (let i = 0; i < 3; i++) {
      const lift = wave(4 * p.t - i * 1.23);
      dot(c, x - 5.6 - 4.2 * i, y - 1.6 * lift, 0.92 + 0.43 * lift, frost[1], a * pause);
    }
  }
  const angle = 0.39 + 0.16 * sin(cycle) - 0.48 * pause + 0.25 * resume;
  if (paste > 0) {
    for (const i of [1, 2]) quill(c, nx - i * 6.5 * paste, ny - i, angle, a * paste * (1 - i * 0.29));
  }
  quill(c, nx, ny, angle, a * (1 - erase));
}
