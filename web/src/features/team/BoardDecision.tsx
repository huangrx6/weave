import { Excerpt, SubjectSymbol } from './BoardScene';
import { actionIcon } from './board-icons';
import type { Decision } from './board-answer-decision';
import './styles/board-decision.css';

// The connecting line grows between rows. Only the elbow is curved, so a
// long explanation can wrap without stretching the pen tip or its marker.
function Split() {
  return <svg className="decision-split" aria-hidden="true" viewBox="0 0 46 46">
    <path fill="var(--wb-marker)" d="M23 2Q32 11 44 23Q34 34 23 44L2 23Q14 10 23 2Z" />
    <path d="M18 18C18 11 29 11 29 18Q29 21 25 23Q22 24 23 27M23 31v1" />
  </svg>;
}

function Steps({ arm: { then, following = [], peers = [] } }: { arm: Decision['arms'][number] }) {
  const steps = [then, ...following];
  const icons = steps.map(s => actionIcon(s.text));
  const lastPeer = peers.at(-1) ?? 0;
  return <div className="decision-steps">
    {steps.map((step, i) => <div key={i} className="decision-step"
      data-peer={peers.includes(i) || undefined} data-stem={i < lastPeer || undefined}>
      {i > 0 && <svg className="decision-next" viewBox="0 0 20 22" aria-hidden="true">
        <path d="M10 2Q9 10 10 19L4 13M10 19L16 13" />
      </svg>}
      {icons[i] && <SubjectSymbol icon={icons[i]} label={step.text} />}
      <Excerpt item={step} />
    </div>)}
  </div>;
}

function Note({ text }: { text: string }) {
  return <div className="decision-note" data-excerpt="">
    {text.split(/(^[ \t]*[-=]{3,}[ \t]*$)/gmu).map((part, i) => i % 2
      ? <span className="decision-rule" aria-hidden="true" key={i}>{part}</span> : part)}
  </div>;
}

export function BoardDecision({ decision: { root, ordinal, arms, before, after, binary, pending, examples } }: { decision: Decision }) {
  const icons = binary ? arms.map(a => actionIcon(a.then.text)) : [];
  if (binary) return <figure className="answer-decision" data-relation="otherwise" aria-label="条件分支">
    <figcaption><Split /><Excerpt item={arms[0].when} /></figcaption>
    <ul data-illustrated={icons.some(Boolean) || undefined}>{arms.map(({ when, then }, i) => <li key={i}>
      <svg className="decision-wire" aria-hidden="true" viewBox="0 0 100 40" preserveAspectRatio="none">
        <path d={i ? 'M0 0C0 20 50 6 50 38' : 'M100 0C100 20 50 6 50 38'} />
      </svg>
      <svg className="decision-tip" aria-hidden="true" viewBox="0 0 24 18">
        <path d="M5 4L12 13L19 4" />
      </svg>
      {icons[i] && <SubjectSymbol icon={icons[i]} label={then.text} />}
      <div>{i === 1 && <strong><Excerpt item={when} /></strong>}<Excerpt item={then} /></div>
    </li>)}</ul>
  </figure>;
  const labels = arms.map(({ when, ordinal }) => ({ when, ordinal }));
  if (pending) labels.push({ when: pending, ordinal: undefined });
  return <figure className={arms.length ? 'answer-decision' : 'decision-preview'} data-relation={arms.length ? 'routes' : undefined}
    data-examples={examples ? true : undefined}
    aria-label={!arms.length ? '正在书写' : root ? '条件分支' : '对应关系'}>
    {examples && (examples.intro || examples.qualifier) && <div className="decision-note">
      {examples.intro && <span data-excerpt="">{examples.intro}</span>}{' '}
      {examples.qualifier && <small data-excerpt="">{examples.qualifier}</small>}
    </div>}
    {before && <Note text={before} />}
    {root && <figcaption><Split />
      <div>{ordinal != null && <small>{ordinal}. </small>}<Excerpt item={root} /></div>
    </figcaption>}
    <ul data-root={root ? true : undefined}>
      {labels.map(({ when, ordinal: number }, i) => <li key={i}>
        <div className="decision-when">
          <svg className="decision-elbow" viewBox="0 0 42 32" aria-hidden="true">
            <path d="M2 0Q1 16 18 16L37 16M30 10L38 16L30 22" />
          </svg>
          <div>{number != null && <small>{number}. </small>}<Excerpt item={when} /></div>
        </div>
        {arms[i] && <div className="decision-then">
          <svg className="decision-tip" viewBox="0 0 44 24" aria-hidden="true">
            <path d="M3 12Q20 10 40 12L32 5M40 12L32 19" />
          </svg>
          <Steps arm={arms[i]} />
        </div>}
      </li>)}
    </ul>
    {after && <Note text={after} />}
  </figure>;
}
