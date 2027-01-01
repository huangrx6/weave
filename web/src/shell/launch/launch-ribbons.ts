// Each band is bounded by the two sides of a stroke in assets/pi-mark.svg.
// Knots are [progress, x, y] or [progress, x, y, control1X, control1Y, control2X, control2Y].
type Knot = [number, number, number] | [number, number, number, number, number, number, number];
const edges: Knot[][][] = [
  [
    [[0, 8.5, 9], [.14, 14.3, 13.7, 11.7, 9, 13.4, 10.7], [.74, 20.7, 35.6], [1, 14.8, 53.4]],
    [[0, 8.5, 9], [.14, 3, 17, 4, 9, 1.5, 12], [.88, 11.8, 48.5], [1, 14.8, 53.4, 12.4, 50.6, 13.3, 52.2]]
  ], [
    [[0, 16.7, 54.6], [.405, 27.4, 19.6], [.595, 36.8, 19.6, 28.9, 14.3, 35.2, 14.3], [.87, 43.6, 41.7], [1, 40, 53.2]],
    [[0, 16.7, 54.6], [.19, 27.9, 47.8, 22.7, 56.4, 26.4, 53.1], [.5, 32, 34.5], [.81, 36.1, 47.8], [1, 40, 53.2, 36.8, 50.2, 38.1, 52.1]]
  ], [
    [[0, 42, 54.5], [.86, 53.7, 13.7], [1, 59, 9, 54.5, 10.6, 56.3, 9]],
    [[0, 42, 54.5], [.18, 54.2, 48.6, 47.3, 56.3, 52.6, 54.1], [.86, 63.4, 16.8], [1, 59, 9, 64.6, 12.4, 62.9, 9]]
  ]
];
const curves: Knot[][] = [
  [[0, -306, -25], [.66, -87, 24, -218, -122, -142, -77], [1, -8, 17, -58, 77, -27, 54]],
  [[0, -241, 43], [.50, -2, -53, -119, 106, -84, -54], [1, 231, 29, 82, -52, 119, 119]],
  [[0, 9, 20], [.33, 92, 13, 38, 78, 68, 64], [1, 308, -46, 139, -89, 215, -103]]
];

const samples = 116;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const bell = (value: number) => Math.exp(-value * value);
const mix = (from: number, to: number, t: number) => from + (to - from) * t;

export function ramp(t: number, start: number, end: number) {
  const u = clamp((t - start) / (end - start));
  return u * u * (3 - 2 * u);
}

function point(path: Knot[], u: number) {
  let i = 1;
  while (i < path.length - 1 && u > path[i][0]) i++;
  const a = path[i - 1], b = path[i];
  const t = clamp((u - a[0]) / (b[0] - a[0])), k = 1 - t;
  if (b.length === 3) return [mix(a[1], b[1], t), mix(a[2], b[2], t)];
  const cubic = (start: number, c1: number, c2: number, end: number) =>
    k ** 3 * start + 3 * k * k * t * c1 + 3 * k * t * t * c2 + t ** 3 * end;
  return [cubic(a[1], b[3], b[5], b[1]), cubic(a[2], b[4], b[6], b[2])];
}

// Sample each centreline and its normal once. Twist and perspective change with
// time, while the landing positions on the two edges of the W stay fixed.
function mesh() {
  return edges.map(([inner, outer], i) => Array.from({ length: samples + 1 }, (_, j) => {
    const u = j / samples;
    const [ax, ay] = point(inner, u), [bx, by] = point(outer, u);
    const [x, y] = point(curves[i], u);
    const [x0, y0] = point(curves[i], u - .002), [x1, y1] = point(curves[i], u + .002);
    const angle = Math.atan2(y1 - y0, x1 - x0);
    return {
      u, x, y, nx: -Math.sin(angle), ny: Math.cos(angle),
      px: (ax + bx) / 2 - 32, py: (ay + by) / 2 - 32, vx: (bx - ax) / 2, vy: (by - ay) / 2,
    };
  }));
}

export function createRibbons(ctx: CanvasRenderingContext2D, shade: (value: number) => string) {
  const bands = mesh();
  return function drawBand(index: number, t: number, scale: number, field: number) {
    const open = 1 - ramp(t, 40 + index * 23, 491 + index * 29);
    const fuse = ramp(t, 274, 547);
    const settled = ramp(t, 460, 645);
    const tail = 1 - ramp(t, 210, 500);
    const phase = (t + 120 * (1 - ramp(t, 0, 468))) * .006 - index * .86;
    const weight = field * open;
    const drift = weight * 19 * Math.sin(phase);
    const points = bands[index].map(({ u, x, y, nx, ny, px, py, vx, vy }) => {
      const twist = 1.4 * Math.sin((u * 2.5 + index * .42) * Math.PI - phase * .82 - .6);
      const swell = Math.sin(Math.PI * u);
      const width = weight * (index === 1 ? 30 : 28) * (.22 + .78 * swell ** .59);
      const projected = width * Math.cos(twist), depth = width * Math.sin(twist);
      const curl = weight * 18 * Math.sin(Math.PI * 2 * u + phase) * swell;
      const z = 1 + weight * .11 * Math.sin(phase + Math.PI * 2 * u);
      const f = (1 - open) * scale;
      return {
        x: f * px + weight * x * z + nx * curl + drift * (u - .5),
        y: f * py + weight * y * z + ny * curl + drift * (index === 1 ? -.44 : .55),
        dx: vx * f + nx * projected, dy: vy * f + ny * projected,
        kx: nx * depth, ky: ny * depth,
      };
    });

    function trace(v: number, bend: number, reverse = false) {
      const q = bend * (1 - v * v);
      for (let i = 0; i <= samples; i++) {
        const p = points[reverse ? samples - i : i];
        ctx.lineTo(p.x + p.dx * v + p.kx * q, p.y + p.dy * v + p.ky * q);
      }
    }
    function strip(center: number, radius: number, bend: number) {
      ctx.beginPath();
      trace(center - radius, bend);
      trace(center + radius, bend, true);
      ctx.closePath();
    }
    function silk(v: number, fiber: number) {
      const first = points[0], last = points[samples];
      const gradient = ctx.createLinearGradient(first.x, first.y, last.x, last.y);
      for (let h = 0; h <= 18; h++) {
        const u = h / 18;
        const a = (u * 2.48 + index * .42) * Math.PI - phase * .82 - v * .36;
        const sheen = .31 + .18 * Math.cos(a) + .17 * Math.cos(a * 2.27 - .34);
        const glint = .64 * bell(Math.sin(a + .32) * 3.5) + .31 * bell((u - t * .0027 + .03 * index - .04 * v - .11) * 7);
        const edge = .16 * v ** 6;
        const light = mix((sheen + glint + edge) * fiber, .91 + .09 * v, settled);
        const ends = ramp(Math.min(u, 1 - u), 0, .2);
        gradient.addColorStop(u, shade(light * (1 - tail * (1 - ends) * .985)));
      }
      return gradient;
    }

    ctx.save();
    strip(0, 1, .09);
    ctx.save();
    ctx.shadowColor = ctx.fillStyle = shade(0);
    ctx.shadowOffsetY = 2.8 * open * ctx.getTransform().a;
    ctx.shadowBlur = 7 * open * ctx.getTransform().a;
    ctx.globalAlpha = mix(.45, 1, fuse);
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = silk(0, .75);
    ctx.globalAlpha = mix(.26, .97, fuse);
    ctx.fill();
    ctx.globalAlpha = 1;
    const count = 26;
    for (let s = 0; s < count; s++) {
      const v = 2 * (s + .5) / count - 1;
      const radius = mix(.55 + .2 * Math.sin(s * 3.8), 1.45, fuse) / count;
      const offset = .076 * open * Math.sin(s * 19.7 + index * 2.2) * Math.abs(v) ** 3;
      strip(v + offset, radius, .09 + .07 * open * Math.sin(s * .6 + index));
      ctx.fillStyle = silk(v, 1 + .15 * Math.sin(s * 13.39));
      ctx.fill();
    }
    for (let s = 0; s < 6 && open > .01; s++) {
      const v = (s % 2 === 0 ? 1 : -1) * (1 + .115 * (s + 1) * open);
      ctx.beginPath();
      trace(v, .13 + .08 * Math.sin(s + phase));
      ctx.strokeStyle = silk(v, .97);
      ctx.lineWidth = .58;
      ctx.globalAlpha = open * (.54 - .045 * s);
      ctx.stroke();
    }
    ctx.restore();
  };
}
