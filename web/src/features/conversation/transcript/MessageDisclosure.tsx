import { ChevronDown } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { localMotionEnabled } from '../../../shared/lib/motion';
import { afterDisclosureResize } from '../../../shared/ui/useDisclosure';
import '../styles/message-disclosure.css';

/** Only the text folds. Files, images and actions stay reachable and keep their state. */
export function MessageDisclosure({ text, contentClass, children }: {
  text: string;
  contentClass: string;
  children: ReactNode;
}) {
  const id = useId();
  const inner = useRef<HTMLDivElement>(null);
  // null is an idle clamp. Only an explicit close animates back to six lines.
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const [overflow, setOverflow] = useState(false);

  useLayoutEffect(() => {
    setExpanded(null);
    const node = inner.current;
    if (!node || (text.length <= 60 && !text.includes('\n'))) {
      setOverflow(false);
      return;
    }
    // Watch only the full text. Changing the clamp does not resize the measured child.
    const observer = new ResizeObserver(([entry]) => {
      const { height } = entry.contentRect;
      if (!height) return;
      const line = Number.parseFloat(getComputedStyle(node).lineHeight);
      setOverflow(height > line * 6.5);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [text]);

  useLayoutEffect(() => {
    const viewport = inner.current?.parentElement;
    if (expanded !== false || !viewport) return;
    // A later change of font size or container width should settle immediately.
    return afterDisclosureResize(viewport, () => setExpanded(null));
  }, [expanded]);

  const collapsed = overflow && !expanded;
  function expandText(event: MouseEvent<HTMLDivElement>) {
    if ((event.target as Element).closest('a, button, input, textarea, select, img, summary, [role="button"]')) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim()) return;
    setExpanded(true);
  }

  function toggle() {
    const node = inner.current;
    const feed = node?.closest('.ws-round-body, .t2-chat-feed, .collab-pane-scroll, .temporary-scroll, .agent-context-scroll, .chat-scroll');
    if (expanded && node && node.getBoundingClientRect().top < (feed?.getBoundingClientRect().top ?? 0)) {
      node.scrollIntoView({
        block: 'start', inline: 'nearest', container: 'nearest',
        behavior: localMotionEnabled() ? 'smooth' : 'instant',
      } as ScrollIntoViewOptions);
    }
    setExpanded(value => !value);
  }

  return <div className="user-text-disclosure">
    <div id={id} data-disclosure-content="" className={collapsed ? 'user-text-viewport is-collapsed' : 'user-text-viewport'}
      data-toggled={(overflow && expanded !== null) || undefined}
      onClick={collapsed ? expandText : undefined}
      onFocusCapture={collapsed ? () => setExpanded(true) : undefined}>
      <div ref={inner} className={contentClass}>{children}</div>
    </div>
    {overflow && (
      <button type="button" className="user-text-toggle" aria-controls={id} aria-expanded={!!expanded} onClick={toggle}>
        {expanded ? '收起' : '展开全文'}<ChevronDown aria-hidden="true" size={14} />
      </button>
    )}
  </div>;
}
