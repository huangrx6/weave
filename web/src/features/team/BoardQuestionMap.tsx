import { Fragment } from 'react';
import type { QuestionMap } from './board-question';
import { iconFor } from './board-icons';
import { BoardDoodle } from './BoardDoodle';
import { SymbolMark } from './BoardSymbol';
import './styles/board-question.css';

export const questionHeading: Record<QuestionMap['kind'], string> = {
  focus: '你关心的几个问题',
  routes: '缺了哪路输入？',
  compare: '放在一起比一比',
  schedule: '怎样安排顺序？',
  chain: '题中的流向',
  change: '想要的变化',
  cause: '为什么会这样？',
  verify: '问题还在吗？',
};

// Keep the same visual vocabulary from the question to the explanation.
// A request to verify an outcome must not get a success mark.
function subjectIcon(label: string, fallback: string) {
  if (/^[a-z][\w.:-]*_[\w.:-]+$/i.test(label) && fallback === 'terminal') return 'terminal';
  if (/\b(?:api|server)\b|(?:^|_)service(?:$|_)/i.test(label)) return 'server';
  if (/剪辑|剪切|裁剪/.test(label)) return 'cut';
  if (/调色|配色/.test(label)) return 'palette';
  if (/导出|发布|交付/.test(label)) return 'export';
  if (/\b(?:png|jpg|webp|photo)\b|^图$/i.test(label)) return 'picture';
  if (/\b(?:pdf|docx?|csv|md)\b/i.test(label)) return 'document';
  const icon = iconFor(label);
  return icon === 'light' ? fallback : icon === 'verify' ? 'search' : icon;
}

function Route({ input, unknown }: { input: string; unknown?: string }) {
  return <div className="question-route" data-uncertain={unknown ? true : undefined}>
    <div className="question-input">
      <SymbolMark icon={subjectIcon(input, 'document')} precision={false} />
      <span>{input}</span>
    </div>
    <div className="question-wire">
      <span>{unknown ? unknown + '？' : '能收到'}</span>
      <svg viewBox="0 0 220 44" preserveAspectRatio="none" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {unknown ? <>
          <path strokeDasharray="6 6" d="M3 30Q48 35 99 29M122 26Q170 21 215 5" />
          <path d="M204 3L216 5 209 17" />
        </> : <path d="M3 14Q110 -5 215 37M205 25L216 37 201 39" />}
      </svg>
    </div>
  </div>;
}

function IconLabel({ label, fallback = 'box' }: { label: string; fallback?: string }) {
  return <div className="question-stop">
    <SymbolMark icon={subjectIcon(label, fallback)} precision={false} />
    <span>{label}</span>
  </div>;
}

function Arrow({ loop = false }: { loop?: boolean }) {
  return <svg className="question-arrow" viewBox="0 0 68 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path vectorEffect="non-scaling-stroke" d={loop ? 'M2 16C24 18 45 13 35 5S19 22 64 11M54 6L65 11 57 20' : 'M3 14Q29 5 64 14M53 5L65 14 51 20'} />
  </svg>;
}

function Balance({ left, right, axis }: Extract<QuestionMap, { kind: 'compare' }>) {
  return <>
    <IconLabel label={left} fallback="document" />
    <strong>{axis}？</strong>
    <IconLabel label={right} fallback="document" />
    <svg className="question-balance" viewBox="0 0 480 58" preserveAspectRatio="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" fill="none" aria-hidden="true">
      <path fill="var(--wb-marker)" d="M5 3L157 4Q149 15 137 15L24 14Q10 14 5 3Z" />
      <path fill="var(--wb-peach)" d="M323 4L475 3Q468 15 452 14L340 15Q328 14 323 4Z" />
      <path d="M80 15V23M400 15V23M50 23Q236 26 430 23" />
      <path fill="var(--wb-peach)" d="M240 22L216 50L265 49Z" />
      <path stroke="var(--wb-orange)" d="M225 45l5 -6M233 45l8 -10M242 45l5 -6" />
      <path stroke="var(--wb-blue)" d="M193 51Q236 50 290 52M204 55L267 55" />
    </svg>
  </>;
}

function focusIcons(points: string[]) {
  const used = new Set<string>();
  return points.map(point => {
    const first = subjectIcon(point, 'light');
    const icon = [first, 'pencil', 'search', 'light', 'book', 'chat'].find(key => !used.has(key)) ?? first;
    used.add(icon);
    return icon;
  });
}

export function BoardQuestionMap({ map }: { map: QuestionMap }) {
  const icons = map.kind === 'focus' ? focusIcons(map.points) : [];
  const tall = 'stages' in map && (map.stages.length > 4 || map.stages.some(stage => stage.length > 14));
  return <div className="board-question-map" data-kind={map.kind} data-tall={tall || undefined}>
    {map.kind === 'focus' ? <>
      <BoardDoodle subject="inspect" />
      <ul>{map.points.map((point, i) => {
        const offset = (i - (map.points.length - 1) / 2) * 80;
        return <li key={point}>
          <svg className="question-sprig" viewBox="0 0 90 80" preserveAspectRatio="none" aria-hidden="true">
            <path d={'M2 ' + (40 - offset) + ' C29 ' + (40 - offset) + ' 31 34 84 40'} />
            <circle cx="84" cy="40" r="3" />
          </svg>
          <SymbolMark icon={icons[i]} precision={false} />
          <span>{point}</span>
        </li>;
      })}</ul>
    </> : map.kind === 'routes' ? <>
      <Route input={map.received} />
      <Route input={map.missing} unknown={map.unknown} />
      <div className="question-receiver">
        <SymbolMark icon={subjectIcon(map.receiver, 'terminal')} precision={false} />
        <code>{map.receiver}</code>
      </div>
    </> : map.kind === 'compare' ? <Balance {...map} />
      : map.kind === 'verify' ? <>
        <IconLabel label={map.subject} fallback="document" />
        <div className="question-check">{map.context && <span>{map.context}</span>}<Arrow /></div>
        <div className="question-stop">
          <SymbolMark icon="search" precision={false} />
          <strong>{map.test}？</strong>
        </div>
      </> : map.kind === 'cause' ? <>
        <div className="question-mystery">
          <svg viewBox="0 0 90 78" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" fill="none" aria-hidden="true">
            <path fill="var(--wb-peach)" strokeDasharray="5 6" d="M51 9C14 2 1 26 8 47S48 81 68 58S75 12 51 9Z" />
            <path d="M70 8L74 2M78 14L86 10M80 22L88 23" />
          </svg>
          <span>？</span>
        </div>
        <Arrow /><IconLabel label={map.symptom} fallback="search" />
      </> : map.kind === 'change' ? <>
        <IconLabel label={map.from} /><Arrow loop /><IconLabel label={map.to} />
      </> : <>
        {map.stages.map((stage, i) => <Fragment key={i}>
          {i > 0 && <Arrow />}<IconLabel label={stage} />
        </Fragment>)}
        {map.kind === 'schedule' && <div className="question-deadline">
          <SymbolMark icon="clock" precision={false} /><strong>{map.goal}？</strong>
        </div>}
      </>}
  </div>;
}
