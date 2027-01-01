import { MIN_PANEL_WIDTH, panelDimensions } from './panel-width';
import { usePanelAvailable } from './usePanelWidth';
import { useRef, useState } from 'react';

export function RightPanelGrip({ label, workspace, preferred, save, minimum = MIN_PANEL_WIDTH }: {
  minimum?: number;
  label: string;
  workspace: HTMLElement | null | undefined;
  preferred: number | null;
  save: (value: number | null) => void;
}) {
  const { panelWidth, panelMaxWidth } = panelDimensions(usePanelAvailable(workspace), preferred);
  return <RightSplitGrip className="spatial-split" label={label} min={minimum}
    max={panelMaxWidth} width={panelWidth} save={save} />;
}

export function RightSplitGrip({ className, label, controls, min, max, width, save }: {
  className: string;
  label: string;
  controls?: string;
  min: number;
  max: number;
  width: number;
  save: (value: number | null) => void;
}) {
  const drag = useRef(0);
  const [dragging, setDragging] = useState(false);
  const resetPanel = () => save(null);
  const resizePanel = (value: number) => {
    if (Number.isFinite(value)) save(Math.max(min, Math.min(max, Math.round(value))));
  };
  return (
    <div className={className + ' resize-handle'} role="separator" aria-label={label} aria-orientation="vertical"
      aria-controls={controls} aria-valuemin={min} aria-valuemax={max} aria-valuenow={width} tabIndex={0}
      data-dragging={dragging} onLostPointerCapture={() => setDragging(false)}
      title="拖动调整宽度，双击恢复默认宽度" onDoubleClick={resetPanel}
      onPointerDown={e => {
        if (e.button !== 0 || !e.isPrimary) return;
        e.preventDefault();
        drag.current = width + e.clientX;
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
      }}
      onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) resizePanel(drag.current - e.clientX); }}
      onKeyDown={e => {
        if (e.key === 'Enter') { e.preventDefault(); resetPanel(); return; }
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        resizePanel(width + (e.key === 'ArrowLeft' ? 24 : -24));
      }} />
  );
}
