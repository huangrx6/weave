import { grain, stroke } from 'weave-ink';
import { BoardDoodle } from './BoardDoodle';
import { SymbolMark } from './BoardSymbol';
import type { CastNode } from './board-cast';

const navy = 'var(--wb-navy)', blue = 'var(--shuttle-ink)', paper = 'var(--wb-paper)';
const orange = 'var(--wb-apricot)', peach = 'var(--wb-peach)';
const boiler = grain({ x: 17, y: 46, w: 62, h: 20 }, 14, 2.1);
const frame = grain({ x: 18, y: 23, w: 58, h: 42 }, 43, 2.3);

// A missed image and its blank destination are two different objects,
// even though both source phrases may mention the same window.
function MissingFrame() {
  return <g transform="rotate(-8 50 50)">
    <path d={stroke('M20 22H85V73H20Z', 11)} fill={orange} transform="rotate(18 48 51)" />
    <path d={stroke('M10 15H83V76H10Z', 4)} fill={paper} />
    <path d="M18 22H76V65H18Z" strokeDasharray="4 4" stroke={blue} />
    <path d="M19 60L37 39 50 54 60 45 75 60V64H19Z" fill={blue} stroke="none" opacity=".7" />
    <path d={frame} stroke={blue} strokeWidth="1" opacity=".32" />
    <circle cx="60" cy="34" r="5" fill={orange} stroke="none" />
    <circle cx="74" cy="69" r="16" fill={peach} />
    <path d="M68 63L80 75M68 75L80 63" strokeWidth="4" stroke="var(--shuttle-thread)" />
  </g>;
}

function EmptyScreen() {
  return <>
    <path d={stroke('M43 65H58L59 80 70 84H30L41 80Z', 17)} fill={orange} />
    <path d={stroke('M7 23Q7 16 14 16H85Q93 16 93 23V65Q93 72 84 72H15Q7 72 7 65Z', 7)} fill={blue} />
    <path d={stroke('M13 24H87V64H13Z', 31)} fill={paper} />
    <path d="M46 68H54" stroke={orange} />
    <path d="M20 46L31 31M20 53L36 31" strokeWidth="3" stroke={blue} opacity=".22" />
    <path stroke="var(--shuttle-thread)" d="M72 9L73 3M82 11L87 5M92 15L98 12" />
  </>;
}

function LocalTrain() {
  return <>
    <path d="M19 23C2 31 0 16 12 16C7 6 24 2 25 12C31 3 40 9 38 15C56 13 51 25 37 23Q33 31 19 23Z"
      stroke={blue} opacity=".47" strokeWidth="1.6" />
    <path d={stroke('M62 30L60 68H87L85 29ZM20 48L18 34H30L28 48', 32)} fill={orange}/>
    <path d={stroke('M58 30V24H90V30ZM16 34V30H33V34ZM16 45H62V68H16Z', 19)} fill={blue} />
    <path d={boiler} stroke={paper} opacity=".32" strokeWidth=".9" />
    <path d="M68 37H80V49H68Z" fill={paper} />
    <path d="M30 46V66M54 46V66" stroke={orange} strokeWidth="4" />
    <path d="M9 67H92V74H6Z" fill={peach} />
    {[24, 48, 73].map(x => <g key={x}>
      <circle cx={x} cy="75" r="10" fill={blue} />
      <circle cx={x} cy="75" r="5" fill={orange} stroke={paper} strokeWidth="1" />
    </g>)}
    <path d="M7 88Q39 86 95 88M36 93L69 92" strokeWidth="1.5" />
  </>;
}

export function Subject({ node, choice, index }: { node: CastNode; choice: boolean; index: number }) {
  const text = (choice ? node.detail : node.label) || node.label;
  const subject = /慢车|绿皮车|普通列车/u.test(text) ? 'local'
    : /(?:图片|图像|参考图|首帧).*(?:未|不见|没有|没能|丢失)|(?:收不到|没收到|没有收到|缺少|没传入).*(?:图片|图像|参考图|首帧)/u.test(text) ? 'missing'
    : /(?:屏幕|窗口|首屏|预览|页面|画面).*(?:空白|白屏|没显示)|白屏/u.test(text) ? 'empty' : '';
  if (subject) return <svg className="sketch-symbol" data-illustration={subject} viewBox="0 0 100 100"
    stroke={navy} strokeWidth="2.75" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {subject === 'missing' ? <MissingFrame /> : subject === 'empty' ? <EmptyScreen /> : <LocalTrain />}
  </svg>;
  return node.icon ? <SymbolMark icon={node.icon} precision={false} /> : <BoardDoodle subject={['inspect', 'idea', 'write'][index]} />;
}
