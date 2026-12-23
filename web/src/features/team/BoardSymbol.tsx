import { memo } from 'react';
import world from '../../../../assets/board/world.webp';
import tools from '../../../../assets/board/tools.webp';
import objects from '../../../../assets/board/objects.webp';
import { useCanvasStyle } from '../../shared/sketch/useCanvasStyle';
import { inkConnector } from './BoardInk';

// Small, local vocabulary. The model never supplies SVG, coordinates or markup.
const marks = {
  book: 'M3 11Q16 5 30 13Q42 5 57 11V46Q43 40 30 48Q15 41 3 46ZM30 13V48M9 20Q17 16 24 21M36 21Q43 16 51 20M9 30Q17 26 24 31',
  flask: 'M20 5H40M24 6V22L8 44Q6 50 13 50H46Q56 50 50 42L36 21V6M17 31Q27 36 42 31M23 39H25M36 41H37',
  plant: 'M17 36H44L40 51H20ZM30 36Q29 21 38 13M31 29Q11 31 7 11Q30 9 31 29M32 24Q31 4 53 5Q48 23 32 24',
  globe: 'M28 5A19 19 0 1 0 28 43A19 19 0 1 0 28 5M18 9L24 24L45 21M45 4Q67 49 25 48L29 52H40',
  house: 'M4 27L30 5L56 27H50V49H10V27ZM25 49V33H36V49M40 13V6H47V20',
  store: 'M6 23L13 6H47L55 23Q49 34 39 23Q30 33 21 23Q12 34 6 23M11 29V49H50V29M32 49V33H43V49',
  truck: 'M6 40V11H36V40H21M36 19H47L56 31V40H50M40 21V30H54M9 42A6 6 0 1 0 21 42A6 6 0 1 0 9 42M38 42A6 6 0 1 0 50 42A6 6 0 1 0 38 42',
  train: 'M6 41V17Q7 9 34 9Q47 9 56 34Q58 40 49 41ZM7 49H54M35 10L40 25H52M14 18V26H26V18Z',
  plane: 'M7 41L2 29L16 32L25 24L6 14L17 10L36 17Q54 1 56 10Q57 17 43 25L36 48L26 51L29 32Z',
  map: 'M5 13L21 6L39 14L54 8V43L39 50L21 43L5 50ZM21 6V43M39 14V50M10 36L30 25L46 30',
  hill: 'M4 44L24 12L38 33L45 21L56 44ZM16 25L22 29L26 23L32 25M43 6A5 5 0 1 0 43 16A5 5 0 1 0 43 6',
  cup: 'M6 21H44V32Q43 49 25 49Q6 48 6 34ZM44 25Q61 23 53 35L44 38M19 16Q12 11 21 4M31 16Q24 11 32 4',
  coin: 'M8 14C8 2 52 2 52 14C52 26 8 26 8 14V42C8 54 52 54 52 42V14M8 28Q26 41 52 28',
  bag: 'M11 16H49L54 49H6ZM21 25V12C21 0 39 0 39 12V25',
  music: 'M6 32C6 -3 54 -3 54 32M6 29H17V48H6ZM43 29H54V48H43Z',
  film: 'M6 21H53V48H6ZM6 21L4 12L50 3L53 12ZM6 30H53M14 19L19 10M34 15L40 6M15 42H42',
  gateway: 'M8 49L9 13L50 13L51 49M5 49H16V19H43V49H55M4 12L30 4L56 12M21 31H38L31 24M38 31L31 38',
  cursor: 'M10 7L21 48L29 34L44 49L51 42L36 28L51 22Z M5 24L1 29M29 8L34 3M13 3L14 1',
  database: 'M9 12C8 2 51 2 51 12C51 22 8 22 9 12V43C10 53 51 53 51 43L51 12M9 22C9 33 51 33 51 22M9 33C10 44 50 44 51 33',
  verify: 'M48 15C36 -5 3 4 6 30C8 59 52 57 52 25M17 26L27 37L56 7',
  download: 'M29 4Q28 20 30 35L18 23M30 35L42 22M7 31L7 47Q29 49 53 47L53 30M39 41L40 41M45 41L46 41',
  gauge: 'M6 42C-3 0 61 -5 54 41L36 42M24 42L6 42M14 21L18 25M11 32H16M25 12L26 18M37 11L36 17M47 32L51 32M30 33L46 18 M30 33C22 33 23 45 30 45C38 45 38 33 30 33',
  parse: 'M7 5Q24 7 41 5L42 20M7 5L6 44L24 44M14 15L33 15M13 23H23M13 31H19 M30 36C29 20 51 21 50 34C49 48 30 48 30 36 M47 43L56 52',
  mailbox: 'M6 13Q29 11 53 13L54 45L7 46Z M7 14L30 33L53 13M8 44L23 28M52 44L37 28 M20 7L43 5',
  chat: 'M8 8Q26 5 52 8L54 38L30 39L17 49L18 38L6 39Z M16 19H43 M16 28L32 27',
  picture: 'M8 10L52 7L54 43L10 46Z M11 39L23 24L32 32L40 22L53 36 M19 18A4 4 0 1 0 27 18A4 4 0 1 0 19 18 M5 15L3 50L48 52',
  terminal: 'M6 10Q25 6 53 9L55 46L6 47Z M7 18L53 17M13 13H14M19 13H20M17 26L25 32L18 39M31 38H43',
  pencil: 'M42 4Q48 3 54 14L22 47L6 50L10 35Z M10 35L21 46M11 47L8 44 M37 10L48 20 M18 36L40 14M28 51Q41 49 56 50',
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

// Hand-coloured counterparts of the line glyphs. Keep semantic names identical
// across styles. No asset URL or image bounds ever come from the conversation.
const objectsSheet = { url: objects, width: 1448, height: 1086, tile: 310 };
const toolsSheet = { url: tools, width: 1402, height: 1122, tile: 266 };
const objectsAt = (x: number, y: number) => ({ ...objectsSheet, x, y });
const toolsAt = (x: number, y: number) => ({ ...toolsSheet, x, y });
const worldAt = (x: number, y: number) => ({ url: world, width: 1254, height: 1254, tile: 310, x, y });
const illustrations = {
  book: worldAt(1, 11), flask: worldAt(315, 7), plant: worldAt(627, 12), globe: worldAt(944, 15),
  house: worldAt(1, 325), store: worldAt(317, 329), truck: worldAt(627, 328), train: worldAt(944, 328),
  plane: worldAt(2, 638), map: worldAt(312, 634), hill: worldAt(628, 629), cup: worldAt(944, 633),
  coin: worldAt(0, 944), bag: worldAt(310, 944), music: worldAt(626, 944), film: worldAt(944, 944),
  screen: objectsAt(56, 73), gateway: objectsAt(395, 66), server: objectsAt(741, 72), clock: objectsAt(1084, 72),
  gauge: objectsAt(55, 395), box: objectsAt(396, 397), document: objectsAt(733, 395), picture: objectsAt(1090, 391),
  export: objectsAt(48, 723), parse: objectsAt(391, 725), light: objectsAt(732, 720), database: objectsAt(1085, 727),
  cloud: toolsAt(30, 32), lock: toolsAt(307, 32), download: toolsAt(568, 32), terminal: toolsAt(840, 32), mailbox: toolsAt(1113, 32),
  cursor: toolsAt(35, 305), verify: toolsAt(301, 305), chat: toolsAt(564, 305), pencil: toolsAt(840, 305), search: toolsAt(1110, 305),
  cut: toolsAt(33, 569), palette: toolsAt(298, 569), tool: toolsAt(564, 569), flag: toolsAt(839, 569), route: toolsAt(1110, 569),
  person: toolsAt(26, 831), group: toolsAt(294, 831), angle: toolsAt(564, 831), vector: toolsAt(834, 831), bell: toolsAt(1109, 831),
} satisfies Record<keyof typeof marks, ReturnType<typeof objectsAt>>;

// Small relationship drawings share a 60 × 56 pen grid. The dashed
// part describes what is missing, not a confirmed delivery or success.
const details = {
  'lost-ack': <>
    <path fill="var(--wb-marker)" d="M4 9L39 8L40 32L5 33Z"/>
    <path d="M5 10L22 23L39 9"/>
    <path d="M55 23Q56 43 37 44" strokeDasharray="3 5"/>
    <path d="M28 44H12L18 38M12 44L19 50"/>
    <path stroke="var(--wb-orange)" d="M38 37L49 49M49 37L38 49"/>
  </>,
  identity: <>
    <path fill="var(--wb-marker)" d="M6 11L53 9L55 22Q43 28 54 34L54 45L7 47L6 35Q17 29 6 23Z"/>
    <path strokeDasharray="2 5" d="M40 11L41 45"/>
    <path d="M22 19L18 38M31 19L27 38M16 25L35 24M15 33L34 32"/>
  </>,
  devices: <>
    <path fill="var(--wb-marker)" d="M4 9Q22 7 47 8L48 36L4 37Z"/>
    <path d="M25 37V45M15 46L32 45M6 31L36 30"/>
    <path fill="var(--wb-peach)" d="M34 21L54 20L55 49L35 50Z"/>
    <path d="M41 25H47M43 45H46"/>
  </>,
  sources: <>
    <circle cx="10" cy="10" r="6" fill="var(--wb-peach)"/>
    <circle cx="9" cy="28" r="6" fill="var(--wb-marker)"/>
    <circle cx="10" cy="46" r="6" fill="var(--wb-peach)"/>
    <path d="M19 10Q31 10 31 23M19 46Q31 46 31 33M18 28H36L32 24M36 28L32 32"/>
    <path fill="var(--wb-marker)" d="M40 15L56 14L55 41L41 42Z"/>
    <path d="M46 35H49"/>
  </>,
  subscriptions: <>
    <path fill="var(--wb-marker)" d="M9 6L50 5L51 50L10 51Z"/>
    <path d="M17 15L41 14M16 24L20 28L26 21M31 25H43M16 37L20 41L26 34M31 38H43"/>
    <path stroke="var(--wb-orange)" d="M48 24H55V38H48"/>
  </>,
  sync: <>
    <path fill="var(--wb-marker)" d="M4 13L18 12L19 42L5 43Z"/>
    <path fill="var(--wb-peach)" d="M41 13L55 12L56 42L42 43Z"/>
    <path d="M10 38H13M47 38H50M12 7Q30 0 45 7L40 2M45 7L38 9M48 48Q30 56 15 48L19 54M15 48L22 46"/>
    <path stroke="var(--wb-orange)" d="M24 23H36L32 19M36 32H24L28 36"/>
  </>,
  replay: <>
    <path d="M7 26C8 5 34 0 47 13L49 6M47 13L39 14M52 30C51 50 24 56 12 42L10 50M12 42L20 41" />
    <path fill="var(--wb-peach)" d="M24 17L39 28L24 38Z"/>
  </>,
  overwrite: <>
    <path d="M5 9L34 7L35 41L6 42Z" strokeDasharray="4 4"/>
    <path fill="var(--wb-peach)" d="M20 16L50 15L52 50L21 49Z"/>
    <path d="M27 25L43 24M27 32L45 31M28 39H39"/>
    <path stroke="var(--wb-orange)" d="M51 10Q40 0 21 10L28 12M21 10L24 4"/>
  </>,
  merge: <>
    <path d="M10 12C10 31 31 19 30 42M49 12C49 31 30 19 30 42"/>
    <path fill="var(--wb-marker)" d="M4 5L16 6V17H4Z"/>
    <path fill="var(--wb-peach)" d="M43 5H55V17L43 16Z"/>
    <path fill="var(--surface-raised)" d="M22 37H38V51H22Z"/>
    <path d="M27 44H33M30 41V47"/>
  </>,
  discard: <>
    <path fill="var(--wb-peach)" d="M12 16L48 15L44 49Q29 51 17 49Z"/>
    <path d="M7 15Q31 13 53 14M21 12V6L38 5V13M22 24L24 41M30 23V41M39 23L37 41"/>
  </>,
  versions: <>
    <path fill="var(--wb-marker)" d="M6 7L35 6L36 45L7 46Z"/>
    <path d="M13 15H29M13 23L27 22M13 30H21"/>
    <circle cx="39" cy="35" r="16" fill="var(--surface-raised)"/>
    <path stroke="var(--wb-orange)" d="M39 25L38 36L46 40"/>
  </>,
  queue: <>
    <path fill="var(--wb-peach)" d="M5 12H18V37H5ZM24 11H36V37H24ZM42 11L55 10L54 36L42 37Z"/>
    <path d="M5 46Q29 45 52 46L45 41M52 46L45 51"/>
  </>,
  sort: <>
    <path fill="var(--wb-marker)" d="M4 24H25L23 46H6ZM34 23L55 24L53 46H36Z"/>
    <path d="M9 30H19M39 30H49"/>
    <circle cx="15" cy="12" r="6" fill="var(--wb-peach)"/>
    <path fill="var(--wb-peach)" d="M38 18L44 5L51 18Z"/>
  </>,
};

export const SymbolMark = memo(function SymbolMark({ icon, precision }: { icon: string; precision: boolean }) {
  const style = useCanvasStyle();
  if (Object.hasOwn(details, icon)) return <svg className="sketch-symbol" data-illustration={icon}
    viewBox="0 0 60 56" aria-hidden="true" stroke="var(--wb-navy)" strokeWidth="2.6" strokeLinecap="round"
    strokeLinejoin="round" fill="none">{details[icon as keyof typeof details]}</svg>;
  if (['printer', 'building', 'room', 'broadcast', 'copies', 'qr', 'paw', 'flowchart', 'entities', 'offline', 'rejected', 'notification', 'phone', 'camera', 'shelf', 'id-card', 'tag', 'ruler', 'marker'].includes(icon)) {
    return <svg className="sketch-symbol" data-illustration={icon} viewBox="0 0 60 56" aria-hidden="true"
      stroke="var(--wb-navy)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" fill="none">
      {icon === 'printer' ? <>
        <path fill="var(--surface-raised)" d="M15 20L16 4L44 5L45 21Z"/>
        <path fill="var(--wb-peach)" d="M6 21Q6 16 12 16L49 17Q55 17 54 23L53 40L6 39Z"/>
        <path d="M12 32Q29 31 48 32M22 10H35"/>
        <path fill="var(--surface-raised)" d="M16 32H44L45 51Q30 50 15 51Z"/>
        <path stroke="var(--shuttle-ink)" d="M21 39L38 38M21 44H31"/>
        <circle cx="45" cy="24" r="2.4" fill="var(--wb-marker)"/>
      </> : icon === 'building' ? <>
        <path fill="var(--wb-peach)" d="M9 49L10 17L35 16L35 49Z"/>
        <path fill="var(--wb-marker)" d="M35 49V6L50 9L51 49Z"/>
        <path d="M4 50Q26 49 56 50M16 23H20M25 23H29M16 31H20M25 31H29M41 16H44M41 24H44M41 32H44"/>
        <path fill="var(--surface-raised)" d="M18 49V39L27 38L28 49Z"/>
      </> : icon === 'room' ? <>
        <path fill="var(--surface-raised)" d="M12 46L13 8Q31 7 47 8L48 46Z"/>
        <path fill="var(--wb-peach)" d="M13 8L37 4L36 52L12 46Z"/>
        <path d="M6 46H12M37 46H54M19 15L30 14L30 21L19 21Z"/>
        <circle cx="30" cy="32" r="2.5" fill="var(--wb-marker)"/>
      </> : icon === 'broadcast' ? <>
        <path fill="var(--wb-peach)" d="M9 27Q30 25 51 27L50 49L9 50Z"/>
        <path fill="var(--wb-marker)" d="M26 32L37 38L26 44Z"/>
        <circle cx="30" cy="15" r="4" fill="var(--wb-orange)"/>
        <path stroke="var(--shuttle-ink)" d="M21 8Q15 14 21 21M39 8Q45 14 39 21M15 4Q6 14 14 23M45 4Q54 14 46 23"/>
      </> : icon === 'copies' ? <>
        <path fill="var(--wb-peach)" d="M16 10L48 5L54 43L20 48Z"/>
        <path fill="var(--surface-raised)" d="M7 15Q25 13 41 14L42 51L8 50Z"/>
        <path d="M15 24Q24 23 34 24M15 31L31 31M15 39L25 39"/>
      </> : icon === 'qr' ? <>
        <path fill="var(--wb-peach)" d="M7 5H24V22H7ZM35 5H52V22H35ZM7 33H24V50H7Z"/>
        <path strokeWidth="4" d="M15 12v3M43 12v3M15 40v3M35 33h7v7h9v10M35 41v9h6M51 32v2"/>
      </> : icon === 'paw' ? <g fill="var(--wb-peach)">
        <ellipse cx="9" cy="24" rx="5" ry="7"/><ellipse cx="22" cy="13" rx="5" ry="8"/>
        <ellipse cx="38" cy="13" rx="5" ry="8"/><ellipse cx="51" cy="24" rx="5" ry="7"/>
        <path d="M14 39Q30 10 46 39Q54 55 36 50L29 48Q5 57 14 39Z"/>
      </g> : icon === 'flowchart' ? <>
        <path d="M29 24V32H12V40M29 32H48V40" />
        <path fill="var(--wb-marker)" d="M30 3L48 14L29 25L12 14Z" />
        <path fill="var(--wb-peach)" d="M3 40L21 39V51H4ZM38 39H56L57 51L38 52Z" />
      </> : icon === 'entities' ? <>
        <path d="M22 18H34V37H42M35 37L41 31M35 37L41 43M28 14V22"/>
        <path fill="var(--wb-peach)" d="M3 6L21 5L22 29H3ZM3 14H21M42 24H57V51L42 50ZM42 32H57"/>
      </> : icon === 'id-card' ? <>
        <path fill="var(--wb-peach)" d="M4 12L55 10Q57 29 55 46L5 47Z"/>
        <path fill="var(--wb-marker)" d="M4 12L55 10L56 19L4 20Z"/>
        <circle cx="19" cy="29" r="5" fill="var(--surface-raised)"/>
        <path fill="var(--surface-raised)" d="M10 42Q11 34 19 34Q26 34 28 42Z"/>
        <path d="M34 27L49 26M34 33H46M34 39H41"/>
      </> : icon === 'ruler' ? <>
        <g transform="rotate(-36 30 28)">
          <path fill="var(--wb-marker)" d="M4 18Q26 17 56 18L55 38Q29 37 4 38Z"/>
          <path d="M11 18V28M17 18V23M23 18V24M29 18V28M35 18V23M41 18V23M47 18V28"/>
          <path d="M10 34Q24 33 49 34" stroke="var(--wb-orange)" strokeWidth="1.8"/>
        </g>
      </> : icon === 'tag' ? <>
        <path fill="var(--wb-marker)" d="M6 28L30 6L49 7L50 27L25 50Z"/>
        <circle cx="40" cy="16" r="4" fill="var(--surface-raised)"/>
        <path d="M40 16C44 3 56 1 56 10Q55 15 51 16M19 28L29 38M25 23L32 30"/>
      </> : icon === 'phone' ? <>
        <path fill="var(--wb-peach)" d="M8 9Q13 4 18 6L24 18L18 24Q23 34 34 38L40 32L53 38Q55 44 47 49C31 57 0 24 8 9Z"/>
        <path stroke="var(--wb-orange)" d="M33 6Q51 6 53 24M33 14Q43 14 45 24M33 21Q37 21 38 25"/>
      </> : icon === 'camera' ? <>
        <path fill="var(--wb-marker)" d="M5 18L19 17L23 10L37 9L42 17L55 18L54 46Q30 48 6 46Z"/>
        <circle cx="30" cy="31" r="11" fill="var(--surface-raised)"/>
        <path d="M24 31Q25 26 30 25M46 24H49M10 12H14"/>
      </> : icon === 'shelf' ? <>
        <path d="M7 6L6 51M53 5L54 51M7 25Q25 26 53 25M7 46H53"/>
        <path fill="var(--wb-peach)" d="M12 25V10L29 9V25ZM32 46L31 32H48V46Z"/>
        <path fill="var(--wb-marker)" d="M35 25V14H48V25ZM13 46V34L25 33V46Z"/>
        <path d="M21 10V15M40 32V36"/>
      </> : icon === 'notification' ? <>
        <path d="M26 10Q25 1 30 2Q35 2 34 10M23 44Q31 59 37 44" />
        <path fill="var(--wb-marker)" d="M30 9C12 9 16 26 12 34L7 41Q29 45 53 41L47 33C44 25 48 10 30 9Z" />
        <path d="M22 22Q22 18 26 17" />
        <path stroke="var(--wb-orange)" d="M10 19L4 16M15 11L11 6M49 20L56 16M44 11L49 6" />
      </> : icon === 'rejected' ? <>
        <path fill="var(--wb-peach)" d="M9 6L44 4L46 47L11 49Z" />
        <path d="M16 16L36 15M17 24L30 23M17 32H23" />
        <circle cx="41" cy="38" r="14" fill="var(--surface-raised)" />
        <path stroke="var(--wb-orange)" strokeWidth="3.6" d="M35 32L47 44M47 32L35 44" />
      </> : icon === 'offline' ? <>
        <path d="M4 17Q11 10 19 10M27 9Q45 7 56 18M12 26Q20 20 27 21M37 21L48 26M21 35Q27 30 34 33M29 44L31 44" />
        <path stroke="var(--wb-orange)" strokeWidth="4" d="M11 5L49 50"/>
      </> : <path fill="var(--wb-marker)" d="M22 27C22 15 39 15 39 27S22 40 22 27Z" />}
    </svg>;
  }
  const key = Object.hasOwn(marks, icon) ? icon as keyof typeof marks : 'box';
  if (style === 'sketch' && !precision) {
    const { url, width, height, x, y, tile } = illustrations[key];
    return <svg className="sketch-symbol" data-illustration={key} viewBox="0 0 1 1" aria-hidden="true">
      <svg viewBox={[x, y, tile, tile].join(' ')} style={{ width: 1, height: 1, overflow: 'hidden' }}>
        <image href={url} width={width} height={height} preserveAspectRatio="none" />
      </svg>
    </svg>;
  }
  const path = marks[key];
  return <svg className="sketch-symbol" viewBox="0 0 60 56" aria-hidden="true">
    <path className="ink-contour" pathLength="1" d={precision ? path : inkConnector(path, 18)} />
  </svg>;
});
