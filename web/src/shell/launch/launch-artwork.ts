import mark from '../../../../assets/pi-mark.svg?raw';
import { createRibbons, ramp } from './launch-ribbons';

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const bell = (value: number) => Math.exp(-value * value);

// Use the product mark as the capital. Each following stroke has an x offset,
// a reveal order and a length for drawing progressively along the path.
const e = 'M65.4 37.5H91.5C91.5 29.4 86 23.9 78.8 23.9C70.8 23.9 65.1 29.9 65.1 37.8C65.1 46.2 70.9 51.5 79.5 51.5C84.4 51.5 87.6 49.9 90 47.4';
const glyphs: [string, number, number, number][] = [
  [e, 0, 0, 106],
  ['M129.9 37.8C129.9 29.7 124.1 23.9 116.5 23.9C108.9 23.9 103 29.9 103 37.8C103 45.7 108.9 51.5 116.5 51.5C124.1 51.5 129.9 45.7 129.9 37.8', 0, 1, 90],
  ['M130 24.4V51.2', 0, 1.5, 27],
  ['M140.8 24.4L151.3 49C152.8 52.5 155.8 52.5 157.3 49L167.8 24.4', 0, 2, 64],
  [e, 108.5, 3, 106],
];

export function createLaunchArtwork(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Launch canvas unavailable');
  const ctx = context;
  const { clientWidth: width, clientHeight: height } = canvas;
  const ratio = Math.min(2, window.devicePixelRatio);
  canvas.width = Math.ceil(width * ratio);
  canvas.height = Math.ceil(height * ratio);
  const style = getComputedStyle(canvas);
  const tones = [style.backgroundColor];
  for (let step = 1; step < 10; step++) {
    ctx.fillStyle = style.getPropertyValue('--launch-tone-' + step);
    tones.push(ctx.fillStyle);
  }
  tones.push(style.color);
  const shade = (light: number) => tones[Math.round(10 * clamp(light))];
  const logo = new DOMParser().parseFromString(mark, 'image/svg+xml');
  const strokes = Array.from(logo.querySelectorAll('path'), node => new Path2D(node.getAttribute('d')!));
  const letters = glyphs.map(([d, offset, order, length]) => ({ path: new Path2D(d), offset, order, length }));
  const field = Math.min(1.22, width / 732, height / 346);
  const scale = Math.min(width / 235, .84 + .24 * clamp((width - 300) / 530));
  let drawBand: ReturnType<typeof createRibbons> | undefined;

  // Project a twisting sheet of silk on each side. Vary the phase across
  // filaments, so the light rolls along them without moving the lettering.
  function fringe(side: number, edge: number, seconds: number, opacity: number) {
    const span = Math.min(345, (width / 2 - edge) * .97);
    if (span < 6 || opacity < .002) return;
    const phase = seconds * 1.68 + (side < 0 ? 0 : 1.1);
    const sweep = phase * .84 + (side < 0 ? 1.15 : -.45);
    const amplitude = Math.min(1.18, span / 208) * scale;
    ctx.save();
    ctx.translate(side * edge, (side < 0 ? -4 : 6) * scale);
    ctx.scale(side, 1);
    const points = [];
    for (let i = 0; i <= 88; i++) {
      const u = i / 88, taper = Math.sin(Math.PI * u) ** .72;
      const bend = 1.76 * Math.PI * u + phase * side;
      const turn = 3.63 * Math.PI * u - 1.08 * side * phase;
      const y = amplitude * taper * (22 * Math.sin(bend) + 9 * Math.cos(bend * 1.57 + phase * .26));
      const spread = amplitude * taper * (22 + 8 * Math.cos(u * Math.PI * 2.3 - .9 * phase));
      points.push({ x: u * span, y, dx: spread * Math.sin(turn * .69), dy: spread * Math.cos(turn * .69), taper });
    }
    for (let i = 0; i < 24; i++) {
      const v = i / 23 * 2 - 1;
      const light = ctx.createLinearGradient(0, 0, span, 0);
      for (let j = 0; j <= 16; j++) {
        const u = j / 16;
        const wave = Math.cos(7 * u - side * sweep + v * .62);
        const intensity = .31 + .59 * bell((wave - .79) * 3.8) + .19 * Math.sin(5.4 * u + phase * .75 + v * .8);
        light.addColorStop(u, shade(Math.sin(Math.PI * u) ** .62 * intensity));
      }
      const loose = amplitude * Math.sin(5 * v + phase * .7) * (.5 + 3 * v * v);
      ctx.beginPath();
      for (const { x, y, dx, dy, taper } of points) {
        ctx.lineTo(x + dx * v * .6, y + dy * v + .31 * dx * (1 - v * v) + taper * loose);
      }
      ctx.lineWidth = (.55 + .26 * Math.sin(i * 7.43) ** 2) * scale;
      ctx.strokeStyle = light;
      ctx.globalAlpha = opacity * (.46 + .35 * v * v);
      ctx.stroke();
    }
    ctx.restore();
  }

  function highlights(seconds: number, opacity: number) {
    strokes.forEach((path, i) => {
      ctx.save();
      ctx.clip(path);
      const gleam = ctx.createLinearGradient(5, 7, 52, 55);
      for (let j = 0; j <= 20; j++) {
        const pulse = j / 20 * 5.7 - seconds * 2.83 + i * 1.65;
        gleam.addColorStop(j / 20, shade(.68 + .32 * Math.sin(pulse)));
      }
      ctx.lineWidth = .55;
      ctx.strokeStyle = gleam;
      for (let k = 0; k < 10; k++) {
        const offset = (i === 0 ? 1 : -1) * 1.65 * Math.sin(seconds * 1.78 + k * .29);
        const x = [2, 16, 41][i] + k * 1.42;
        ctx.beginPath();
        ctx.moveTo(x, i === 0 ? 4 : 58);
        ctx.bezierCurveTo(x + 4 + offset, i === 0 ? 23 : 41, x + 10 - offset, i === 0 ? 43 : 19, x + 16, i === 0 ? 60 : 3);
        ctx.globalAlpha = opacity * (.14 + .13 * Math.sin(k * 1.2 + seconds * 2));
        ctx.stroke();
      }
      ctx.restore();
    });
  }

  function material(seconds: number, offset = 0) {
    const gradient = ctx.createLinearGradient(-offset, 0, 203 - offset, 17 + 8 * Math.cos(seconds * 1.6));
    for (let i = 0; i <= 52; i++) {
      const u = i / 52, p = Math.PI * (u * .89 - seconds / 3.15);
      const valley = .22 * bell(Math.sin(p + .31) / .37);
      const sheen = .16 * bell(Math.sin(p - .46) / .25);
      const fold = .07 * Math.cos(4 * Math.PI * u - seconds * 2.1);
      gradient.addColorStop(u, shade(.88 + sheen - valley + fold));
    }
    return gradient;
  }

  function word(t: number, opacity: number, still: boolean) {
    const seconds = t / 1000;
    const paint = still ? style.color : material(seconds);
    ctx.globalAlpha = opacity;
    ctx.fillStyle = paint;
    for (const path of strokes) ctx.fill(path);
    if (!still) highlights(seconds, opacity);
    ctx.lineJoin = ctx.lineCap = 'round';
    ctx.lineWidth = 7.65;
    for (const { path, offset, order, length } of letters) {
      const enter = clamp((t - 553 - order * 63) / 331);
      if (!enter) continue;
      ctx.save();
      ctx.strokeStyle = offset && !still ? material(seconds, offset) : paint;
      ctx.globalAlpha = opacity * ramp(enter, 0, .41);
      const lag = (1 - enter) ** 4;
      ctx.translate(offset + 4 * lag, 0);
      if (enter < 1) ctx.setLineDash([length * (1 - lag), 200]);
      ctx.stroke(path);
      ctx.restore();
    }
  }

  return (elapsed: number, still: boolean) => {
    const t = still ? 1200 : elapsed;
    const position = 32 + 71.6 * ramp(t, 492, 979);
    const zoom = scale + (1 - ramp(t, 60, 712)) * 1.82 * field + (1 - ramp(t, 479, 907)) * .46;
    const solid = ramp(t, 467, 568);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2 - 3 * scale);
    if (solid < 1) {
      drawBand ??= createRibbons(ctx, shade);
      ctx.save();
      const center = field * (1 - ramp(t, 0, 215));
      ctx.translate(18 * center + (32 - position) * zoom, 15 * center);
      for (let i = 0; i < 3; i++) drawBand(i, t, zoom, field);
      ctx.restore();
    }
    if (solid > 0) {
      if (!still) {
        const edge = (position - 1) * zoom;
        const flow = ramp(t, 411, 953);
        fringe(-1, edge, t / 1000, flow);
        fringe(1, edge, t / 1000, flow);
      }
      ctx.save();
      ctx.translate(-position * zoom, -32 * zoom);
      ctx.scale(zoom, zoom);
      word(t, solid, still);
      ctx.restore();
    }
  };
}
