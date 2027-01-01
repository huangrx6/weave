import { type CSSProperties, useEffect, useId, useRef } from 'react';
import type { Eyes, Material, Porcelain, Shape } from './porcelain-avatars';
import { watchPorcelainFace } from './porcelain-motion';
import { outlines } from './porcelain-shapes';
import './styles/porcelain-avatar.css';

const glint = 'var(--porcelain-glint)';
const highlight = 'var(--porcelain-pupil)';
const focus = <rect x="-4.5" y="-9" width="9" height="18" rx="4.5" />;
const open = <>
  <ellipse rx="5.6" ry="7" />
  <circle cx="-1.5" cy="-2.5" r="2" fill={highlight} />
</>;
const arc = <path d="M-5.5 2Q0 -6 5.5 2" stroke="currentColor" strokeWidth="4.3" fill="none" />;
const sparkle = <>
  <ellipse rx="6.7" ry="8" fill="var(--porcelain-sparkle, currentColor)" />
  <path d="M-1 -6Q0 -2 3 -2Q0 -1 -1 2Q-2 -1 -5 -2Q-2 -2 -1 -6Z" fill={highlight} />
  <circle cx="2.5" cy="3.3" r="1.35" fill={highlight} />
</>;
const heart = <path d="M0 -3C-5 -10 -12 -1 0 6.5C12 -1 5 -10 0 -3Z" />;
const sleepy = <path d="M-5.5 -1Q0 5 5.5 -1" stroke="currentColor" strokeWidth="4" fill="none" />;
const squeeze = <path d="M-4 -4L4 0L-4 4" stroke="currentColor" strokeWidth="4" fill="none" />;
const keen = <>
  <circle cy="1" r="4.5" />
  <path d="M-5 -8L3 -6" stroke="currentColor" strokeWidth="3" />
</>;
const calm = <rect x="-6" y="-2.5" width="12" height="5" rx="2.5" />;
const pout = (side: number) => <>
  {open}
  <path d="M-5 -10L1 -12" transform={`scale(${side} 1)`} stroke="currentColor" strokeWidth="2.6" />
</>;
const grin = <path d="M-5 6Q0 13 5 6" />;
const happy = <>
  <path d="M-6 5Q0 6 6 5Q5 13 0 13Q-5 13 -6 5Z" fill="currentColor" />
  <ellipse cy="11" rx="3.8" ry="2.2" fill="var(--porcelain-pink)" stroke="none" />
</>;
const kitten = <path d="M-7 7Q-4 13 0 7Q4 13 7 7" />;

const expressions = {
  focus: [focus, focus, null],
  smile: [arc, arc, grin],
  wink: [open, arc, kitten],
  sparkle: [sparkle, sparkle, grin],
  heart: [heart, heart, grin],
  squint: [squeeze, squeeze, happy],
  curious: [open, open, <path d="M-4 7Q1 11 5 5" />],
  round: [<circle r="5" />, <circle r="5" />, kitten],
  calm: [calm, calm, <path d="M-3 8H3" />],
  crescent: [sleepy, sleepy, grin],
  keen: [keen, keen, grin],
  pout: [pout(1), pout(-1), <path d="M-4 10Q0 5 4 10" />],
};

function expression(eyes: Eyes) {
  const [left, right, mouth] = expressions[eyes];
  // Mirror only directional expressions. Both eyes catch the same light.
  const mirror = eyes === 'squint' || eyes === 'keen';
  return <>
    <g className="porcelain-eyes" fill="currentColor">
      <g transform="translate(-15)">{left}</g>
      <g transform={mirror ? 'translate(15) scale(-1 1)' : 'translate(15)'}>{right}</g>
    </g>
    {mouth && <g stroke="currentColor" strokeWidth="3.2" fill="none">{mouth}</g>}
  </>;
}

// Show just the feature that changes. Keep the fully shaded face in the preview.
export function ShapeSample({ shape }: { shape: Shape }) {
  const { path, detail, line, scale = 1 } = outlines[shape];
  return <svg aria-hidden="true" viewBox="0 0 100 100" fill="currentColor" stroke="none">
    <path d={path} />
    {detail}
    <g transform={`translate(50 ${line}) scale(${scale})`} fill="var(--dialog-surface)">
      <rect x="-20" y="-7" width="9" height="15" rx="4.5" />
      <rect x="11" y="-7" width="9" height="15" rx="4.5" />
    </g>
  </svg>;
}

export function ExpressionSample({ eyes }: { eyes: Eyes }) {
  return <svg aria-hidden="true" viewBox="-29 -26 58 58" stroke="none" strokeLinecap="round" strokeLinejoin="round">
    {expression(eyes)}
  </svg>;
}

function Surface({ material, path, line }: { material: Material; path: string; line: number }) {
  const id = useId();
  return <>
    <defs>
      <radialGradient id={id} cx=".48" cy=".43" r=".59" fx=".31" fy=".18">
        <stop stopColor="var(--porcelain-key)" />
        <stop offset=".32" stopColor="var(--porcelain-light)" />
        <stop offset=".66" stopColor="var(--porcelain-tone)" />
        <stop offset=".91" stopColor="var(--porcelain-shadow)" />
        <stop offset="1" stopColor="var(--porcelain-edge)" />
      </radialGradient>
      {material === 'plush' && <filter id={id + '-nap'} colorInterpolationFilters="sRGB">
        {/* Ruffle the edge and shade each tuft from the same static noise field.
            The features sit above this layer so they stay legible at roster size. */}
        <feTurbulence type="fractalNoise" baseFrequency=".49 .32" numOctaves="3" seed="19" result="fibers" />
        <feDisplacementMap in="SourceGraphic" in2="fibers" xChannelSelector="R" yChannelSelector="G"
          scale="7" result="fleece" />
        <feColorMatrix in="fibers" type="saturate" values="0" />
        <feComponentTransfer><feFuncA type="linear" slope=".35" /></feComponentTransfer>
        <feComposite in2="fleece" operator="atop" />
      </filter>}
      {material === 'pearl' && <linearGradient id={id + '-pearl'} x2=".74" y2="1">
        <stop stopColor="var(--porcelain-aqua)" />
        <stop offset=".24" stopColor="var(--porcelain-lilac)" />
        <stop offset=".4" stopColor={glint} />
        <stop offset=".54" stopColor="var(--porcelain-peach)" stopOpacity=".5" />
        <stop offset=".72" stopColor="var(--porcelain-aqua)" />
        <stop offset=".9" stopColor="var(--porcelain-lilac)" />
        <stop offset="1" stopColor={glint} />
      </linearGradient>}
    </defs>
    <path d={path} fill={`url(#${id})`} stroke="var(--porcelain-shadow)" strokeOpacity=".4"
      filter={material === 'plush' ? `url(#${id}-nap)` : undefined} />
    {material === 'pearl' && <>
      <path d={path} fill={`url(#${id}-pearl)`} opacity="var(--porcelain-sheen, .58)" />
      <g transform={`translate(68 ${line - 21}) scale(.8)`} fill={glint}>
        <path d="M0 -11Q1 -1 9 0Q1 1 0 11Q-1 1 -9 0Q-1 -1 0 -11Z" />
        <circle cx="-10" cy="6" r="2.4" />
      </g>
    </>}
    {material === 'jelly' && <g transform={`translate(32 ${line - 21}) scale(.84)`} fill={glint}>
      <ellipse rx="10" ry="4.7" transform="rotate(-31)" opacity=".88" />
      <circle cx="-10" cy="10" r="3" opacity=".72" />
    </g>}
  </>;
}

export function MaterialSample({ color, material }: Pick<Porcelain, 'color' | 'material'>) {
  return <span className="porcelain-avatar" aria-hidden="true" data-color={color} data-material={material}
    style={{ '--porcelain-tone': `var(--porcelain-${color})` } as CSSProperties}>
    <svg className="porcelain-face" viewBox="0 0 100 100" focusable="false">
      <Surface material={material} path={outlines.orb.path} line={outlines.orb.line} />
    </svg>
  </span>;
}

export function PorcelainAvatar({ shape, eyes, color, material, className = '', still, playful }: Porcelain & {
  className?: string;
  still?: boolean;
  playful?: boolean;
}) {
  const face = useRef<HTMLSpanElement>(null);
  const gaze = useRef<SVGGElement>(null);
  const { line, scale = 1, path, detail } = outlines[shape];
  useEffect(() => {
    if (!still && face.current && gaze.current) return watchPorcelainFace(face.current, gaze.current, !!playful);
  }, [still, playful]);

  return <span className={`porcelain-avatar ${className}`} ref={face} aria-hidden="true"
    data-shape={shape} data-eyes={eyes} data-color={color} data-material={material} data-playful={playful || undefined}
    style={{ '--porcelain-tone': `var(--porcelain-${color})` } as CSSProperties}>
    <svg className="porcelain-face" viewBox="0 0 100 100" focusable="false">
      <Surface material={material} path={path} line={line} />
      {detail}
      <g transform={`translate(50 ${line}) scale(${scale})`} strokeLinecap="round" strokeLinejoin="round">
        <g ref={gaze} className="porcelain-gaze">
          {eyes !== 'focus' && <g fill="var(--porcelain-blush)" opacity=".52">
            <ellipse cx="-24" cy="9" rx="6.2" ry="3.3" />
            <ellipse cx="24" cy="9" rx="6.2" ry="3.3" />
          </g>}
          <g className="porcelain-expression">{expression(eyes)}</g>
          {playful && <g className="porcelain-smile">{expression('smile')}</g>}
        </g>
      </g>
    </svg>
  </span>;
}
