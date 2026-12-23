import type { ReactNode } from 'react';
import { useCanvasStyle } from '../../shared/sketch/useCanvasStyle';
import { InkMark } from './BoardMarks';

export function SectionTitle({ children }: { children: ReactNode }) {
  if (useCanvasStyle() !== 'sketch') return <>{children}</>;
  return <span className="notebook-title">
    <InkMark kind="underline">{children}</InkMark>
  </span>;
}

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
