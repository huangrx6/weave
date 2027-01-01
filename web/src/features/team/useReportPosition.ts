import { useLayoutEffect, useRef } from 'react';

type BlockAnchor = { index: number; offset: number };
export type ReportPosition = { version: number; fraction: number; anchor?: BlockAnchor };

// A report version has stable Markdown blocks even when their lines reflow.
// Search for the first visible block without walking the full report on scroll.
function firstVisibleBlock(paper: HTMLElement): BlockAnchor | undefined {
  const blocks = paper.querySelector('.markdown')?.children;
  if (!blocks?.length) return;
  const { top, bottom } = paper.getBoundingClientRect();
  let low = 0, high = blocks.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (blocks[mid].getBoundingClientRect().bottom <= top) low = mid + 1;
    else high = mid;
  }
  const block = blocks[low]?.getBoundingClientRect();
  if (block && block.top < bottom) return { index: low, offset: block.top - top };
}

function targetTop(paper: HTMLElement, { fraction, anchor }: ReportPosition, extent: number) {
  if (anchor) {
    const block = paper.querySelector('.markdown')?.children[anchor.index]?.getBoundingClientRect();
    if (block && block.height + anchor.offset > 0 && anchor.offset < paper.clientHeight) {
      return paper.scrollTop + block.top - paper.getBoundingClientRect().top - anchor.offset;
    }
  }
  return fraction * extent;
}

export function useReportPosition(positions: Map<string, ReportPosition>, memberId: string, version: number, ready: boolean) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const paper = ref.current;
    if (!paper || !ready) return;
    if (positions.get(memberId)?.version !== version) positions.delete(memberId);
    let width = 0, height = 0, extent = 0, lastTop = 0;
    const sameLayout = () => width === paper.clientWidth && height === paper.clientHeight &&
      extent === paper.scrollHeight - height;

    const save = () => {
      const top = paper.scrollTop;
      // A reflow can clamp scrollTop before ResizeObserver delivers the new size.
      if (top === lastTop || extent <= 0 || !sameLayout()) return;
      lastTop = top;
      if (top <= 0) positions.delete(memberId);
      else if (top >= extent - 1) positions.set(memberId, { version, fraction: 1 });
      else positions.set(memberId, { version, fraction: top / extent, anchor: firstVisibleBlock(paper) });
    };
    const restore = () => {
      if (!paper.clientHeight || sameLayout()) return;
      width = paper.clientWidth;
      height = paper.clientHeight;
      extent = paper.scrollHeight - height;
      const saved = positions.get(memberId);
      paper.scrollTop = saved ? targetTop(paper, saved, extent) : 0;
      lastTop = paper.scrollTop;
    };
    restore();
    // The outline and editor resize the viewport. Lazy Markdown and images can
    // change only the content height inside the stable body wrapper.
    const observer = new ResizeObserver(restore);
    observer.observe(paper);
    const body = paper.querySelector('.markdown')?.parentElement;
    if (body) observer.observe(body);
    paper.addEventListener('scroll', save, { passive: true });
    return () => {
      paper.removeEventListener('scroll', save);
      save();
      observer.disconnect();
    };
  }, [positions, memberId, version, ready]);

  return ref;
}
