import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { BlockLayout } from './WhiteboardBlock';
import { SymbolMark } from './BoardSymbol';
import { iconFor } from './board-icons';
import './styles/board-outline.css';

// Navigate only to headings present on this paper. A quote, hidden
// transcript, nested list or incoming raw Markdown line is not a chapter.
function chapters(root: HTMLElement) {
  const article = root.closest('.board-reading');
  const selector = ':is(.reading-answer-body,.paper-paragraph) .markdown > :is(h1,h2,h3), .paper-region .cast-title[data-chapter-level]';
  const headings = Array.from(article?.querySelectorAll<HTMLElement>(selector) || []);
  for (const level of ['H1','H2','H3']) {
    const group = headings.filter(el => (el.tagName === level || el.dataset.chapterLevel === level[1]) && !el.closest('[hidden],details'));
    if (group.length >= 2) return group;
  }
  return [];
}

function chapterLabel(title: string, index: number) {
  // Strip only the matching ordinal. A decimal, a version or a year can
  // carry the entire meaning of the heading.
  const prefix = title.match(/^(?:第?([一二三四五六七八1-8])(?:[、．]|\.(?!\d))|第([一二三四五六七八1-8])章[：:\s])\s*/u);
  const ordinal = prefix?.[1] || prefix?.[2];
  return ordinal && (ordinal === String(index + 1) || ordinal === '一二三四五六七八'[index])
    ? title.slice(prefix![0].length) || title : title;
}

export function BoardOutline() {
  const nav = useRef<HTMLElement>(null);
  const [titles, setTitles] = useState<string[]>([]);
  const camera = useContext(BlockLayout);
  useLayoutEffect(() => {
    const el = nav.current!;
    const parent = el.closest('.board-reading');
    if (!parent) return;
    let previous: string[] = [];
    let wasLive = false;
    let frame = 0;
    let timer = 0;
    const read = () => {
      frame = 0;
      const next = chapters(el).map(h => h.textContent?.trim() || '');
      const live = parent.hasAttribute('data-live');
      if (live === wasLive && next.length === previous.length && next.every((s, i) => previous[i] === s)) return;
      const shrinking = next.length < previous.length;
      previous = next;
      wasLive = live;
      // A streaming Markdown heading can briefly exist twice while the
      // tail becomes a figure. Only heading changes restart this timer.
      window.clearTimeout(timer);
      const commit = () => setTitles(next.length <= 8 && next.every(s => s.length > 0 && s.length <= 50) ? next : []);
      // During the Markdown-to-drawing handoff headings can temporarily
      // disappear. Keep the last outline until the replacement settles.
      if (live) timer = window.setTimeout(commit, shrinking ? 500 : 150);
      else commit();
    };
    const observer = new MutationObserver(() => { if (!frame) frame = requestAnimationFrame(read); });
    observer.observe(parent, { subtree: true, childList: true, characterData: true, attributeFilter: ['data-live'] });
    read();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); window.clearTimeout(timer); };
  }, []);
  const jump = (index: number) => {
    const heading = chapters(nav.current!)[index];
    if (!heading || heading.textContent?.trim() !== titles[index]) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    const host = heading.closest<HTMLElement>('.turn-content-scroll');
    if (camera) camera.reveal(heading);
    else if (host) {
      const box = host.getBoundingClientRect();
      if (box.height) host.scrollTop += (heading.getBoundingClientRect().top - box.top) * host.offsetHeight / box.height - 16;
    } else heading.scrollIntoView({ block: 'start' });
  };
  return <nav ref={nav} data-count={titles.length} hidden={!titles.length} className="board-outline nodrag nopan" aria-label="回答章节"
    onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    {titles.map((title, i) => <button type="button" key={i} onClick={() => jump(i)} aria-label={title}>
      <SymbolMark icon={iconFor(title, ['book', 'search', 'light', 'pencil'][i % 4])} precision={false} />
      <svg viewBox="0 0 160 31" preserveAspectRatio="none" fill="none" aria-hidden="true">
        <path d={i % 2 ? 'M0 15Q43 5 80 15C139 29 117 0 114 13Q111 26 160 15' : 'M0 15Q35 26 80 15T160 15'} />
      </svg>
      <b>{i + 1}</b>
      <span>{chapterLabel(title, i)}</span>
    </button>)}
  </nav>;
}
