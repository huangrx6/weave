import type { ReactNode } from 'react';
import type { Shape } from './porcelain-avatars';

// Every face sits on a 100-unit canvas. Ears and other raised features leave
// different amounts of space for the expression and the two surface glints.
type Outline = {
  path: string;
  line: number;
  scale?: number;
  detail?: ReactNode;
};

const cream = 'var(--porcelain-cream)';
const pink = 'var(--porcelain-pink)';
const shadow = 'var(--porcelain-shadow)';
const leaf = 'var(--porcelain-leaf)';

export const outlines: Record<Shape, Outline> = {
  pebble: { line: 56, path: 'M4 54C4 31 22 13 50 13S96 31 96 54C96 78 77 87 50 87S4 78 4 54Z' },
  ears: { line: 56, path: 'M7 57Q7 36 13 16Q16 5 25 13L38 22Q50 20 62 22L75 13Q84 5 87 16Q93 36 93 57C93 82 75 91 50 91S7 82 7 57Z' },
  sprout: {
    line: 60,
    path: 'M4 62C4 42 21 23 50 23S96 42 96 62C96 83 76 93 50 93S4 83 4 62Z',
    detail: <g>
      <ellipse cx="50" cy="26" rx="10" ry="2.8" fill={shadow} opacity=".3" />
      <path d="M50 27C44 10 68 3 75 5C75 16 64 25 52 24L51 28Z" fill={leaf} />
      <path d="M51 26C50 14 39 9 27 11C28 21 38 25 48 25L49 28Z" fill="var(--porcelain-leaf-light)" />
    </g>,
  },
  cat: {
    line: 57,
    path: 'M6 59C6 49 9 44 11 39L12 17Q13 3 24 10L41 22Q50 20 59 22L76 10Q87 3 88 17L89 39C92 45 94 51 94 59C94 80 76 92 50 92S6 80 6 59Z',
    detail: <>
      <path d="M18 30Q17 12 24 19L32 25Q23 28 18 33ZM82 30Q83 12 76 19L68 25Q77 28 82 33Z" fill={pink} />
      <path d="M42 24L43 28M50 23V30M58 24L57 28" fill="none" stroke={shadow} strokeWidth="4" strokeLinecap="round" opacity=".42" />
    </>,
  },
  bunny: {
    line: 63, scale: .94,
    path: 'M22 38C14 22 15 6 24 4C35 1 41 19 42 30Q50 29 57 30C62 8 75 4 84 11C93 17 90 33 82 32Q77 31 75 23L73 37Q91 47 91 65C91 85 71 94 50 94S9 85 9 65Q9 48 22 38Z',
    detail: <path d="M28 35C23 22 22 12 26 12S35 24 35 32ZM63 32Q68 14 76 15Q71 19 69 34Z" fill={pink} />,
  },
  bear: {
    line: 56,
    path: 'M13 39C-6 19 22 -4 36 16Q50 12 64 16C78 -4 106 19 87 39C104 73 82 92 50 92S-4 73 13 39Z',
    detail: <>
      <path d="M16 32C8 21 21 11 29 21ZM84 32C92 21 79 11 71 21Z" fill={pink} />
      <ellipse cx="50" cy="67" rx="15" ry="12" fill={cream} opacity=".72" />
    </>,
  },
  puppy: {
    line: 56, scale: .94,
    path: 'M6 38C7 19 21 10 34 16Q50 10 66 16C79 10 93 19 94 38L98 60Q99 77 84 72C78 87 65 92 50 92S22 87 16 72Q1 77 2 60Z',
    detail: <>
      <path d="M34 16C17 25 25 67 14 73Q-1 75 2 55L6 38Q9 9 34 16ZM66 16C83 25 75 67 86 73Q101 75 98 55L94 38Q91 9 66 16Z" fill={shadow} opacity=".85" />
      <path d="M29 72C28 58 43 65 50 59C57 65 72 58 71 72Q67 84 50 84Q33 84 29 72Z" fill={cream} opacity=".65" />
    </>,
  },
  fox: {
    line: 54, scale: .97,
    path: 'M13 45L8 15Q7 1 19 8L40 21Q50 19 60 21L81 8Q93 1 92 15L87 45Q100 58 96 65C92 75 61 93 50 93S8 75 4 65Q0 58 13 45Z',
    detail: <>
      <path d="M19 36L15 14L33 26ZM81 36L85 14L67 26Z" fill={shadow} />
      <path d="M5 60C18 56 36 62 50 70C64 62 82 56 95 60C98 73 61 92 50 92S2 73 5 60Z" fill={cream} opacity=".84" />
    </>,
  },
  frog: {
    line: 45, scale: 1.05,
    path: 'M8 47C2 17 30 3 49 24Q50 25 51 24C70 3 98 17 92 47C110 84 72 92 50 92S-10 84 8 47Z',
    detail: <ellipse cx="50" cy="73" rx="28" ry="14" fill={cream} opacity=".48" />,
  },
  chick: {
    line: 57,
    path: 'M7 58C7 36 21 23 39 20C27 4 45 3 50 15C55 -3 71 6 61 20C79 23 93 36 93 58C93 81 73 93 50 93S7 81 7 58Z',
    detail: <path d="M9 56Q-4 56 4 70Q14 83 19 73ZM91 56Q104 56 96 70Q86 83 81 73Z" fill="var(--porcelain-light)" />,
  },
  octopus: {
    line: 47,
    path: 'M11 54C7 30 23 10 50 10S93 30 89 54C87 65 105 75 92 85Q84 92 74 82C74 97 54 98 50 85C46 98 26 97 26 82Q16 92 8 85C-5 75 13 65 11 54Z',
  },
  cloud: {
    line: 57,
    path: 'M22 85C-3 85 -5 49 15 44C13 31 24 23 34 26C46 3 79 13 80 39C105 42 103 85 77 85Q65 95 50 86Q35 95 22 85Z',
  },
  star: {
    line: 52, scale: .85,
    path: 'M37 19Q50 -8 63 19L69 31L85 33Q109 36 91 55L79 66L81 80Q84 102 62 91L50 84L38 91Q16 102 19 80L21 66L9 55Q-9 36 15 33L31 31Z',
  },
  flower: {
    line: 51, scale: .9,
    path: 'M32 24C32 -3 68 -3 68 24C92 10 108 43 83 51C108 65 89 94 68 78C68 104 32 104 32 78C11 94 -8 65 17 51C-8 43 8 10 32 24Z',
    detail: <circle cx="50" cy="51" r="29" fill={cream} opacity=".58" />,
  },
  ghost: {
    line: 48,
    path: 'M10 49C10 24 27 8 50 8S90 24 90 49Q90 70 95 80C98 92 88 98 77 90Q70 81 63 89Q50 103 37 89Q30 81 23 90C12 98 2 92 5 80Q10 70 10 49Z',
  },
  pudding: {
    line: 60, scale: .96,
    path: 'M16 31Q19 15 50 15T84 31L95 73C98 97 2 97 5 73Z',
    detail: <path d="M16 31Q19 15 50 15T84 31L86 40Q78 36 73 40C63 47 64 29 49 39S33 32 26 39Q19 43 14 39Z" fill={shadow} opacity=".8" />,
  },
  mushroom: {
    line: 67, scale: .81,
    path: 'M20 56C-12 54 5 7 50 7S112 54 80 56C88 86 73 94 50 94S12 86 20 56Z',
    detail: <g fill={cream}>
      <path d="M20 55Q50 48 80 55C88 86 73 94 50 94S12 86 20 55Z" opacity=".82" />
      <circle cx="25" cy="35" r="8" /><circle cx="51" cy="21" r="9" /><circle cx="76" cy="36" r="7" />
    </g>,
  },
  drop: { line: 58, scale: .95, path: 'M44 9C54 -2 56 15 72 25C110 53 88 94 50 94C10 94 -10 58 44 9Z' },
  square: { line: 52, path: 'M50 8C82 8 92 18 92 49C92 79 82 91 50 91C18 91 8 79 8 49C8 18 18 8 50 8Z' },
  arch: { line: 56, path: 'M9 50C9 26 26 8 50 8C74 8 91 26 91 50V70Q91 90 71 90H29Q9 90 9 70Z' },
  capsule: { line: 51, path: 'M33 20H67A31 31 0 0 1 67 82H33A31 31 0 0 1 33 20Z' },
  orb: { line: 52, path: 'M50 6A44 44 0 1 1 50 94A44 44 0 1 1 50 6Z' },
  hex: { line: 52, path: 'M40 8Q50 2 60 8L83 21Q92 26 92 36V63Q92 73 83 78L60 91Q50 97 40 91L17 78Q8 73 8 63V36Q8 26 17 21Z' },
  diamond: { line: 51, scale: .92, path: 'M38 10Q50 2 62 10Q79 22 91 39Q99 50 91 61Q79 78 62 90Q50 98 38 90Q21 78 9 61Q1 50 9 39Q21 22 38 10Z' },
  bud: { line: 45, scale: .94, path: 'M50 92C40 92 4 64 4 37C4 12 29 1 46 18Q50 22 54 18C71 1 96 12 96 37C96 64 60 92 50 92Z' },
  shield: { line: 47, scale: .96, path: 'M9 28Q9 17 20 14Q50 5 80 14Q91 17 91 28V44Q91 76 56 91Q50 94 44 91Q9 76 9 44Z' },
};
