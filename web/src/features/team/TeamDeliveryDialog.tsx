import { useEffect, useId, useRef, useState } from 'react';
import { guardDecisionClick } from '../../shared/lib/decision-click';
import { errorText } from '../../shared/lib/error-text';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { Accordion } from '../../shared/ui/Accordion';
import { DetailDialog, DetailHeader } from '../../shared/ui/DetailDialog';
import type { TeamDeliveryBatch, TeamDeliveryDraft, TeamDeliveryPreview } from '../../types/team';
import './styles/team-delivery-dialog.css';

type Props = {
  roomId: string;
  initialDraft: TeamDeliveryDraft;
  onClose: (draft: TeamDeliveryDraft) => void;
  onManual: (draft: TeamDeliveryDraft) => void;
  onStarted: (batch: TeamDeliveryBatch) => void;
};

const roleLabels = new Map([
  ['lead', '项目经理'], ['worker', '实现者'], ['researcher', '研究员'], ['reviewer', '独立审查员'],
]);

function dismissPreview(roomId: string, requestId: string) {
  // A closed window may already have lost its bridge. Previews never start work.
  void window.piApi.teamDeliveryDismiss(roomId, requestId).catch(() => {});
}

export function TeamDeliveryConfirmation({ preview, busy, onClose, onEdit, onAuthorize }: {
  preview: TeamDeliveryPreview;
  busy: boolean;
  onClose: () => void;
  onEdit: () => void;
  onAuthorize: (close: () => void) => void;
}) {
  const title = '确认本批自动交付';
  return <DetailDialog size="sm" label={title} className="team-delivery-preview" onClose={onClose} dismissable={!busy}>
    {close => <>
      <DetailHeader title={title} onClose={close} closeDisabled={busy} />
      <div className="detail-body">
        <p>系统将自动派发，验证和审查通过后直接合入本地分支，不再逐项确认。</p>
        <p>授权仅对本批有效，不会推送、创建 PR 或发布。</p>
        {!!preview.reworkLimit && <p>项目经理验收不通过或成员未正确提交时，本批最多自动退回 {preview.reworkLimit} 次，会产生额外模型用量。</p>}
        <dl className="detail-list">
          <div><dt>本批目标</dt><dd>{preview.goal}</dd></div>
          <div><dt>修改范围</dt><dd><code>{preview.scope}</code>{preview.scope === '.' && '（整个仓库）'}</dd></div>
          <div><dt>验收标准</dt><dd>{preview.acceptanceCriteria}</dd></div>
          {!!preview.materials?.length && <div>
            <dt>本次材料</dt>
            <dd><Accordion compact longContent summary="查看原文" badge={preview.materials.length}>
              <ol>{preview.materials.map(item => <li key={item.eventId}>{item.text}</li>)}</ol>
            </Accordion></dd>
          </div>}
          <div><dt>本地分支</dt><dd><code>{preview.branch}</code></dd></div>
          <div><dt>起始提交</dt><dd><code>{preview.head}</code></dd></div>
          <div><dt>验收命令</dt><dd><code>{preview.verifyCommand}</code></dd></div>
          {preview.roles.map(role => <div key={role.id}>
            <dt>{roleLabels.get(role.roleKind) || role.roleKind}</dt>
            <dd><bdi>{role.name}</bdi>
              {preview.roles.some(other => other.id !== role.id && other.name === role.name) && <code> ({role.id})</code>}
              <span> · {role.model || '默认模型'}</span>
            </dd>
          </div>)}
        </dl>
      </div>
      <footer className="detail-footer">
        <button type="button" className="secondary-button" disabled={busy} onClick={onEdit}>返回修改</button>
        <button type="button" className="secondary-button" disabled={busy} onClick={close}>取消</button>
        <button type="button" className="primary-button" aria-live="polite" disabled={busy}
          onClickCapture={guardDecisionClick} onClick={() => onAuthorize(close)}>
          {busy ? '正在核对授权…' : '授权并开始本批交付'}
        </button>
      </footer>
    </>}
  </DetailDialog>;
}

export function TeamDeliveryDialog({ roomId, initialDraft, onClose, onManual, onStarted }: Props) {
  const scopeHelp = useId();
  const [draft, setDraft] = useState(initialDraft);
  const [preview, setPreview] = useState<TeamDeliveryPreview>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const started = useRef<TeamDeliveryBatch>();
  const ticket = useRef<{ roomId: string; requestId: string }>();
  const complete = Boolean(draft.goal.trim() && draft.scope.trim() && draft.acceptanceCriteria.trim());

  function discard() {
    const current = ticket.current;
    ticket.current = undefined;
    if (current?.requestId) dismissPreview(current.roomId, current.requestId);
  }
  useEffect(() => discard, [roomId]);

  function edit(patch: Partial<TeamDeliveryDraft>) {
    setDraft(current => ({ ...current, ...patch }));
    setError(null);
  }

  async function preflight() {
    if (submitting.current || !complete) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    const pending = { roomId, requestId: '' };
    ticket.current = pending;
    try {
      const next = await window.piApi.teamDeliveryPreview(roomId, draft);
      if (ticket.current !== pending) return dismissPreview(roomId, next.requestId);
      pending.requestId = next.requestId;
      setPreview(next);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  async function authorize(close: () => void) {
    if (!preview || submitting.current || ticket.current?.requestId !== preview.requestId) return;
    submitting.current = true;
    ticket.current = undefined;
    setBusy(true);
    try {
      started.current = await window.piApi.teamDeliveryStart(roomId, preview.requestId);
      close();
    } catch (cause) {
      // Even an unchanged draft must be reviewed again after a failed confirmation.
      dismissPreview(roomId, preview.requestId);
      setPreview(undefined);
      setError(errorText(cause));
      submitting.current = false;
      setBusy(false);
    }
  }

  if (preview) return <TeamDeliveryConfirmation preview={preview} busy={busy}
    onClose={() => {
      if (started.current) onStarted(started.current);
      else { discard(); onClose(draft); }
    }}
    onEdit={() => { discard(); setPreview(undefined); }} onAuthorize={authorize} />;

  return <SettingsDialog title="自动交付" className="team-delivery-draft"
    description="先检查分支、Bot 和验收命令，确认授权后才会派发任务。"
    loading={false} busy={busy} error={error} unavailable={!complete}
    action="预检本批交付" busyAction="正在预检…" onSubmit={preflight}
    confirmDiscard={false} onClose={() => onClose(draft)}
    footerHint={dismiss => <button type="button" className="dialog-text-action" disabled={busy}
      onClick={() => void dismiss(() => onManual(draft))}>改为普通分工</button>}>
    <div className="settings-form-grid">
      {draft.boardHandoff && <div className="settings-field field-wide">
        <span>预检时会重新核对并展示本次画板材料。</span>
        <button type="button" className="dialog-text-action" disabled={busy}
          onClick={() => edit({ boardHandoff: undefined })}>移除画板材料</button>
      </div>}
      <label className="settings-field field-wide">
        <span>本批目标</span>
        <textarea required rows={3} aria-label="本批目标" value={draft.goal}
          onChange={event => edit({ goal: event.target.value })} />
      </label>
      <label className="settings-field field-wide">
        <span>允许修改的范围</span>
        <textarea required rows={3} aria-label="允许修改的范围" aria-describedby={scopeHelp}
          value={draft.scope} placeholder={'src/components\ntests/components'}
          onChange={event => edit({ scope: event.target.value })} />
        <small id={scopeHelp}>每行填写一个相对仓库根目录的文件或目录。用 <code>.</code> 允许修改整个仓库，不支持通配符。</small>
      </label>
      <label className="settings-field field-wide">
        <span>验收标准</span>
        <textarea required rows={3} aria-label="验收标准" value={draft.acceptanceCriteria}
          onChange={event => edit({ acceptanceCriteria: event.target.value })} />
      </label>
    </div>
  </SettingsDialog>;
}
