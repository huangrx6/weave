import type { Companion } from './suites';
import {
  type Ctx, type Paint, PI, T, arc, bent, cos, dot, ellipse, facet, fade, fil, frac,
  haze, lacquer, petal, polyline, pulse, shaded, sin, sparkStar, stroke, wave,
} from './brush.ts';
import { pokeBall } from './motifs.ts';
import { inks } from './inks.ts';

// The status line has room for a trail. In a sidebar slot the silhouette
// alone must read at 18 px, without decoding any of the character sheets.
type Emblem = (c: Ctx, t: number, wide: boolean, dark: boolean) => void;

const sakura: Emblem = (c, t, wide, dark) => {
  const { rose, cherry, honey } = inks;
  const beat = T * t / 1.85;
  const lift = wave(beat + 0.8);
  const rim = dark ? rose[23] : cherry[12];
  if (wide) {
    for (let i = 0; i < 3; i++) {
      const u = frac(t / 2.6 + i / 3 + 0.14);
      const x = -3.5 - 11 * u;
      const y = 1.4 + 3.4 * sin(T * u + 0.4) - 4 * u;
      petal(c, x, y, 1.7 + 0.6 * u, 4.3 * u + 0.3, sin(PI * u));
    }
    sparkStar(c, -10.3, 4.8, 1.1 + 0.87 * lift, dark ? honey[11] : inks.amber[10], 0.9);
  }
  c.translate(wide ? 3.7 : 0, -0.69 * sin(beat - 0.45));
  c.rotate(-0.06 + 0.048 * cos(beat));
  c.scale(wide ? 1.34 : 0.96, 1);
  const paper = fade(c, 0, -6, 0, 5, [honey[18], rose[24], cherry[21], cherry[6]]);
  const fold = (points: number[][], color: Paint) => {
    facet(c, points, color, 1);
    stroke(c, rim, 0.45, 0.91);
  };
  // Back wing, tail, folded neck and breast meet at the same crease.
  const top = [-4.6 + 2.9 * lift, -3.75 - 3.6 * lift];
  fold([[-2.5, 1.6], top, [2.3, 1.4]], paper);
  facet(c, [top, [-0.8, 1], [2.2, 1.3]], rose[19], 0.72);
  fold([[-8.4, -2.3], [0.6, 1], [-2.7, 2.8]], rose[22]);
  fold([[0.1, 2.6], [5.4, -4.5], [8.4, -2.2], [5.9, -2.6], [3.1, 2]], paper);
  facet(c, [[5.45, -4.4], [8.4, -2.2], [5.8, -2.7]], cherry[10], 1);
  fold([[-4.7, 0.6], [0, -0.68], [3.2, 1.4], [0.45, 4], [-2.9, 3]], cherry[19]);
  facet(c, [[0, -0.68], [3.2, 1.4], [0.45, 4]], honey[12], 1);
  // The near wing follows a fraction later and turns its pale face to the light.
  const open = wave(beat - 0.37);
  const tip = [-6.9 + 2.6 * open, 6.8 - 8.8 * open];
  fold([[-3.4, 1.6], tip, [2.15, 1.45], [-0.5, 3.15]], paper);
  facet(c, [tip, [-0.5, 3.15], [2.15, 1.45]], honey[18], 0.68);
  sparkStar(c, 1.5, 1.5, 0.8 + 0.85 * lift, honey[18], 1);
};

const pikachu: Emblem = (c, t, wide, dark) => {
  const { amber, lemon, honey, coral, frost } = inks;
  const u = frac(t / 2.65);
  const charge = pulse(u, 0, 0.46, 0.51, 0.82);
  const discharge = pulse(u, 0.41, 0.54, 0.61, 0.91);
  const rim = dark ? lemon[8] : amber[3];
  const gold = dark ? lemon[1] : amber[12];
  const x = wide ? 2.4 : 1.7;
  const r = wide ? 6.8 : 5.61;
  const y = 0.63 - 1.04 * charge;
  haze(c, x, y, r + 3, r + 1.4, honey[3], 0.16 + 0.4 * charge);

  // A joint at the base lifts the whole zigzag. The highlight climbs from
  // the brown root to the broad tip, before the button releases the charge.
  bent(c, x - r * 0.53, 3.6, 0.13 * charge - 0.09 * discharge + 0.032 * sin(T * u), wide ? 1 : 0.81, () => {
    if (!wide) c.scale(0.68, 1);
    const tail = 'M1 0L-5 2.3L-5.4 -0.2L-9.3 0.84L-8.55 -3L-13 -2L-14.1 -7.28L-4.4 -10.8L-5.36 -6.77L-3.7 -7.24L-5.54 -2.91L-3.22 -3.5L-3.08 -0.98Z';
    const fur = fade(c, -10, -10, -6, 1, [lemon[9], lemon[1], honey[0], amber[8]]);
    lacquer(c, tail, fur, 1, rim, 0.52);
    lacquer(c, 'M-13.8 -7.1L-4.85 -10.36L-10.2 -6.67L-12.9 -2.6Z', lemon[13], 0.54);
    lacquer(c, 'M-8.55 -3L-5.36 -6.77L-3.84 -7L-6.45 -4.48L-9 0.4Z', amber[10], 0.63);
    lacquer(c, 'M1 0L-5 2.3L-5.4 -0.2L-4.7 -1.5L-4.06 -0.85L-3.26 -1.65L-3.08 -0.98Z', coral[0]);
    fil(c, 'M-13.95 -7.25L-4.65 -10.61L-5.42 -6.67', lemon[15], 0.69, charge);
    sparkStar(c, -10, -8.4, 0.55 + 1.62 * charge, lemon[15], charge);
  });

  // The seam rocks with the charge, while the release travels around it.
  pokeBall(c, x, y, r, -0.38 + 0.34 * charge - 0.16 * discharge + 0.07 * sin(T * u));
  dot(c, x, y, r * 0.22, fade(c, x, y - 1, x, y + 1, [lemon[14], honey[1]]), charge);
  haze(c, x, y, r * 0.9, r * 0.9, lemon[5], 0.85 * discharge);
  sparkStar(c, x, y, 1.1 + discharge * 2.6, lemon[15], charge);

  const span = wide ? 11.2 : 7.25;
  const angle = T * (u - 0.08 * sin(T * u)) + 0.5;
  const headX = span * cos(angle), headY = 6.56 * sin(angle);
  const ring = [0, 0.12, 0.31, 0.12, -0.2, -0.12, 0.52, -0.52, -0.24, 0].map((zig, i) => {
    const a = angle - (9 - i) * 0.184;
    return [(span + zig) * cos(a), (6.56 + zig) * sin(a)];
  });
  const tail = fade(c, ring[0][0], ring[0][1], headX, headY, [gold + '00', gold, lemon[10]]);
  polyline(c, ring, gold, 1.45, 0.28);
  polyline(c, ring, tail, 0.78, 1);
  sparkStar(c, headX, headY, 1.61, lemon[12], 1);
  if (wide) {
    for (const d of [-1, 1]) {
      const power = pulse(u, 0.32 + d * 0.08, 0.55 + d * 0.08, 0.61 + d * 0.08, 0.9);
      bent(c, 0, 0, 0.08 * cos(T * u), d, () => {
        const flash = 'M6 3L10.7 -1.7L10.8 0L15.3 -5L10.15 2.2L10 -0.1Z';
        const tip = dark ? frost[4] : amber[12];
        lacquer(c, flash, gold, 0.58 + 0.42 * power, gold, power * 0.43 + 0.04);
        lacquer(c, 'M10.42 0.56L11.26 -2.56L12.2 -2.1L13.4 -4.9L12.29 -1.47L11.5 -2Z', tip, power);
        fil(c, 'M7.7 1.5L10.3 -0.8L10.4 1.1L14.7 -4.25', lemon[14], 0.35, power);
        sparkStar(c, 14.86, -4.9, 1.24, lemon[11], power);
        sparkStar(c, 12.36, 3.45, 0.59 + power, gold, 0.8);
      });
    }
  }
};

const gojo: Emblem = (c, t, wide, dark) => {
  const { blue, frost, indigo, lilac, cherry } = inks;
  const u = frac(t / 3.8);
  const pull = pulse(u, 0.21, 0.51, 0.64, 0.96);
  const purple = pulse(u, 0.4, 0.53, 0.67, 0.92);
  const burst = pulse(u, 0.45, 0.55, 0.57, 0.78);
  const cold = dark ? frost[0] : blue[4];
  const hot = dark ? cherry[23] : cherry[15];
  const violet = dark ? lilac[13] : indigo[10];
  const shine = frost[7];

  // An inclined, tapered eyelid frames the iris. The two techniques spiral
  // into the pupil and briefly flood it with violet before separating.
  c.rotate(-0.12);
  const axis = wide ? 12.65 : 6.98;
  const angle = T * (u - 0.08 * sin(T * u)) + 0.31;
  const orbit = (a: number, radius: number) => [axis * cos(a) * radius, 5.98 * sin(a) * radius];
  const [x, y] = orbit(angle, 1 - pull);
  const ring = fade(c, -axis, 0, axis, 0, [cold, violet, hot]);
  if (wide) {
    lacquer(c, 'M-15 -0.8Q-8 -7.7 0 -6.4Q7.4 -6.5 14 -2.34L10.4 -2.8L15.3 -0.5Q0 -8.24 -15 -0.8Z', ring);
    lacquer(c, 'M-13 1.6Q-2 8 13 0.4Q7 6.46 -1 5.75Q-7 6 -13 1.6Z', ring, 0.85);
  }
  const r = (wide ? 5.6 : 4.56) + 0.55 * pull;
  haze(c, 0, 0, r + 3.5, r + 3, cold, (1 - purple) * 0.42);
  haze(c, 0, 0, 9, 8.5, violet, purple * 0.9);
  const iris = shaded(c, 0, 0, r, [indigo[1], blue[1], blue[4], frost[2], blue[4], indigo[4]]);
  const hollow = shaded(c, 0, 0, r, [indigo[0], indigo[5], indigo[10], lilac[14], lilac[9], indigo[3]]);
  dot(c, 0, 0, r, iris);
  dot(c, 0, 0, r, hollow, purple);
  bent(c, 0, 0, T * u, r, () => {
    for (let i = 0; i < 18; i++) {
      const a = T * i / 18;
      const edge = i % 3 ? 0.64 : 0.84;
      const triangle = [[0.34 * cos(a), 0.34 * sin(a)], [edge * cos(a + 0.19), edge * sin(a + 0.19)],
        [0.43 * cos(a + 0.34), 0.43 * sin(a + 0.34)]];
      facet(c, triangle, i % 2 ? shine : indigo[5], i % 3 ? 0.35 : 0.82);
    }
    for (let i = 0; i < 3; i++) arc(c, 1, i * T / 3, i * T / 3 + 1.46, shine, 0.092, 0.85);
  });
  dot(c, 0, 0, r * (0.36 + 0.06 * pull), indigo[1], 1);
  ellipse(c, -r * 0.34, -r * 0.43, r * 0.252, r * 0.146, shine, 1, -0.51);
  dot(c, r * 0.3, r * 0.42, 0.55, shine, 1);
  sparkStar(c, r * 0.58, -r * 0.14, 1.29, shine, 0.95);
  const trail = Array.from({ length: 15 }, (_, i) => orbit(angle - 1.64 + i / 14 * 1.64, 1 - pull * (0.45 + 0.55 * i / 14)));
  for (const d of [-1, 1]) {
    const color = d < 0 ? cold : hot;
    bent(c, 0, 0, 0, d, () => {
      const alpha = 1 - purple;
      const streak = fade(c, trail[0][0], trail[0][1], x, y, [color + '00', color, shine]);
      polyline(c, trail, color, 1.88, 0.42 * alpha);
      polyline(c, trail, streak, 0.87, alpha);
      haze(c, x, y, 3.7, 3.7, color, 0.79 * alpha);
      const size = wide ? 1.95 : 1.5;
      dot(c, x, y, size, shaded(c, x, y, size, [shine, shine, color, d < 0 ? blue[4] : cherry[15]]), alpha);
    });
  }
  if (purple) {
    haze(c, 0, 0, axis, 2.1, lilac[12], burst);
    const beam = axis * (0.5 + 0.55 * burst);
    facet(c, [[-beam, 0], [0, -0.74], [beam, 0], [0, 0.74]], shine, burst);
    sparkStar(c, 0, 0, 0.78 + 3.51 * burst, shine, purple);
  }
};

const emblems = { sakura, pikachu, gojo };

export function paintLoading(c: Ctx, w: number, h: number, suite: Companion, seconds: number, dark: boolean) {
  c.save();
  c.clearRect(0, 0, w, h);
  c.lineCap = c.lineJoin = 'round';
  const wide = w / h >= 1.5;
  const scale = Math.min(w / (wide ? 32 : 18), h / 18);
  c.translate(w / 2, h / 2);
  c.scale(scale, scale);
  emblems[suite](c, seconds, wide, dark);
  c.restore();
}
