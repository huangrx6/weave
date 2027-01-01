import { Fragment, useEffect, useState } from 'react';
import { ShieldCheck, Smartphone } from 'lucide-react';
import { DetailDialog, DetailHeader } from '../../shared/ui/DetailDialog';
import type { RemoteControlPushEvent } from '../../types/remote-control';

type PendingConfirm = Extract<RemoteControlPushEvent, { type: 'pairing.confirmation_required' }>;

function Fingerprint({ value }: { value: string }) {
  // Numeric groups can suppress the normal line break after a hyphen.
  return <code>{value.split('-').map((group, index) =>
    <Fragment key={index}>{index > 0 && <>-<wbr /></>}{group}</Fragment>)}</code>;
}

/**
 * Global mandatory human-confirmation modal for incoming Remote Control pairing requests.
 * Mounted at the app root so pairing confirmation works regardless of which view is open.
 */
export function RemotePairingConfirmModal() {
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(60);
  const [busyAction, setBusyAction] = useState<'allow' | 'deny' | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!window.piApi?.onRemoteControlEvent) return;
    return window.piApi.onRemoteControlEvent((evt) => {
      if (evt.type === 'pairing.confirmation_required') {
        setError('');
        setBusyAction(null);
        setPending(evt);
        setSecondsLeft(Math.max(1, Math.ceil((evt.expiresAt - Date.now()) / 1000)));
      } else if (evt.type === 'pairing.ended') {
        setPending((cur) => (cur && cur.pairingId === evt.pairingId ? null : cur));
      } else if (evt.type === 'device.paired') {
        setPending(null);
      }
    });
  }, []);

  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(() => {
      const left = Math.max(0, Math.ceil((pending.expiresAt - Date.now()) / 1000));
      setSecondsLeft(left);
      if (left <= 0) setPending(null);
    }, 500);
    return () => window.clearInterval(timer);
  }, [pending]);

  if (!pending) return null;

  const busy = busyAction !== null;

  async function decide(decision: 'allow' | 'deny') {
    if (!pending || busy) return;
    const targetPairingId = pending.pairingId;
    if (decision === 'deny') {
      // Close immediately without layout jump; notify main process in background.
      setPending(null);
      setError('');
      setBusyAction(null);
      void window.piApi
        .remoteControlDecidePairing({ pairingId: targetPairingId, decision: 'deny' })
        .catch(() => {});
      return;
    }
    setBusyAction('allow');
    try {
      await window.piApi.remoteControlDecidePairing({
        pairingId: targetPairingId,
        decision: 'allow',
      });
      setError('');
      setPending(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '处理配对确认失败');
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <DetailDialog key={pending.pairingId} size="xs" className="rc-modal-card" label="确认新设备配对"
      dismissable={false} onClose={() => void decide('deny')}>
      <DetailHeader title="确认远程设备配对" icon={<ShieldCheck aria-hidden="true" />}
        closeLabel="拒绝并关闭" closeDisabled={busy} onClose={() => void decide('deny')} />
      <div className="detail-body">
        <p className="rc-modal-desc">此设备请求建立端到端加密连接。请在手机上核对设备名称和两组指纹，完全一致后再允许配对。</p>

        <div className="rc-modal-device">
          <strong><Smartphone aria-hidden="true" /><bdi>{pending.deviceName}</bdi></strong>
          <div><span>平台 {pending.platform}</span><span>设备短 ID <bdi>{pending.deviceIdShort}</bdi></span></div>
        </div>

        <div className="rc-modal-fingerprints">
          <div>
            <span>本机指纹</span>
            <Fingerprint value={pending.hostFingerprint} />
          </div>
          <div>
            <span>请求设备指纹</span>
            <Fingerprint value={pending.deviceFingerprint} />
          </div>
        </div>

        {error && <div className="rc-inline-error" role="alert">{error}</div>}
      </div>
      <footer className="detail-footer">
        <span className="rc-modal-timer dialog-footer-start" role="timer">剩余 {secondsLeft} 秒</span>
        <button type="button" className="settings-outline" disabled={busy} onClick={() => void decide('deny')}>拒绝</button>
        <button type="button" className="settings-save" disabled={busy} onClick={() => void decide('allow')}>
          {busyAction === 'allow' ? '正在激活加密路由…' : '允许配对'}
        </button>
      </footer>
    </DetailDialog>
  );
}
