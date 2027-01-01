import { normalizeComposerText } from '../../conversation/composer/references';
import { VersionLabel } from '../reader/VersionLabel';
import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronRight, Workflow } from 'lucide-react';
import { errorText } from '../../../shared/lib/error-text';
import { isComposingKey } from '../../../shared/lib/keyboard-navigation';
import { Select } from '../../../shared/ui/Select';
import { TeamRichComposer, type TeamComposerSubmitPayload, type TeamRichComposerHandle } from '../../team/TeamRichComposer';
import { BoardMaterials } from './BoardMaterials';
import type { BoardCard, BoardPreview, FollowUpPreview } from './board-contract';
import type { SpaceActions } from './SpaceCard';
import { materialRange } from './materials';
import { conversationPaths, expandContext, followUpInput, verifyPreview } from './follow-up';
import './styles/draft.css';

type Preview = { data: FollowUpPreview; payload: TeamComposerSubmitPayload; duplicates: number; signature: string };
export function BoardDraftEditor({ draft, actions, accessRevision }: {
  draft: BoardCard; actions: SpaceActions; accessRevision: number;
}) {
  const { session, host } = actions;
  const { client, recipients } = host;
  const { doc, readOnly } = session.snapshot();
  const paths = conversationPaths(doc);
  const recipientId = draft.recipientId || paths.recipient(draft.materials[0]) || session.scope.roomId;
  const recipient = recipients.find(person => person.id === recipientId);
  const [preview, setPreview] = useState<Preview>();
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState('');
  const editor = useRef<TeamRichComposerHandle>(null);
  const review = useRef<HTMLElement>(null);
  const choosing = actions.context?.choosing;
  const disabled = pending || readOnly;
  const signature = JSON.stringify([recipientId, accessRevision, draft.text, draft.materials, draft.includeHistory, draft.attachments]);
  const generation = useRef(0);
  useLayoutEffect(() => {
    setPreview(undefined);
    setError('');
    return () => { generation.current++; };
  }, [signature]);
  useLayoutEffect(() => {
    if (preview) review.current?.focus({ preventScroll: true });
    else if (!choosing) editor.current?.focus();
  }, [preview, choosing]);

  async function submit(payload: TeamComposerSubmitPayload, inspect: boolean, checked?: Preview) {
    if (lock.current || !recipient || readOnly) return false;
    const ticket = generation.current;
    lock.current = true;
    setPending(true); setError('');
    try {
      await session.flush();
      if (ticket !== generation.current) return false;
      const current = session.snapshot();
      const saved = current.doc.cards.find(c => c.id === draft.id);
      if (!saved || current.error || current.readOnly || current.accessRevision !== accessRevision || checked && checked.signature !== signature)
        throw Error(current.error || '草稿有变化，请重新预览。');
      const input = followUpInput(session.scope, current.doc, saved, recipientId, payload.text);
      const data = checked?.data ?? await client.previewFollowUp(input);
      verifyPreview(input, data);
      if (ticket !== generation.current) return false;
      if (inspect) {
        setPreview({ data, payload, duplicates: expandContext(current.doc, saved).duplicates, signature });
        return false;
      }
      const prepared = await client.prepareHandoff({ ...input, operationId: crypto.randomUUID(), previewDigest: data.digest });
      if (ticket !== generation.current) return false;
      if (!prepared.handoffId || prepared.digest !== data.digest || prepared.target.recipientId !== recipientId ||
        prepared.target.roomId !== session.scope.roomId || session.snapshot().accessRevision !== accessRevision) {
        throw Error('引用内容已变化，请重新预览。');
      }
      await window.piApi.teamThreadSend(recipientId, {
        content: input.text, requestId: draft.id, referencedFiles: payload.referencedFiles, images: payload.images,
        ...(recipientId !== session.scope.roomId && { expectedRoomTaskId: null }),
        boardHandoff: { boardId: session.scope.boardId, handoffId: prepared.handoffId, digest: prepared.digest },
      });
      await session.refresh();
      actions.sent(draft.id);
      return true;
    } catch (cause) {
      if (ticket === generation.current) setError(errorText(cause));
      return false;
    } finally { lock.current = false; setPending(false); }
  }
  const alert = (!recipient ? '接收人已不可用，请重新选择。' : error) || undefined;
  return <>
    <div className="board-message" hidden={!!preview}>
      <div className="board-recipient">你 <ArrowRight size={14} aria-hidden />
        <Select label="接收人" placeholder="选择接收人" value={recipientId} disabled={disabled}
          options={recipients.map(p => ({ value: p.id, label: p.name }))}
          onChange={id => actions.patch(draft.id, { recipientId: id })} />
      </div>
      {!!(draft.materials.length || draft.attachments.length) && <div className="board-draft-context">
        <BoardMaterials label="上下文" materials={draft.materials} disabled={disabled} onRead={actions.read}
          upstream={item => !!paths.previous(item)} history={draft.includeHistory}
          onHistory={includeHistory => actions.patch(draft.id, { includeHistory }, true)}
          onChange={materials => actions.patch(draft.id, { materials }, true)} />
        <BoardMaterials label="附件" materials={draft.attachments} disabled={disabled} onRead={actions.read}
          onChange={attachments => actions.patch(draft.id, { attachments })} />
      </div>}
      <TeamRichComposer ref={editor} scope={'board:' + draft.id} cwd={host.cwd} value={draft.text}
        onChange={(text, reason) => { if (!reason) actions.patch(draft.id, { text: normalizeComposerText(text) }); }} ariaLabel="问题"
        placeholder={'问' + (recipient?.name || '智能体') + '…'} className="board-draft" showDictation={false}
        disabled={disabled} submitting={pending} canSubmit={!!recipient} submitAriaLabel="发送问题"
        onPreview={payload => void submit(payload, true)} onSubmit={payload => submit(payload, false)}
        statusRow={alert && <div role="alert">{alert}</div>}
        tools={<button type="button" className="weave-composer-tool-btn" disabled={disabled}
          aria-pressed={!!choosing} aria-label={choosing ? '完成选择' : '选择上下文'}
          onClick={() => actions.context?.choose(draft.id)}>
          {choosing ? <Check size={16} aria-hidden /> : <Workflow size={16} aria-hidden />}
          {choosing ? '完成选择' : '上下文'}
        </button>} />
    </div>
    {preview && <section className="ws-confirm" aria-label="发送预览" ref={review} tabIndex={-1} onKeyDown={e => {
      if (e.key === 'Escape' && !isComposingKey(e.nativeEvent)) {
        e.preventDefault(); e.stopPropagation();
        if (!pending) setPreview(undefined);
      }
    }}>
      <header><strong>发给{recipient?.name}</strong><span>引用 {preview.data.items.length} 轮</span></header>
      <div className="board-draft-review">
        {!!preview.duplicates && <p>相同的上文仅发送一次，已合并 {preview.duplicates} 项。</p>}
          {preview.data.items.map((item, index) => <details key={index} className="board-preview-item" open={preview.data.items.length === 1}>
            <summary>
              <span>{index + 1}</span>
              <span>
                {item.author && <strong>{item.asker && <>{item.asker} → </>}{item.author}
                  {item.turn && <small>第 {item.turn} 轮</small>}</strong>}
                <span>{item.title}</span>
              </span>
              <ChevronRight aria-hidden />
            </summary>
          <div className="board-preview-text">{item.text}</div>
        </details>)}
        {preview.payload.referencedFiles.map((file, i) => <p key={i}>附件 · {file.name}</p>)}
        {preview.payload.images.map((image, i) => <p key={i}>图片 · {image.alt || i + 1}</p>)}
        <strong>你的问题</strong>
        <div className="board-preview-text">{preview.data.text}</div>
        {alert && <div role="alert">{alert}</div>}
      </div>
      <footer>
        <button type="button" className="secondary-button" disabled={pending} onClick={() => setPreview(undefined)}>返回修改</button>
        <button type="button" className="primary-button" disabled={disabled || !!alert}
          onClick={() => void submit(preview.payload, false, preview)}>{pending ? '发送中' : '确认发送'}</button>
      </footer>
    </section>}
  </>;
}

export function BoardConfirmation({ preview, onSubmit, onClose }: {
  preview: BoardPreview;
  onSubmit: (preview: BoardPreview, keep: boolean) => Promise<void>; onClose: () => void;
}) {
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState('');
  const [keep, setKeep] = useState(false);
  const issue = preview.issue || preview.items.find(item => item.issue)?.issue;
  const count = preview.items.length;
  const card = useRef<HTMLElement>(null);
  useLayoutEffect(() => { card.current?.focus({ preventScroll: true }); }, []);
  const overlaps = preview.overlaps ?? [];
  const blocked = sending || !!issue || !!failure || (!!overlaps.length && !keep);
  const longest = Math.max(0, ...preview.items.map(item => item.text.length));
  async function send() {
    if (blocked) return;
    setSending(true);
    try {
      await onSubmit(preview, !!overlaps.length && keep);
      onClose();
    } catch (err) {
      setFailure(errorText(err));
      setSending(false);
    }
  }
  return <section ref={card} className="ws-confirm" tabIndex={-1} aria-label="确认续写"
    onKeyDown={e => {
      if (e.key !== 'Escape' || isComposingKey(e.nativeEvent)) return;
      e.preventDefault(); e.stopPropagation();
      if (!sending) onClose();
    }}>
      <header><strong>继续生成</strong>
        <span title={preview.model}>{preview.model.split('/').at(-1)}</span>
      </header>
      <div className="board-draft-review">
        <>
          <p>保留已有内容，用原模型发起一次新请求，可能产生额外费用。</p>
          {preview.resumeText && <details><summary>已生成 · {preview.resumeText.length} 字符</summary>
            <div className="board-preview-text">{preview.resumeText}</div>
          </details>}
        </>
        {preview.text && <div className="board-preview-text">{preview.text}</div>}
        {!!preview.items.length && <strong>本次材料 · {count} 份</strong>}
        {preview.items.map(({ ref, title, text, issue: error }, i) => <details key={i} open={!!error || undefined}>
          <summary>
            {i + 1}. {title}
            <small>
              {' · ' + materialRange(ref)} · 版本 <VersionLabel id={ref.versionId} /> · {text.length} 字符
              {issue && text.length === longest && longest > 0 && ' · 最大项'}</small>
          </summary>
          {error && <div role="alert">{error}</div>}
          <div className="board-preview-text">{text}</div>
        </details>)}
        {overlaps.length > 0 && <label>
          <input type="checkbox" checked={keep} disabled={sending} onChange={e => setKeep(e.currentTarget.checked)} />
          第 {overlaps.map(([a, b]) => (a + 1) + ' 和 ' + (b + 1)).join('、')} 项有重叠，仍然同时保留
        </label>}
        {(failure || issue) && <div role="alert">{failure || issue}</div>}
      </div>
      <footer>
        <span title={preview.estimate}>预计 {preview.estimatedTokens.toLocaleString()} tokens</span>
        <button type="button" className="secondary-button" disabled={sending} onClick={onClose}>取消</button>
        <button type="button" className="primary-button" disabled={blocked} onClick={() => void send()}>
          {sending ? '提交中' : '确认续写'}
        </button>
      </footer>
  </section>;
}
