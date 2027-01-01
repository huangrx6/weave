import { Square } from 'lucide-react';

export type ControlAction = 'take' | 'resume' | 'stop';
export type ControlMode = 'running' | 'taking' | 'manual' | 'stopped' | 'uncertain' | 'needs_you';

export function ActivityControls({ mode, pending, onAction, browser, globalPaused }: {
  mode: ControlMode;
  pending?: ControlAction;
  onAction: (action: ControlAction) => void;
  browser?: boolean;
  globalPaused?: boolean;
}) {
  const resume = mode === 'manual' || mode === 'needs_you';
  const label = browser ? resume ? '继续此标签的 AI 操作' : '接管此标签（暂停 AI 操作）'
    : resume ? '继续电脑操控' : '接管应用窗口';
  const stop = browser ? '停止本轮对此页的操作' : '停止本轮电脑操控';
  if (mode === 'stopped' || globalPaused) return null;
  return <>
    {mode !== 'uncertain' && mode !== 'taking' && <button type="button" className="text-button" disabled={!!pending}
      aria-label={label} onClick={() => onAction(resume ? 'resume' : 'take')}>
      {pending === 'resume' ? '正在继续' : resume ? '继续' : '接管'}
    </button>}
    <button type="button" className="icon-button is-compact" aria-label={stop} title={stop}
      disabled={pending === 'stop'} onClick={() => onAction('stop')}><Square aria-hidden="true" /></button>
  </>;
}
