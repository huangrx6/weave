import { useEffect, useRef, useState, type RefObject } from 'react';
import { localMotionEnabled } from '../../../shared/lib/motion';
import { visibleTextNodes } from '../../../shared/markdown/visible-text';
import { afterDisclosureResize } from '../../../shared/ui/useDisclosure';
import type { GuideAnchor, GuideField, GuideKind, GuideLocateResult, GuideRow, GuideTarget } from './guide-model';

type ReadingEvent = { rowId: string; field: GuideField; node: HTMLElement };

const publicBlocks = {
  question: '.user-text, .t2-msg-user-text-inner, .t2-assignment-criteria, .conversation-prompt:not(:has(.user-text-disclosure))',
  answer: '.t2-msg-markdown, .assistant-response:not(.is-narration), [data-guide-answer]',
  task: '.turn-todo-text, .collab-answer-context',
  file: '.turn-file-main, .file-change-item',
};

function blocks(node: HTMLElement, kind: GuideKind) {
  const selector = publicBlocks[kind];
  const bodies = node.matches(selector) || node.matches('.assistant-superseded-text')
    ? [node] : [...node.querySelectorAll<HTMLElement>(selector)];
  if (kind === 'file' || kind === 'task') return bodies;
  return bodies.flatMap(body => {
    const parts = [...body.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, h5, h6, pre, tr, li:not(:has(p, li))')];
    return parts.length ? parts : [body];
  });
}

// Observe actual events, not round order. Concurrent replies and supplements
// may appear between two events belonging to another turn.
export function useGuideReading(active: boolean, feedRef: RefObject<HTMLElement>, rows: readonly GuideRow[], anchor: GuideAnchor) {
  const [current, setCurrent] = useState('');
  const events = useRef(new Map<string, ReadingEvent>());
  const observer = useRef<IntersectionObserver>();
  const visible = useRef(new Set<HTMLElement>());

  function reading(feed: HTMLElement) {
    const box = feed.getBoundingClientRect();
    if (!box.height) return;
    const line = box.top + Math.min(80, box.height / 6);
    let closest: ReadingEvent | undefined;
    let distance = Infinity;
    for (const entry of events.current.values()) {
      if (!visible.current.has(entry.node)) continue;
      const rect = entry.node.getBoundingClientRect();
      if (!rect.height || rect.bottom <= box.top || rect.top >= box.bottom) continue;
      const gap = Math.max(0, rect.top - line, line - rect.bottom);
      if (gap < distance) {
        closest = entry;
        distance = gap;
      }
    }
    return closest;
  }

  // The guide can be the sibling immediately *before* the feed. Wait for
  // React to attach both refs before subscribing to scroll and resize.
  useEffect(() => {
    const feed = feedRef.current;
    if (!active || !feed) return;
    let frame = 0;
    function update() {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const entry = reading(feed!);
        if (entry) setCurrent(entry.rowId);
      });
    }
    const intersection = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const node = entry.target as HTMLElement;
        if (entry.isIntersecting) visible.current.add(node);
        else visible.current.delete(node);
      }
      update();
    }, { root: feed });
    observer.current = intersection;
    const resize = new ResizeObserver(update);
    resize.observe(feed);
    if (feed.firstElementChild) resize.observe(feed.firstElementChild);
    feed.addEventListener('scroll', update, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      feed.removeEventListener('scroll', update);
      resize.disconnect();
      intersection.disconnect();
      events.current.clear();
      visible.current.clear();
      observer.current = undefined;
    };
  }, [active, feedRef]);

  useEffect(() => {
    const feed = feedRef.current;
    if (!active || !feed) return;
    const next = new Map<string, ReadingEvent>();
    for (const row of rows) for (const field of row.fields) {
      if (next.has(field.eventId)) continue;
      const prev = events.current.get(field.eventId);
      const node = prev?.field === field && feed.contains(prev.node) ? prev.node : anchor(feed, field.eventId);
      if (!node) continue;
      if (node !== prev?.node) observer.current?.observe(node);
      next.set(field.eventId, { rowId: row.id, field, node });
    }
    for (const [id, { node }] of events.current) if (node !== next.get(id)?.node) {
      observer.current?.unobserve(node);
      visible.current.delete(node);
    }
    events.current = next;
  }, [active, rows, feedRef, anchor]);

  return current;
}

const highlights = new WeakMap<HTMLElement, () => void>();

// Resolve the phrase inside its rendered paragraph without changing the
// user's selection or React DOM, including across adjacent inline elements.
function visibleMatch(node: HTMLElement, text: string) {
  const nodes = visibleTextNodes(node);
  const start = nodes.map(part => part.data).join('').indexOf(text);
  if (start < 0) return;
  const range = node.ownerDocument.createRange();
  const end = start + text.length;
  let offset = 0;
  for (const part of nodes) {
    const next = offset + part.length;
    if (start >= offset && start < next) range.setStart(part, start - offset);
    if (end <= next) {
      range.setEnd(part, end - offset);
      // Avoid a range spanning hidden code controls or unrelated content.
      if (range.toString() === text && range.getClientRects().length) return range;
      return;
    }
    offset = next;
  }
}

function flash(feed: HTMLElement, node: HTMLElement, signal: AbortSignal, range?: Range) {
  highlights.get(feed)?.();
  const marks = range && CSS.highlights && (CSS.highlights.get('guide-match') ?? new Highlight());
  if (marks && range) {
    marks.add(range);
    CSS.highlights.set('guide-match', marks);
  }
  const clear = () => {
    clearTimeout(timer);
    signal.removeEventListener('abort', clear);
    node.classList.remove('guide-highlight');
    if (marks && range && marks.delete(range) && !marks.size) CSS.highlights.delete('guide-match');
    highlights.delete(feed);
  };
  const timer = window.setTimeout(clear, 1600);
  highlights.set(feed, clear);
  signal.addEventListener('abort', clear, { once: true });
  node.classList.add('guide-highlight');
}

// The host resolves identity, switches only the reading filter and pauses
// follow mode. Only expand disclosure controls. Never trigger a file action.
export async function locateGuideTarget(feed: HTMLElement, node: HTMLElement, target: GuideTarget,
  signal: AbortSignal): Promise<GuideLocateResult> {
  if (signal.aborted || !feed.contains(node) || !feed.clientHeight) return 'failed';
  const waits: Element[] = [];
  for (let el: HTMLElement | null = node; el && el !== feed; el = el.parentElement) {
    if (el instanceof HTMLDetailsElement && !el.open) { el.open = true; waits.push(el); }
  }

  const needle = target.range?.text.toLowerCase();
  const match = (part: HTMLElement) => {
    if (target.label && target.field === 'file') {
      return part.title === target.label || part.title.endsWith(' · ' + target.label) ||
        part.textContent?.trim() === target.label;
    }
    if (target.label && target.field === 'task') {
      return part.textContent?.trim() === target.label || part.title.endsWith(' · ' + target.label)
        || part.closest('.turn-todo-item')?.getAttribute('title') === target.label;
    }
    return !needle || part.textContent?.toLowerCase().includes(needle);
  };
  const toggle = { task: '.turn-todo-toggle', file: '.file-change-more', question: '.user-text-toggle', answer: '' }[target.field];
  if (target.field === 'question' && needle) {
    const criteria = node.querySelector<HTMLDetailsElement>('details.t2-assignment-criteria:not([open])');
    if (criteria && match(criteria)) { criteria.open = true; waits.push(criteria); }
  }
  const needsToggle = target.field === 'question' ? Boolean(needle) : toggle && !blocks(node, target.field).some(match);
  if (needsToggle) {
    const button = node.querySelector<HTMLButtonElement>(toggle + '[aria-expanded="false"]');
    if (button) {
      button.click();
      const id = button.getAttribute('aria-controls');
      const area = id && node.querySelector('#' + CSS.escape(id));
      if (area) waits.push(area);
    }
  }
  if (waits.length) {
    await new Promise(requestAnimationFrame);
    await Promise.all(waits.map(el => new Promise<void>(resolve => afterDisclosureResize(el, resolve))));
  }
  if (signal.aborted || !feed.contains(node) || !feed.clientHeight || !node.offsetHeight) return 'failed';
  const parts = blocks(node, target.field);
  const hit = parts.find(match) ?? parts[0] ?? node;
  const list = hit.closest<HTMLElement>('.turn-todo-list');
  if (list) list.scrollTop += hit.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientHeight / 3;
  const range = target.range?.text && (target.field === 'question' || target.field === 'answer')
    ? visibleMatch(hit, target.range.text) : undefined;
  const rect = (range ?? hit).getBoundingClientRect();
  const inset = Math.max(0, Math.min(feed.clientHeight / 5, (feed.clientHeight - rect.height) / 2));
  const delta = rect.top - feed.getBoundingClientRect().top - inset;
  const smooth = Math.abs(delta) < feed.clientHeight && localMotionEnabled();
  feed.scrollTo({ top: feed.scrollTop + delta, behavior: smooth ? 'smooth' : 'instant' });
  flash(feed, hit, signal, range);
  return 'located';
}
