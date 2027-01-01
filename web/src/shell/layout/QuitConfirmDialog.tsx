import { useEffect, useState } from 'react';
import { AlertTriangle, Server, SquareTerminal } from 'lucide-react';
import { DetailDialog, DetailHeader } from '../../shared/ui/DetailDialog';
import type { QuitConfirmAction, QuitConfirmRequest } from '../../types/tool-window';
import '../styles/quit-confirm-dialog.css';

export function QuitConfirmDialog() {
  const [request, setRequest] = useState<QuitConfirmRequest | null>(null);
  const [clearTerminalTabs, setClearTerminalTabs] = useState(false);

  useEffect(() => {
    const off = window.piApi.onQuitConfirmRequest?.((next) => {
      setClearTerminalTabs(false);
      setRequest(next);
    });
    return () => { off?.(); };
  }, []);

  if (!request) return null;

  const { activity, requestId } = request;
  const summaryParts: string[] = [];
  const targets = activity.devStudio || [];
  const tunnelsOnly = activity.tunnelCount > 0 && !targets.length && !activity.totalRunningTerminals;
  const title = tunnelsOnly ? '仍有运行中的 SSH 隧道' : targets.length ? '仍有运行中的任务' : '仍有运行中的终端';
  const confirmLabel = activity.totalRunningTerminals > 0
    ? (clearTerminalTabs ? '清空终端并退出' : '保留标签并退出')
    : (tunnelsOnly ? '断开并退出' : '停止并退出');
  if (targets.length) summaryParts.push(targets.length + ' 个开发任务仍在运行');
  if (activity.totalRunningTerminals > 0) {
    summaryParts.push(`${activity.totalRunningTerminals} 个终端仍在运行`);
  }
  if (activity.tunnelCount > 0) {
    summaryParts.push(`${activity.tunnelCount} 条 SSH 隧道正在运行`);
  }

  function respond(action: QuitConfirmAction) {
    setRequest(null);
    void window.piApi.respondQuitConfirm?.({ requestId, action }).catch(() => {});
  }

  return (
    <DetailDialog
      size="xs"
      className="quit-confirm-dialog"
      label="确认退出 Weave"
      onClose={() => respond('cancel')}
    >
      {(close) => (
        <>
          <DetailHeader title={title}
            icon={<span className="detail-icon quit-confirm-icon"><AlertTriangle aria-hidden /></span>}
            closeLabel="取消退出" onClose={close} />

          <div className="quit-confirm-body">
            <p className="quit-confirm-subtitle">{tunnelsOnly
              ? `退出将断开 ${activity.tunnelCount} 条 SSH 隧道。`
              : `当前有 ${summaryParts.join('，且有 ')}，退出将停止任务并断开调试。`}</p>
            {(targets.length > 0 || activity.terminals.length > 0) && (
              <ul className="quit-confirm-list" aria-label="运行中的任务">
                {targets.map((name, index) => (
                  <li className="quit-confirm-item dialog-list-row" data-overflow-hint="" key={'studio-' + index}>
                    <span className="quit-confirm-item-icon" aria-hidden="true"><Server /></span>
                    <div className="quit-confirm-item-head">
                      <strong className="dialog-row-title" data-hint-text="">{name}</strong>
                      <span className="quit-confirm-scope dialog-row-meta" data-hint-text="">开发</span>
                    </div>
                  </li>
                ))}
                {activity.terminals.map((item) => {
                  const busy = item.remote || item.childProcesses.length > 0;
                  const statusText = item.remote
                    ? 'SSH 远程会话'
                    : item.childProcesses.length > 0
                      ? `运行中：${item.childProcesses.join(', ')}`
                      : 'Shell 空闲';
                  return (
                    <li className="quit-confirm-item dialog-list-row" data-overflow-hint="" key={item.id}>
                      <span className="quit-confirm-item-icon" aria-hidden="true">
                        {item.remote ? <Server /> : <SquareTerminal />}
                      </span>
                      <div className="quit-confirm-item-head">
                        <strong className="dialog-row-title" data-hint-text="">{item.tabTitle}</strong>
                        <span className="quit-confirm-scope dialog-row-meta" data-hint-text="">
                          {item.id.startsWith('studio:') ? '开发终端' : item.ownerScope === 'session' ? `会话 · ${item.ownerTitle}` : '全局面板'}
                        </span>
                        <span className={`quit-confirm-status dialog-row-meta${busy ? ' is-busy' : ''}`} title={statusText}>
                          {statusText}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            {activity.totalRunningTerminals > 0 && <label className="quit-confirm-option">
              <input
                type="checkbox"
                checked={clearTerminalTabs}
                onChange={(event) => setClearTerminalTabs(event.target.checked)}
              />
              <span>退出时清空已终止的终端标签</span>
            </label>}
          </div>

          <footer className="detail-footer quit-confirm-footer">
            <button type="button" className="settings-outline" onClick={close}>取消</button>
            <button
              type="button"
              className="settings-save danger-button"
              onClick={() => respond(clearTerminalTabs ? 'quit-clear' : 'quit')}
            >
              {confirmLabel}
            </button>
          </footer>
        </>
      )}
    </DetailDialog>
  );
}
