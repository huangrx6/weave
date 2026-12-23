import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { readableComposerReferences } from '../conversation/composer/references';
import { questionTerms, thoughtCues, type QuestionRelation } from './board-thought';
import type { RoomTraceStep } from './room-trace-text';
import { SymbolMark } from './BoardSymbol';
import { BoardScene } from './BoardScene';
import { sceneOf } from './board-scene';
import type { QuestionMap } from './board-question';
import { branchIcons } from './board-icons';
import './styles/board-thought.css';

// Keep the branches readable through fast token bursts. No interval ticks
// or queued labels survive a tool boundary, a retry or the first paragraph.
export function useThoughtCues(prompt: string, step?: RoomTraceStep, attempt?: string, map?: QuestionMap) {
  const text = step?.kind === 'thinking' ? step.text : '';
  const id = attempt + '/' + step?.id;
  const enabled = !!text;
  const terms = useMemo(() => enabled ? questionTerms(readableComposerReferences(prompt), map) : [], [enabled, prompt, map]);
  const [cues, setCues] = useState<ReturnType<typeof thoughtCues>>();
  const last = useRef({ at: 0, id: '', size: 0 });
  useLayoutEffect(() => {
    if (!text) {
      last.current.id = '';
      setCues(undefined);
      return;
    }
    const now = performance.now();
    if (last.current.id === id && text.length >= last.current.size && now - last.current.at < 1000) return;
    const next = thoughtCues(terms, text);
    last.current = { at: next.labels.length ? now : -Infinity, id, size: text.length };
    setCues(next);
  }, [terms, id, text]);
  return enabled && cues ? { ...cues, sample: text.length } : undefined;
}

// Sample a scrolling ink stroke only on real input. A stalled stream freezes
// the nib. The stroke has no end target and does not estimate completion.
function InkTrail({ sample }: { sample: number }) {
  const y = (x: number) => Math.round(16 + 3 * Math.sin(x / 13) + 5 * Math.sin(x / 4) * Math.cos(x / 9));
  const line = Array.from({ length: 41 }, (_, i) => i * 3 + ',' + y(i * 3 + sample / 6));
  return <svg viewBox="0 0 145 32" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" aria-hidden="true">
    <path className="thought-stroke" d={'M' + line.join(' ')} />
    <path transform={'translate(120 ' + y(120 + sample / 6) + ')'} fill="var(--wb-peach)" d="M0 0L3 -7L15 -17Q21 -17 20 -11L8 -1ZM4 -7L8 -1" />
  </svg>;
}

function QuestionMark({ kind }: { kind: QuestionRelation }) {
  return <svg className="thought-relation" data-relation={kind} viewBox="0 0 96 62" aria-hidden="true"
    fill="none" stroke="var(--wb-navy)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    {kind === 'cause' ? <>
      <path fill="var(--wb-peach)" d="M8 31C6 7 42 7 40 30C42 52 7 55 8 31Z"/>
      <path d="M18 25C20 16 34 21 29 28L24 33V35M24 39v1M44 31Q56 26 66 30L60 24M66 30L58 36"/>
      <path stroke="var(--shuttle-ink)" d="M70 25L81 19L90 31L79 42L68 35ZM75 13L73 9M85 14L88 10"/>
    </> : kind === 'compare' ? <>
      <path fill="var(--wb-peach)" d="M37 51L48 34L61 51Z"/>
      <path d="M9 31Q38 34 86 30M23 31L22 25M73 30L73 25M29 52H67"/>
      <circle cx="22" cy="16" r="9" fill="var(--board-table-blue)"/>
      <path fill="var(--wb-marker)" d="M64 8L82 9L81 25L64 24Z"/>
    </> : kind === 'test' ? <>
      <path d="M18 11L52 8L54 48L18 51ZM26 20L44 18M26 27L38 26M27 36H33"/>
      <circle cx="56" cy="32" r="16" fill="var(--wb-peach)"/>
      <path d="M69 42L84 52L79 57L66 45ZM48 30L53 26L62 32"/>
    </> : <>
      <path strokeDasharray="3 5" d="M19 40C20 15 38 13 50 23S79 42 78 14"/>
      <path fill="var(--wb-peach)" d="M11 49Q16 26 27 48Z"/>
      <circle cx="48" cy="22" r="7" fill="var(--board-table-blue)"/>
      <path d="M77 23V5L91 9L78 15"/>
    </>}
  </svg>;
}

export function BoardThought({ labels, marks, active, sample }: ReturnType<typeof thoughtCues> & { sample: number }) {
  const icons = useMemo(() => branchIcons(labels), [labels]);
  return <aside className="board-thought" aria-label="思考中的题目关键词">
    <div className="thought-source">
      <span>思考中</span>
      <InkTrail sample={sample} />
    </div>
    {labels.length > 0 && <ul>
      {labels.map((label, index) => {
        const scene = sceneOf(label, true);
        const mark = marks[index];
        const x = 50 + (labels.length - 1 - 2 * index) * 50;
        return <li key={label} data-current={label === active || undefined}>
          <svg className="thought-branch" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
            <path d={`M${x} 0 C${x} 12 49 5 50 22`} />
          </svg>
          {mark ? <QuestionMark kind={mark} /> : scene ? <BoardScene scene={scene} /> : <SymbolMark icon={icons[index]} precision={false} />}
          <span>{label}</span>
        </li>;
      })}
    </ul>}
  </aside>;
}
