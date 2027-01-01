import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { defaultSizes, parseStudioSizes, studioSplits, withSize, type PaneName, type SplitArea } from './studio-split';

const storageKey = 'dev-studio.split.v1';
const labels = { tree: '项目文件宽度', inspector: '右侧面板宽度', output: '运行日志高度' };

export function useStudioSplit(area: SplitArea) {
  const [saved, setSaved] = useState(() => {
    try { return parseStudioSizes(localStorage.getItem(storageKey)); } catch { return defaultSizes; }
  });
  const [preview, setPreview] = useState<{ name: PaneName; size: number }>();
  const layout = studioSplits(area, preview ? withSize(saved, preview.name, preview.size) : saved);
  function pane(name: PaneName) {
    return {
      ...layout[name], name, dragging: preview?.name === name, setPreview,
      commit(size: number) {
        const next = withSize(saved, name, size);
        setSaved(next);
        setPreview(undefined);
        try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Session only. */ }
      },
    };
  }
  return { tree: pane('tree'), inspector: pane('inspector'), output: pane('output') };
}

type Pane = ReturnType<typeof useStudioSplit>[PaneName];

export function StudioSplit({ pane, controls, label }: { pane: Pane; controls?: string; label?: string }) {
  const { name, min, max, size, dragging, setPreview, commit } = pane;
  const horizontal = name === 'output';
  const origin = useRef<{ target: HTMLDivElement; id: number; start: number; size: number } | null>(null);
  const position = (event: PointerEvent) => horizontal ? -event.clientY : name === 'tree' ? event.clientX : -event.clientX;
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n)));
  const reset = () => commit(defaultSizes[name]);

  useEffect(() => {
    if (!dragging) return;
    function cancel() {
      const active = origin.current;
      if (!active) return;
      origin.current = null;
      if (active.target.hasPointerCapture(active.id)) active.target.releasePointerCapture(active.id);
      setPreview(undefined);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.preventDefault(); cancel(); }
    }
    window.addEventListener('keydown', escape, true);
    window.addEventListener('blur', cancel);
    window.addEventListener('resize', cancel);
    return () => {
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('resize', cancel);
      cancel();
    };
  }, [dragging, setPreview]);

  function discard(event: PointerEvent<HTMLDivElement>) {
    if (origin.current?.id !== event.pointerId) return;
    origin.current = null;
    setPreview(undefined);
  }

  function move(event: PointerEvent<HTMLDivElement>, finish: boolean) {
    const active = origin.current;
    if (!active || event.pointerId !== active.id) return;
    const next = clamp(active.size + position(event) - active.start);
    if (!finish) {
      if (next !== size) setPreview({ name, size: next });
      return;
    }
    origin.current = null;
    if (next === active.size) setPreview(undefined);
    else commit(next);
  }

  return <div className="ds-split resize-handle" data-pane={name} data-dragging={dragging} role="separator" tabIndex={0}
    aria-label={label ?? labels[name]} aria-controls={controls} aria-orientation={horizontal ? 'horizontal' : 'vertical'}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={size} aria-valuetext={size + ' 像素'}
    title={'拖动调整' + (label ?? labels[name]) + '，双击恢复默认值'}
    onDoubleClick={reset}
    onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary || origin.current) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      origin.current = { target: event.currentTarget, id: event.pointerId, start: position(event), size };
      setPreview({ name, size });
    }}
    onPointerMove={event => move(event, false)}
    onPointerUp={event => move(event, true)}
    onPointerCancel={discard}
    onLostPointerCapture={discard}
    onKeyDown={event => {
      if (dragging) return;
      const step = event.shiftKey ? 32 : 8;
      const more = horizontal ? 'ArrowUp' : name === 'tree' ? 'ArrowRight' : 'ArrowLeft';
      const less = horizontal ? 'ArrowDown' : name === 'tree' ? 'ArrowLeft' : 'ArrowRight';
      if (event.key === more || event.key === less) commit(clamp(size + (event.key === more ? step : -step)));
      else if (event.key === 'Home') commit(min);
      else if (event.key === 'End') commit(max);
      else if (event.key === 'Enter') reset();
      else return;
      event.preventDefault();
      event.stopPropagation();
    }} />;
}
