import { createContext, Fragment, useContext, type CSSProperties } from 'react';
import { questionQuantities, type QuestionMap } from './board-question';
import { iconFor } from './board-icons';
import { BoardDoodle } from './BoardDoodle';
import { SubjectSymbol } from './BoardScene';
import { SymbolMark } from './BoardSymbol';
import './styles/board-question.css';

export const ActiveQuestionTerm = createContext<string | undefined>(undefined);

export const questionHeading: Record<QuestionMap['kind'], string> = {
  focus: '你关心的几个问题',
  options: '放在一起比一比',
  routes: '缺了哪路输入？',
  compare: '放在一起比一比',
  schedule: '怎样安排顺序？',
  chain: '题中的流向',
  change: '想要的变化',
  cause: '为什么会这样？',
  puzzle: '疑问出在哪儿？',
  verify: '问题还在吗？',
};

// Keep the same visual vocabulary from the question to the explanation.
// A request to verify an outcome must not get a success mark.
function subjectIcon(label: string, fallback = 'marker') {
  if (/^[a-z][\w.:-]*_[\w.:-]+$/i.test(label) && fallback === 'terminal') return 'terminal';
  if (/\b(?:api|server)\b|(?:^|_)service(?:$|_)/i.test(label)) return 'server';
  if (/什么原因|为什么|哪里出了问题|哪些原因|如何区分|怎么区分/u.test(label)) return 'search';
  if (/客服|咨询|问些|询问/u.test(label)) return 'chat';
  if (/剪辑|剪切|裁剪/.test(label)) return 'cut';
  if (/调色|配色/.test(label)) return 'palette';
  if (/导出|发布|交付/.test(label)) return 'export';
  if (/\b(?:png|jpg|webp|photo)\b|^图$/i.test(label)) return 'picture';
  if (/\b(?:pdf|docx?|csv|md)\b/i.test(label)) return 'document';
  const icon = iconFor(label, fallback);
  return icon === 'verify' ? 'search' : icon;
}

function Route({ input, unknown }: { input: string; unknown?: string }) {
  const active = useContext(ActiveQuestionTerm);
  return <div className="question-route" data-uncertain={unknown ? true : undefined}>
    <div className="question-input" data-current={active === input || undefined}>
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

function IconLabel({ label, icon = subjectIcon(label) }: { label: string; icon?: string }) {
  const active = useContext(ActiveQuestionTerm);
  return <div className="question-stop" data-current={active === label || undefined}>
    <SubjectSymbol icon={icon} label={label} />
    <span>{label}</span>
  </div>;
}

function Arrow({ loop = false }: { loop?: boolean }) {
  return <svg className="question-arrow" viewBox="0 0 68 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path vectorEffect="non-scaling-stroke" d={loop ? 'M2 16C24 18 45 13 35 5S19 22 64 11M54 6L65 11 57 20' : 'M3 14Q29 5 64 14M53 5L65 14 51 20'} />
  </svg>;
}

function Puzzle({ left, right }: Extract<QuestionMap, { kind: 'puzzle' }>) {
  return <>
    <IconLabel label={left} />
    <svg className="question-gap" viewBox="0 0 126 68" fill="none" stroke="currentColor"
      strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
      <path d="M3 41Q16 27 32 36M28 28L32 36L22 39M96 38Q110 29 123 40" strokeDasharray="4 5" />
      <path d="M62 8C34 5 34 48 53 55Q70 65 84 45C94 26 82 7 62 8Z" fill="var(--wb-peach)" />
      <path d="M54 26C54 15 73 13 73 24C72 32 62 29 62 39M62 46L62 47" strokeWidth="4" />
      <path d="M83 9L88 3M92 15L100 12M42 53L36 59" stroke="var(--wb-orange)" />
    </svg>
    <IconLabel label={right} />
  </>;
}

function Balance({ left, right, axis }: Extract<QuestionMap, { kind: 'compare' }>) {
  return <>
    <IconLabel label={left} />
    <strong>{axis}？</strong>
    <IconLabel label={right} />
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

function Options({ subjects, criteria }: Extract<QuestionMap, { kind: 'options' }>) {
  const active = useContext(ActiveQuestionTerm);
  const limb = (labels: string[], side: 'subjects' | 'criteria') =>
    <ul className={side} aria-label={side === 'subjects' ? '比较对象' : '关心的方面'}>
      {labels.map((label, i) => <li key={label} data-current={active === label || undefined}>
        <span>{label}</span>
        <svg viewBox="0 0 60 50" preserveAspectRatio="none" aria-hidden="true">
          <path d={i === 0 ? 'M3 25 Q43 20 47 50' : i === labels.length - 1 ?
            'M3 25 Q42 30 47 0' : 'M47 0V50M3 25Q24 22 47 25'} />
          <circle cx="3" cy="25" r="2.5" />
        </svg>
      </li>)}
    </ul>;
  return <>
    {limb(subjects, 'subjects')}
    <BoardDoodle subject="inspect" />
    {!!criteria.length && limb(criteria, 'criteria')}
  </>;
}

function QuestionPoint({ text, icon }: { text: string; icon: string }) {
  const values = questionQuantities(text);
  const symbol = <SubjectSymbol icon={icon} label={text} />;
  if (!values.length) return <>{symbol}<span>{text}</span></>;
  // Draw one unambiguous enumeration. A duration or budget elsewhere
  // in the sentence must neither join that scale nor suppress it.
  const runs: typeof values[] = [];
  for (const item of values) {
    const prev = runs.at(-1)?.at(-1);
    if (prev && item.unit === prev.unit && /^\s*(?:、|和|与|或|以及|还是)\s*$/u.test(
      text.slice(prev.start + prev.text.length, item.start))) runs.at(-1)!.push(item);
    else runs.push([item]);
  }
  const [series, other] = runs.filter(run => run.length > 1);
  const scale = series && !other && series.length <= 5 ? series : [];
  const max = Math.max(0, ...scale.map(item => item.value));
  const last = values.at(-1)!;
  const pitch = 66 / Math.max(1, scale.length);
  return <>
    {max > 0 ? <svg className="sketch-symbol question-scale" viewBox="0 0 80 68" aria-hidden="true"
      stroke="var(--wb-navy)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none">
      <path d="M4 60Q31 58 76 60M14 64L55 65" />
      {scale.map(({ value }, i) => {
        const height = 44 * value / max;
        const r = Math.min(10, pitch * .36);
        return <g key={i} transform={`translate(${7 + pitch * (i + .5)} 0)`}>
          <path d={`M${-r} 8Q-2 6 ${r} 8L${r} 55Q0 58 ${-r} 55Z`} fill="var(--shuttle-paper)" />
          <rect x={1 - r} y={54 - height} width={2 * r - 2} height={height} rx="1.5" stroke="none"
            fill={i % 2 ? 'var(--shuttle-thread)' : 'var(--shuttle-ink)'} />
          <path d={`M${-r} 20h3m-3 11h5m-5 11h3`} />
        </g>;
      })}
    </svg> : symbol}
    <span>{values.map(({ start, text: label }, i) => {
      const before = i ? values[i - 1].start + values[i - 1].text.length : 0;
      const rank = scale.indexOf(values[i]);
      return <Fragment key={start}>{text.slice(before, start)}
        <b className="question-quantity" data-scale={max > 0 && rank >= 0 ? (rank % 2 ? 'odd' : 'even') : undefined}>{label}</b>
      </Fragment>;
    })}{text.slice(last.start + last.text.length)}</span>
  </>;
}

// When the paper scrolls, keep the opening branches in reading order,
// with the same symbols and measurements, until the answer has its own map.
export function QuestionRibbon({ points }: { points: string[] }) {
  const active = useContext(ActiveQuestionTerm);
  const icons = points.map(point => subjectIcon(point));
  return <ul className="question-ribbon">{points.map((point, i) => {
    const start = (points.length / 2 - i) * 100;
    return <li key={point} data-current={active === point || undefined}>
      <svg className="ribbon-stem" viewBox="0 0 100 25" preserveAspectRatio="none" aria-hidden="true">
        <path d={`M${start} 2C${start} 15 50 5 50 23`} />
      </svg>
      <QuestionPoint icon={icons[i]} text={point} />
    </li>;
  })}</ul>;
}

function subjectLayout(names: string[]) {
  // Spread the labels over the fewest rows without leaving a lone last tag.
  const columns = (limit: number) => Math.ceil(names.length / Math.ceil(names.length / limit));
  const longest = Math.max(...names.map(name => name.length));
  return {
    '--subject-columns': columns(longest <= 4 ? 8 : longest <= 6 ? 6 : 4),
    '--subject-narrow-columns': columns(longest <= 4 ? 4 : 3),
  } as CSSProperties;
}

export function BoardQuestionMap({ map }: { map: QuestionMap }) {
  const active = useContext(ActiveQuestionTerm);
  const icons = map.kind === 'focus' ? map.points.map(point => subjectIcon(point)) : [];
  const tall = 'stages' in map && (map.stages.length > 4 || map.stages.some(stage => stage.length > 14));
  return <div className="board-question-map" data-kind={map.kind} data-tall={tall || undefined}>
    {map.kind === 'options' ? <Options {...map} /> : map.kind === 'focus' ? <>
      <BoardDoodle subject="inspect" />
      <ul>{map.points.map((point, i) => {
        const offset = (i - (map.points.length - 1) / 2) * 80;
        return <li key={point} data-current={active === point || undefined}>
          <svg className="question-sprig" viewBox="0 0 90 80" preserveAspectRatio="none" aria-hidden="true">
            <path d={'M2 ' + (40 - offset) + ' C29 ' + (40 - offset) + ' 31 34 84 40'} />
            <circle cx="84" cy="40" r="3" />
          </svg>
          <QuestionPoint icon={icons[i]} text={point} />
        </li>;
      })}</ul>
      {map.subjects && <div role="list" aria-label="提到的对象" className="question-subjects" style={subjectLayout(map.subjects)}>
        {map.subjects.map((label, i) => <div role="listitem" key={label} data-current={active === label || undefined}>
          <svg viewBox="0 0 100 22" preserveAspectRatio="none" aria-hidden="true">
            <path d={i % 2 ? 'M0 8 Q47 2 100 8' : 'M0 8 Q57 13 100 8'} />
            <path d={i % 2 ? 'M48 6 L52 18' : 'M52 11 L48 19'} />
          </svg>
          <span>{label}</span>
        </div>)}
      </div>}
    </> : map.kind === 'routes' ? <>
      <Route input={map.received} />
      <Route input={map.missing} unknown={map.unknown} />
      <div className="question-receiver" data-current={active === map.receiver || undefined}>
        <SymbolMark icon={subjectIcon(map.receiver, 'terminal')} precision={false} />
        <code>{map.receiver}</code>
      </div>
    </> : map.kind === 'puzzle' ? <Puzzle {...map} />
      : map.kind === 'compare' ? <Balance {...map} />
      : map.kind === 'verify' ? <>
        <IconLabel label={map.subject} icon={subjectIcon(map.subject, 'document')} />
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
        <Arrow /><IconLabel label={map.symptom} icon={subjectIcon(map.symptom, 'search')} />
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
