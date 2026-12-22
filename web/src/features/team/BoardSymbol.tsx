import { memo } from 'react';
import { useCanvasStyle } from '../../shared/sketch/useCanvasStyle';
import { inkConnector } from './BoardInk';

// Small, local vocabulary. The model never supplies SVG, coordinates or markup.
const marks = {
  angle: 'M47 30A19 19 0 1 1 9 30A19 19 0 1 1 47 30 M2 30H57 M28 3V54 M28 30L40 15V30 M36 30Q36 25 33 24',
  vector: 'M7 48L39 6L38 17M39 6L29 10 M7 48L54 36L47 44M54 36L44 32 M17 35Q23 37 23 44',
  bell: 'M3 47H57 M5 43C23 42 22 6 30 6S37 42 55 43 M30 51V44M30 36V30M30 22V17',
  cut: 'M25 33 C22 21 3 24 6 39 C8 52 26 50 25 33 M34 34 Q33 49 45 48 C62 48 57 22 43 27 Q33 28 34 34 M23 30 L50 4 M38 29 L12 4',
  palette: 'M31 4 C-1 4 -5 50 25 51 C41 52 27 37 42 35 C68 34 56 4 31 4 M14 27 Q15 21 19 26 Q20 32 14 27 M23 15 Q28 10 29 16 Q28 21 23 15 M38 14 Q43 10 44 17 Q40 21 38 14',
  export: 'M9 31 L9 47 L51 47 L51 31 M30 36 L30 4 M17 16 L30 4 L43 17',
  clock: 'M31 6 C2 4 1 49 30 50 C60 51 61 7 31 6 M30 13 L30 28 L41 33 M26 2 L35 2',
  person: 'M31 5 C17 4 17 25 31 25 C44 25 44 5 31 5 M13 49 Q12 29 30 29 Q49 29 48 49',
  group: 'M29 7 C18 6 17 25 29 25 C40 25 41 7 29 7 M13 47 Q14 29 29 29 Q45 29 45 47 M42 11 Q55 13 46 25 M46 29 Q56 30 57 43 M15 12 Q15 15 12 24 M12 29 Q4 31 3 44',
  box: 'M5 15 L29 5 L55 14 L55 39 L31 51 L6 40 L5 15 L31 25 L55 14 M31 25 L31 51 M18 10 L44 20 L44 29',
  document: 'M12 49 L11 4 L38 4 L49 15 L48 50 L12 49 M37 6 L37 16 L47 16 M19 23 L40 23 M19 31 L39 31 M19 39 L31 39',
  screen: 'M5 7 L55 7 L54 39 L6 38 L5 7 M30 39 L30 47 M18 48 L43 48 M12 14 L16 14 M21 14 L24 14 M15 23 L43 23 M15 29 L32 29',
  cloud: 'M15 42 C0 41 0 23 12 21 C14 4 37 4 41 18 C57 13 64 42 46 42 L15 42',
  server: 'M8 5 L51 5 L52 18 L8 18 Z M8 21 L52 21 L52 34 L8 34 Z M8 37 L51 37 L51 49 L8 49 Z M14 12 L18 12 M14 27 L18 27 M14 43 L18 43',
  route: 'M8 37 C0 37 0 50 8 50 C17 49 17 37 8 37 M16 43 L42 43 Q55 35 42 28 L18 27 Q4 19 18 11 L50 11 M43 3 L52 11 L44 19',
  flag: 'M13 52 L12 5 C23 0 33 16 49 5 L47 29 C31 40 25 21 14 29 M6 51 L24 51',
  tool: 'M49 6 L39 16 L31 10 L39 2 Q19 1 23 21 L4 41 L13 50 L32 30 Q54 31 49 6',
  search: 'M24 5 C-1 5 0 40 24 40 C48 40 48 5 24 5 M37 35 L53 50 M13 22 Q13 15 21 12',
  light: 'M23 40 C23 33 12 30 14 18 C16 1 43 1 46 18 C47 31 38 32 37 40 L23 40 M24 45 L36 45 M27 50 L33 50 M4 20 L8 20 M51 19 L57 18',
  lock: 'M10 23 L49 23 L49 49 L10 49 Z M18 22 C14 -2 45 -2 41 22 M30 32 L30 40',
};

export const SymbolMark = memo(function SymbolMark({ icon, precision }: { icon: string; precision: boolean }) {
  const path = Object.hasOwn(marks, icon) ? marks[icon as keyof typeof marks] : marks.box;
  if (useCanvasStyle() === 'sketch' && !precision) {
    return <svg className="sketch-symbol sketch-glyph" viewBox="0 0 76 72" aria-hidden="true">
      <path fill="var(--glyph-wash)" d="M9 26Q6 17 28 11T63 14Q74 33 60 48T22 59Q6 59 9 26Z" />
      <path className="ink-contour" pathLength="1" d={inkConnector(path, 67)} transform="translate(8 8)" />
      <path className="ink-contour" pathLength="1" d="M57 8l3 -6 M62 12l7 -5" />
    </svg>;
  }
  return <svg className="sketch-symbol" viewBox="0 0 60 56" aria-hidden="true">
    <path className="ink-contour" pathLength="1" d={precision ? path : inkConnector(path, 18)} />
  </svg>;
});
