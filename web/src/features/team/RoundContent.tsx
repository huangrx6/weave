import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, FileDiff, ListChecks, MessagesSquare } from 'lucide-react';

type Props = {
  active: boolean;
  collapsed: boolean;
  title: string;
  running: boolean;
  onRead: () => void;
  children: ReactNode;
};

// Scroll a card, without also moving the outer canvas. DOM rectangles include
// the canvas zoom while scrollTop and clientHeight are unscaled CSS pixels.
export function scrollWithinRound(body: HTMLElement, target: HTMLElement) {
  const box = body.getBoundingClientRect();
  const scale = box.height / body.offsetHeight || 1;
  const rect = target.getBoundingClientRect();
  const inset = Math.max(0, (body.clientHeight - rect.height / scale) / 2);
  body.scrollTop += (rect.top - box.top) / scale - inset;
}

export function RoundContent({active, collapsed, title, running, onRead, children}: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const position = useRef(0);
  const wasRunning = useRef(false);
  const follow = useRef(true);
  const [edges, setEdges] = useState({ above: false, below: false, files: false, tasks: false });

  useLayoutEffect(() => {
    const body = scroller.current;
    if (!active || collapsed || !body) return;
    const content = body.firstElementChild!;
    let lastTop = position.current;
    const justFinished = wasRunning.current && !running;
    wasRunning.current = running;
    body.scrollTop = justFinished && follow.current ? body.scrollHeight : lastTop;
    const measure = () => {
      const above = body.scrollTop > 2;
      const below = body.scrollHeight - body.clientHeight - body.scrollTop > 2;
      const files = !!content.querySelector('.thread-turn-changes');
      const tasks = !!content.querySelector('.turn-todo-card');
      setEdges(old => old.above === above && old.below === below && old.files === files && old.tasks === tasks
        ? old : { above, below, files, tasks });
      lastTop = position.current = body.scrollTop;
      body.dataset.scrolled = String(above);
    };
    const scroll = () => {
      if (!body.clientHeight) return;
      if (body.scrollTop < lastTop - 1) follow.current = false;
      if (body.scrollTop > lastTop && body.scrollHeight - body.clientHeight - body.scrollTop < 4) follow.current = true;
      measure();
    };
    const resize = () => {
      if (!body.clientHeight) return;
      if (running && follow.current) body.scrollTop = body.scrollHeight;
      measure();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(content);
    observer.observe(body);
    body.addEventListener('scroll', scroll);
    return () => {
      observer.disconnect();
      body.removeEventListener('scroll', scroll);
    };
  }, [active, collapsed, running]);

  function jump(selector: string) {
    const body = scroller.current;
    const target = body?.querySelector<HTMLElement>(selector);
    if (!body || !target) return;
    follow.current = false;
    scrollWithinRound(body, target);
    target.querySelector('button')?.focus({preventScroll: true});
  }

  // Make the opened content visible without moving the canvas, including
  // keyboard-initiated clicks. Leave the trigger in reach for closing it.
  function revealDisclosure(event: MouseEvent<HTMLDivElement>) {
    const button = (event.target as Element).closest('button[aria-expanded="false"]');
    if (!button || !button.matches('.turn-file-main, .turn-todo-toggle, .turn-file-more')) return;
    follow.current = false;
    requestAnimationFrame(() => {
      const body = scroller.current;
      const detail = document.getElementById(button.getAttribute('aria-controls') || '');
      if (!body || !detail || !body.contains(detail) || !body.clientHeight) return;
      const box = body.getBoundingClientRect();
      const scale = box.height / body.offsetHeight || 1;
      const room = (button.getBoundingClientRect().top - box.top) / scale - 8;
      const clipped = (detail.getBoundingClientRect().bottom - box.bottom) / scale + 8;
      body.scrollTop += Math.max(0, Math.min(room, clipped));
    });
  }

  const direction = edges.below ? (running ? '回到最新' : '查看末尾') : '回到开头';
  return <>
    <div className="round-content" hidden={collapsed} ref={scroller}
      onClickCapture={active ? revealDisclosure : undefined}
      role={active ? 'region' : undefined} aria-label={active ? title + '内容' : undefined}
      tabIndex={active && (edges.above || edges.below) ? 0 : undefined}>
      <div className="round-body">{children}</div>
    </div>
    {active && !collapsed && <footer className="round-footer">
      <button type="button" onClick={onRead} title="在对话中查看" aria-label="在对话中查看">
        <MessagesSquare /><span>在对话中查看</span>
      </button>
      {edges.tasks && (edges.above || edges.below) && <button type="button" onClick={() => jump('.turn-todo-card')} title="定位本轮任务" aria-label="定位本轮任务">
        <ListChecks /><span>任务</span>
      </button>}
      {edges.files && (edges.above || edges.below) && <button type="button" onClick={() => jump('.thread-turn-changes')} title="定位本轮改动" aria-label="定位本轮改动">
        <FileDiff /><span>改动</span>
      </button>}
      {(edges.above || edges.below) && <button type="button" className="round-end" title={direction} aria-label={direction}
        onClick={() => {
          const body = scroller.current!;
          follow.current = edges.below;
          body.scrollTop = edges.below ? body.scrollHeight : 0;
        }}>
        {edges.below ? <ArrowDown /> : <ArrowUp />}<span>{direction}</span>
      </button>}
    </footer>}
  </>;
}
