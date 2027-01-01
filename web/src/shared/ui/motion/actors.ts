import type { Companion } from './suites';
import { inks } from './inks.ts';
import { castArt, senseiArt } from './art';
import {
  type Ctx as Context,
  shaded,
  abs,
  sin,
  cos,
  pow,
  dot,
  ellipse,
  except,
  fade,
  fil,
  haze,
  lacquer,
  mix,
  shape,
  phase,
  pigment,
  pivot,
  pulse,
  rnd,
  sat,
  seg,
  sparkStar,
  wave,
} from './brush';

// t 和 castAge 以秒为单位。眨眼、跟跑、蓄力等分开插值，转身时不会打断表情。
export interface Pose {
  t: number;
  beat: number;
  run: number;
  rank: number;
  castAge: number;
  pet: number;
  nap: number;
  yawn: number;
  tilt: number;
  look: number;
  land: number;
  up: number;
  blink: number;
  load: number;
  fire: number;
  reach?: number;
  throwSide?: number;
  tailSwing?: number;
  holdFruit?: number;
  earLift?: readonly [number, number];
  headDip?: number;
  wingFold?: number;
  pointPaw?: number;
  pawPress?: readonly [number, number];
  uncover?: number;
  prayer?: number;
  replying?: boolean;
  typing?: number;
}

export function neutralPose(t: number): Pose {
  return {
    t,
    run: 0,
    beat: 0,
    blink: 0,
    load: 0,
    fire: 0,
    tilt: 0,
    nap: 0,
    yawn: 0,
    pet: 0,
    look: 0,
    up: 0,
    land: 0,
    rank: 0,
    castAge: 20,
  };
}

function furTexture(c: Context, path: string, n: number, x: number, y: number, w: number, h: number, p: string[]) {
  c.save();
  c.clip(shape(path));
  for (let j = 0; j < n; j++) {
    const u = x + w * rnd(31 + j),
      v = y + h * rnd(j + 90),
      a = 2.9 + 0.98 * sin((6 * u) / w) + 0.25 * sin(v / 8);
    const m = 0.58 + 2.3 * rnd(19 + j);
    ellipse(c, u, v, m, 0.12 + 0.34 * rnd(34 + j), p[j % p.length], 0.12 + 0.18 * rnd(j + 45), a);
  }
  c.restore();
}
export function tailPose(p: Pose) {
  const a = p.castAge,
    k = +(p.rank === 2),
    u = k * pulse(a, -0.015, 0.31, 0.54, 0.91) * (1 - p.run);
  const release = phase(a, 0.38, 0.61);
  return {
    u,
    angle:
      -0.088 +
      0.051 * sin(p.t * 4.5) +
      0.036 * sin(p.t * 8.6) +
      0.31 * p.pet +
      0.29 * (p.reach ?? 0) -
      0.18 * p.load +
      0.22 * p.nap -
      0.35 * p.run +
      u * (-0.08 + release * 0.44) + (p.tailSwing ?? 0),
    len: 1 + 0.42 * u,
  };
}
function drawPika(c: Context, p: Pose) {
  const { t, blink, look, pet, nap: n, load: l, fire: f, yawn, tilt, beat, rank } = p;
  const r = p.run,
    step = sin(beat),
    power = rank === 4 ? f : 0;
  const ink = inks.coral[0],
    light = inks.lemon[13],
    cream = inks.lime[0],
    toast = inks.coral[4];
  const eyeInk = inks.rose[1];
  const draw = (path: string, col: string | CanvasGradient, w = 1.5, a = 1) => lacquer(c, path, col, a, ink, w);
  const fur = (x: number, y: number, z: number) =>
    shaded(c, x, y, z, [inks.lemon[10], inks.lemon[5], inks.lemon[1], inks.honey[2], inks.amber[11], inks.coral[7]]);
  const detail = [cream, inks.amber[12], inks.lemon[0], inks.amber[17], light];
  const breath = sin(t * 3.1) * 1.21;
  c.save();
  c.translate(0, -5 * r * abs(cos(beat)));
  const tail = tailPose(p);
  c.save();
  c.translate(-21 + 4 * r, -28 - 12 * r);
  c.rotate(tail.angle);
  c.scale(1 - 0.09 * n - 0.26 * r, tail.len - 0.38 * n - 0.33 * r);
  const zig = 'M4 5L-30 1L-25 -15L-53 -21L-43 -49L-75 -55L-65 -121L-25 -109L-46 -72L-25 -67L-39 -35L-12 -30L-19 -10L5 -8Z';
  draw(zig, fade(c, -43, -121, -50, 0, [light, inks.lemon[4], inks.lemon[1], inks.honey[2], inks.amber[7]]), 1.7);
  pigment(c, 'M-74 -56L-65 -120L-26 -109L-32 -99L-58 -108L-71 -57Z', inks.lemon[10]);
  pigment(c, 'M-74 -55L-55 -58L-35 -84L-46 -72L-25 -67L-39 -35L-13 -30L-53 -22L-43 -49Z', inks.amber[4], 0.51);
  pigment(c, 'M-53 -22L-28 -64L-40 -34L-14 -30L-46 -31Z', inks.lemon[4]);
  draw(
    'M4 5L-30 1L-25 -15L-40 -18L-32 -25L-28 -19L-22 -26L-18 -19L-15 -21L-19 -10L4 -8Z',
    fade(c, 0, -28, 0, 7, [inks.amber[3], inks.cherry[0], inks.rose[5]]),
    0.85,
  );
  furTexture(c, zig, 72, -72, -119, 48, 105, detail);
  fil(c, 'M-72 -64L-64 -118L-48 -113M-43 -111L-29 -107M-47 -71L-28 -67', cream, 1.9, 0.93);
  fil(c, 'M-65 -98L-63 -108M-67 -96L-66 -90', cream, 1.33, 0.93);
  c.restore();
  c.save();
  c.translate(-22 * r, -19 * r);
  c.rotate(0.72 * r + 0.025 * tilt);
  for (const d of [-1, 1]) {
    c.save();
    c.translate(
      d * (23 + 10 * f + 4 * n) - r * 5 + 15 * step * r * d,
      -10 + r * (5 + 7 * d * cos(beat)) - f * (d < 0 ? 6 : 2),
    );
    c.scale(d, 1);
    c.rotate(-0.04 - 0.29 * r * step - 0.53 * d * r + 0.38 * f);
    draw('M-14 2C-12 -7 7 -12 16 -6Q25 -4 20 1Q25 6 16 7Q6 11 -9 8Q-16 8 -14 2Z', fur(13, -6, 20), 1.34);
    pigment(c, 'M-12 7Q3 6 18 2Q20 6 12 7Q-2 10 -12 7Z', toast, 0.35);
    fil(c, 'M20 1L15 1M9 -4L13 -6', toast, 1.12);
    fil(c, 'M16 -5L9 -5', cream, 1.38, 0.78);
    c.restore();
  }
  const body =
    'M-26 -85C-25 -67 -47 -55 -44 -32Q-49 -29 -44 -21L-48 -22Q-43 -8 -19 -8Q-13 -4 0 -5L-2 -3L6 -5Q30 -5 41 -17L38 -16Q48 -27 40 -46L43 -44Q37 -59 29 -75Z';
  c.save();
  c.translate(0, -5);
  c.scale(1 + 0.048 * r + 0.07 * n, 1 + breath * 0.009 - 0.23 * n + 0.14 * r - 0.065 * l);
  draw(body, fur(14, -38, 66), 1.54);
  pigment(
    c,
    'M-41 -43Q-36 -59 -26 -64L30 -68L38 -44Q32 -50 22 -45L24 -42Q6 -47 -5 -44L-3 -46Q-26 -43 -41 -31Z',
    inks.amber[10],
    0.8,
  );
  pigment(c, 'M-45 -31Q-42 -8 -8 -9L-11 -12Q8 -7 32 -14Q-4 0 -37 -14L-44 -21L-41 -21Z', inks.coral[6], 0.37);
  pigment(c, 'M-36 -55L-43 -44L-21 -47L-28 -51L-23 -52Z M-43 -39L-43 -31L-25 -36L-28 -39Z', inks.coral[1], 0.93 * r);
  haze(c, 7, -24, 28, 19, inks.lemon[11], 0.45);
  fil(c, 'M-41 -40Q-45 -25 -35 -17M-31 -15L-29 -14M36 -24L38 -33', light, 1.47, 0.65);
  furTexture(c, body, 148, -46, -56, 86, 49, detail);
  c.restore();
  c.restore();
  const hx = 29 * r + 2 * look + 1.7 * tilt + 8 * tail.u,
    hy = -106 + 4 * l + 35 * n + breath + 26 * r + 4 * r * sin(beat * 2) - 3 * f + (p.headDip ?? 0);
  c.save();
  c.translate(hx, hy);
  c.rotate(0.04 * tilt + 0.19 * pet + 0.12 * tail.u + 0.16 * r + 0.22 * n + 0.035 * sin(t * 2.1) - 0.085 * power);
  for (const d of [-1, 1]) {
    c.save();
    c.translate(30 * d, -34);
    const twitch = 0.144 * sin(t * 13 + d) * pow(wave(t * 1.83 - 1.2 * d), 9);
    c.rotate(
      d * (0.58 + 0.074 * d + 0.056 * sin(t * 3.01 + d) + twitch + 0.57 * n + 0.34 * l - 0.15 * power
        - (p.earLift?.[d > 0 ? 0 : 1] ?? 0)) +
        (-1.43 - 0.13 * cos(beat + d)) * r +
        d * 0.46 * pet * sin(18 * t + d) -
        0.21 * tail.u,
    );
    c.scale(d, 1);
    c.scale(1, 1.2 - 0.32 * r - 0.22 * n);
    const ear = 'M-12 7C-17 -20 -14 -46 8 -70C13 -75 18 -51 17 -39Q17 -12 10 1L11 -2L8 10Z';
    draw(
      ear,
      fade(c, -12, -31, 14, -29, [inks.lemon[10], inks.lemon[1], inks.lemon[1], inks.amber[12], inks.coral[4]]),
      1.7,
    );
    pigment(c, 'M-12 2L-14 -15L-12 -28L-3 -16L-5 -22L5 -13L8 -21L13 -9L8 8Z', inks.amber[8], 0.64);
    const tip = 'M-8 -45Q-5 -55 8 -70C12 -73 17 -54 17 -39L12 -33L10 -35L7 -32L5 -37L-1 -42L-1 -39Z';
    draw(tip, fade(c, 2, -70, 4, -35, [inks.indigo[2], inks.lilac[2], inks.lilac[5], inks.lilac[1]]), 0.7);
    pigment(c, 'M-7 -46L8 -69Q3 -57 3 -51L1 -52L-3 -44Z', inks.lilac[8], 0.82);
    fil(c, 'M-10 -31L-7 -40M-4 -51L7 -66M-12 -14L-11 -26', inks.lemon[15], 1.53, 0.95);
    fil(c, 'M15 -51Q18 -44 14 -26M14 -23L12 -16', inks.amber[23], 1.19, 0.72);
    furTexture(c, ear, 54, -11, -55, 26, 50, [cream, light, inks.honey[4]]);
    c.restore();
  }
  const head =
    'M-54 -11C-51 -34 -39 -53 -12 -55L-16 -56Q-7 -58 1 -55Q8 -58 16 -56L12 -55C41 -53 49 -35 54 -13L57 -5L55 -7Q65 9 57 20L60 19Q53 33 37 36L40 36Q31 41 12 42L14 44Q-4 43 -14 41L-11 43Q-37 40 -44 34L-41 35Q-57 30 -60 16L-58 17Q-65 4 -56 -6L-57 -5Z';
  const baseCoat = shaded(c, -12, -34, 91, [
    inks.lemon[10],
    inks.lemon[5],
    inks.lemon[1],
    inks.honey[5],
    inks.honey[2],
    inks.amber[11],
  ]);
  pigment(c, head, baseCoat);
  fil(
    c,
    'M-37 36Q-57 30 -60 16L-58 17Q-65 4 -56 -6L-57 -5L-54 -11C-51 -34 -39 -53 -12 -55L-16 -56Q-7 -58 1 -55Q8 -58 16 -56L12 -55C41 -53 49 -35 54 -13L57 -5L55 -7Q65 9 57 20L60 19Q53 33 37 36',
    ink,
    1.43,
  );
  if (n + r > 0.01) fil(c, 'M-40 34Q-12 48 39 35', ink, 1.36, sat(n + r));
  pigment(
    c,
    'M-53 -10Q-50 -45 -17 -53L-31 -46L-21 -49Q-39 -42 -46 -26L-42 -30L-53 2L-54 -2L-59 10Q-61 -2 -53 -10Z',
    inks.lemon[13],
    0.92,
  );
  pigment(
    c,
    'M-50 27Q-27 41 1 38L-3 37Q29 40 51 27L40 33L42 33Q32 41 12 41L13 43Q-2 43 -12 40L-11 42Q-38 38 -50 27Z',
    inks.amber[8],
    0.74,
  );
  pigment(
    c,
    'M-35 -43Q-25 -53 -8 -54L-14 -52Q3 -56 23 -52L12 -50L17 -48Q-4 -51 -14 -47L-12 -49Q-27 -46 -35 -43Z',
    cream,
    0.92,
  );
  fil(c, 'M21 -51C39 -46 44 -37 48 -29M49 -25L51 -17M56 -1L58 5', inks.lemon[9], 1.85, 0.85);
  furTexture(c, head, 225, -58, -54, 118, 96, [cream, light, inks.honey[0], inks.lemon[0]]);
  ellipse(c, -24, -38, 9.6, 3.3, cream, 0.91, -0.38);
  ellipse(c, -9, -43, 3.8, 1.57, cream, 0.84, -0.14);
  c.translate(13 * r + look * 2, 1);
  c.scale(1 - 0.12 * r, 1);
  for (const d of [-1, 1]) {
    const x = 44 * d - 5 * r,
      y = 12.4;
    haze(c, x, y, 21, 20, inks.coral[9], 0.55);
    ellipse(
      c,
      x,
      y,
      12.9 - r * d * 1.8,
      12.9,
      shaded(c, x - 4, y - 6, 18, [inks.coral[18], inks.red[6], inks.red[2], inks.red[0]]),
      1,
      0.15 * d,
      inks.red[1],
    );
    ellipse(c, x - 3, y - 7.4, 4.35, 1.8, inks.honey[13], 0.71, -0.33);
    dot(c, x + 3, y - 9, 0.94, cream, 0.84);
    for (let j = 0; j < 4; j++) seg(c, x - 4 + j * 2.9, y + 4, x - 2 + j * 2.9, y + 1, inks.amber[21], 0.64, 0.8);
    const al = sat(0.76 * l + power + 0.28 * f);
    if (al > 0.01) {
      haze(c, x, y, 27, 24, inks.lemon[5], al);
      sparkStar(c, x, y, 9 * al, inks.lemon[15], al);
    }
    c.save();
    c.translate(d * 25, -9);
    c.scale(d * (1 - 0.17 * r * Number(d > 0)), 1);
    const shut = Math.max(blink, n, pet, rank === 4 ? 0.98 * l : 0);
    if (shut < 0.9) {
      c.save();
      c.scale(1, 1 - 0.98 * shut);
      const iris = fade(c, 0, -13, 1, 13, [eyeInk, inks.lilac[0], inks.rose[0], inks.coral[1], inks.amber[14]]);
      ellipse(c, 0, 0, 11.24, 12.22, iris, 1, 0, inks.rose[1]);
      ellipse(c, look * d * 1.53, -1.39, 8.85, 9.9, inks.lilac[1]);
      for (let j = 0; j < 14; j++) {
        const a = 0.51 + 0.155 * j;
        seg(c, 8.64 * cos(a), 9.44 * sin(a), 10.4 * cos(a), 11.3 * sin(a), inks.honey[11], 0.52, 0.72);
      }
      ellipse(c, -3.26 * d, -5.65, 4.42, 4.28, cream);
      dot(c, 4.4 * d, 4.25, 1.95, inks.snow[2]);
      dot(c, 1 * d, -8, 1.23, cream);
      fil(c, 'M-9 4Q-3 14 6 8', inks.honey[9], 1.03, 0.82);
      fil(c, 'M-10 -5Q-4 -15 7 -10', eyeInk, 1.99);
      c.restore();
    } else fil(c, n || l > 0.4 ? 'M-10 0Q0 8 10 -1' : 'M-10 1Q-2 -10 10 0', eyeInk, 2.82);
    if (l + power > 0.05) fil(c, 'M-11 -8Q0 -13 10 -17', ink, 2.78, sat((l + power) * 1.21));
    c.restore();
  }
  pigment(c, 'M-3.1 -1Q0 -2.8 3 -.9Q.5 3.6 -3 -1Z', eyeInk);
  dot(c, -0.5, -0.7, 0.54, light, 0.93);
  const mouth = Math.max(yawn, pet, r * 0.54, f * (rank === 4 ? 1 : 0.86), 0.26 * wave(t * 1.36));
  if (mouth > 0.08) {
    c.save();
    c.translate(0, 7);
    c.scale(1, mouth);
    draw('M-11 -2Q-4 1 0 -3Q6 1 11 -2Q9 16 0 16Q-9 16 -11 -2Z', inks.rose[4], 1.26);
    pigment(c, 'M-7 8Q0 1 8 9Q1 21 -7 8Z', inks.cherry[22]);
    fil(c, 'M-4 9L-1 8', inks.coral[22], 1);
    c.restore();
  }
  fil(c, 'M-12 5Q-8 10 0 5Q8 10 12 5', eyeInk, 1.86);
  c.restore();
  for (const d of [-1, 1]) {
    c.save();
    const press = p.pawPress?.[d > 0 ? 0 : 1] ?? 0;
    c.translate(d * (24 - 7 * r) + 23 * r, -58 - 14 * (p.holdFruit ?? 0) + 8 * press + 16 * n + 7 * f + 16 * r);
    c.scale(d, 1);
    c.rotate(
      (0.38 + 0.07 * Number(d < 0)) * (1 - f) +
        (p.holdFruit ?? 0) * 0.48 +
        0.18 * l - 0.36 * press -
        r * (step * 0.79 + d * 1.28 + 0.36) -
        f * (rank === 4 ? 1.64 : 0.58) -
        (p.reach ?? 0) * (d > 0 ? 0.9 : 0.37) -
        (d > 0 ? (p.pointPaw ?? 0) * 1.63 : 0) -
        pet * (d > 0 ? 2.55 + 0.24 * sin(14 * t) : 0.1) -
        n * 0.54,
    );
    const paw = 'M-7 -2Q-12 4 -10 19L-11 17Q-10 27 -6 31Q-2 35 0 32Q3 35 6 31Q9 31 10 23L12 25Q14 12 9 1';
    draw(paw, fade(c, -10, 10, 12, 10, [inks.amber[9], inks.honey[2], inks.lemon[1], inks.lemon[6], inks.amber[16]]), 1.28);
    pigment(c, 'M-9 14Q-8 29 5 30L1 31Q-10 30 -9 14Z', inks.amber[3], 0.77);
    fil(c, 'M7 4Q11 14 9 20M9 23L8 26', inks.lemon[13], 1.94);
    fil(c, 'M0 32L-1 29M5 31L4 28', toast, 1.04);
    c.restore();
  }
  c.restore();
}

// 把局部坐标系的正 x 轴指向外眼角。mask 贴合原画，避免眨眼时盖住刘海、脸颊或眼罩。
interface Eye {
  mask: string;
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  angle: number;
}

const sakuraEyes: Eye[] = [
  {
    mask: 'M122 137Q130 107 150 113Q166 113 167 128Q169 147 159 150Q133 157 122 137Z',
    x: 147,
    y: 133,
    scaleX: -1,
    scaleY: 1,
    angle: -0.04,
  },
  {
    mask: 'M198 123Q206 108 223 110Q236 111 242 132Q237 151 213 150Q197 150 198 123Z',
    x: 218,
    y: 130,
    scaleX: 1,
    scaleY: 1,
    angle: -0.04,
  },
];
const gojoEyes: Record<number, Eye[]> = {
  3: [
    {
      mask: 'M299 670Q305 650 326 653Q339 653 355 663Q342 681 322 680Q305 680 299 670Z',
      x: 324,
      y: 666,
      scaleX: 1.24,
      scaleY: 0.7,
      angle: -0.19,
    },
  ],
  4: [
    {
      mask: 'M726 653Q760 625 777 637L789 646Q783 662 753 662Q737 662 726 653Z',
      x: 760,
      y: 648,
      scaleX: -1.39,
      scaleY: 0.7,
      angle: -0.23,
    },
    {
      mask: 'M815 647Q821 630 841 636L848 643Q846 661 831 659Q815 657 815 647Z',
      x: 831,
      y: 647,
      scaleX: 0.83,
      scaleY: 0.69,
      angle: -0.26,
    },
  ],
  5: [
    {
      mask: 'M1240 720Q1274 692 1301 705L1303 713Q1298 733 1266 730Q1252 729 1240 720Z',
      x: 1274,
      y: 716,
      scaleX: -1.43,
      scaleY: 0.74,
      angle: -0.24,
    },
    {
      mask: 'M1330 702Q1337 676 1354 673Q1352 705 1337 708Q1330 709 1330 702Z',
      x: 1341,
      y: 694,
      scaleX: 0.66,
      scaleY: 0.8,
      angle: -0.79,
    },
  ],
};

// 用同一条曲线限定虹膜露出的区域并画睫毛。上下眼睑在同一条弧线上合拢，
// 开合过程中不在原画睫毛上再叠一条漂浮的眼线。
function blinkEye(c: Context, eye: Eye, closed: number, silver = false) {
  if (closed <= 0.01) return;
  const u = sat(closed);
  const inner = mix(silver ? -1 : -6, 3, u),
    outer = mix(silver ? 2 : 4, 1, u);
  const a = mix(-21, 10, u),
    b = mix(-23, 11, u);
  const width = 18;
  c.save();
  c.clip(shape(eye.mask));
  c.translate(eye.x, eye.y);
  c.rotate(eye.angle);
  c.scale(eye.scaleX, eye.scaleY);
  c.globalAlpha = 1;
  c.beginPath();
  c.rect(-48, -48, 96, 96);
  c.moveTo(-width, inner);
  c.bezierCurveTo(-14, a, 11, b, width, outer);
  c.bezierCurveTo(11, mix(25, 11, u), -14, mix(26, 10, u), -width, inner);
  c.closePath();
  c.fillStyle = fade(
    c,
    0,
    -23,
    0,
    20,
    silver
      ? [inks.rose[21], inks.coral[24], inks.coral[25], inks.coral[24]]
      : [inks.red[9], inks.coral[25], inks.coral[26], inks.red[12]],
  );
  c.fill('evenodd');
  c.beginPath();
  c.moveTo(-width, inner);
  c.bezierCurveTo(-14, a, 11, b, width, outer);
  c.lineTo(22, outer - 3);
  c.bezierCurveTo(12, b - 7, -13, a - 6, -width, inner);
  const lash = silver ? inks.lilac[7] : inks.rose[2];
  c.fillStyle = lash;
  c.fill();
  // 小束睫毛固定在上眼睑的三次曲线上，眨眼时随眼角一起转动。
  const tip = 0.005 * inner + 0.072 * a + 0.351 * b + 0.572 * outer;
  c.beginPath();
  c.moveTo(11, tip - 2);
  c.lineTo(16, tip - 7 + 9 * u);
  c.lineTo(14, tip - 1);
  c.moveTo(13, tip - 0.8);
  c.lineTo(20, tip - 3 + 5 * u);
  c.lineTo(16, tip - 1);
  c.fill();
  c.beginPath();
  c.moveTo(-width, inner - 2);
  c.bezierCurveTo(-14, a - 7, 11, b - 10, width, outer - 4);
  c.lineWidth = 1.25;
  c.globalAlpha = 0.62;
  c.strokeStyle = silver ? inks.rose[21] : inks.red[9];
  c.stroke();
  c.restore();
}

const sixEyes = [
  [85, 0, 321, 510, 274, 501, 495],
  [538, 0, 424, 505, 747, 488, 480],
  [1077, 26, 370, 481, 1266, 497, 496],
  [107, 512, 321, 512, 278, 1017, 498],
  [578, 512, 331, 512, 791, 1018, 500],
  [1053, 512, 449, 512, 1282, 1013, 508],
];
function gojoFrame(p: Pose) {
  if (p.nap > 0.52) return 2;
  if (p.run > 0.13) return 1;
  if (p.pet > 0.21) return 3;
  if (p.fire > 0.25 && p.rank >= 3) return 5;
  if (p.rank === 1 && p.fire > 0.09) return 3;
  if (p.up > 0.43 || p.load > 0.32) {
    if (p.castAge < 0.25 || p.up < 0.64) return 3;
    return 4;
  }
  return 0;
}
function drawGojo(c: Context, p: Pose, j = gojoFrame(p)) {
  if (!senseiArt.naturalWidth) return;
  const { t, look, tilt, beat, run: r, nap: n, yawn, fire: f, load: l, pet, blink } = p;
  const [x, y, w, h, ox, oy, z] = sixEyes[j];
  const q = senseiArt.naturalWidth / 1536;
  const art = () => {
    c.globalAlpha = 1;
    c.drawImage(senseiArt, x * q, y * q, w * q, h * q, x, y, w, h);
  };
  function limb(mask: string, cx: number, cy: number, theta: number, tx = 0, ty = 0, compression = 1) {
    c.save();
    pivot(c, cx, cy, theta, tx, ty);
    c.translate(0, cy);
    c.scale(1, compression);
    c.translate(0, -cy);
    c.clip(shape(mask));
    art();
    c.restore();
  }
  c.save();
  c.scale(202 / z, 202 / z);
  const b = sin(t * 2.28);
  c.translate(0, -16 * r * abs(cos(beat)) + 0.84 * b);
  c.rotate(0.019 * tilt + 0.014 * l - 0.028 * f);
  c.translate(-ox, -oy);
  if (j === 1) {
    // 两腿在外套下交替迈步，胯部保留交叠，避免转动缝隙。
    const rear = 'M532 359L624 359Q654 378 684 362L711 370L743 387L674 467H532Z';
    const front = 'M707 373Q751 344 804 349L812 341H962V500H744V403L736 389Z';
    const stride = (1 - sin(beat)) * 0.5;
    pigment(c, 'M686 358L794 347L788 362Q780 371 779 382L713 386L685 375Z', inks.lilac[3]);
    limb(rear, 711, 370, -0.35 * stride, 5 * stride, -2 * stride);
    limb(front, 723, 371, 0.25 * stride, -5 * stride, -4 * stride, 1 - 0.25 * stride);
    c.save();
    except(c, rear);
    except(c, front);
    art();
    c.restore();
  } else if (j === 2) {
    c.save();
    pivot(c, 1264, 974, 0.025 * b, 0, 3 * b);
    art();
    c.restore();
  } else {
    const heads = [
      'M83 0H405V219L333 216L309 208L253 215L172 239L83 212Z',
      '',
      '',
      'M104 512H437V719L330 730L269 739L225 745L225 766L105 805Z',
      'M570 512H898V671L847 693L814 711L779 709L732 727L570 726Z',
      'M1049 511H1450V676L1385 731L1303 766L1214 759L1052 772Z',
    ];
    const neck = [[277, 214], [], [], [275, 730], [781, 710], [1268, 758]][j];
    const head = heads[j];
    const arm = j === 5 ? 'M1361 754L1436 679L1512 691L1512 822L1380 839L1356 809Z' : null;
    const dip = 3 + 2.2 * b + 7 * l + 15 * n + 6 * yawn;
    const roll = 0.033 * look + 0.012 * b + 0.041 * pet * Number(j === 3) + n * 0.085 - 0.025 * f;
    if (j === 3) ellipse(c, 189, 778, 40, 17, inks.lilac[3], 1, 0.43);
    c.save();
    except(c, head);
    if (arm) except(c, arm);
    art();
    c.restore();
    if (arm) limb(arm, 1376, 786, 0.082 * (1 - f) - 0.03 * sin(8 * t) * f);
    c.save();
    pivot(c, neck[0], neck[1], roll, j === 3 ? 0 : 3 * look, dip);
    c.save();
    c.clip(shape(head));
    art();
    c.restore();
    if (blink > 0.01 && gojoEyes[j]) for (const eye of gojoEyes[j]) blinkEye(c, eye, blink, true);
    if (j === 0 && yawn > 0.06) ellipse(c, 301, 174, 14 * yawn, 18 * yawn, inks.red[4]);
    if (j === 4 && l > 0.06) {
      haze(c, 765, 647, 39, 17, inks.frost[0], 0.9 * l);
      sparkStar(c, 769, 642, 10 * l, inks.frost[7], l);
    }
    c.restore();
  }
  c.restore();
}
function drawChihane(c: Context, s: Pose, frame?: number) {
  if (!castArt.naturalWidth) return;
  const { run: r, beat: b, nap: n, blink, yawn, pet, load: l, fire: f, look, tilt, t } = s;
  const cut = frame ?? (f > 0.26 && s.rank !== 2 ? 3 : n > 0.62 || l > 0.47 || (s.rank === 2 && f > 0.3) ? 2 : r > 0.12 ? 1 : 0);
  const rects = [
    [16, 0, 333, 364, 182, 358],
    [363, 0, 344, 363, 541, 358],
    [744, 0, 333, 359, 917, 346],
    [1089, 0, 356, 370, 1270, 354],
  ];
  const [x, y, w, h, ox, oy] = rects[cut];
  const dr = () => {
    c.globalAlpha = 1;
    const r = castArt.naturalWidth / 1448;
    c.drawImage(castArt, x * r, y * r, w * r, h * r, x, y, w, h);
  };
  const split = (path: string, p: number, q: number, angle: number, u = 0, v = 0) => {
    c.save();
    pivot(c, p, q, angle, u, v);
    c.clip(shape(path));
    dr();
    c.restore();
  };
  c.save();
  c.translate(0, -9 * r * abs(cos(b)) - n * 0.85);
  c.scale(0.55, 0.55 * (1 - 0.065 * l - 0.18 * n + 0.016 * sin(t * 2.65)));
  c.rotate((s.rank === 2 ? -0.12 : s.rank === 1 ? 0.09 : -0.08) * f + 0.045 * tilt);
  c.translate(-ox, -oy);
  if (cut === 1) {
    const front = 'M563 297L595 291L611 316L619 311L672 299V367H573L572 311Z',
      back = 'M394 275L439 275L450 283L466 279L478 299L449 313L437 337H395Z';
    const feet = front + back;
    const a = sin(b);
    split(back, 461, 289, -0.42 + 0.42 * a, 8 - 8 * a, -3 * cos(b));
    pigment(c, 'M551 303L592 291L614 309L612 316Q598 317 582 310L566 316L551 314Z', inks.rose[17]);
    split(front, 579, 299, 0.52 - 0.52 * a, -6 + 6 * a, -12 * (1 - a) * 0.5 - 4 * cos(b));
    c.save();
    except(c, feet);
    dr();
    c.restore();
  } else if (cut === 0) {
    const head = 'M8 0H354V178L296 190L251 195L216 198L198 184L165 184L143 198L100 191L8 186Z';
    const left = 'M22 182L93 190L138 208L130 229L111 252L74 270L13 246Z';
    const right = 'M222 208L266 190L321 189L347 249L278 270L244 248L231 229Z';
    const reach = s.reach ?? 0;
    const flutter = 0.088 * sin(t * 3.7) + 0.22 * pet - 0.2 * n + reach * (0.21 + 0.13 * sin(t * 13)) - (s.wingFold ?? 0);
    split(left, 130, 211, flutter);
    split(right, 224, 210, -flutter);
    ellipse(c, 180, 186, 15, 8, inks.cherry[18]);
    c.save();
    except(c, head);
    except(c, left);
    except(c, right);
    dr();
    c.restore();
    c.save();
    pivot(
      c,
      180,
      177,
      0.04 * sin(t * 2) + tilt * 0.1 + n * 0.16 + 0.15 * pet,
      3 * look,
      1 + 3 * sin(t * 2.65) + 11 * l + 9 * n + (s.headDip ?? 0),
    );
    c.save();
    c.clip(shape(head));
    dr();
    c.restore();
    const z = Math.max(blink, n * 1.7);
    if (z > 0.01) for (const eye of sakuraEyes) blinkEye(c, eye, z);
    if (yawn > 0.01) ellipse(c, 182, 159, 6 * yawn, 8 * yawn, inks.cherry[17]);
    c.restore();
  } else if (cut === 3 && s.throwSide) {
    const sleeve = 'M1290 177L1339 165L1376 132L1445 119V231L1342 257L1313 222Z';
    split(sleeve, 1306, 190, 0.22 * (1 - f) - 0.08 * sin(t * 5.2));
    c.save();
    except(c, sleeve);
    dr();
    c.restore();
  } else dr();
  c.restore();
}
// Composite complete poses, so masks, eyes and overlapping limbs fade together.
// Only intermediate frames of a corner gesture need the two small shared buffers.
function poseLayer() {
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 144;
  return canvas.getContext('2d')!;
}
let layers: Context[] | undefined;
function blendPose(c: Context, amount: number, from: (g: Context) => void, to: (g: Context) => void) {
  const k = phase(amount, 0.28, 0.72);
  if (!k) return from(c);
  if (k === 1) return to(c);
  const [base, next] = layers ??= [poseLayer(), poseLayer()];
  for (const g of layers) {
    g.clearRect(0, 0, 160, 144);
    g.save();
    g.setTransform(0.5, 0, 0, 0.5, 80, 124);
    (g === base ? from : to)(g);
    g.restore();
  }
  base.save();
  base.globalCompositeOperation = 'destination-out';
  base.globalAlpha = k;
  base.fillRect(0, 0, 160, 144);
  base.globalCompositeOperation = 'lighter';
  base.drawImage(next.canvas, 0, 0);
  base.restore();
  c.globalAlpha = 1;
  c.drawImage(base.canvas, -160, -248, 320, 288);
}

export function actor(c: Context, id: Companion, x: number, y: number, H: number, d: number, s: Pose) {
  if (H < 1) return;
  c.save();
  c.translate(x, y);
  c.scale((d * H) / 202, H / 202);
  c.translate(0, -s.fire * 6 + s.land * 3);
  c.scale(1 + s.land * 0.07, 1 - s.land * 0.09);
  if (id === 'pikachu') drawPika(c, s);
  else if (id === 'gojo') {
    if (!(s.replying || s.typing) || s.run > 0.13 || s.nap > 0.52 || s.pet > 0.21) drawGojo(c, s);
    else if (s.uncover && s.uncover > 0.28) blendPose(c, s.uncover, g => drawGojo(g, s, 0), g => drawGojo(g, s, 3));
    else if (s.fire > 0.28) blendPose(c, s.fire, g => drawGojo(g, s, 4), g => drawGojo(g, s, 5));
    else blendPose(c, s.up, g => drawGojo(g, s, 0), g => drawGojo(g, s, 4));
  } else if (s.prayer || s.throwSide) {
    blendPose(c, s.prayer ?? s.fire, g => drawChihane(g, s, 0), g => {
      if (s.throwSide) g.scale(s.throwSide * d, 1);
      drawChihane(g, s, s.throwSide ? 3 : 2);
    });
  } else drawChihane(c, s);
  c.restore();
}
