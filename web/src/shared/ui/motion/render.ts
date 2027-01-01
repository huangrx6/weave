import type { Companion } from './suites';
import { inks } from './inks.ts';
import {
  type Ctx,
  sin,
  cos,
  abs,
  PI,
  T,
  sat,
  wave,
  frac,
  rnd,
  ease,
  mix,
  clamp,
  pulse,
  seg,
  haze,
  oval,
  facet,
  sparkStar,
  naturalBlink,
  heart,
  petal,
  polyline,
} from './brush';
import { actor, neutralPose } from './actors';
import { type Frame } from './animation';
import { films, gem, crane, frost, bolt, purple, red, ray, voltage, fragments } from './motifs';
import { landArt } from './art';
import { paintSkill } from './skills';
import { paintRail } from './rails';
import { paintLoading } from './loading';
import { replyBackdrop, replyScene } from './reply-scene';
import { drawTypingSakura } from './typing-sakura';
import { drawTypingGojo } from './typing-gojo';
import { drawTypingPikachu } from './typing-pikachu';

const typingArt = { sakura: drawTypingSakura, gojo: drawTypingGojo, pikachu: drawTypingPikachu };

function landscape(c: Ctx, choice: Companion, x: number, y: number, width: number, opacity: number) {
  if (!landArt.naturalWidth) return;
  const [sx, sy, sw, sh] = films[choice].back,
    h = (width * sh) / sw,
    q = landArt.naturalWidth / 1536;
  c.globalAlpha = sat(opacity);
  c.drawImage(landArt, sx * q, sy * q, sw * q, sh * q, x, y - h, width, h);
}
function trackScene(c: Ctx, w: number, ground: number, scale: number, m: Frame) {
  const mini = m.props.variant === 'corner',
    loose = !m.rail,
    replying = mini && m.active && m.reply.visible > 0;
  const p = m.pose(),
    { time: t, level, choice, active, dark, ratio } = m;
  const quick =
    active &&
    choice === 'pikachu' &&
    level === 3 &&
    m.pending === false &&
    abs(m.dashFrom - m.pos) < 0.04 &&
    t - m.cast < 0.62 &&
    p.run < 0.2;
  const dashTime = quick ? sat((t - m.cast - 0.12) / 0.32) : 1;
  const D = quick ? 1 : m.face;
  if (quick) {
    p.run = pulse(t - m.cast, 0.04, 0.1, 0.39, 0.515);
    p.fire = 0;
    p.beat = t * 32;
  }
  const height = loose ? Math.min(w * 0.197, ground * 0.77, 218) : Math.min(w * 0.193, (ground - 22 * scale) * 0.81, 180);
  const H = Math.max(1, height) * (choice === 'pikachu' ? (level === 2 ? 0.94 : 0.92) : choice === 'gojo' ? 1.08 : 0.97);
  const top = loose ? 0 : (choice === 'sakura' ? 10 + 24 * ratio : 12 + 16 * ratio) * scale;
  const floor = ground - top * 0.92;

  const X = w * (0.1 + 0.8 * m.pos),
    Y = floor - H * 0.02;
  const a = t - m.cast,
    power = pulse(a, 0.36, 0.55, 1.04, 1.56),
    lift =
      active && level
        ? (choice === 'pikachu'
            ? [0, 0.05, 0, 0.015, 0.15]
            : choice === 'gojo'
              ? [0, 0, 0.02, 0, 0.025]
              : [0, 0.05, 0.1, 0.15, 0.18])[level]
        : 0;
  const hop = (p.reach ?? 0) * (choice === 'sakura' ? 0.125 : choice === 'pikachu' ? 0.09 : 0);
  const y = Y - H * (lift * power * (1 - p.run) + 0.045 * p.pet + hop);
  const x = quick && t - m.cast > 0.079 ? mix(w * 0.1, X, 1 - (1 - dashTime) ** 1.65) : X;
  const hues = films[choice].hues;
  const base = choice === 'sakura' ? (dark ? 0.83 : 0.95) : choice === 'pikachu' ? (dark ? 0.88 : 1) : 0.86;
  c.save();
  const sceneryWidth = w * 0.96;
  const sceneH = Math.min(ground * 0.76, sceneryWidth * 0.22);
  if (replying) replyBackdrop(c, m, w, ground);
  c.save();
  c.translate(w * 0.02, ground - 1);
  c.scale(1, sceneH / (sceneryWidth * (films[choice].back[3] / 1536)));
  landscape(
    c,
    choice,
    0,
    0,
    sceneryWidth,
    (mini ? 0.85 : choice === 'sakura' ? 0.64 + 0.13 * ratio : 0.91 - 0.13 * (level > 1 ? power : 0)) * base,
  );
  c.restore();
  if (!mini) {
    for (let j = 0; j < 30; j++) {
      const u = frac(rnd(j * 3) + t * (0.03 + 0.013 * rnd(j + 11))),
        v = wave(t * 2 + j);
      const x = 4 + u * (w - 8),
        y = ground * (0.08 + 0.83 * rnd(j + 4)) + 4 * sin(t * 2 + j);
      if (choice === 'sakura' && j % 3 === 0) petal(c, x, y, 2.2 + 3.8 * rnd(j + 9), j + t, Math.min(v, 0.82));
      else sparkStar(c, x, y, 1 + v * 3.13, hues[j % 3], v * 0.73);
    }
  }
  for (const e of m.stars) {
    const v = sat((t - e.t) / 0.7),
      xx = w * (0.1 + e.x * 0.8);
    const yy = e.stop ? ground : floor;
    const R = (e.stop ? 0.25 : 0.08) * H;
    if (e.stop) oval(c, xx, yy, R * (0.3 + v), R * 0.4 * v, hues[0], 1 - v, Math.max(0.9, H * 0.016));
    for (let i = 0; i < (e.stop ? 5 : 2); i++) {
      const x = xx - e.d * (v * R * 1.72 * (rnd(i + 13) - 0.27)),
        y = yy - R * 1.65 * sin(v * PI) * (0.2 + rnd(i + 5));
      if (choice === 'sakura') petal(c, x, y, R * 0.26, t + i, 1 - v);
      else if (choice === 'pikachu') voltage(c, x, y, R * 0.29, bolt, 1 - v, i / 3);
      else gem(c, x, y, R * 0.22, i % 2 ? frost : purple, 1 - v, t);
    }
  }
  haze(c, X, floor, H * 0.51, H * 0.096, hues[0], 0.45);
  const casting = a < (m.grand ? 2.23 : 1.72) || m.energy > 0.06;
  const typing = p.typing ?? 0;
  function drawInput(front: boolean) {
    c.save();
    c.translate(x, y);
    c.scale(w / 174, 1);
    typingArt[choice](c, p, m.typing, typing, front);
    c.restore();
  }
  if (!mini || casting) paintSkill(c, m, w, H, x, y, D, p, false);
  else if (replying) replyScene(c, m, p, w, y, false);
  if (typing && !casting) drawInput(false);
  const k = H / 202;
  const sprint = choice === 'pikachu' && level === 3;
  if (sprint && active) {
    const dist = m.dashFrom;
    const toward = abs(dist - m.pos) > 0.03 ? Math.sign(m.pos - dist) : m.dir;
    const dash = p.run > 0.12 ? p.run : pulse(a, 0, 0.073, 0.16, 0.53);
    const dx = (quick ? 1 : toward) * Math.min(2.1 * H, abs(x - w * (0.1 + 0.8 * dist)) + 0.71 * H);
    if (dash > 0.01) {
      for (let i = 0; i < 16; i++) {
        const u = frac(rnd(i) + t * 3.61),
          v = H * (0.11 + 0.51 * rnd(12 + i)),
          ax = x - dx * u;
        const col = i % 3 ? inks.lemon[14] : inks.frost[1];
        seg(c, ax, y - v, ax - 0.45 * dx, y - v, col, 0.87 + rnd(22 + i) * 2, dash * (1 - u * 0.73));
      }
      for (let i = 1; i < 4; i++) {
        const xx = x - dx * i * 0.24;
        const z = H * 0.14;
        haze(c, xx, y - H * 0.3, z * 3, z, inks.lemon[8], dash * 0.46);
        facet(
          c,
          [
            [xx - 0.2 * z, y - z * 0.86],
            [xx - 3 * dx * 0.18, y - z * 1.4],
            [xx + z, y - z * 2.7],
            [xx - z, y - z * 2.2],
            [xx + 0.8 * z, y - z * 3.1],
          ],
          i % 2 ? inks.lemon[13] : inks.frost[4],
          dash * (0.55 - 0.08 * i),
        );
      }
      if (p.run < 0.17) fragments(c, x, y - 0.11 * H, 0.49 * H, a, 0.63, bolt, 19);
    }
  }
  c.save();
  c.translate(x, y);
  if (active) c.scale(1 - 0.115 * pulse(t - m.turn, 0, 0.06, 0.08, 0.16), 1);
  if (quick && t - m.cast < 0.18) {
    const z = pulse(t - m.cast, 0, 0.09, 0.1, 0.18);
    sparkStar(c, 0, -H * 0.31, H * 0.56 * z, bolt[0], z);
  }
  actor(c, choice, 0, 0, H, D, p);
  c.restore();
  if (p.nap > 0.18) {
    for (let i = 0; i < 3; i++) {
      const u = frac(0.46 * t + i / 3),
        a = sin(PI * u) * p.nap;
      const left = x + D * H * (0.32 + 0.29 * u),
        yy = y - H * (0.4 + 0.46 * u),
        r = H * (0.027 + 0.021 * u);
      polyline(
        c,
        [
          [left - r, yy - r],
          [left + r, yy - r],
          [left - r, yy + r],
          [left + r, yy + r],
        ],
        dark ? hues[1] : hues[0],
        1.4 * k + 0.25,
        a,
      );
    }
  } else if (mini && !casting) {
    if (replying) replyScene(c, m, p, w, y, true);
    if (typing) drawInput(true);
    const idle = sat(1 - m.reply.visible - typing);
    const u = 2 + 6 * sin(t * 2),
      z = clamp(x + D * H * 0.78, 9, w - 9);
    if (choice === 'pikachu') voltage(c, z, y - H * 0.46 + u * 0.45, 3.8 + level * 0.54, bolt, idle * 0.89);
    else if (choice === 'gojo')
      sparkStar(
        c,
        x + D * H * 0.12,
        y - H * 0.65,
        1.82 + level * 0.38,
        level === 4 ? purple[1] : level === 3 ? red[1] : frost[1],
        idle * 0.84,
      );
    else crane(c, t, z, y - H * 0.48 + u * 0.67, 0.92 + level * 0.11, idle * 0.91, D, 0.1);
  } else paintSkill(c, m, w, H, x, y, D, p, true);
  if (p.pet > 0.04) heart(c, x + D * 0.39 * H, y - 0.78 * H, H * 0.066, p.pet);
  c.restore();
}

// Only the area above the editing surface is interactive. The reflected artwork
// fades under the first line and recedes as soon as a draft is present.
function corner(c: Ctx, w: number, h: number, frame: Frame) {
  const { choice, props, time: t } = frame;
  const y = Math.min(h, 44),
    [glint, light] = films[choice].hues;
  c.save();
  c.beginPath();
  c.rect(0, 0, w, y);
  c.clip();
  trackScene(c, w, y - 0.5, 0.22, frame);
  c.restore();
  const opacity = props.typing ? 0.08 : props.focused ? 0.27 : 0.18;
  c.save();
  c.translate(0, y);
  c.scale(1, -1);
  landscape(c, choice, 0, 0, w, opacity);
  c.restore();
  c.save();
  c.beginPath();
  c.rect(0, y, w, h - y);
  c.clip();
  haze(c, w / 2, y, w * 0.6, 25, glint, opacity * 0.62);
  if (choice === 'pikachu') ray(c, t, w, 46, 5, 46, 7, bolt, opacity, 0.9, 7);
  if (choice === 'gojo') for (let j = 0; j < 3; j++) oval(c, w / 2, y, 37 + 18 * j, 9 + 3 * j, light, opacity, 0.82);
  if (choice === 'sakura')
    for (let i = 0; i < 8; i++) petal(c, w * frac(t * 0.07 + rnd(i)), y + 19 * rnd(i + 1), 2.5, t + i, opacity);
  c.restore();
}

function icon(c: Ctx, w: number, h: number, m: Frame) {
  const { variant } = m.props,
    { choice, time: t, active } = m;
  const success = variant === 'success';
  const p = neutralPose(t);
  p.rank = 2;
  p.up = 1;
  const x = w / 2;
  const H = Math.min(w * 0.85, h * 0.9);
  if (success && active) {
    p.pet = pulse(t, 0, 0.19, 0.61, 0.91);
    p.blink = naturalBlink(t - 0.14);
  }
  actor(c, choice, x, (h + H) * 0.5 - H * 0.06 * p.pet, H, 1, p);
  if (success && active && t < 1.2) {
    for (let i = 0; i < 7; i++) {
      const a = ((i + 0.32) * T) / 7,
        r = H * (0.2 + 0.6 * ease(t / 0.91));
      const u = x + cos(a) * r,
        v = h * 0.5 + sin(a) * r;
      const op = pulse(t, 0, 0.21, 0.47, 1.15);
      if (choice === 'sakura') petal(c, u, v, H * 0.09, t + i, op);
      if (choice === 'pikachu') voltage(c, u, v, H * 0.16, bolt, op);
      if (choice === 'gojo') sparkStar(c, u, v, H * 0.1, i % 2 ? red[1] : frost[1], op);
    }
  }
}

export function paint(c: Ctx, w: number, h: number, frame: Frame) {
  if (w < 4 || h < 4) return;
  if (frame.props.variant === 'loading') {
    return paintLoading(c, w, h, frame.choice, frame.active ? frame.time : 0, frame.dark);
  }
  c.save();
  c.clearRect(0, 0, w, h);
  c.lineCap = c.lineJoin = 'round';
  c.imageSmoothingQuality = 'high';
  switch (frame.props.variant) {
    case 'rail': {
      const k = Math.min(0.79, w / 480),
        y = h - 4 - 40 * k;
      trackScene(c, w, y, k, frame);
      paintRail(c, w, y, k, frame);
      break;
    }
    case 'actor':
      trackScene(c, w, h - 3, 1, frame);
      break;
    case 'corner':
      corner(c, w, h, frame);
      break;
    default:
      icon(c, w, h, frame);
  }
  c.restore();
}
export { Frame } from './animation';
export { ready } from './art';
