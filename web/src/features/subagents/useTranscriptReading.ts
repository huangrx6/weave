import { useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { handleDisclosureClick, isDisclosureResizing } from '../../shared/ui/useDisclosure';
import { isNearBottom, resolveLiveFollow } from '../conversation/transcript/chat-scroll';

/** A read-only child has no composer to return to after reading older messages. */
export function useTranscriptReading(readingOlder: boolean, following: MutableRefObject<boolean>) {
  const viewport = useRef<HTMLDivElement>(null);
  const lastTop = useRef(0);
  const anchor = useRef<{ node: HTMLElement; offset: number } | null>(null);
  const [showJump, setShowJump] = useState(false);

  function rememberPage() {
    // An assistant turn split by a page boundary can be regrouped. The first
    // user message, if present, retains its DOM identity across that merge.
    const list = viewport.current?.querySelector('.agent-transcript');
    const node = list?.querySelector<HTMLElement>(':scope > .message.user') ?? list?.firstElementChild;
    following.current = false;
    if (node instanceof HTMLElement) anchor.current = { node, offset: node.offsetTop };
  }

  useLayoutEffect(() => {
    if (readingOlder || !anchor.current) return;
    const el = viewport.current;
    const { node, offset } = anchor.current;
    anchor.current = null;
    if (!el || !node.isConnected || !el.clientHeight) return;
    // Adjust only for the inserted rows. Keep any user movement during I/O.
    el.scrollTop += node.offsetTop - offset;
    lastTop.current = el.scrollTop;
    setShowJump(!isNearBottom(el));
  }, [readingOlder]);

  useLayoutEffect(() => {
    const el = viewport.current!;
    const update = () => {
      if (!el.clientHeight || isDisclosureResizing(el)) return;
      if (following.current) el.scrollTop = el.scrollHeight;
      lastTop.current = el.scrollTop;
      setShowJump(!isNearBottom(el));
    };
    const scroll = () => {
      if (!el.clientHeight || isDisclosureResizing(el)) return;
      following.current = resolveLiveFollow(following.current, lastTop.current, el);
      lastTop.current = el.scrollTop;
      setShowJump(!isNearBottom(el));
    };
    const observer = new ResizeObserver(update);
    observer.observe(el);
    observer.observe(el.firstElementChild!);
    el.addEventListener('scroll', scroll);
    update();
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', scroll);
    };
  }, [following]);

  function disclose(target: EventTarget) {
    const el = viewport.current!;
    if (target instanceof Element && target.closest('.agent-context-task-toggle')) following.current = false;
    handleDisclosureClick(target, el, pinned => {
      following.current = pinned;
      lastTop.current = el.scrollTop;
      setShowJump(!isNearBottom(el));
    });
  }

  function latest() {
    const el = viewport.current!;
    following.current = true;
    el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
    el.focus({ preventScroll: true });
    setShowJump(false);
  }

  return { viewport, showJump, latest, rememberPage, disclose };
}
