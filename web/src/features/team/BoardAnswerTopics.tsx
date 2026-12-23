import { useLayoutEffect, useRef } from 'react';
import { BoardMapProof, type MapSelection } from './BoardMapProof';
import type { TopicSet } from './board-answer-topics';
import { BoardDoodle } from './BoardDoodle';
import { SubjectSymbol } from './BoardScene';
import { reasonCaption } from './board-sentence';
import { branchIcons, issueIcon } from './board-icons';
import './styles/board-answer-topics.css';

// Each half is laid out by the browser. Attach ink to the actual labels,
// even when a title wraps, fonts load, or the board is zoomed.
export function BoardAnswerTopics({ group, source, opened: selected, select }: { group: TopicSet; source: string } & MapSelection) {
  const { topics, title, sides } = group;
  const host = useRef<HTMLDivElement>(null);
  const opened = topics.find(t => t.start === selected);
  const split = sides?.split ?? Math.ceil(topics.length / 2);
  const icons = reasonCaption(title || '') ? topics.map(t => issueIcon(t.label)) : branchIcons(topics.map(t => t.label));
  useLayoutEffect(() => {
    const root = host.current!;
    const center = root.querySelector<HTMLElement>('.topic-center')!;
    const buttons = root.querySelectorAll('button');
    const paths = root.querySelectorAll<SVGPathElement>('.topic-wires path');
    const draw = () => {
      const w = root.clientWidth, h = root.clientHeight;
      if (!w || !h || !center.offsetWidth) return;
      const box = root.getBoundingClientRect();
      if (!box.width || !box.height) return;
      const mid = center.getBoundingClientRect();
      const y = (mid.top + mid.height / 2 - box.top) * h / box.height;
      buttons.forEach((button, i) => {
        const left = i < split;
        const edge = button.getBoundingClientRect();
        const x = ((left ? mid.left : mid.right) - box.left) * w / box.width;
        const tx = ((left ? edge.right : edge.left) - box.left) * w / box.width;
        const ty = (edge.top + edge.height / 2 - box.top) * h / box.height;
        const dx = (tx - x) * .62;
        paths[i].setAttribute('d', `M${x} ${y} C${x+dx} ${y+2} ${tx-dx} ${ty-3} ${tx} ${ty}`);
      });
    };
    const observer = new ResizeObserver(draw);
    observer.observe(root);
    observer.observe(center);
    root.querySelectorAll('.topic-title').forEach(t => observer.observe(t));
    buttons.forEach(b => observer.observe(b));
    draw();
    return () => observer.disconnect();
  }, [topics.length, split, !!sides]);
  const half = (from: number, to: number) => <div className="topic-half">
    {sides && <div className="topic-title"><span data-map-text="">{from === 0 ? sides.left : sides.right}</span></div>}
    {topics.slice(from, to).map((item, j) => {
      const i = from + j;
      return <button key={item.start} type="button" data-start={item.start} data-end={item.end}
        aria-label={item.ordinal != null ? item.ordinal + '. ' + item.label : item.label} title={item.label}
        aria-expanded={opened === item} onClick={() => select(opened === item ? undefined : item.start)}>
        <SubjectSymbol label={item.label} icon={icons[i]} />
        <span className="map-label" data-map-text="" data-ordinal={item.ordinal}>{item.label}</span>
      </button>;
    })}
  </div>;
  return <section className="answer-map answer-topics nodrag nopan" data-kind="topics" data-form={group.form} data-split={sides?.split}
    aria-label="展开各项解释" onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    {title && <div className="topic-title"><span data-map-text="">{title}</span></div>}
    <div ref={host} className="topic-plot">
      <svg className="topic-wires" aria-hidden="true">
        {topics.map((t, i) => <path key={t.start} data-selected={t === opened || undefined} data-left={i < split || undefined} />)}
      </svg>
      {half(0, split)}
      <div className="topic-center"><BoardDoodle subject={opened ? 'read' : 'inspect'} /></div>
      {half(split, topics.length)}
    </div>
    {opened ? <BoardMapProof start={opened.start} quote={source.slice(opened.start, opened.end)} /> : <small className="map-guide">点分支查看原文</small>}
  </section>;
}
