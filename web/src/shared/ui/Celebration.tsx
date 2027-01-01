import type { CSSProperties } from 'react';
import type { CelebrationStyle } from '../lib/preferences';
import '../styles/celebration.css';

const counts = { confetti: 12, sparkles: 6, comets: 2, petals: 9, pixels: 16 };

/** The picker shows the same shapes as the toast, frozen at their widest point. */
export function Celebration({ style, sample = false }: { style: CelebrationStyle; sample?: boolean }) {
  if (style === 'none') return null;
  const count = counts[style];
  return <span className={`celebration ${sample ? 'celebration-sample' : 'pi-toast-burst'}`}
    data-effect={style} aria-hidden="true">
    {Array.from({ length: count }, (_, i) =>
      <i key={i} style={{ '--piece': i, '--angle': (360 * i / count) + 'deg' } as CSSProperties} />)}
  </span>;
}
