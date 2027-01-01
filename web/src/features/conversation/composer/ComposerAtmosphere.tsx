import { memo, useEffect, useId, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { MotionScene, useMotionSuite } from '../../../shared/ui/motion/MotionScene';
import { motionRank, type Companion } from '../../../shared/ui/motion/suites';
import type { ThinkingLevel } from '../../../types/model-types';
import { motionEnabled } from '../../../shared/lib/motion';
import { getActivePreferences, subscribeActivePreferences, type ComposerAtmosphereStyle } from '../../../shared/lib/preferences';
import '../styles/composer-atmosphere.css';

interface ComposerActivity {
  effort?: ThinkingLevel;
  typing: number;
  busy: boolean;
  streaming?: boolean;
  obscured?: boolean;
}

export const ComposerAtmosphere = memo(function ComposerAtmosphere(activity: ComposerActivity) {
  const suite = useMotionSuite();
  const style = useSyncExternalStore(subscribeActivePreferences, () => getActivePreferences().composerAtmosphere);
  if (suite !== 'custom') return <ComposerCompanion suite={suite} {...activity} />;
  return style === 'off' ? null : <AtmosphereField style={style} />;
});

function ComposerCompanion({ suite, effort, typing, busy, streaming, obscured }: ComposerActivity & { suite: Companion }) {
  const target = useRef<HTMLSpanElement>(null);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    const host = target.current?.parentElement;
    if (!host) return;
    const focus = () => setFocused(!!host.querySelector('.composer-editor:focus'));
    focus();
    host.addEventListener('focusin', focus);
    host.addEventListener('focusout', focus);
    return () => {
      host.removeEventListener('focusin', focus);
      host.removeEventListener('focusout', focus);
    };
  }, []);
  return <span ref={target} className="composer-companion" hidden={obscured} onClick={e => e.stopPropagation()}>
    <MotionScene variant="corner" suite={suite} rank={motionRank(effort)}
      typing={typing} busy={busy} streaming={streaming} focused={focused} />
  </span>;
}

function StringGlint() {
  const glint = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const node = glint.current;
    const field = node?.parentElement;
    const host = field?.parentElement;
    if (!node || !host) return;
    // A continuous typing run shares one pass. Never read the draft or move the caret.
    const play = (event: Event) => {
      if (!(event.target instanceof HTMLElement && event.target.matches('.composer-editor, .appearance-atmosphere-preview input'))) return;
      if (node.hasAttribute('data-playing') || (event instanceof InputEvent && event.isComposing) || !motionEnabled()) return;
      node.setAttribute('data-playing', '');
    };
    const stop = () => node.removeAttribute('data-playing');
    host.addEventListener('input', play);
    node.addEventListener('animationend', stop);
    node.addEventListener('animationcancel', stop);
    return () => {
      host.removeEventListener('input', play);
      node.removeEventListener('animationend', stop);
      node.removeEventListener('animationcancel', stop);
    };
  }, []);
  return <span ref={glint} className="atmosphere-glint" />;
}

// The paths stretch with the editor. Keep strokes, snow crystals and stars in CSS pixels.
function LightStrings() {
  const id = useId();
  return <svg viewBox="0 0 600 34" preserveAspectRatio="none" fill="none">
    <defs>
      <linearGradient id={id}>
        <stop stopColor="var(--meteor-ink)" />
        <stop offset=".32" stopColor="var(--rain-ink)" />
        <stop offset=".57" stopColor="var(--celebration-mint)" />
        <stop offset=".83" stopColor="var(--meteor-ink)" />
        <stop offset="1" stopColor="var(--snow-ink)" />
      </linearGradient>
    </defs>
    <g stroke={`url(#${id})`}>
      <path d="M-60 26 C42 31 88 4 165 20 S274 34 368 19 S487 10 550 25 Q603 39 660 12" />
      <path d="M-60 16 Q31 7 133 25 T330 22 T498 20 T660 17" />
      <path d="M-60 29 C45 4 66 36 169 25 S262 5 351 23 S446 32 531 15 Q587 5 660 29" />
    </g>
  </svg>;
}

function Constellation({ sample }: { sample: boolean }) {
  const groups = sample
    ? [[[4, 26], [24, 9], [43, 21], [68, 15], [84, 7], [94, 22]]]
    : [
      [[2, 24], [8, 12], [13, 15], [17, 23], [23, 9], [27, 20], [21, 29], [17, 23]],
      [[34, 14], [41, 25], [46, 7], [51, 21], [60, 13]],
      [[68, 23], [75, 11], [81, 16], [84, 27], [91, 16], [98, 20]],
    ];
  const stars = new Map(groups.flat().map(([x, y]) => [x, y]));
  return <>
    <svg viewBox="0 0 100 34" preserveAspectRatio="none" fill="none">
      {groups.map(points => <polyline key={points[0][0]} points={points.join(' ')} />)}
    </svg>
    {Array.from(stars, ([x, y]) =>
      <i key={x} style={{ left: x + '%', top: y, '--phase': 1 - x / 100 } as CSSProperties} />)}
  </>;
}

// Stable spacing and staggered starts keep the field still on rerenders while typing.
export function AtmosphereField({ style, sample = false }: { style: ComposerAtmosphereStyle; sample?: boolean }) {
  return <span className={sample ? 'atmosphere-field is-sample' : 'atmosphere-field'} data-weather={style} aria-hidden="true">
    {renderAtmosphere(style, sample)}
  </span>;
}

function renderAtmosphere(style: ComposerAtmosphereStyle, sample: boolean) {
  if (style === 'off') return null;
  if (style === 'silk') return <><LightStrings />{!sample && <StringGlint />}</>;
  if (style === 'stars') return <Constellation sample={sample} />;
  const count = sample ? 6 : { snow: 24, rain: 21, meteors: 9, leaves: 14, sakura: 14 }[style];
  return Array.from({ length: count }, (_, index) => {
    const phase = (index * .618 + .28) % 1;
    return <i key={index} style={{
      left: ((index + .22 + phase * .56) * 100 / count) + '%',
      '--phase': phase,
    } as CSSProperties}>
      {style === 'snow' && index % 4 === 1 && <svg viewBox="0 0 16 16" stroke="currentColor" strokeLinecap="round" fill="none">
        {[0, 60, 120].map(angle => <path key={angle} transform={`rotate(${angle} 8 8)`}
          d="M8 1v14M6 2.5l2 2 2-2M6 13.5l2-2 2 2" />)}
      </svg>}
    </i>;
  });
}
