import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import './styles/report-outline.css';

type Heading = { label: string; level: number; top: number };

export function ReportOutline({ paper }: { paper: RefObject<HTMLDivElement | null> }) {
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [current, setCurrent] = useState(-1);
  const list = useRef<HTMLDivElement>(null);
  const jump = useRef<{ index: number; top: number }>();

  useEffect(() => {
    const area = paper.current;
    if (!area) return;
    let items: Heading[] = [];
    let frame = 0;
    let end = 0;

    // Geometry is cached until the report changes. Scrolling only reads scrollTop.
    const track = () => {
      const top = area.scrollTop;
      if (jump.current?.top === top) return;
      jump.current = undefined;
      if (!items.length || top <= 0 || top < items[0].top - 1) return setCurrent(-1);
      if (top >= end - 1) return setCurrent(items.length - 1);
      let low = 0, high = items.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (items[mid].top <= top + 1) low = mid + 1;
        else high = mid;
      }
      setCurrent(low - 1);
    };

    const measure = () => {
      frame = 0;
      const origin = area.getBoundingClientRect().top - area.scrollTop;
      end = area.scrollHeight - area.clientHeight;
      items = [];
      for (const node of area.querySelectorAll<HTMLElement>('.markdown :is(h1,h2,h3)')) {
        const label = node.textContent?.trim();
        if (!label || !node.checkVisibility({ visibilityProperty: true })) continue;
        items.push({ label, level: Number(node.tagName[1]), top: node.getBoundingClientRect().top - origin - 12 });
      }
      if (jump.current && jump.current.index >= items.length) jump.current = undefined;
      setHeadings(items);
      track();
    };

    function schedule() {
      if (!frame) frame = requestAnimationFrame(measure);
    }
    const resize = new ResizeObserver(schedule);
    const observe = () => {
      resize.disconnect();
      resize.observe(area);
      for (const block of area.querySelectorAll('.markdown')) resize.observe(block);
      schedule();
    };
    const changes = new MutationObserver(observe);
    changes.observe(area, { childList: true, subtree: true, characterData: true, attributeFilter: ['open', 'hidden'] });
    observe();
    area.addEventListener('scroll', track, { passive: true });
    return () => {
      changes.disconnect();
      resize.disconnect();
      cancelAnimationFrame(frame);
      area.removeEventListener('scroll', track);
    };
  }, [paper]);

  useLayoutEffect(() => {
    const row = list.current?.children[current];
    row?.scrollIntoView({ block: 'nearest', container: 'nearest' } as ScrollIntoViewOptions);
  }, [current, headings]);

  if (headings.length < 3) return null;
  const base = Math.min(...headings.map(item => item.level));
  function visit(index: number) {
    const area = paper.current;
    if (!area) return;
    area.scrollTop = headings[index].top;
    // Several final headings can share the same clamped scroll position.
    jump.current = { index, top: area.scrollTop };
    setCurrent(index);
  }

  return <nav className="group-outline" aria-label="报告目录">
    <header>目录</header>
    <div className="group-outline-list" ref={list} data-scroll>
      {headings.map(({ label, level }, index) => <button type="button" key={index}
        data-depth={level - base} title={label} aria-current={index === current ? 'location' : undefined}
        onClick={() => visit(index)}>{label}</button>)}
    </div>
  </nav>;
}
