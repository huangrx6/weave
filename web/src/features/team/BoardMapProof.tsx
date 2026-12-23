import { useLayoutEffect, useRef } from 'react';
import { Markdown } from '../../shared/markdown/Markdown';

export type MapSelection = { opened?: number; select: (next?: number) => void };

export function BoardMapProof({ start, quote }: { start: number; quote: string }) {
  const proof = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = proof.current;
    const viewport = el?.closest<HTMLElement>('.turn-content-scroll');
    if (!el || !viewport) return;
    const box = viewport.getBoundingClientRect();
    if (!box.height) return;
    const top = (el.getBoundingClientRect().top - box.top) * viewport.offsetHeight / box.height;
    const delta = top + Math.min(140, el.offsetHeight) - viewport.clientHeight;
    if (delta > 0) viewport.scrollTop += delta;
  }, [start]);
  return <div ref={proof} className="map-proof" data-start={start} aria-live="polite">
    <Markdown>{quote}</Markdown>
  </div>;
}
