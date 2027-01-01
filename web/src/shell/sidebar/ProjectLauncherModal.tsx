import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  ChevronRight,
  ArrowUpRight,
  CornerDownLeft,
  FileDown,
  FolderOpen,
  FolderPlus,
  Laptop,
  Plus,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';
import { useModalDialog } from '../../shared/ui/useModalDialog';
import { LoadingState } from '../../shared/ui/LoadingState';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { compactWorkspaceParent } from '../../shared/lib/workspace-path';
import { ProjectCoverPicker } from './ProjectCoverPicker';
import type { ProjectCover } from '../spatial/project-covers';
import { useToast } from '../../shared/ui/Toast';
import type { PiWorkspace } from '../layout/app-types';
import type { RemoteHost, RemoteWorkspace } from '../../types/remote-hosts';
import {
  cliDisplayMeta,
  formatHardwareSummary,
  formatHostEndpoint,
  hostStatusLabel,
  riskTierLabel,
  visibleCliBadges,
} from '../../features/remote-hosts/remote-hosts-model';
import '../../features/remote-hosts/styles/remote-hosts.css';
import '../styles/project-launcher.css';

const RemoteHostEditor = lazy(() =>
  import('../../features/remote-hosts/RemoteHostEditor').then((m) => ({ default: m.RemoteHostEditor })),
);
const SshConfigImportDialog = lazy(() =>
  import('../../features/remote-hosts/SshConfigImportDialog').then((m) => ({ default: m.SshConfigImportDialog })),
);

function basenameFromRemotePath(remotePath: string): string {
  const cleaned = remotePath.trim().replace(/\/+$/, '');
  if (!cleaned || cleaned === '/') return '根目录';
  const idx = cleaned.lastIndexOf('/');
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

function localMachineLabel(platform: string): string {
  if (platform === 'darwin') return '本机 Mac';
  if (platform === 'win32') return '本机 Windows';
  return '本机电脑';
}

export function ProjectLauncherModal({
  workspaces,
  activeWorkspace,
  covers, editing, onSaveCover,
  onClose,
  onChooseLocalFolder,
  onSelectLocalWorkspace,
  onOpenRemoteWorkspace,
  onOpenRemoteTerminal,
  onManageRemoteHosts,
}: {
  workspaces: PiWorkspace[];
  activeWorkspace: string;
  covers: ReadonlyMap<string, ProjectCover>;
  editing?: PiWorkspace;
  onSaveCover: (cwd: string, cover?: ProjectCover) => void;
  onClose: () => void;
  onChooseLocalFolder: (cwd: string) => void;
  onSelectLocalWorkspace: (cwd: string) => void;
  onOpenRemoteWorkspace: (workspace: RemoteWorkspace) => void;
  onOpenRemoteTerminal: (host: RemoteHost) => void;
  onManageRemoteHosts: () => void;
}) {
  const { dialogRef, onKeyDown, dismiss } = useModalDialog();
  const titleId = useId();
  const toast = useToast();

  const [hosts, setHosts] = useState<RemoteHost[] | null>(null);
  const [platform, setPlatform] = useState<string>(() => window.piApi.platform || 'darwin');
  const [selectedTarget, setSelectedTarget] = useState('local');
  const [cover, setCover] = useState(() => editing ? covers.get(editing.cwd) : undefined);
  const [picking, setPicking] = useState(false);

  const [hostWorkspaces, setHostWorkspaces] = useState<RemoteWorkspace[] | null>(null);
  const [remotePath, setRemotePath] = useState('');
  const [bindBusy, setBindBusy] = useState(false);

  const [addHostOpen, setAddHostOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const closeModal = useCallback(() => {
    if (!picking && !bindBusy) void dismiss(onClose);
  }, [dismiss, onClose, picking, bindBusy]);

  const loadHosts = useCallback(async () => {
    try {
      const res = await window.piApi.remoteHostsList();
      setHosts(res.hosts);
      if (res.platform) setPlatform(res.platform);
    } catch (cause) {
      toast.error(cause);
      setHosts([]);
    }
  }, [toast]);

  useEffect(() => {
    if (!editing) void loadHosts();
  }, [loadHosts, editing]);

  const selectedHost = useMemo(
    () => (selectedTarget !== 'local'
      ? (hosts || []).find((item) => item.id === selectedTarget) || null
      : null),
    [hosts, selectedTarget],
  );

  useEffect(() => {
    if (!selectedHost) {
      setHostWorkspaces(null);
      return;
    }
    let active = true;
    setRemotePath(selectedHost.defaultWorkdir || '/root');
    setHostWorkspaces(null);
    void window.piApi.remoteWorkspacesList(selectedHost.id)
      .then((list) => {
        if (active) setHostWorkspaces(list);
      })
      .catch((cause) => {
        if (active) {
          toast.error(cause);
          setHostWorkspaces([]);
        }
      });
    return () => { active = false; };
  }, [selectedHost, toast]);

  const railTargets = useMemo(() => {
    const ids = ['local'];
    for (const item of hosts || []) ids.push(item.id);
    return ids;
  }, [hosts]);

  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
    onKeyDown(event);
    if (event.defaultPrevented) return;
    if ((event.target as Element).closest('dialog') !== dialogRef.current) return;
    if (bindBusy || picking || !(event.target as Element).closest('.project-launcher-env-row')) return;
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && railTargets.length > 1) {
      event.preventDefault();
      const idx = Math.max(0, railTargets.indexOf(selectedTarget));
      const nextIdx = event.key === 'ArrowDown'
        ? (idx + 1) % railTargets.length
        : (idx - 1 + railTargets.length) % railTargets.length;
      setSelectedTarget(railTargets[nextIdx]);
      dialogRef.current?.querySelectorAll<HTMLButtonElement>('.project-launcher-env-row')[nextIdx]?.focus();
    }
  };

  const handleOpenRemotePath = async () => {
    if (!selectedHost || bindBusy || !remotePath.trim()) return;
    const trimmedPath = remotePath.trim();
    if (!trimmedPath.startsWith('/')) {
      toast.error('请输入以 / 开头的完整服务器目录路径，例如 /data/project');
      return;
    }
    const existing = (hostWorkspaces || []).find((item) => item.remotePath === trimmedPath);
    if (existing) {
      void dismiss(() => {
        onClose();
        onOpenRemoteWorkspace(existing);
      });
      return;
    }

    setBindBusy(true);
    try {
      const saved = await window.piApi.remoteWorkspaceSave({
        hostId: selectedHost.id,
        name: basenameFromRemotePath(trimmedPath),
        remotePath: trimmedPath,
        description: '',
      });
      void dismiss(() => {
        onClose();
        onOpenRemoteWorkspace(saved);
      });
    } catch (cause) {
      toast.error(cause);
      setBindBusy(false);
    }
  };

  async function submitLocal() {
    if (picking) return;
    if (editing) {
      try {
        onSaveCover(editing.cwd, cover);
        closeModal();
      } catch (cause) { toast.error(cause); }
      return;
    }
    setPicking(true);
    try {
      const cwd = await window.piApi.chooseWorkspace();
      if (!cwd) return;
      await dismiss(() => {
        onClose();
        onChooseLocalFolder(cwd);
      });
    } catch (cause) { toast.error(cause); }
    finally { setPicking(false); }
  }

  const machineTitle = localMachineLabel(platform);
  const selectedHostHardware = selectedHost ? formatHardwareSummary(selectedHost) : '';
  const selectedHostClis = selectedHost ? visibleCliBadges(selectedHost).slice(0, 5) : [];

  return (
    <>
      <dialog
        ref={dialogRef}
        className="native-dialog-motion settings-dialog project-launcher-dialog" data-dialog-size={editing ? 'md' : 'lg'} data-editing={!!editing}
        aria-labelledby={titleId}
        onCancel={(event) => {
          event.preventDefault();
          closeModal();
        }}
        onClick={(event) => {
          if (event.target === dialogRef.current) closeModal();
        }}
        onKeyDown={handleDialogKeyDown}
      >
        <div className="project-launcher-shell">
          <header className="project-launcher-header dialog-frame-header">
            <h2 id={titleId}>{editing ? '更换项目配图' : '添加项目'}</h2>
            {editing && <div className="project-launcher-edit-name" title={editing.cwd}>
              <strong>{editing.name}</strong>
              <span>{compactWorkspaceParent(editing.cwd, editing.name, workspaces)}</span>
            </div>}
            <button type="button" className="icon-button" aria-label="关闭窗口" onClick={closeModal} disabled={picking || bindBusy}><X /></button>
          </header>
          <div className="project-launcher-split">
            {!editing && <aside className="project-launcher-rail" aria-label="项目位置">
              <div className="project-launcher-rail-scroll">
                <button
                  type="button"
                  className={`project-launcher-env-row dialog-list-row${selectedTarget === 'local' ? ' is-selected' : ''}`}
                  aria-current={selectedTarget === 'local' ? 'true' : undefined}
                  disabled={bindBusy || picking} onClick={() => setSelectedTarget('local')}
                >
                  <span className="project-launcher-env-icon" aria-hidden="true">
                    <Laptop />
                  </span>
                  <span className="project-launcher-env-text">
                    <strong className="dialog-row-title" title={machineTitle}>{machineTitle}</strong>
                  </span>
                </button>

                <span className="project-launcher-rail-label">远程主机</span>
                {hosts === null ? (
                  <div className="project-launcher-rail-muted">读取中…</div>
                ) : (
                  <div className="project-launcher-rail-hosts">
                    {hosts.map((host) => {
                      const active = selectedTarget === host.id;
                      const status = host.lastStatus === 'reachable' && host.lastLatencyMs !== null
                        ? `${host.lastLatencyMs}ms` : hostStatusLabel(host.lastStatus);
                      const details = `${host.host} · ${status}`;
                      return (
                        <button
                          key={host.id}
                          type="button"
                          className={`project-launcher-env-row dialog-list-row${active ? ' is-selected' : ''}`}
                          title={`${host.name} · ${details}`}
                          aria-current={active ? 'true' : undefined}
                          disabled={bindBusy || picking} onClick={() => setSelectedTarget(host.id)}
                        >
                          <span className={`remote-status-dot is-${host.lastStatus}`} aria-hidden="true" />
                          <span className="project-launcher-env-text">
                            <strong className="dialog-row-title">{host.name}</strong>
                            <span className="dialog-row-meta">{status}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
                <button
                  type="button"
                  className="project-launcher-rail-action dialog-text-action"
                  onClick={() => setAddHostOpen(true)}
                >
                  <Plus aria-hidden="true" />
                  <span>添加远程主机</span>
                </button>
              </div>

              <div className="project-launcher-rail-foot">
                <button
                  type="button"
                  aria-label="导入 SSH 配置" title="导入 SSH 配置"
                  className="project-launcher-rail-action dialog-text-action"
                  onClick={() => setImportOpen(true)}
                >
                  <FileDown aria-hidden="true" />
                  <span>导入 SSH 配置</span>
                </button>
                <button
                  type="button"
                  aria-label="主机管理中心" title="主机管理中心"
                  className="project-launcher-rail-action dialog-text-action"
                  onClick={() => {
                    void dismiss(() => {
                      onClose();
                      onManageRemoteHosts();
                    });
                  }}
                >
                  <ArrowUpRight aria-hidden="true" />
                  <span>主机管理中心</span>
                </button>
              </div>
            </aside>}

            <section className="project-launcher-stage" aria-label="项目操作区">
              <div className="project-launcher-stage-body" key={selectedTarget}>
                {!selectedHost ? (
                  <>
                    {editing ? <ProjectCoverPicker value={cover} onChange={setCover} /> : (
                      <div className="project-launcher-stage-identity">
                        {!workspaces.length && <svg className="project-launcher-empty-art" viewBox="0 0 160 96" fill="none" aria-hidden="true">
                          <path d="M4 67q21 5 26-17m100-8q16 0 24-19" stroke="currentColor" strokeDasharray="3 4" opacity=".45" />
                          <g transform="rotate(-7 80 48)">
                            <path d="M36 73V26q0-6 6-6h25l9 9h40q6 0 6 6v38Z" fill="currentColor" opacity=".55" />
                            <rect x="48" y="23" width="64" height="43" rx="4" fill="var(--dialog-surface)" stroke="currentColor" strokeWidth="2" transform="rotate(10 80 45)" />
                            <path d="M36 73l6-27q1-5 6-5h77q5 0 4 5l-6 27q-1 6-7 6H42q-7 0-6-6Z" fill="currentColor" />
                            <path d="M75 60h14m-7-7v14" stroke="var(--dialog-surface)" strokeLinecap="round" strokeWidth="3" />
                          </g>
                          <path d="M17 27h10m-5-5v10m109 42h8m-4-4v8" stroke="var(--warning)" strokeWidth="2.5" strokeLinecap="round" />
                        </svg>}
                        <div className="project-launcher-stage-title-row"><h3>打开本机文件夹</h3></div>
                        <p className="project-launcher-stage-sub">选择工作目录，在项目中开始对话。</p>
                      </div>
                    )}
                    {!editing && workspaces.length > 0 && (
                      <div className="project-launcher-group">
                        <div className="project-launcher-group-head">
                          <span>打开已有项目</span><span>{workspaces.length}</span>
                        </div>
                        <div className="project-launcher-rows">
                          {workspaces.map(item => (
                            <button type="button" key={item.cwd} className="project-launcher-row dialog-list-row" title={item.cwd}
                              disabled={picking} onClick={() => void dismiss(() => { onClose(); onSelectLocalWorkspace(item.cwd); })}>
                              {covers.has(item.cwd) && <img src={covers.get(item.cwd)?.src} alt="" draggable={false} />}
                              <span className="project-launcher-row-name dialog-row-title">{item.name}</span>
                              {item.cwd === activeWorkspace && <span className="project-launcher-row-badge">当前</span>}
                              <span className="project-launcher-row-path dialog-row-meta">{compactWorkspaceParent(item.cwd, item.name, workspaces)}</span>
                              <ChevronRight aria-hidden="true" />
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <div className="project-launcher-stage-identity">
                      <div className="project-launcher-stage-title-row">
                        <span className={`remote-status-dot is-${selectedHost.lastStatus}`} aria-hidden="true" />
                        <h3>{selectedHost.name}</h3>
                        <span className={`remote-risk-badge is-${selectedHost.riskTier}`}>
                          {riskTierLabel(selectedHost.riskTier)}
                        </span>
                        {selectedHost.lastStatus === 'reachable' && selectedHost.lastLatencyMs !== null && (
                          <span className="remote-host-latency">延迟 {selectedHost.lastLatencyMs} ms</span>
                        )}
                      </div>
                      <p className="project-launcher-stage-sub is-mono">
                        <code>{formatHostEndpoint(selectedHost)}</code>
                        {selectedHostHardware && <span>{selectedHostHardware}</span>}
                      </p>
                    </div>
                    <div className="field-frame project-launcher-path-bar">
                      <FolderOpen className="project-launcher-path-icon" aria-hidden="true" />
                      <input aria-label="服务器目录路径"
                        type="text"
                        placeholder="输入服务器目录路径，例如 /data/project"
                        value={remotePath}
                        onChange={(event) => {
                          setRemotePath(event.target.value);
                        }}
                        onKeyDown={(event) => {
                          if (isComposingKey(event.nativeEvent)) return;
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            void handleOpenRemotePath();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="project-launcher-path-submit primary-button"
                        disabled={bindBusy || !remotePath.trim()}
                        onClick={() => { void handleOpenRemotePath(); }}
                      >
                        <span>{bindBusy ? '打开中…' : '打开目录'}</span>
                        <CornerDownLeft aria-hidden="true" />
                      </button>
                    </div>

                    {/* Quick Remote Actions Row */}
                    <div className="project-launcher-remote-bar">
                      <button
                        type="button"
                        className="project-launcher-quick-btn dialog-text-action"
                        onClick={() => {
                          void dismiss(() => {
                            onClose();
                            onOpenRemoteTerminal(selectedHost);
                          });
                        }}
                      >
                        <TerminalIcon aria-hidden="true" />
                        <span>打开远程终端</span>
                      </button>

                      {selectedHostClis.length > 0 && (
                        <div className="project-launcher-cli-strip" aria-label="已检测到工具">
                          {selectedHostClis.map((cli) => (
                            <span key={cli.name} className="project-launcher-cli-dot-tag">
                              {cliDisplayMeta(cli.name).label}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Saved Remote Folders */}
                    <div className="project-launcher-group">
                      <div className="project-launcher-group-head">
                        <span>已保存的远程文件夹</span>
                        {hostWorkspaces && <span>{hostWorkspaces.length}</span>}
                      </div>

                      {hostWorkspaces === null ? (
                        <LoadingState variant="section">正在读取远程目录…</LoadingState>
                      ) : hostWorkspaces.length === 0 ? (
                        <p className="project-launcher-quiet-note">
                          在上方输入目录回车即可打开。
                        </p>
                      ) : (
                        <div className="project-launcher-rows">
                          {hostWorkspaces.map((ws) => (
                            <button
                              key={ws.id}
                              type="button"
                              className="project-launcher-row dialog-list-row" title={ws.remotePath}
                              onClick={() => {
                                void dismiss(() => {
                                  onClose();
                                  onOpenRemoteWorkspace(ws);
                                });
                              }}
                            >
                              <FolderOpen className="project-launcher-row-icon" aria-hidden="true" />
                              <span className="project-launcher-row-main">
                                <span className="project-launcher-row-name dialog-row-title">{ws.name}</span>
                              </span>
                              <span className="project-launcher-row-path dialog-row-meta">{ws.remotePath}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
              {!selectedHost && <footer className="project-launcher-footer dialog-frame-footer">
                <button type="button" className="secondary-button" onClick={closeModal} disabled={picking}>取消</button>
                <button type="button" className="primary-button project-launcher-primary-strip"
                  disabled={picking || (editing && cover === covers.get(editing.cwd))} onClick={() => void submitLocal()}>
                  {!editing && <FolderPlus aria-hidden="true" />}
                  {editing ? '保存配图' : picking ? '选择中…' : '选择文件夹并添加'}
                </button>
              </footer>}
            </section>
          </div>
        </div>
      </dialog>

      {addHostOpen && (
        <Suspense fallback={null}>
          <RemoteHostEditor
            hosts={hosts || []}
            platform={platform}
            onClose={() => setAddHostOpen(false)}
            onSaved={(saved, shouldProbe) => {
              setAddHostOpen(false);
              setHosts((prev) => (prev ? [...prev, saved] : [saved]));
              setSelectedTarget(saved.id);
              toast(`已添加主机 ${saved.name}`, 'success');
              if (shouldProbe) {
                void window.piApi.remoteHostProbe({ id: saved.id }).then((res) => {
                  if (res.host) {
                    setHosts((prev) => (prev ? prev.map((item) => (item.id === res.host!.id ? res.host! : item)) : prev));
                  }
                }).catch(() => { /* ignore background probe errors */ });
              }
            }}
          />
        </Suspense>
      )}

      {importOpen && (
        <Suspense fallback={null}>
          <SshConfigImportDialog
            onClose={() => setImportOpen(false)}
            onImported={({ imported, skipped }) => {
              setImportOpen(false);
              void loadHosts();
              if (imported[0]) setSelectedTarget(imported[0].id);
              toast(
                skipped > 0
                  ? `已导入 ${imported.length} 台主机，跳过 ${skipped} 项重复条目`
                  : `已导入 ${imported.length} 台主机`,
                'success',
              );
            }}
          />
        </Suspense>
      )}
    </>
  );
}
