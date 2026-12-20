import { memo, type ReactNode } from 'react';
import { useCanvasStyle } from '../../shared/sketch/useCanvasStyle';
import { InkMark, InkOutline } from './BoardMarks';

// Local versions of SketchUI's section labels, taped paper and
// controls. Keep the host element in charge of focus and layout, and use
// the same local coordinate system as BoardMarks on the infinite canvas.
// https://sketchui.sanjoydev.com/docs/components/section_title
export function SectionTitle({ children }: { children: ReactNode }) {
  if (useCanvasStyle() !== 'sketch') return <>{children}</>;
  return <span className="notebook-title">
    <InkMark kind="highlight">{children}</InkMark>
  </span>;
}

export const Paper = memo(function Paper({ taped = false }: { taped?: boolean }) {
  if (useCanvasStyle() !== 'sketch') return null;
  return <span className="notebook-paper" aria-hidden="true">
    <InkOutline shape="paper" seed={68} />
    {taped && <span className="notebook-tape" />}
  </span>;
});

export function NotebookStatus({ writing, complete, children }: {
  writing: boolean; complete: boolean; children: ReactNode;
}) {
  const sketch = useCanvasStyle() === 'sketch';
  return <span className="notebook-status">
    {sketch && (writing ? <span className="notebook-loader" aria-hidden="true"><i /><i /><i /></span>
      : complete && <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M19 9a9 9 0 1 1-5-5M6 11l5 5Q16 8 22 3" />
      </svg>)}
    {children}
  </span>;
}

export function NotebookChoice({ selected, index }: { selected: boolean; index: number }) {
  return <span className="notebook-choice" aria-hidden="true">
    <svg viewBox="0 0 28 28">
      <path d="M14 2C29 1 29 26 15 26C0 27 -3 4 13 2.6Q20 2 23 6" />
      {selected && <path d="M6 13l7 7Q18 10 27 3" />}
    </svg>
    {!selected && String.fromCharCode(65 + index)}
  </span>;
}

export function NotebookRule() {
  if (useCanvasStyle() !== 'sketch') return null;
  return <svg className="notebook-rule" aria-hidden="true" viewBox="0 0 420 8" preserveAspectRatio="none">
    <path d="M2 5Q62 2 142 4T277 4Q350 2 418 4" vectorEffect="non-scaling-stroke" />
  </svg>;
}
