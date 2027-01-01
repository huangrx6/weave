import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, SquareTerminal } from 'lucide-react';
import type { BackgroundProcess } from '../../types/background-process';
import { errorText } from '../../shared/lib/error-text';
import { useSurfaceActive } from '../../shared/lib/surface-visibility';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { LoadingState } from '../../shared/ui/LoadingState';
import { resolveLiveFollow, scrollLiveToLatest } from '../conversation/transcript/chat-scroll';
import { formatDurationMs } from './team-display';
import { isProcessLive, processOutput, processRows, processStatus } from './thread-processes';

// Start the next read only after this one resolves. Losing visibility cancels
// pending updates but leaves both the process and the reader's position intact.
function useProcessRead<T>(read: () => Promise<T>, delay: (result: T) => number) {
  const active = useSurfaceActive();
  const [value, setValue] = useState<T>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!active) return;
    let live = true;
    let timer: number | undefined;
    async function refresh() {
      try {
        const next = await read();
        if (!live) return;
        setError('');
        setValue(next);
        const ms = delay(next);
        if (ms) timer = window.setTimeout(refresh, ms);
      } catch (cause) {
        if (live) setError(errorText(cause));
      }
    }
    void refresh();
    return () => { live = false; window.clearTimeout(timer); };
  }, [active, revision, read, delay]);
  return { value, error, reload: () => setRevision(n => n + 1) };
}

const listDelay = () => 2000;
const outputDelay = (item: BackgroundProcess) => isProcessLive(item) ? 600 : 0;
const startTime = (item: BackgroundProcess) => new Date(item.startedAt).toLocaleTimeString('zh-CN', { hour12: false });

function Retry({ error, retry }: { error: string; retry: () => void }) {
  return <p className="thread-process-error" role="alert">{error}
    <button type="button" className="text-button" onClick={event => { event.stopPropagation(); retry(); }}>重试</button>
  </p>;
}

export function ThreadProcesses({ threadId, onOpen }: { threadId: string; onOpen: (id: string) => void }) {
  const read = useCallback(async () =>
    processRows(threadId, await window.piApi.backgroundProcesses(threadId)), [threadId]);
  const { value, error, reload } = useProcessRead(read, listDelay);
  if (!value?.visible.length && !error) return null;
  // The main process strips arguments, so multiple commands can share a title.
  const rows = value ? [...value.visible, ...value.history] : [];
  const command = (row: BackgroundProcess) =>
    <button type="button" key={row.id} className="summary-row" data-overflow-hint="fields"
      data-process-status={row.status} onClick={() => onOpen(row.id)}>
      <SquareTerminal aria-hidden />
      <span className="summary-text"><span data-hint-text="">{row.title}</span>
        {rows.some(other => other.id !== row.id && other.title === row.title) &&
          <span data-hint-text="">{startTime(row)} 启动</span>}
      </span>
      <small>{processStatus[row.status]}</small>
      <ChevronRight aria-hidden />
    </button>;
  return <section className="panel-block panel-list">
    <h3 className="panel-block-title">后台进程</h3>
    {error ? <Retry error={error} retry={reload} /> : value && <>
      {value.visible.map(command)}
      {!!value.history.length && <details>
        <summary className="summary-row" data-muted><ChevronRight aria-hidden />已结束的进程 · {value.history.length}</summary>
        {value.history.map(command)}
      </details>}
    </>}
  </section>;
}

type Props = { threadId: string; processId?: string; owner: string; readOnly?: boolean; onBack: () => void };

export function ThreadProcessDetail({ threadId, processId, owner, readOnly, onBack }: Props) {
  const active = useSurfaceActive();
  const confirmation = useActionConfirmation();
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState('');
  const viewport = useRef<HTMLPreElement>(null);
  const following = useRef(true);
  const lastTop = useRef(0);
  const read = useCallback(async () => {
    if (!processId) throw new Error('当前会话没有可读取的进程。');
    return processOutput(threadId, processId, await window.piApi.backgroundProcessRead(threadId, processId));
  }, [threadId, processId]);
  const { value: item, error, reload } = useProcessRead(read, outputDelay);

  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el || !active || !following.current) return;
    scrollLiveToLatest(el);
    lastTop.current = el.scrollTop;
  }, [active, item?.output]);

  async function stop() {
    if (stopping || readOnly || item?.status !== 'running' || !processId || error) return;
    if (!await confirmation.confirm({
      title: '停止这个后台进程？', description: '将中断 ' + startTime(item) + ' 启动的「' + item.title + '」及其子进程，保留已有输出。',
      confirmLabel: '停止进程', cancelLabel: '继续运行', tone: 'danger',
    })) return;
    setStopping(true);
    setStopError('');
    try {
      await window.piApi.backgroundProcessStop(threadId, processId);
      reload();
    } catch (cause) {
      setStopError(errorText(cause));
    } finally {
      setStopping(false);
    }
  }

  return <>
    <div className="thread-summary-toolbar">
      <button type="button" className="icon-button" aria-label="返回摘要" onClick={onBack}><ArrowLeft aria-hidden /></button>
      <span data-overflow-hint="fields"><span data-hint-text="">{item?.title || '后台进程'}</span></span>
      {!readOnly && item?.status === 'running' &&
        <button type="button" className="text-button is-danger-hover" disabled={stopping || !!error}
          onClick={() => void stop()}>{stopping ? '停止中' : '停止进程'}</button>}
    </div>
    <div className="thread-process-detail" data-panel-content="">
      {error && <Retry error={error} retry={reload} />}
      {!item && !error && <LoadingState variant="panel">读取进程输出</LoadingState>}
      {item && <>
        <div className="panel-block thread-process-info">
          <div className="thread-process-meta" data-process-status={item.status}>
            <span data-overflow-hint="fields"><span data-hint-text="">{owner}</span> 启动</span>
            <span>{processStatus[item.status]}</span>
            <span>{formatDurationMs((item.endedAt ?? Date.now()) - item.startedAt)}</span>
            {item.exitCode != null && <span>退出码 {item.exitCode}</span>}
          </div>
          {item.reason && item.reason !== '退出码 ' + item.exitCode && <p>{item.reason}</p>}
          {stopError && isProcessLive(item) && <p className="thread-process-error" role="alert">{stopError}</p>}
          {item.truncated && <p>仅保留最近的输出</p>}
        </div>
        <pre className="thread-process-output" ref={viewport} tabIndex={0} aria-label="进程输出"
          onWheel={event => { if (event.deltaY < 0 && event.currentTarget.scrollTop > 0.5) following.current = false; }}
          onScroll={({ currentTarget: el }) => {
            following.current = resolveLiveFollow(following.current, lastTop.current, el);
            lastTop.current = el.scrollTop;
          }}>{item.output || (isProcessLive(item) ? '等待输出…' : '没有输出')}</pre>
      </>}
    </div>
    {confirmation.dialog}
  </>;
}
