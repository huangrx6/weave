import { memo, useId } from 'react';
import { grain } from 'weave-ink';
import { SymbolMark } from './BoardSymbol';
import { iconFor } from './board-icons';
import type { CastNode, Slide } from './board-cast';
import './styles/board-scenes.css';

type SceneProps = { slide: Slide; amount: (id: string) => number };

// Both peaks use the same zero baseline. Only their height carries data.
// Fixed grain, outline and snowcap travel together when a value is corrected.
const grainPath = grain({ x: 0, y: 0, w: 200, h: 100 }, 7, 6);
const mountain = 'M1 100L27 86L38 72L48 69L72 37L80 34L100 0L136 54L143 53L181 92L199 100Z';

const Summit = memo(function Summit({ node, show }: { node: CastNode; show: number }) {
  const id = useId();
  return <div className="cast-summit" data-cast-node={node.id} style={{ opacity: Math.min(1, show * 3) }}>
    <div className="cast-ascent">
      <div className="cast-elevation" style={{ height: (node.ratio ?? 0) * show * 100 + '%' }}>
        <strong>{node.value}</strong>
        <svg viewBox="0 0 200 100" preserveAspectRatio="none" aria-hidden="true">
          <defs><clipPath id={id}><path d={mountain} /></clipPath></defs>
          <path d={mountain} fill="currentColor" fillOpacity=".18" />
          <g clipPath={'url(#' + id + ')'}>
            <path fill="currentColor" fillOpacity=".46" d="M100 0L92 36L103 31L76 65L88 58L48 102H204V0Z" />
            <path d={grainPath} fill="none" stroke="currentColor" strokeWidth="1.5" opacity=".6" />
            <path fill="var(--shuttle-paper)" d="M57 39L86 26L82 42L99 25L114 40L115 32L150 50V-2H63Z" />
          </g>
          <path d={mountain} fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" strokeWidth="1.6" />
        </svg>
      </div>
    </div>
    <span>{node.label}</span>
  </div>;
});

export function Altitude({ slide, amount }: SceneProps) {
  const change = slide.change!;
  const [first, last] = slide.nodes;
  const show = amount(last.id);
  const long = [first.value, last.value, change.delta].some(text => text && text.length > 10);
  return <div className="cast-altitude" data-view="bars" data-direction={change.direction} data-long={long || undefined}>
    <Summit node={first} show={amount(first.id)} />
    <Summit node={last} show={show} />
    <div className="cast-altitude-gap" style={{ opacity: show }}>
      <svg aria-hidden="true" viewBox="0 0 92 32">
        <path d="M3 21Q38 2 88 19L79 11M89 19L76 23" />
      </svg>
      <span>{change.direction === 'up' ? '增加 ' : change.direction === 'down' ? '减少 ' : ''}{change.delta}</span>
    </div>
  </div>;
}

// These are discrete events, so spacing conveys order, never elapsed time.
export function Timetable({ slide, amount }: SceneProps) {
  return <ol className="cast-itinerary" aria-label="按时间顺序">
    {slide.nodes.map((node, i) => <li key={node.id} data-cast-node={node.id}
      style={{ opacity: amount(node.id) }}>
      <time dateTime={node.time!.padStart(5, '0')}>{node.time}</time>
      <span className="itinerary-line" aria-hidden="true">
        {i > 0 && <svg viewBox="0 0 160 32" preserveAspectRatio="none">
          <path d={i % 2 ? 'M0 16C46 -11 100 42 160 16' : 'M0 16Q80 -6 160 16'} vectorEffect="non-scaling-stroke" />
        </svg>}
        <i />
      </span>
      <SymbolMark icon={node.icon} precision={false} />
      <span>{node.label}</span>
    </li>)}
  </ol>;
}

export function Collection({ slide, amount }: SceneProps) {
  const icon = iconFor(slide.title || '');
  return <div className="cast-collection" data-size={slide.nodes.length}>
    <div className="cast-collection-hub">
      <svg viewBox="0 0 140 130" preserveAspectRatio="none" aria-hidden="true">
        <path d="M66 5 C153 0 159 119 78 124 C-9 132 -16 6 71 5Z" />
        <path d="M40 11Q70 -3 107 14M15 48Q11 61 13 74M79 119Q116 113 123 93" />
      </svg>
      <SymbolMark icon={icon === 'light' ? 'box' : icon} precision={false} />
      <strong>{slide.title}</strong>
    </div>
    {slide.nodes.map(node => <div key={node.id} className="cast-part" data-cast-node={node.id}
      style={{ opacity: amount(node.id) }}>
      <SymbolMark icon={node.icon} precision={false} />
      <span>{node.label}</span>
    </div>)}
  </div>;
}
