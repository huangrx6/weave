import { Fragment } from 'react';
import type { QuestionMap } from './board-question';
import { SymbolMark } from './BoardSymbol';
import './styles/board-question.css';

export const questionHeading: Record<QuestionMap['kind'], string> = {
  routes: '两路输入',
  compare: '放在一起比一比',
  schedule: '怎样安排顺序？',
  chain: '题中的流向',
  change: '想要的变化',
  cause: '为什么会这样？',
  verify: '问题还在吗？',
};

function InputDrawing({ label }: { label: string }) {
  const photo = /图|照片|图片|photo|image/i.test(label);
  return <div className="question-input">
    <svg viewBox="0 0 72 64" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
      {photo ? <g transform="rotate(7 35 33)">
        <path fill="var(--wb-peach)" stroke="none" d="M11 16L65 11 63 55 14 59Z" />
        <path fill="var(--wb-paper)" d="M8 10Q35 9 62 10L63 53 9 55Z" />
        <path fill="var(--board-wash)" d="M14 16L56 15 57 45 15 46Z" />
        <path fill="var(--wb-peach)" d="M15 40L27 29 35 37 43 24 57 39 57 45 15 46Z" />
        <circle cx="23" cy="23" r="3.4" fill="var(--wb-apricot)" stroke="var(--wb-orange)" />
        <path stroke="var(--wb-orange)" d="M28 7l16 -2M32 10l9 -1" />
      </g> : <g transform="rotate(-6 34 33)">
        <path fill="var(--board-wash)" stroke="none" d="M19 11L58 9 60 59 20 57Z" />
        <path fill="var(--wb-paper)" d="M15 6Q32 4 44 6L56 17 55 55 16 54Z" />
        <path fill="var(--board-wash)" d="M44 6V18L55 17" />
        <path d="M22 24L46 23M23 32L49 32M22 40H39" stroke="var(--wb-blue)" strokeWidth="2.5" />
        <path d="M6 26l4 2M5 34l4 -1" stroke="var(--wb-blue)" />
      </g>}
    </svg>
    <span>{label}</span>
  </div>;
}

function Route({ input, unknown }: { input: string; unknown?: string }) {
  return <div className="question-route" data-uncertain={unknown ? true : undefined}>
    <InputDrawing label={input} />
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

function IconLabel({ label }: { label: string }) {
  const icon = /剪辑|剪切|裁剪/.test(label) ? 'cut' : /调色|配色/.test(label) ? 'palette'
    : /导出|发布|交付/.test(label) ? 'export' : /文件|文档/.test(label) ? 'document'
    : /接口|服务/.test(label) ? 'server' : /客户端|页面/.test(label) ? 'screen' : 'box';
  return <div className="question-stop"><SymbolMark icon={icon} precision={false} />{label}</div>;
}

function Arrow() {
  return <svg className="question-arrow" viewBox="0 0 68 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 14Q29 5 64 14M53 5L65 14 51 20" />
  </svg>;
}

export function BoardQuestionMap({ map }: { map: QuestionMap }) {
  return <div className="board-question-map" data-kind={map.kind}>
    {map.kind === 'routes' ? <>
      <Route input={map.received} />
      <Route input={map.missing} unknown={map.unknown} />
      <div className="question-receiver">
        <svg viewBox="0 0 148 86" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path fill="var(--board-wash)" stroke="none" d="M19 15Q75 10 136 15L135 81 20 79Z" />
          <path fill="var(--wb-paper)" d="M14 10Q76 7 129 10Q132 33 130 74Q72 76 14 73Q11 39 14 10Z" />
          <path d="M13 25Q69 23 130 25M21 17h1M29 17h1M37 17h1" />
          <path d="M58 39L44 49 57 58M87 38L101 49 87 59M78 34L67 63" stroke="var(--wb-blue)" strokeWidth="3.5" />
          <path stroke="var(--wb-orange)" d="M135 16l7 -6M137 23l8 -1" />
        </svg>
        <code>{map.receiver}</code>
      </div>
    </> : map.kind === 'compare' ? <>
      <span>{map.left}</span>
      <strong>{map.axis}？</strong>
      <span>{map.right}</span>
      <svg viewBox="0 0 460 42" preserveAspectRatio="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" fill="none" aria-hidden="true">
        <path fill="var(--wb-peach)" d="M230 10L210 36L252 37Z" />
        <path d="M9 8Q230 11 451 8M6 4Q62 0 147 4M308 4Q391 1 454 4" />
        <path stroke="var(--wb-orange)" d="M222 32l4 -5M229 33l6 -8" />
      </svg>
    </> : map.kind === 'verify' ? <>
      <div className="question-stop">
        <SymbolMark icon="document" precision={false} />
        <strong>{map.subject}</strong>
      </div>
      <div className="question-check"><span>{map.context}</span><Arrow /></div>
      <div className="question-stop">
        <SymbolMark icon="search" precision={false} />
        <strong>{map.test}？</strong>
      </div>
    </> : map.kind === 'cause' ? <>
      <div className="question-mystery">？</div><Arrow /><strong>{map.symptom}</strong>
    </> : map.kind === 'change' ? <>
      <IconLabel label={map.from} /><Arrow /><IconLabel label={map.to} />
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
