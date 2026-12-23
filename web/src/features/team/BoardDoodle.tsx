import { memo } from 'react';
import shuttle from '../../../../assets/board/shuttle.webp';

// 小梭. View boxes are in the original 1536 × 1024 illustration's coordinates.
// The same six poses serve the paper, playback and source view.
const poses = {
  inspect: '22 55 490 433', write: '513 49 490 433', read: '996 48 490 433',
  idea: '4 531 490 433', export: '506 536 490 433', cheer: '1020 524 490 433',
};

function SubjectProp({ subject }: { subject: string }) {
  switch (subject) {
    case 'cut':
      return <>
        <g transform="rotate(-12 80 37)">
          <path fill="var(--wb-peach)" d="M64 10L118 13L116 42L64 40Z" />
          <path strokeWidth="5" strokeDasharray="3 6" d="M68 14L116 17M66 36L115 38" />
          <path d="M88 16L87 36M106 17L105 36" />
        </g>
        <path fill="var(--wb-apricot)" d="M75 49C57 29 51 52 64 52Q70 52 75 49C49 66 81 74 75 49Z" />
        <path d="M74 49Q93 34 98 24Q95 35 77 49L112 53Q101 56 74 49Z" fill="var(--wb-paper)" />
        <path stroke="var(--wb-orange)" d="M51 14l4 6M43 23l7 2M110 57l4 5" />
      </>;
    case 'palette':
      return <>
        <path fill="var(--wb-peach)" d="M69 16C86 1 124 16 117 39C114 50 97 44 97 52C98 69 80 74 67 64C53 53 49 32 69 16Z" />
        <path stroke="none" fill="var(--wb-apricot)" d="M79 20C90 18 86 32 78 30C72 29 72 21 79 20M96 26C103 19 112 31 102 35C95 38 92 31 96 26" />
        <path fill="var(--wb-paper)" d="M84 47C92 45 92 58 83 58C78 58 77 49 84 47Z" />
        <path fill="var(--wb-paper)" d="M49 55L66 31L72 36Z" />
        <path fill="var(--wb-apricot)" d="M66 31Q62 26 73 14Q71 22 76 26Q80 31 72 36Z" />
        <path stroke="var(--wb-orange)" d="M48 13l6 5M58 6l2 8M106 60l6 3" />
      </>;
    case 'geometry':
      return <>
        <path fill="var(--wb-peach)" d="M50 64L106 9Q110 42 107 64Z" />
        <path d="M70 64Q71 56 64 51M96 64V54H107" />
        <path stroke="var(--wb-orange)" strokeWidth="3.5" d="M50 64Q84 29 106 9" />
        <path d="M109 24l7 -4M111 29l8 1" />
      </>;
    case 'vectors':
      return <>
        <path d="M53 63L116 45L104 41M116 45L108 54" />
        <path stroke="var(--wb-orange)" strokeWidth="3.5" d="M53 63Q66 38 87 9L74 15M87 9L87 21" />
        <path strokeDasharray="2 4" d="M75 29Q88 37 90 52" />
      </>;
    default: return null;
  }
}

export const BoardDoodle = memo(function BoardDoodle({ subject }: { subject: string }) {
  const prop = ['cut', 'palette', 'geometry', 'vectors'].includes(subject);
  const pose = Object.hasOwn(poses, subject) ? subject as keyof typeof poses : prop ? 'write' : 'inspect';
  const portrait = <image href={shuttle} width="1536" height="1024" preserveAspectRatio="none" />;
  return <svg className="board-doodle" data-subject={subject} data-shuttle={pose} aria-hidden="true"
    viewBox={prop ? '0 0 142 86' : poses[pose]} style={{ overflow: 'hidden' }}>
    {prop ? <>
      <svg width="77" height="76" y="6" viewBox={poses[pose]} style={{ overflow: 'hidden' }}>{portrait}</svg>
      <g transform="translate(20 4)" stroke="currentColor" strokeWidth="2.35" strokeLinejoin="round" strokeLinecap="round" fill="none">
        <SubjectProp subject={subject} />
      </g>
    </> : portrait}
  </svg>;
});
