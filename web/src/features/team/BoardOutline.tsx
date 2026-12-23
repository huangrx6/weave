import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { watchReadingTarget } from './board-reading-anchor';
import { chapterPrefix } from './board-sentence';
import { widthEm } from 'weave-cast';
import { BlockLayout } from './WhiteboardBlock';
import { SubjectSymbol } from './BoardScene';
import { BoardDoodle } from './BoardDoodle';
import type { ChapterTree, ChapterBranch } from './board-answer-map';
import { branchIcons } from './board-icons';
import './styles/board-outline.css';

// Navigate only to headings present on this paper. A quote, hidden
// transcript, nested list or incoming raw Markdown line is not a chapter.
function chapters(root: HTMLElement) {
  const article = root.closest('.board-reading');
  // A complete article can follow a separate set of illustrations.
  // Only count illustrated headings when they replace text in the article.
  const selector = article?.querySelector('.reading-answer-body')
    ? '.reading-answer-body .markdown > :is(h1,h2,h3)'
    : '.paper-paragraph .markdown > :is(h1,h2,h3), .paper-region .cast-title[data-chapter-level]';
  const scope = article?.querySelector('.reading-answer-body') ? '.reading-answer-body' : '.paper-paragraph';
  const headings = Array.from(article?.querySelectorAll<HTMLElement>(selector + ', ' + scope + ' .answer-graph [data-chapter-level]') || []);
  for (const level of ['H1','H2','H3']) {
    const group = headings.filter(el => (el.tagName === level || el.dataset.chapterLevel === level[1]) && !el.closest('[hidden],details'));
    if (group.length >= 2) return group;
  }
  return [];
}

function chapterLabels(titles: string[]) {
  // Keep the author's numbers, including step zero and gaps. An
  // unnumbered introduction or appendix must not renumber the rest.
  const prefixes = titles.map(title => title.match(chapterPrefix));
  const numbered = prefixes.some(Boolean);
  return titles.map((title, i) => {
    const prefix = prefixes[i];
    const label = prefix && title.slice(prefix[0].length);
    if (!prefix || !label) return { label: title, marker: numbered ? '·' : i + 1 };
    const value = prefix[1] || prefix[2];
    const digit = '零一二三四五六七八九十'.indexOf(value);
    const marker = digit >= 0 ? digit : /^\d+$/u.test(value) ? Number(value) : value;
    return { label, marker };
  });
}

function ChapterNotes({ branch }: { branch: ChapterBranch }) {
  const { fields, note, kind } = branch;
  if (!fields && !note) return null;
  const fork = kind === 'members' || kind === 'terms';
  return <span className="chapter-notes" data-shape={kind || 'sentence'}
    style={fork && fields ? { gridTemplateColumns: `repeat(${fields.length}, minmax(0, 1fr))` } : undefined}>
    <svg className="chapter-link" viewBox="0 0 56 34" aria-hidden="true">
      <path d="M2 19C18 13 30 19 49 16" />
      <circle cx="50" cy="16" r="3" />
    </svg>
    {kind === 'first' && <small>首项 · 共 {branch.count} 项</small>}
    {note && <span data-chapter-text="">{note}</span>}
    {kind === 'terms' && <small>原文重点</small>}
    {fields?.map((field, i) => {
      const start = (fields.length / 2 - i) * 100;
      return <span key={i} className="chapter-field">
        {fork && <svg viewBox="0 0 100 22" preserveAspectRatio="none" aria-hidden="true">
          <path d={`M${start} 1 C${start} 9 50 5 50 19`} />
        </svg>}
        {kind === 'path' && i > 0 && <svg viewBox="0 0 32 12" aria-hidden="true">
          <path d="M2 7Q15 5 30 6L22 1M30 6L22 11" />
        </svg>}
        <span data-chapter-text="">{field}</span>
      </span>;
    })}
  </span>;
}

export function BoardOutline({ tree, drawn, charts }: { tree?: ChapterTree; drawn?: string[]; charts?: string[] }) {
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
      const commit = () => setTitles(next.length <= 16 && next.every(s => s.length > 0 && s.length <= 100) ? next : []);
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
  const release = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => () => release.current?.(), []);
  const jump = (index: number) => {
    release.current?.();
    const heading = chapters(nav.current!)[index];
    if (!heading || heading.textContent?.trim() !== titles[index]) return;
    heading.tabIndex = -1;
    const host = heading.closest<HTMLElement>('.turn-content-scroll');
    if (camera) camera.reveal(heading);
    else if (host) {
      const reveal = (onlyIfHidden: boolean) => {
        const box = host.getBoundingClientRect();
        const target = heading.getBoundingClientRect();
        if (!box.height || !target.height) return;
        if (onlyIfHidden && target.top >= box.top && target.bottom <= box.bottom) return;
        host.scrollTo({ top: host.scrollTop + (target.top - box.top) * host.offsetHeight / box.height - 16,
          behavior: 'instant' });
      };
      reveal(false);
      release.current = watchReadingTarget(host, heading, () => {
        if (document.activeElement === heading) reveal(true);
        else release.current?.();
      });
    } else heading.scrollIntoView({ block: 'start' });
    // Notify the reading viewport after alignment. The jump may already
    // be at the scroll limit, in which case no scroll event is delivered.
    heading.focus({ preventScroll: true });
  };
  const entries = chapterLabels(titles);
  const labels = entries.map(entry => entry.label);
  const compact = titles.length > 5 || labels.some(label => widthEm(label) > (titles.length > 3 ? 16 : 26));
  const icons = branchIcons(labels);
  const aligned = tree && titles.length === tree.branches.length &&
    titles.every((title, i) => title === tree.branches[i].title);
  if (aligned) return <nav ref={nav} className="board-outline nodrag nopan" data-tree="" data-count={titles.length}
    aria-label="回答章节" onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    {tree.root && <div className="chapter-root"><BoardDoodle subject="write" />
      <span data-chapter-text="">{tree.root}</span>
    </div>}
    {titles.map((title, i) => <button key={title} type="button" onClick={() => jump(i)} aria-label={title}>
      <span className="chapter-spine">
        <svg viewBox="0 0 36 80" preserveAspectRatio="none" aria-hidden="true">
          <path d={i % 2 ? 'M18 0C17 17 20 59 18 80' : 'M18 0Q15 48 18 80'} />
        </svg>
        <b>{entries[i].marker}</b>
      </span>
      <SubjectSymbol icon={icons[i]} label={labels[i]} />
      <span className="chapter-name">{tree.branches[i].kind === 'heading' ? labels[i].split('：')[0] : labels[i]}</span>
      <ChapterNotes branch={tree.branches[i]} />
    </button>)}
  </nav>;
  // The diagram already spells out the numbered chapters. Keep jump
  // targets, but don't repeat the same long headings below the drawing.
  const indexed = drawn && drawn.every((name, i) => {
    const j = titles.indexOf(name);
    return j >= 0 && titles.lastIndexOf(name) === j && entries[j].marker === i + 1 && entries[j].label !== name;
  });
  const chartIndex = charts?.every((name, i) => name === titles[i] && entries[i].marker === i + 1);
  return <nav ref={nav} data-indexed={indexed || undefined} data-chart-index={chartIndex || undefined} data-count={titles.length} data-compact={compact || undefined}
    hidden={!titles.length} className="board-outline nodrag nopan" aria-label="回答章节"
    onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    {(indexed || chartIndex) && <small>跳到章节</small>}
    {titles.map((title, i) => <button type="button" key={i} onClick={() => jump(i)} aria-label={title} title={title}>
      <SubjectSymbol icon={icons[i]} label={labels[i]} />
      <svg viewBox="0 0 160 31" preserveAspectRatio="none" fill="none" aria-hidden="true">
        <path d={i % 2 ? 'M0 15Q43 5 80 15C139 29 117 0 114 13Q111 26 160 15' : 'M0 15Q35 26 80 15T160 15'} />
      </svg>
      <b>{entries[i].marker}</b>
      {!(indexed && drawn.includes(title) || chartIndex && charts?.includes(title)) && <span>{labels[i]}</span>}
    </button>)}
  </nav>;
}
