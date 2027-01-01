import { createContext, useContext, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Activity } from 'lucide-react';
import { PopoverSurface, popoverPortalTarget } from '../../shared/ui/PopoverSurface';
import { readPopoverSpacing } from '../../shared/ui/spacing';
import { usePopoverDismiss } from '../../shared/ui/usePopoverDismiss';
import type { ChatMessage } from '../../types/chat-types';
import { StudioMetricsPanel } from './StudioMetricsPanel';
import '../extensions/styles/extension-detail-popover.css';

// Only an open panel consumes the changing transcript, not every reply in it.
export const ChatMetricsScope = createContext<{
  sessionId: string;
  messages: readonly ChatMessage[];
  busy: boolean;
  openCalls: () => void;
} | null>(null);

export function ReplyMetricsPopover({ anchor, id, threadId, running, detail, onRequests, onClose }: {
  anchor: HTMLButtonElement;
  id: string;
  threadId?: string;
  running?: boolean;
  detail: string;
  onRequests?: () => void;
  onClose: () => void;
}) {
  const chat = useContext(ChatMetricsScope);
  const sessionId = threadId ? 'thread:' + threadId : chat?.sessionId;
  const trigger = useRef(anchor);
  const surface = useRef<HTMLDivElement>(null);
  usePopoverDismiss(true, onClose, trigger, surface);

  useLayoutEffect(() => {
    const panel = surface.current!;
    function align() {
      const rect = anchor.getBoundingClientRect();
      if (!rect.width || rect.bottom <= 0 || rect.top >= innerHeight) return onClose();
      const { inset, gap } = readPopoverSpacing();
      const above = rect.top - gap - inset;
      const below = innerHeight - rect.bottom - gap - inset;
      const flip = below < 580 && above > below;
      const left = Math.min(rect.left, innerWidth - panel.offsetWidth - inset);
      panel.style.left = Math.max(inset, left) + 'px';
      panel.style.top = flip ? 'auto' : rect.bottom + gap + 'px';
      panel.style.bottom = flip ? innerHeight - rect.top + gap + 'px' : 'auto';
      panel.style.maxHeight = Math.max(0, Math.min(580, flip ? above : below)) + 'px';
    }
    function checkFocus(event: FocusEvent) {
      if (event.target instanceof Node && !panel.contains(event.target) && !anchor.contains(event.target)) onClose();
    }
    align();
    panel.focus({ preventScroll: true });
    const observer = new ResizeObserver(align);
    observer.observe(anchor);
    window.addEventListener('resize', align);
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(anchor)) align();
    };
    document.addEventListener('scroll', onScroll, true);
    document.addEventListener('focusin', checkFocus);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', align);
      document.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('focusin', checkFocus);
    };
  }, [anchor, onClose]);

  const title = threadId ? '线程指标' : '会话统计';
  return createPortal(
    <PopoverSurface ref={surface} id={id} topLayer role="dialog" aria-label={title} tabIndex={-1}
      className="studio-status-details is-top-layer" heading={<><Activity aria-hidden />{title}</>}
      onClose={() => { anchor.focus({ preventScroll: true }); onClose(); }}>
      <StudioMetricsPanel key={sessionId} sessionId={sessionId} messages={threadId ? undefined : chat?.messages}
        turnActive={threadId ? running : chat?.busy} replyDetail={detail}
        onOpenRequestEvents={() => { onClose(); (onRequests ?? chat?.openCalls)?.(); }} />
    </PopoverSurface>, popoverPortalTarget(anchor),
  );
}
