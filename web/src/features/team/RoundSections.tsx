import { useLayoutEffect, useState } from 'react';

// Index the headings that actually made it into a settled answer. Markdown
// inside a code sample, a task title or the execution log is never a chapter.
export function RoundSections({ turnId, onJump }: { turnId: string; onJump?: () => void }) {
  const [headings, setHeadings] = useState<HTMLElement[]>([]);
  const [active, setActive] = useState(-1);
  useLayoutEffect(() => {
    const message = document.getElementById('turn-' + turnId);
    const body = message?.closest<HTMLElement>('.conversation-round .round-content');
    if (!message || !body) return;
    const index = () => {
      const items = Array.from(message.querySelectorAll<HTMLElement>('.t2-msg-markdown :is(h1,h2,h3,h4)'))
        .filter(item => item.textContent?.trim());
      setHeadings(old => old.length === items.length && old.every((h,i) => h === items[i]) ? old : items);
    };
    index();
    // The deferred renderer may still be showing its plain-text fallback.
    const observer = new MutationObserver(index);
    observer.observe(message, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [turnId]);

  useLayoutEffect(() => {
    const body = headings[0]?.closest<HTMLElement>('.round-content');
    if (!body || headings.length < 2) return;
    const track = () => {
      const top = body.getBoundingClientRect().top + 32;
      const atEnd = body.scrollTop > 0 && body.scrollHeight - body.clientHeight - body.scrollTop < 3;
      let start = 0, end = headings.length;
      while (start < end) {
        const mid = (start + end) >>> 1;
        if (headings[mid].getBoundingClientRect().top <= top) start = mid + 1;
        else end = mid;
      }
      setActive(atEnd ? headings.length - 1 : start - 1);
    };
    track();
    body.addEventListener('scroll', track);
    const resize = new ResizeObserver(track);
    resize.observe(body);
    resize.observe(body.firstElementChild!);
    return () => { body.removeEventListener('scroll', track); resize.disconnect(); };
  }, [headings]);

  if (headings.length < 2) return null;
  const min = Math.min(...headings.map(el => Number(el.tagName.slice(1))));
  return <div className="round-sections" role="group" aria-label="本轮章节">
    {headings.map((el, i) => (
      <button key={i} type="button" aria-current={active === i ? 'step' : undefined}
        style={{ paddingInlineStart: 12 + (Number(el.tagName.slice(1)) - min) * 10 }}
        title={el.textContent || ''} onClick={() => {
          const body = el.closest<HTMLElement>('.round-content');
          if (!body) return;
          body.scrollTop += el.getBoundingClientRect().top - body.getBoundingClientRect().top - 16;
          onJump?.();
        }}>{el.textContent}</button>
    ))}
  </div>;
}
