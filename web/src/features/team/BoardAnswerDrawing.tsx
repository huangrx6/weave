import { createContext, memo, useContext, useMemo, useState } from 'react';
import { NativeDiagram } from './NativeDiagram';
import { widthEm, inkReader } from 'weave-cast';
import { Markdown } from '../../shared/markdown/Markdown';
import { BlockLayout } from './WhiteboardBlock';
import type { Comparison } from './board-answer-comparison';
import { SymbolMark } from './BoardSymbol';
import { stableAnswerEnd } from './board-answer-map';
import { BoardAnswerGraph } from './BoardAnswerGraph';
import { BoardDecision } from './BoardDecision';
import type { GraphSelection } from './board-graph-reading';
import { answerParts, type Branch } from './board-answer-drawing';
import { BoardScene, Excerpt, Scenes, SubjectSymbol } from './BoardScene';
import { sceneOf } from './board-scene';
import { branchIcons } from './board-icons';
import './styles/board-answer-drawing.css';

// A later figure can move an earlier paragraph between the continuous
// answer and a passage on the paper. Restore only an unchanged prefix at
// the same absolute source address, never a neighbouring or edited row.
export const OpenAnswerSources = createContext<{ sources: Map<number, string>; graphs: Map<number, GraphSelection> } | undefined>(undefined);
function useAnswerSource(at: number, text: string) {
  const opened = useContext(OpenAnswerSources)?.sources;
  const [prefix, setPrefix] = useState(() => opened?.get(at));
  const open = !!prefix && text.startsWith(prefix);
  const toggle = (e: React.SyntheticEvent<HTMLDetailsElement>) => {
    if (!e.currentTarget.isConnected) return;
    if (e.currentTarget.open) {
      opened?.set(at, text);
      setPrefix(text);
    } else {
      opened?.delete(at);
      setPrefix(undefined);
    }
  };
  return { open, onToggle: toggle, 'data-answer-at': at };
}

function Source({ at, text, codeChrome, index, table }: { table?: boolean; at: number; text: string; codeChrome: boolean; index?: React.ReactNode }) {
  const disclosure = useAnswerSource(at, text);
  return <details className="answer-reference nodrag nopan" {...disclosure} data-answer-end={at + text.length}
    onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
    <summary>{index ? '并排对照与原段' : table ? '查看原表' : '查看原段'}</summary>
    {disclosure.open && index}
    {disclosure.open && <Markdown codeChrome={codeChrome}>{text}</Markdown>}
  </details>;
}

// Completed rows in a tight list need not wait for a blank line or EOF.
// Only advance over whole top-level rows, keeping Markdown blocks intact.
function drawingEnd(text: string, live: boolean) {
  const end = stableAnswerEnd(text, live);
  if (!live || text.length > 64000) return end;
  if (/^ {0,3}(?:`{3}|~{3})/mu.test(text)) {
    // A plain notice can span multiple blank lines. Advance only at
    // complete directions or the closing fence, never a partial caption.
    const line = text.lastIndexOf('\n');
    if (line <= end || !text.includes('→')) return end;
    const open = /^ {0,3}(`{3}|~{3})(?:text|plain|plaintext)?[ \t]*\r?$/imu.exec(text);
    if (!open || open.index !== text.search(/^ {0,3}(?:`{3}|~{3})/mu)) return end;
    const start = text.indexOf('\n', open.index) + 1;
    const next = /^ {0,3}(`{3,}|~{3,})(.*)$/mu.exec(text.slice(start, line));
    const stop = next ? start + next.index : line;
    const arrow = text.lastIndexOf('→', stop);
    if (arrow < start) return end;
    const closed = next && next[1].startsWith(open[1]) && !next[2].trim();
    return Math.max(end, closed ? stop + next[0].length : text.indexOf('\n', arrow));
  }
  if (/\$|\\[([]/u.test(text)) return text.lastIndexOf('\n\n');
  const blank = text.lastIndexOf('\n\n');
  if (blank < 0 && end >= 0) return end;
  const start = blank < 0 ? 0 : blank + 2;
  const last = text.slice(start);
  const rows = last.match(/^(?:(?:\d+[.)]|[-+*]) [^\n]+(?:\r?\n|(?<=[。！？])$))+/u)?.[0];
  if (rows && (rows.length === last.length || /^(?:\d+[.)]|[-+*]) /u.test(last.slice(rows.length)))) return start + rows.length;
  if (end >= 0 && !/[\n<>#*_~|\x60\[\]“”「」"]|^\s*(?:[-+>]|\d+[.)])\s/u.test(last)) {
    const stop = Math.max(last.lastIndexOf('。'), last.lastIndexOf('！'));
    if (stop >= 0) return start + stop + 1;
  }
  return end;
}

export function Fan({ branch }: { branch: Branch }) {
  const icons = branchIcons(branch.leaves.map(item => item.text));
  // Lists can grow indefinitely. Reserve side-by-side branches for a
  // complete pair in one passage, whose width cannot change on append.
  const stacked = branch.list || branch.leaves.some(l => widthEm(l.text) * branch.leaves.length > 175);
  return <div className="answer-fan" data-stacked={stacked || undefined} data-relation="fork">
    {branch.subject && <strong data-excerpt="">{branch.subject}</strong>}
    <ul>{branch.leaves.map((item, i) => {
      const start = 50 * (branch.leaves.length - 2 * i);
      return <li key={i}>
        <svg viewBox="0 0 100 36" preserveAspectRatio="none" aria-hidden="true">
          <path d={`M${start} 1 C${start} 22 49 5 50 32`} />
        </svg>
        <SubjectSymbol label={item.text} icon={icons[i]} />
        <Excerpt item={item} />
      </li>;
    })}</ul>
  </div>;
}

// Use the author's own short labels as a connected index. Only the selected
// point fans out into prose, with the complete list always one click away.
function ListMap({ rows, icons }: { rows: Branch[]; icons: string[] }) {
  const [selected, select] = useState(0);
  const index = selected < rows.length ? selected : 0;
  const current = rows[index];
  return <div className="answer-list-map nodrag nopan" data-relation="list"
    onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
    <div className="answer-points">
      {rows.map(({ subject, ordinal }, i) =>
        <button key={i} type="button" aria-pressed={i === index} onClick={() => select(i)}>
          <SymbolMark icon={icons[i]} precision={false} />
          <svg viewBox="0 0 100 24" aria-hidden="true" preserveAspectRatio="none">
            <path d={i % 2 ? 'M0 12Q23 6 50 12T100 12' : 'M0 12Q27 18 50 12T100 12'} />
          </svg>
          <b>{ordinal ?? '·'}</b>
          <span data-excerpt="">{subject}</span>
        </button>)}
    </div>
    <div className="answer-caption" aria-live="polite">
      <svg viewBox="0 0 40 32" aria-hidden="true">
        <path d="M4 3 Q1 24 28 22 L20 14 M28 22 L19 29" />
      </svg>
      <div>{current.leaves.map((item, i) => <Excerpt key={i} item={item} />)}</div>
    </div>
  </div>;
}

function Tree({ branch, icon, column }: { branch: Branch; icon: string; column?: string }) {
  const { mode, subject, leaves, ordinal } = branch;
  if (mode === 'fork') return <Fan branch={branch} />;
  // A new sentence should extend the existing branch downwards. Only
  // explicit alternatives have enough structure to start as a fan.
  const direct = mode === 'condition' || mode === 'path';
  const scene = sceneOf(subject, true);
  return <div className="answer-tree" data-relation={mode}>
    <div className="answer-trunk">
      {scene ? <BoardScene scene={scene} symbol /> : (icon || !subject) && <SymbolMark icon={icon || 'marker'} precision={false} />}
      <div>
        {column && <small data-excerpt="">{column}</small>}
        {ordinal !== undefined && <b>{ordinal}. </b>}
        {subject && <span data-excerpt="">{subject}</span>}
      </div>
    </div>
    <div className="answer-twigs">
      {leaves.map((item, i) => {
        const { field } = item;
        const scene = !field && (mode === 'parallel' || mode === 'explain') && sceneOf(item.text);
        const first = !i, last = i === leaves.length - 1;
        return <div key={i} className="answer-twig">
          <svg viewBox="0 0 72 60" preserveAspectRatio="none" aria-hidden="true">
            {first && <path d="M1 30 Q14 28 26 30" />}
            {!first && <path d="M26 0 Q24 23 26 30" />}
            {!last && <path d="M26 30 Q28 46 26 60" />}
            <path d={i % 2 ? 'M26 30 Q41 34 67 30' : 'M26 30 Q44 26 67 30'} />
          </svg>
          <svg className="twig-end" viewBox="0 0 16 20" aria-hidden="true">
            {direct && first ? <path d="M4 4L13 10L3 16" /> : <circle cx="9" cy="10" r="4" />}
          </svg>
          {scene ? <figure className="twig-scene">
            <BoardScene scene={scene} />
            <figcaption><Excerpt item={item} /></figcaption>
          </figure> : <div>{field && <small data-excerpt="">{field}</small>}<Excerpt item={item} /></div>}
        </div>;
      })}
    </div>
  </div>;
}

function TableReference({ table, heading, text, codeChrome }: {
  table: Comparison; heading?: string; text: string; codeChrome: boolean;
}) {
  const camera = useContext(BlockLayout);
  const disclosure = useAnswerSource(table.start, text);
  const jump = (button: HTMLButtonElement) => {
    const root = button.closest('.board-reading');
    const tab = root?.querySelector<HTMLButtonElement>(`.answer-pages button[data-table="${table.start}"]`);
    if (tab && tab.getAttribute('aria-pressed') !== 'true') tab.click();
    requestAnimationFrame(() => {
      const map = root?.querySelector<HTMLElement>(`.answer-comparison[data-start="${table.start}"]`);
      if (!map?.isConnected) return;
      const host = map.closest<HTMLElement>('.turn-content-scroll');
      const target = tab?.parentElement ?? map;
      if (camera) camera.reveal(target);
      else if (host && host.offsetHeight) {
        const box = host.getBoundingClientRect();
        if (box.height) host.scrollTop += (target.getBoundingClientRect().top - box.top) * host.offsetHeight / box.height - 12;
      } else target.scrollIntoView({ block: 'start' });
      (tab ?? map.querySelector<HTMLButtonElement>('button[aria-pressed=true], .comparison-spread button'))?.focus({ preventScroll: true });
    });
  };
  return <div className="answer-table-link nodrag nopan" data-start={table.start}
    onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
    {heading && <Markdown codeChrome={codeChrome}>{heading}</Markdown>}
    <details className="answer-reference" {...disclosure}>
      <summary>{disclosure.open ? '收起原表' : '查看原表'} · {table.grid.length - 1} 行 × {table.grid[0].length} 列</summary>
      {disclosure.open && <Markdown codeChrome={codeChrome}>{text}</Markdown>}
    </details>
    <button type="button" onClick={e => jump(e.currentTarget)}>↑ 回看图解</button>
  </div>;
}

export const BoardAnswerDrawing = memo(function BoardAnswerDrawing({ text, codeChrome = true, live = false, streaming = false, tables, offset = 0 }: {
  text: string; codeChrome?: boolean; live?: boolean; streaming?: boolean; tables?: Comparison[]; offset?: number;
}) {
  // A fence affects only its own Markdown block. Never discard drawings
  // above it just because the answer now includes a code sample.
  // Only the last unfinished pipe row belongs with the live disclosure.
  // The graph and its row count always stop at the last completed line.
  const graphs = useContext(OpenAnswerSources)?.graphs;
  const stable = drawingEnd(text, live);
  const last = live && tables?.find(t => t.end - offset > stable && t.start >= offset && t.end <= offset + text.length);
  const partial = last && /^\r?\n[ \t]*\|[^\n]*$/u.test(text.slice(last.end - offset)) ? last : undefined;
  const boundary = partial ? partial.end - offset : stable;
  const prefix = boundary > 0 ? text.slice(0, boundary) : '';
  const readInk = useMemo(inkReader, [offset]);
  const parts = useMemo(() => answerParts(prefix, tables, offset, streaming, readInk), [prefix, tables, offset, streaming, readInk]);
  if (!parts) return <Markdown streaming={live} codeChrome={codeChrome}>{text}</Markdown>;

  const tail = partial && parts.at(-1)?.table === partial ? '' : text.slice(parts.at(-1)!.end).replace(/^(?:[ \t]*\r?\n)+/u, '');
  return <div className="answer-drawing">
    {parts.map(({ ink, branches, columns, remainingRows, markdown, frames, graph, decision, table, heading, end }, i) => {
      if (table) return <TableReference key={'table-' + table.start} table={table} heading={heading} codeChrome={codeChrome}
        text={table === partial ? text.slice(table.start - offset) : markdown} />;
      const at = offset + end - markdown.length;
      if (ink) return <section className="answer-grove" key={'ink-' + at}>
        <NativeDiagram sheet={ink} source={markdown} />
        <Source at={at} text={markdown} codeChrome={codeChrome} />
      </section>;
      if (decision) return <section className="answer-grove" key={'decision-' + at}>
        <BoardDecision decision={decision} />
        <Source at={at} text={markdown} codeChrome={codeChrome} />
      </section>;
      if (graph) return <section key={'graph-' + at} className="answer-graph-block">
        <BoardAnswerGraph data={graph} saved={graphs} at={at} source={markdown} />
        <Source table={graph.kind === 'er' && (!!graph.references || !!graph.rows && markdown.includes('|'))} at={at} text={markdown} codeChrome={codeChrome} />
      </section>;
      if (frames) return <section className="answer-grove" key={'scene-' + at} aria-label="逐句图解">
        <Scenes rows={frames} />
        <Source at={at} text={markdown} codeChrome={codeChrome} />
      </section>;
      if (!branches) return <Markdown key={i} codeChrome={codeChrome}>{markdown}</Markdown>;
      const icons = branchIcons(branches.map(b => b.subject || b.leaves[0].text), '');
      const indexed = !columns && branches.length >= 3 && branches.length <= 6
        && branches.every(b => b.mode === 'explain' && b.subject.length <= 18)
        && new Set(branches.map(b => b.subject)).size === branches.length;
      return <section className="answer-grove" key={JSON.stringify([end - markdown.length, branches[0].mode, branches[0].subject])} aria-label={columns ? '表格关系' : '段落图解'}>
        {/* A third item must never turn the first two into tabs or hide
            their explanations. The compact index is a reading choice. */}
        {branches.map((branch, j) => <Tree key={j} branch={branch} icon={icons[j]} column={columns?.[0]} />)}
        {remainingRows && <div className="answer-table-rest">
          <Markdown codeChrome={codeChrome}>{remainingRows}</Markdown>
        </div>}
        <Source key={at} at={at} text={markdown} codeChrome={codeChrome} index={indexed && <ListMap rows={branches} icons={icons} />} />
      </section>;
    })}
    {tail && <Markdown streaming={live} codeChrome={codeChrome}>{tail}</Markdown>}
  </div>;
});
