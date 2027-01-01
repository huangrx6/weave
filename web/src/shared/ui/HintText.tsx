import { Fragment, lazy, memo, Suspense, useLayoutEffect, useRef, type ReactNode } from 'react';
import { MarkdownBoundary } from '../markdown/Markdown';
import '../styles/hint-button.css';

const HintMarkdown = lazy(() => import('../markdown/HintMarkdown'));
const pathStart = /^(?:~?\/|[a-z]:[\\/]|\\\\)/i;
const markdownBlock = /^ {0,3}(?:#{1,6}\s|>\s|[-*+]\s|\d+[.)]\s|~~~)|\| *:?-{3}/m;
const markdownInline = /`|\*\*|__|~~|\[[^\]\n]+\]\(|(?:^|\s)[*_][^\s*_].*?[*_]/;

export function HintPath({ text }: { text: string }) {
  const parts = text.split(/(?<=[\\/])/);
  const name = parts.pop();
  return <span className="hint-path">
    {parts.map((part, i) => <Fragment key={i}>{part}<wbr /></Fragment>)}
    <b>{name}</b>
  </span>;
}

// Only style a trailing, single-line key chord, never shortcut-like file names.
const shortcut = /^(.{1,60}?)(?: +)((?:[⌘⌥⇧⌃]+|(?:(?:Ctrl|Alt|Shift|Meta) *\+ *)+)[^\s+]{1,12})$/;

function formatHint(text: string) {
  // Keep large logs scrollable without parsing or creating thousands of nodes.
  if (text.length > 16_384) return text;
  // Keep path punctuation literal and prefer wrapping at directory boundaries.
  if (pathStart.test(text) && !/[\r\n]/.test(text)) {
    return <HintPath text={text} />;
  }
  const match = text.match(shortcut);
  if (match) return <span className="hint-shortcut">{match[1]} <kbd>{match[2]}</kbd></span>;
  if (!markdownBlock.test(text) && !markdownInline.test(text)) return text;
  return <MarkdownBoundary fallback={text}>
    <Suspense fallback={text}><HintMarkdown text={text} /></Suspense>
  </MarkdownBoundary>;
}

export const HintText = memo(function HintText({ text = '', literal = false, children }: {
  text?: string; literal?: boolean; children?: ReactNode;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const body = ref.current!;
    const tip = body.parentElement!;
    const measure = () => tip.toggleAttribute('data-scrollable', tip.scrollHeight > tip.clientHeight);
    const observer = new ResizeObserver(measure);
    function toggle() {
      observer.disconnect();
      if (tip.matches(':popover-open')) {
        tip.scrollTop = 0;
        measure();
        observer.observe(body);
      }
    }
    toggle();
    tip.addEventListener('toggle', toggle);
    return () => {
      observer.disconnect();
      tip.removeEventListener('toggle', toggle);
    };
  }, [text]);

  return <span ref={ref} className="hint-body">{children ?? (literal ? text : formatHint(text))}</span>;
});
