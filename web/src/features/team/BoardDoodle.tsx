import { memo, type ReactNode } from 'react';

// Original pen drawings. Only the subject name selects a prop. All paths,
// including the pen's final stroke, are authored here in local coordinates.
function Guide({ pose }: { pose: 'run' | 'reach' | 'sit' | 'point' }) {
  const arms = {
    run: 'M18 34 Q10 41 3 31 M42 33 Q54 34 60 20',
    reach: 'M17 33 Q4 30 4 16 M43 31 Q51 29 52 16',
    sit: 'M17 35 Q10 40 7 51 M40 38 Q48 46 56 42',
    point: 'M15 31 Q4 36 14 43 M41 33 Q51 40 58 28',
  };
  const legs = {
    run: 'M25 46 Q21 61 9 55 L7 49 M37 44 Q46 46 48 56 L54 54',
    reach: 'M24 45 L19 58 L14 58 M36 46 L42 57 L48 56',
    sit: 'M27 47 L44 53 L49 49 M36 47 L52 52 L55 48',
    point: 'M24 45 Q21 51 22 58 L16 58 M36 44 L38 58 L44 58',
  };
  return <g strokeWidth="2.8">
    <path d={legs[pose]} />
    <path d={arms[pose]} />
    <g transform={pose === 'run' ? 'rotate(17 30 30)' : pose === 'reach' ? 'rotate(-12 30 30)' : undefined}>
      <path fill="currentColor" d="M14 34C13 21 21 9 31 10C43 10 48 23 46 34C45 46 35 50 24 47C18 46 14 41 14 34Z" />
      <path d="M28 11Q27 6 23 5M29 10Q31 4 35 4" strokeWidth="2" />
      <path stroke="var(--wb-paper)" strokeWidth="3.3" d="M30 22l-.3 2.8M39 21v2.5" />
      <path stroke="var(--wb-paper)" strokeWidth="1.8" d="M31 30Q35 34 39 29" />
      <path stroke="var(--wb-apricot)" strokeWidth="2.8" d="M22 28l3 -.6" />
    </g>
  </g>;
}

function Scene({ subject, prop }: { subject: string; prop?: ReactNode }) {
  switch (subject) {
    case 'write':
      return <>
        <g transform="translate(3 15) rotate(-7 30 30)"><Guide pose="point" /></g>
        <path stroke="var(--wb-blue)" d="M53 68q12-5 23-3t25-2l-4 5 19-2" />
        <g transform="rotate(39 78 39)">
          <path fill="var(--wb-apricot)" d="M69 10Q78 7 86 10L87 60L78 76L69 60Z" />
          <path fill="var(--wb-paper)" d="M69 60Q72 56 75 60Q79 56 82 60L87 60L78 76Z" />
          <path fill="currentColor" d="M75 71L82 70L78 76Z" />
          <path fill="var(--wb-peach)" d="M69 19V7Q76 1 86 6V19Z" />
          <path d="M69 24L86 23M76 25L76 57" strokeWidth="1.7" />
        </g>
        <path stroke="var(--wb-orange)" d="M60 17l-4-6M67 14l1-8M108 37l8-2" />
      </>;
    case 'read':
      return <>
        <g transform="translate(17 5) rotate(9 30 30)"><Guide pose="sit" /></g>
        <path fill="var(--wb-peach)" d="M15 43Q36 39 61 52Q80 40 111 42L106 70Q83 67 61 75Q40 67 20 71Z" />
        <path fill="var(--wb-paper)" d="M19 36Q42 35 61 48Q79 34 105 35L101 64Q80 62 61 72Q40 62 24 65Z" />
        <path d="M61 48L61 72M31 46Q43 46 52 52M33 54L46 57M71 52Q82 46 94 46M71 59L84 55" />
        <path fill="var(--wb-apricot)" d="M86 37L95 36L93 55L89 51L84 56Z" />
        <path stroke="var(--wb-orange)" d="M77 24l5-8M84 29l10-4M25 24l-7-3" />
      </>;
    case 'cut':
      return <>
        <g transform="rotate(-12 80 37)">
          <path fill="var(--wb-peach)" d="M64 10L118 13L116 42L64 40Z" />
          <path strokeWidth="5" strokeDasharray="3 6" d="M68 14L116 17M66 36L115 38" />
          <path d="M88 16L87 36M106 17L105 36" />
        </g>
        <g transform="translate(5 17)"><Guide pose="point" /></g>
        <path fill="var(--wb-apricot)" d="M75 49C57 29 51 52 64 52Q70 52 75 49C49 66 81 74 75 49Z" />
        <path d="M74 49Q93 34 98 24Q95 35 77 49L112 53Q101 56 74 49Z" fill="var(--wb-paper)" />
        <path stroke="var(--wb-orange)" d="M51 14l4 6M43 23l7 2M110 57l4 5" />
      </>;
    case 'palette':
      return <>
        <path fill="var(--wb-peach)" d="M69 16C86 1 124 16 117 39C114 50 97 44 97 52C98 69 80 74 67 64C53 53 49 32 69 16Z" />
        <path stroke="none" fill="var(--wb-apricot)" d="M79 20C90 18 86 32 78 30C72 29 72 21 79 20M96 26C103 19 112 31 102 35C95 38 92 31 96 26" />
        <path fill="var(--wb-paper)" d="M84 47C92 45 92 58 83 58C78 58 77 49 84 47Z" />
        <g transform="translate(3 17)"><Guide pose="point" /></g>
        <path fill="var(--wb-paper)" d="M49 55L66 31L72 36Z" />
        <path fill="var(--wb-apricot)" d="M66 31Q62 26 73 14Q71 22 76 26Q80 31 72 36Z" />
        <path stroke="var(--wb-orange)" d="M48 13l6 5M58 6l2 8M106 60l6 3" />
      </>;
    case 'export':
      return <>
        <path strokeDasharray="4 5" strokeWidth="1.6" d="M6 29C27 8 47 11 48 21C50 32 27 30 36 18Q42 8 65 16" />
        <path fill="var(--wb-paper)" d="M59 25Q84 18 123 6L103 46L81 34L70 44L72 32Z" />
        <path fill="var(--wb-apricot)" d="M72 32L123 6L81 34L70 44Z" />
        <path strokeWidth="1.4" d="M95 31l7 4M96 28l7 4" />
        <g transform="translate(8 20)"><Guide pose="run" /></g>
        <path stroke="var(--wb-orange)" d="M78 48l-9 9M89 49l-6 8M5 54h7" />
      </>;
    case 'geometry':
      return <>
        <g transform="translate(1 15)"><Guide pose="point" /></g>
        <path fill="var(--wb-peach)" d="M50 64L106 9Q110 42 107 64Z" />
        <path d="M70 64Q71 56 64 51M96 64V54H107" />
        <path stroke="var(--wb-orange)" strokeWidth="3.5" d="M50 64Q84 29 106 9" />
        <path d="M109 24l7 -4M111 29l8 1" />
      </>;
    case 'vectors':
      return <>
        <g transform="translate(0 15)"><Guide pose="sit" /></g>
        <path d="M53 63L116 45L104 41M116 45L108 54" />
        <path stroke="var(--wb-orange)" strokeWidth="3.5" d="M53 63Q66 38 87 9L74 15M87 9L87 21" />
        <path strokeDasharray="2 4" d="M75 29Q88 37 90 52" />
      </>;
    case 'idea':
      return <>
        <g transform="translate(15 17)"><Guide pose="reach" /></g>
        <path fill="var(--wb-peach)" d="M84 52C84 42 66 40 69 24C72 4 106 4 108 25C110 39 95 41 95 51Z" />
        <path d="M84 57l10 -1M86 62h6M89 51l-5 -23Q90 35 94 28L91 51" />
        <path stroke="var(--wb-orange)" d="M61 16l-6 -4M113 15l6 -6M114 26l9 -1" />
      </>;
    default:
      return <>
        <g transform="translate(0 16)"><Guide pose="point" /></g>
        <path stroke="var(--wb-peach)" strokeWidth="13" d="M66 47Q83 38 111 35M74 56L106 49" />
        <g transform="translate(60 12) rotate(-5 30 30)">{prop}</g>
        <path stroke="var(--wb-orange)" d="M55 14l5 5M65 7l1 8" />
      </>;
  }
}

export const BoardDoodle = memo(function BoardDoodle({ subject, children }: { subject: string; children?: ReactNode }) {
  return <svg className="board-doodle" data-subject={subject} aria-hidden="true" viewBox="0 0 130 86" stroke="currentColor"
    strokeWidth="2.35" strokeLinejoin="round" strokeLinecap="round" fill="none">
    <path stroke="var(--wb-peach)" strokeWidth="6" d="M17 76Q48 74 88 76" />
    <Scene subject={subject} prop={children} />
    <path className="ink-contour" pathLength="1" d="M7 76Q49 74 110 76M24 80L67 79" />
  </svg>;
});
