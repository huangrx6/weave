import { useRef } from 'react';
import { useMotionCanvas } from '../../shared/ui/motion/useMotionCanvas';

// The provider supplies a rolling window of normalized microphone samples.
// Keep the rest state quiet, and release the envelope more slowly than it attacks.
export function DictationWave({ levels, processing, captioned = false }: {
  levels: number[];
  processing: boolean;
  captioned?: boolean;
}) {
  const envelope = useRef({ level: 0, fold: 0, inset: 0, time: 0 });
  const ref = useMotionCanvas(({ ctx, width, height, now, still, ink }) => {
    const state = envelope.current;
    const dt = Math.min(80, now - state.time);
    state.time = now;
    const amplitude = Math.sqrt(Math.max(0, ...levels.slice(-4)));
    state.level += (amplitude - state.level) * (1 - Math.exp(-dt / (amplitude > state.level ? 45 : 160)));
    state.fold += (Number(processing) - state.fold) * (1 - Math.exp(-dt / 120));
    state.inset += (Number(captioned) - state.inset) * (1 - Math.exp(-dt / 85));
    const h = height - Math.min(26, height * .4) * (still ? Number(captioned) : state.inset);
    const t = still ? 0 : now * .0033;
    const fold = still ? Number(processing) : state.fold;
    // A quiet carrier keeps the three strands legible between words.
    const power = still ? .72 : .5 + .91 * state.level;
    const span = width * (1 - .16 * fold);
    const left = (width - span) / 2;
    const density = width < 140 || still ? 8 : 22;
    const steps = Math.min(160, Math.ceil(width / 3));
    const crest = still ? .5 : (now % 1650) / 1650 * 1.6 - .3;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = ink;
    for (let band = 0; band < 3; band++) {
      const phase = band * 2.05;
      const points = [];
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const a = u * 2 * Math.PI;
        const taper = Math.sin(Math.PI * u) ** .86;
        const ripple = Math.sin(a * (band === 0 ? 1.72 : 1.43) - t * (band === 1 ? -1 : .84) + phase);
        const swell = .74 + .27 * Math.cos(a * 1.45 - t + phase);
        const energy = power * (.46 + .54 * swell);
        const twist = 2.25 * a - t * .86 + phase;
        const curve = energy * (ripple * .26 + .12 * Math.cos(a - t * .43 + phase));
        // Fold into a travelling braid for as long as recognition takes.
        const pulse = Math.exp(-58 * (u - crest) ** 2);
        const braid = (.169 + .088 * pulse) * Math.sin(a * 1.84 - t * 1.32 + phase);
        const y = h * (.5 + taper * ((1 - fold) * .31 * Math.tanh(curve / .31) + fold * braid));
        const spread = h * taper * ((1 - fold) * energy * (.112 + .05 * Math.cos(a * 1.7 + phase + t))
          + fold * (.059 + .066 * pulse) + .022);
        points.push({ x: left + span * u, y, dx: spread * Math.sin(twist), dy: spread * Math.cos(twist) });
      }
      for (let j = 0; j < density; j++) {
        const f = 2 * j / (density - 1) - 1;
        ctx.beginPath();
        for (const { x, y, dx, dy } of points) {
          ctx.lineTo(x + .5 * dx * f, y + dy * f + .25 * dx * (1 - f * f));
        }
        ctx.globalAlpha = .115 + .29 * f * f + .075 * Math.cos(j * 2.18 + t + phase);
        ctx.lineWidth = Math.abs(f) === 1 ? 1.1 : .58;
        ctx.stroke();
      }
    }
    return true;
  });
  return <canvas className="dictation-wave" aria-hidden="true" ref={ref} />;
}

export function DictationPreview({ text }: { text: string }) {
  return <span className="dictation-preview" aria-live="off">
    <span dir="auto">{text}</span>
  </span>;
}

export function DictationSignal({ levels, processing, preview }: {
  levels: number[];
  processing: boolean;
  preview: string;
}) {
  return <div className="dictation-signal">
    <DictationWave levels={levels} processing={processing} captioned={Boolean(preview)} />
    {preview && <DictationPreview text={preview} />}
  </div>;
}
