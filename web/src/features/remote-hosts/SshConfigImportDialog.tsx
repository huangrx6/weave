import { useEffect, useState } from 'react';
import { AlertTriangle, FileKey2 } from 'lucide-react';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { errorText } from '../../shared/lib/error-text';
import type { RemoteHost, SshConfigImportCandidate, SshConfigImportPreview } from '../../types/remote-hosts';

export function SshConfigImportDialog({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: (result: { imported: RemoteHost[]; skipped: number }) => void;
}) {
  const [preview, setPreview] = useState<SshConfigImportPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void window.piApi.remoteHostsPreviewSshConfig()
      .then((res) => {
        if (!active) return;
        setPreview(res);
        const initial = new Set<string>();
        for (const item of res.candidates) {
          if (!item.duplicateOfId) {
            initial.add(`${item.alias}|${item.host}|${item.port}`);
          }
        }
        setSelected(initial);
      })
      .catch((cause) => {
        if (active) setError(errorText(cause));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  const keyOf = (item: SshConfigImportCandidate) => `${item.alias}|${item.host}|${item.port}`;

  const toggle = (item: SshConfigImportCandidate) => {
    const key = keyOf(item);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectedCandidates = (preview?.candidates || []).filter((item) => selected.has(keyOf(item)));

  const handleImport = async () => {
    if (selectedCandidates.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const result = await window.piApi.remoteHostsImportSshConfig({ candidates: selectedCandidates });
      onImported(result);
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };

  return (
    <SettingsDialog
      size="sm"
      className="remote-ssh-import-dialog"
      title="导入本机服务器配置"
      description={preview?.candidates.length ? `从 ${preview.configPath} 导入所选 SSH 主机，不会修改原文件。` : undefined}
      action={selectedCandidates.length > 0 ? `导入所选 (${selectedCandidates.length})` : '导入所选'}
      busyAction="正在导入…"
      busy={busy}
      loading={loading}
      unavailable={selectedCandidates.length === 0}
      error={error}
      autoFocusFirstField={false}
      onClose={onClose}
      onSubmit={() => { void handleImport(); }}
    >
      <div className="remote-dialog-stack">
        {preview && !preview.candidates.length && (
          <p className="remote-import-empty" role="status">
            {preview.exists
              ? <>在 <code>{preview.configPath}</code> 中没有找到可导入的主机。通配符规则会自动跳过。</>
              : <>未找到 SSH 配置文件 <code>{preview.configPath}</code>。关闭后可手动添加主机。</>}
          </p>
        )}

        {preview && preview.warnings.length > 0 && (
          <div className="remote-import-warnings" role="note">
            <AlertTriangle aria-hidden="true" />
            <div>
              <strong>导入说明</strong>
              <ul>
                {preview.warnings.map((warning) => <li key={warning}>{warning}</li>)}
              </ul>
            </div>
          </div>
        )}

        {preview && preview.candidates.length > 0 && (
          <div className="remote-import-list">
            {preview.candidates.map((item) => {
              const key = keyOf(item);
              const checked = selected.has(key);
              const disabled = Boolean(item.duplicateOfId);
              return (
                <div key={key} className={`remote-import-row${disabled ? ' is-duplicate' : ''}`}>
                  <label className="remote-import-row-head dialog-list-row" data-overflow-hint>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled}
                      onChange={() => toggle(item)}
                    />
                    <span className="dialog-row-title" data-hint-text>{item.alias}</span>
                    <code className="dialog-row-meta" data-hint-text>{item.username}@{item.host}{item.port === 22 ? '' : `:${item.port}`}</code>
                    {item.privateKeyPath && <span className="remote-import-key">
                      <FileKey2 aria-label="密钥文件" />
                      <span className="dialog-row-meta" data-hint-text>{item.privateKeyPath}</span>
                    </span>}
                    {item.duplicateOfId && <span className="remote-import-duplicate dialog-row-meta" data-hint-text>已添加（{item.duplicateOfName}）</span>}
                  </label>
                  {item.warnings.length > 0 && (
                    <div className="remote-import-row-warnings">
                      {item.warnings.map((warning) => (
                        <span key={warning} className="remote-host-badge is-warning">
                          <AlertTriangle aria-hidden="true" /> {warning}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </SettingsDialog>
  );
}
