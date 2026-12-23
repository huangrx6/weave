import { BoardWave } from './BoardWave';
import { memo, useMemo, useState } from 'react';
import { BoardMapProof, type MapSelection } from './BoardMapProof';
import { answerGuide, stableAnswerEnd, tablePrefix, type AnswerMap, type ReadingTrail } from './board-answer-map';
import { BoardAnswerTopics } from './BoardAnswerTopics';
import { BoardAnswerTradeoffs } from './BoardAnswerTradeoffs';
import { BoardAnswerComparison } from './BoardAnswerComparison';
import { BoardOutline } from './BoardOutline';
import { BoardDoodle } from './BoardDoodle';
import { BoardScene, SubjectSymbol } from './BoardScene';
import { sceneOf } from './board-scene';
import { iconFor } from './board-icons';
import { SymbolMark } from './BoardSymbol';
import './styles/board-answer-map.css';

// A bookmark for automatic following only. Leave the full map mounted
// underneath so a reader inspecting it keeps the selected source.
function Trail({ from, current, nested }: ReadingTrail) {
  const point = (item: typeof current) => {
    const icon = iconFor(item.label, '');
    return <span data-start={item.start} data-end={item.end} data-ordinal={item.ordinal}>
      {icon && icon !== 'verify' && icon !== 'flag' ? <SubjectSymbol icon={icon} label={item.label} />
        : <BoardDoodle subject={item === current ? 'write' : 'read'} />}
      <span>{item.ordinal != null && <b>{item.ordinal}. </b>}<span>{item.label}</span></span>
    </span>;
  };
  return <div className="guide-trail" aria-label="当前阅读位置">
    {from && <>{point(from)}
      <svg viewBox="0 0 96 54" aria-hidden="true">
        <path d={nested ? 'M5 13C38 10 41 13 43 26S49 43 89 41' : 'M5 27C32 20 43 37 51 25C59 10 39 10 47 23S73 24 89 27'} />
        <circle cx="5" cy={nested ? 13 : 27} r="3" />
        <circle cx="89" cy={nested ? 41 : 27} r="4" />
      </svg>
    </>}
    {point(current)}
  </div>;
}

function InkLink({ label }: { label?: string }) {
  return <span className="map-link">
    {label && <span data-map-text="">{label}</span>}
    <svg viewBox="0 0 88 32" aria-hidden="true" preserveAspectRatio="none">
      <path d="M3 22C22 10 55 10 82 20M70 8L83 20 67 25" />
    </svg>
  </span>;
}

function Overview({ map, opened: open, select: setOpen }: { map: AnswerMap } & MapSelection) {
  const { points, heading, thesis, kind, qualifier } = map;
  const focused = open === -1 ? thesis : open === -2 ? heading : open === -3 ? qualifier : open == null ? undefined : points[open];
  const select = (next: number) => setOpen(open === next ? undefined : next);
  const icons = points.map(p => {
    const icon = iconFor(p.label, iconFor(p.detail ?? '', ''));
    return icon === 'verify' ? 'search' : icon;
  });
  const split = kind === 'contrast';
  const group = kind === 'group';
  const ordered = kind === 'sequence';
  const symbol = kind === 'sum' ? '+' : kind === 'different' ? '≠' : undefined;
  return <section className="answer-map nodrag nopan" data-kind={kind} data-size={points.length}
    aria-label="回答关系图" onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    {thesis && <button className="map-thesis" type="button" onClick={() => select(-1)} aria-expanded={open === -1}>
      <BoardDoodle subject="write" /><span data-map-text="">{thesis.label}</span>
    </button>}
    {heading && <button type="button" className="map-heading" onClick={() => select(-2)} aria-expanded={open === -2}>
      <span data-map-text="">{heading.label}</span>{kind === 'sum' && <b> =</b>}
      {group && map.link && <small data-map-text="">{map.link}</small>}
    </button>}
    <div className="map-plate">
      {points.map(({ label, cue, detail, fields }, i) => {
        const start = (points.length / 2 - i) * 100;
        const scene = !split && !symbol && sceneOf(label);
        return <div key={i} className="map-stop">
          {(group || ordered) && heading && <svg className="map-thread" viewBox="0 0 100 36" aria-hidden="true" preserveAspectRatio="none">
            <path d={`M${start} 1 C${start} 22 50 8 50 32`} />
            <circle cx="50" cy="32" r="2" />
          </svg>}
          {i > 0 && symbol && <b className="map-operator" aria-label={map.link}>{symbol}</b>}
          {i > 0 && !group && !split && !ordered && !symbol && <InkLink label={map.link}/>}
          {i > 0 && split && <svg className="map-divider" viewBox="0 0 26 130" aria-hidden="true">
            <path d="M21 4Q10 54 4 126M22 36L14 94" />
          </svg>}
          <button type="button" aria-expanded={open === i} onClick={() => select(i)}>
            {kind === 'cause' && <small>{i === 0 ? '原因' : '结果'}</small>}
            {cue && <small data-map-text="">{cue}</small>}
            <span className="map-portrait">
              <svg viewBox="0 0 140 94" aria-hidden="true">
                <path d={i % 2 ? 'M18 60Q4 23 54 12Q110 3 126 35C145 76 81 93 48 83Q28 78 18 60Z'
                  : 'M15 54C7 4 93 5 108 15C152 44 119 87 70 85Q21 83 15 54Z'} />
                <path d="M29 79Q68 87 111 77M57 87L97 84" />
              </svg>
              {scene ? <BoardScene scene={scene}/> : icons[i] ? <SymbolMark icon={icons[i]} precision={false} /> :
                <BoardDoodle subject={['inspect','idea','read','write','export'][i]} />}
            </span>
            <span className="map-label">{ordered && <b>{i + 1}</b>}<span data-map-text="">{label}</span>
              {detail && <span className="map-note" data-map-text="">{detail}</span>}
              {fields && <span className="map-note">{fields.map((field, j) =>
                <span key={field}>{j > 0 && ' · '}<span data-map-text="">{field}</span></span>)}</span>}
            </span>
          </button>
        </div>;
      })}
    </div>
    {qualifier && <button type="button" className="map-qualifier" onClick={() => select(-3)} aria-expanded={open === -3}>
      <span data-map-text="">{qualifier.label}</span>
    </button>}
    {focused ? <BoardMapProof start={focused.start} quote={focused.quote} /> : <small className="map-guide">点图查看原文</small>}
  </section>;
}

export function useAnswerGuide(text: string, live: boolean, ready = false) {
  const end = stableAnswerEnd(text, live && !ready);
  const stable = end > 0 ? text.slice(0, end) : '';
  const settled = useMemo(() => answerGuide(stable, live), [stable, live]);
  const rows = live && !settled.tradeoffs ? tablePrefix(text, end) : '';
  const pending = useMemo(() => rows ? answerGuide(rows, true) : undefined, [rows]);
  // Never mix a partial Markdown line with the stable chapter list.
  const guide = pending?.comparison && (pending.comparison.end > end || pending.sections?.length)
    ? pending : settled;
  // Share the actual diagrams reachable on this paper, including inactive
  // chapters. An unrelated table must remain part of the normal reading.
  const tables = useMemo(() => {
    if (guide.sections) return guide.sections.flatMap(s => 'comparison' in s ? [s.comparison] : []);
    const current = guide.comparison;
    return current ? [current] : undefined;
  }, [guide]);
  return { text, live, stable, guide, tables };
}

export const BoardAnswerMap = memo(function BoardAnswerMap({
  text, live: streaming, stable: latest, guide: current,
}: ReturnType<typeof useAnswerGuide>) {
  // Keep only the inspected edition. The paper and the next guide keep
  // streaming independently. A rewrite or retraction invalidates the quote.
  const [reading, setReading] = useState<{
    opened: number; stable: string; guide: typeof current; live: boolean;
  }>();
  const held = reading && !current.withdrawn && latest.startsWith(reading.stable) ? reading : undefined;
  if (reading && !held) setReading(undefined);
  const guide = held?.guide ?? current;
  const stable = held?.stable ?? latest;
  const live = held?.live ?? streaming;
  const choice: MapSelection = {
    opened: held?.opened,
    select: opened => setReading(opened == null ? undefined : { opened, guide, stable, live }),
  };
  const update = held?.live && (latest !== stable || !streaming) &&
    <div className="guide-update nodrag nopan" onPointerDown={e => e.stopPropagation()}>
      <button type="button" onClick={e => {
        e.stopPropagation();
        setReading(undefined);
        e.currentTarget.closest('.turn-content-scroll')?.scrollTo({ top: 0 });
      }}>查看最新图解</button>
    </div>;
  const { map, tree, local, tradeoffs, sections } = guide;
  // Follow a new table only until the reader chooses a chapter or
  // inspects a value. The first table may have been pinned before any
  // chapter buttons existed. Keep its address across that transition.
  const [selection, select] = useState<number>();
  const address = (section: NonNullable<typeof sections>[number]) =>
    'comparison' in section ? section.comparison.start : section.start;
  const active = sections?.find(section => address(section) === selection) ?? sections?.at(live ? -1 : 0);
  const topics = !active ? guide.topics : 'topics' in active ? active.topics : undefined;
  const comparison = !active ? guide.comparison : 'comparison' in active ? active.comparison : undefined;
  // A chapter summary can repeat all the points in the next drawing.
  // Keep the jump buttons, without making the user read that list twice.
  const repeatsMap = !tree?.root && map?.heading && (map.kind === 'sequence' || map.kind === 'group')
    && tree?.branches.some(b => b.kind === 'members' && b.fields?.length === map.points.length &&
      b.fields.every((field, i) => field === map.points[i].label));
  const outline = /^ {0,3}#{1,3}\s/mu.test(text) && <BoardOutline key="chapters" tree={repeatsMap ? undefined : tree}
    charts={sections?.map(s => s.title)}
    drawn={!sections && topics?.form === 'headings' && !topics.sides ? topics.topics.map(t => t.label) : undefined} />;
  const drawing = tradeoffs ? <BoardAnswerTradeoffs {...choice} key="tradeoffs" chart={tradeoffs} source={stable} />
    : comparison ? <BoardAnswerComparison
      key={JSON.stringify([comparison.start, comparison.across, comparison.grid[0]])}
      onInspect={() => select(comparison.start)}
      comparison={!live && active && comparison.context === active.title ? { ...comparison, context: undefined } : comparison} live={live} />
    : topics ? <BoardAnswerTopics {...choice} key={'topics-' + topics.topics[0].start}
      group={active && topics.title === active.title ? { ...topics, title: undefined } : topics} source={stable} />
    : map && <Overview {...choice} map={map} />;
  const waves = guide.waves && <BoardWave paths={guide.waves} />;
  const trail = guide.trail && selection == null && <Trail {...guide.trail} />;
  if (sections) return <>{trail}{waves}{outline}
    <div role="group" aria-label="切换章节图解" className="answer-pages nodrag nopan"
      onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
      {sections.map(section => <button type="button" key={section.start} data-start={section.start}
        data-table={'comparison' in section ? section.comparison.start : undefined}
        aria-pressed={active === section} onClick={() => { setReading(undefined); select(address(section)); }}>
        <svg viewBox="0 0 30 24" aria-hidden="true">
          {'comparison' in section ? <path d="M3 3L27 2V21L3 20ZM4 8H26M14 3V20M5 14H26" />
            : <path d="M5 9a3 3 0 1 1 0 6a3 3 0 1 1 0 -6ZM8 12Q15 12 15 5L26 4M9 12H26M8 12Q15 12 15 19H26" />}
        </svg>
        <span>{section.title}</span>
      </button>)}
    </div>{drawing}{update}
  </>;
  // Keep the miniature pinned while following. A diagram from one
  // subsection goes below the whole answer when the public text settles.
  return !live && local ? <>{waves}{outline}{drawing}</> : <>
    {trail}{waves}{drawing}{update}{outline}
  </>;
});
