import { useState } from 'react';
import { Pause, Play, RefreshCw, Square } from 'lucide-react';
import { errorText } from '../../../shared/lib/error-text';
import { canResume, type BoardSession } from './board-session';
import type { BoardCard } from './board-contract';

export function RequestControls({ session, card, onResume, onRetry }: {
  session: BoardSession; card: BoardCard; onResume: () => void; onRetry?: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const { readOnly } = session.snapshot();
  const state = card.source?.status;
  if (!card.requestId || !state || state === 'complete' || state === 'unavailable') return null;
  const live = state === 'queued' || state === 'running';
  const labels = { queued: '排队中', running: '正在生成', stopping: '正在中断…', paused: '已暂停',
    stopped: '已停止', failed: '生成失败', unknown: '结果待确认' };
  async function act(action: 'pause' | 'stop' | 'inspect') {
    if (pending) return;
    setPending(true);
    setError('');
    try { await session.request(card, action); }
    catch (cause) { setError(errorText(cause)); }
    finally { setPending(false); }
  }
  return <div className="ws-request-state" data-state={state}>
    <span role="status">{labels[state]}</span>
    {live && !readOnly && <>
      <button type="button" className="text-button" disabled={pending} onClick={() => void act('pause')}
        title="中断本次生成并保留已输出内容，继续时需确认新请求"><Pause />暂停</button>
      <button type="button" className="icon-button is-compact" aria-label="停止本次"
        disabled={pending} onClick={() => void act('stop')}><Square /></button>
    </>}
    {state === 'unknown' && <button type="button" className="text-button"
      disabled={pending} onClick={() => void act('inspect')}>查验结果</button>}
    {!readOnly && canResume(card) && <button type="button" className="text-button" onClick={onResume}>
      <Play />继续生成</button>}
    {onRetry && !readOnly && (state === 'stopped' || state === 'failed') &&
      <button type="button" className="text-button" onClick={onRetry}><RefreshCw />重新生成</button>}
    {error && <span role="alert">{error}</span>}
  </div>;
}
