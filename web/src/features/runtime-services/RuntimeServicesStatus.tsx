import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Copy,
  RefreshCw,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import { LoadingIndicator, LoadingState } from '../../shared/ui/LoadingState';
import type {
  RuntimeService,
  RuntimeServiceOwnership,
  RuntimeServiceScanMode,
  RuntimeServiceSnapshot,
} from '../../types/runtime-panel-types';
import { errorText } from '../../shared/lib/error-text';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useToast } from '../../shared/ui/Toast';
import './styles/runtime-services-panel.css';

const OWNERSHIP_LABEL: Record<RuntimeServiceOwnership, string> = {
  agent: '任务进程',
  workspace: '工作区',
  app: 'Studio',
  other: '本机',
};

function relativeDuration(seconds?: number) {
  if (seconds === undefined || !Number.isFinite(seconds)) return '';
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} 秒`;
  if (seconds < 3_600) return `${Math.floor(seconds / 60)} 分`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)} 小时`;
  return `${Math.floor(seconds / 86_400)} 天`;
}

function ServiceRow({
  service,
  copied,
  terminating,
  stopBusy,
  onCopy,
  onOpen,
  onStop,
  showOwnership,
}: {
  service: RuntimeService;
  copied: boolean;
  terminating: boolean;
  stopBusy: boolean;
  onCopy: () => void;
  onOpen: () => void;
  onStop: () => void;
  showOwnership: boolean;
}) {
  const canStop = service.canStop && service.startedAt !== undefined;
  const duration = relativeDuration(service.elapsedSeconds);
  const details = [service.url, service.command, service.cwd, ...service.evidence].filter(Boolean).join('\n');
  return <article className={`runtime-service-row is-${service.ownership} ${terminating ? 'is-terminating' : ''}`}>
    <button
      type="button"
      className="runtime-service-open"
      aria-label={`在浏览器打开 ${service.url}`}
      title={details}
      onClick={onOpen}
    >
      <span className="runtime-service-main">
        <span className="runtime-service-title">
          <strong className="runtime-service-port">{service.port}</strong>
          <span className="runtime-service-name">{service.processName}</span>
        </span>
        <span className="runtime-service-context">
          <span>PID {service.pid}</span>
          {duration && <span>{duration}</span>}
          {showOwnership && <span>{OWNERSHIP_LABEL[service.ownership]}</span>}
        </span>
      </span>
    </button>
    <span className="runtime-service-actions">
      <button
        type="button"
        className="runtime-service-copy"
        aria-label={`复制 ${service.url}`}
        title={copied ? '已复制' : '复制地址'}
        onClick={onCopy}
      >
        {copied ? <Check /> : <Copy />}
      </button>
      <button
        type="button"
        className="runtime-service-stop"
        aria-label={`终止 ${service.processName}，PID ${service.pid}`}
        title={canStop ? '终止服务' : service.stopBlockedReason || '缺少进程启动时间，无法安全终止'}
        aria-disabled={stopBusy || !canStop}
        onClick={() => { if (canStop && !stopBusy) onStop(); }}
      >
        {terminating && <LoadingIndicator />}
        <span>{terminating ? '终止中' : '终止'}</span>
      </button>
    </span>
  </article>;
}

type Props = {
  cwd?: string;
  workspace?: string;
  onSummary?: (summary: { count: number | null; ports: number[] }) => void;
  host: HTMLElement | null;
  query?: string;
};

export function RuntimeServicesStatus({ cwd, workspace, onSummary, host, query }: Props) {
  const root = cwd || workspace;
  const extraRoot = workspace === root ? undefined : workspace;
  // Global pages can unset cwd while keeping the same workspace. Only a
  // changed scope should reset the rows and cancel pending confirmations.
  return <RuntimeServicesScope key={JSON.stringify([root, extraRoot])} cwd={root} workspace={extraRoot} onSummary={onSummary} host={host} query={query} />;
}

function RuntimeServicesScope({ cwd, workspace, onSummary, host, query }: Props) {
  const toast = useToast();
  const open = !!host;
  const [snapshot, setSnapshot] = useState<RuntimeServiceSnapshot | null>(null);
  const [manualRefresh, setManualRefresh] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stopBusy, setStopBusy] = useState(false);
  const [stopError, setStopError] = useState<{ service: RuntimeService; message: string } | null>(null);
  const [view, setView] = useState<'task' | 'all'>('task');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [terminatingPid, setTerminatingPid] = useState<number | null>(null);
  useEffect(() => {
    const related = snapshot?.services.filter(s => s.ownership === 'workspace' || s.ownership === 'agent');
    onSummary?.({
      count: snapshot?.supported && !error ? snapshot.summary.related : null,
      ports: !error && snapshot?.supported ? related?.slice(0, 12).map(item => item.port) ?? [] : [],
    });
  }, [snapshot, error, onSummary]);
  const requestRef = useRef(0);
  const mountedRef = useRef(false);
  const copyRequestRef = useRef(0);
  const copyTimerRef = useRef<number | undefined>();
  const busyRef = useRef(false);
  const stoppingRef = useRef(false);
  const actionConfirmation = useActionConfirmation('runtime-service-confirm');
  const roots = useMemo(() => [...new Set([cwd, workspace].filter(Boolean))] as string[], [cwd, workspace]);

  const scan = useCallback(async (
    reason: 'automatic' | 'manual' | 'after-stop' | 'tray' = 'automatic',
    mode: RuntimeServiceScanMode = 'summary',
  ) => {
    if (!mountedRef.current) return;
    if (reason === 'after-stop') {
      // A completed stop invalidates pre-stop data even if the window became
      // hidden; the next visible scan must not wait behind that obsolete read.
      requestRef.current += 1;
      busyRef.current = false;
      setManualRefresh(false);
    }
    if (document.hidden && reason !== 'tray') return;
    if (reason === 'manual') setManualRefresh(true);
    if (busyRef.current) return;
    busyRef.current = true;
    const request = ++requestRef.current;
    try {
      const next = await window.piApi.runtimeServices({ cwd, roots, mode: reason === 'automatic' || reason === 'tray' ? mode : 'refresh' });
      if (!next?.summary || !Array.isArray(next.services)) throw new Error('无法读取运行服务状态');
      if (!mountedRef.current || (document.hidden && reason !== 'tray') || request !== requestRef.current) return;
      setSnapshot(next);
      setError(null);
    } catch (cause) {
      if (mountedRef.current && request === requestRef.current) setError(errorText(cause));
    } finally {
      if (mountedRef.current && request === requestRef.current) {
        busyRef.current = false;
        setManualRefresh(false);
      }
    }
  }, [cwd, roots]);

  useEffect(() => {
    mountedRef.current = true;
    const stopListening = window.piApi.onControlAction?.(action => {
      if (action.kind === 'refresh-services') void scan('tray', 'summary');
    });
    void scan();
    return () => {
      stopListening?.();
      mountedRef.current = false;
      requestRef.current += 1;
      busyRef.current = false;
      copyRequestRef.current += 1;
      window.clearTimeout(copyTimerRef.current);
    };
  }, [scan]);

  useEffect(() => {
    let refresh: number | undefined;
    const schedule = (scanNow: boolean) => {
      window.clearInterval(refresh);
      if (document.hidden) return;
      const read = () => void scan('automatic', open ? 'detail' : 'summary');
      if (scanNow) read();
      refresh = window.setInterval(read, open ? 2_500 : 60_000);
    };
    const onVisibility = () => schedule(true);
    schedule(open);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(refresh);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [scan, open]);

  const loading = !snapshot && error === null;
  const services = snapshot?.services ?? [];
  // Studio's own listeners belong in "all"; keeping them out of "task" makes
  // the default view answer the task-specific question instead of the host
  // application's process tree question.
  const visibleServices = query ? services.filter(service => String(service.port).includes(query)) : view === 'task'
    ? services.filter((service) => service.ownership === 'agent' || service.ownership === 'workspace')
    : services;
  const taskCount = snapshot?.summary.related ?? 0;
  const allCount = snapshot?.summary.total ?? 0;
  const coverage = snapshot?.coverage;
  const showWorkspaces = Boolean(coverage && coverage.totalWorkspaces > 12);
  const outsideScope = coverage ? coverage.totalWorkspaces - coverage.scannedWorkspaces : 0;
  const missingCwds = coverage?.unreadablePidCwds ?? 0;
  const partial = (showWorkspaces && outsideScope > 0) || missingCwds > 0;
  const coverageNotes = [];
  if (coverage && showWorkspaces) {
    coverageNotes.push(`已扫描 ${coverage.scannedWorkspaces}/${coverage.totalWorkspaces} 个工作区，${outsideScope} 个在当前范围外未扫描。`);
  }
  if (coverage && (coverage.totalPids > 80 || missingCwds > 0)) {
    coverageNotes.push(`已检查 ${coverage.totalPids} 个监听 PID，${missingCwds} 个未读到工作目录。`);
  }
  const portsByPid = useMemo(() => {
    const ports = new Map<number, number[]>();
    for (const service of services) {
      const current = ports.get(service.pid) || [];
      current.push(service.port);
      ports.set(service.pid, current);
    }
    return ports;
  }, [services]);

  async function copyAddress(service: RuntimeService) {
    const request = ++copyRequestRef.current;
    try {
      await navigator.clipboard.writeText(service.url);
      if (!mountedRef.current || request !== copyRequestRef.current) return;
      window.clearTimeout(copyTimerRef.current);
      setCopiedId(service.id);
      copyTimerRef.current = window.setTimeout(() => setCopiedId(null), 1_400);
    } catch {
      if (mountedRef.current && request === copyRequestRef.current) toast.error('复制失败，请检查剪贴板权限');
    }
  }

  async function stopService(service: RuntimeService) {
    if (!mountedRef.current || stoppingRef.current || !service.canStop || service.startedAt === undefined) return;
    stoppingRef.current = true;
    setStopBusy(true);
    const affectedPorts = [...new Set(portsByPid.get(service.pid) || [service.port])]
      .sort((left, right) => left - right);
    const affectedText = affectedPorts.length > 1
      ? `同一进程还在监听端口 ${affectedPorts.join('、')}，也会一起停止。`
      : `将停止端口 ${service.port} 并断开它当前的连接。`;
    const accepted = await actionConfirmation.confirm({
      title: `终止 ${service.processName}？`,
      description: `${service.ownership === 'other' ? (service.cwd ? '这是当前工作区以外的本机服务。' : '此服务的工作区归属尚未确认。') : ''}将结束 PID ${service.pid} 及其子进程。${affectedText}未及时退出的进程将被强制结束。`,
      confirmLabel: '终止服务',
      tone: 'danger',
    });
    if (!mountedRef.current) return;
    if (!accepted) { stoppingRef.current = false; setStopBusy(false); return; }

    setTerminatingPid(service.pid);
    setStopError(null);
    try {
      await window.piApi.runtimeServiceStop({
        pid: service.pid,
        port: service.port,
        startedAt: service.startedAt,
      });
      if (!mountedRef.current) return;
      setError(null);
      await scan('after-stop');
    } catch (cause) {
      // Polling can recover a scan error, but must not erase a failed stop.
      if (mountedRef.current) setStopError({ service, message: errorText(cause) });
    } finally {
      if (mountedRef.current) {
        stoppingRef.current = false;
        setStopBusy(false);
        setTerminatingPid(null);
      }
    }
  }

  return <>
    {host && createPortal(<section className="runtime-services-panel" aria-label="监听端口">
    <header className="runtime-services-toolbar">
      <span className={`runtime-services-live ${error ? 'is-stale' : ''}`}
        data-supported={snapshot?.supported}
        title={snapshot ? `上次扫描于 ${new Date(snapshot.scannedAt).toLocaleTimeString()}` : undefined}>
        <i aria-hidden="true" />
        {error ? '扫描失败' : snapshot?.supported === false ? '暂不支持' : '自动刷新'}
      </span>
      {query ? <span>本机端口 · {query}</span> : <div className="runtime-services-scope" role="group" aria-label="服务范围">
        <button type="button" title="Studio 任务和当前项目的服务" aria-pressed={view === 'task'} onClick={() => setView('task')}>
          相关服务<span>{snapshot?.supported ? taskCount : '–'}</span>
        </button>
        <button type="button" aria-pressed={view === 'all'} onClick={() => setView('all')}>
          本机全部<span>{snapshot?.supported ? allCount : '–'}</span>
        </button>
      </div>}
      <button
        type="button"
        className="runtime-services-refresh"
        aria-label="刷新运行服务"
        title="刷新"
        aria-busy={manualRefresh}
        aria-disabled={manualRefresh}
        onClick={() => void scan('manual')}
      >
        <RefreshCw className={manualRefresh ? 'spin' : undefined} />
      </button>
    </header>

    {snapshot?.warning && <div className="runtime-services-notice">{snapshot.warning}</div>}
    {coverageNotes.length > 0 && <div className="runtime-services-coverage" role="status">{coverageNotes.join(' ')}</div>}
    {error && <div className="runtime-services-error" role="alert">
      <span>{error}{snapshot && <small>以下显示上次扫描结果</small>}</span>
      <button type="button" onClick={() => void scan('manual')}>重试</button>
    </div>}
    {stopError && <div className="runtime-services-error" role="alert">
      <span>{stopError.message}</span>
      <button type="button" disabled={stopBusy} onClick={() => void stopService(stopError.service)}>重新终止</button>
      <button type="button" onClick={() => setStopError(null)}>关闭</button>
    </div>}

    <div className="runtime-services-list">
      {loading && <LoadingState variant="panel">正在读取运行服务…</LoadingState>}
      {!loading && visibleServices.map((service) => <ServiceRow
        key={service.id}
        service={service}
        copied={copiedId === service.id}
        terminating={terminatingPid === service.pid}
        stopBusy={stopBusy}
        showOwnership={view === 'all'}
        onOpen={() => { void window.piApi.openExternal(service.url).catch(cause => {
          if (mountedRef.current) toast.error(cause);
        }); }}
        onCopy={() => void copyAddress(service)}
        onStop={() => void stopService(service)}
      />)}
      {!loading && !error && snapshot && visibleServices.length === 0 && snapshot.supported !== false && <div className="runtime-services-empty">
        <Activity aria-hidden="true" />
        <strong>{query ? '没有匹配的监听端口' : partial ? (view === 'task' ? '已扫描范围内未确认相关服务' : '已扫描范围内未发现监听端口')
          : (view === 'task' ? '暂无相关服务' : '没有发现监听端口')}</strong>
        {!query && view === 'task' && allCount > 0 && <button type="button" onClick={() => setView('all')}>查看本机其他服务</button>}
      </div>}
    </div>
    </section>, host)}
    {actionConfirmation.dialog}
  </>;
}
