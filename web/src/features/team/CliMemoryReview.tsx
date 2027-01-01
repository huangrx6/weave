import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { MemoryIcon } from '../../shared/ui/studio-icons';
import { DetailDialog, DetailHeader } from '../../shared/ui/DetailDialog';
import type { CliMemoryPreview, CliMemorySelection } from '../../types/role-memory';
import './styles/cli-memory-review.css';

// undefined sends just the message. null dismisses the review and keeps the draft.
type Decision = CliMemorySelection | undefined | null;

function Review({ preview, finish }: { preview: CliMemoryPreview; finish: (result: Decision) => void }) {
  const [ids, setIds] = useState<string[]>([]);
  const decision = useRef<Decision>(null);
  return <DetailDialog size="sm" label="选择要发给 CLI 的记忆" className="cli-memory-review" onClose={() => finish(decision.current)}>
    {close => <>
      <DetailHeader title="选择要发给 CLI 的记忆" context={`${preview.project} · ${preview.role}`}
        icon={<MemoryIcon aria-hidden />} closeLabel="返回编辑" onClose={close} />
      <div className="detail-body">
        <p>仅勾选的内容会随本条消息发给 <strong>{preview.engine} · {preview.model || '默认模型'}</strong>。
          {preview.customized && '该 CLI 使用了自定义启动配置。'}CLI 和模型服务可能保留这些内容。</p>
        {preview.items.map(item => <label key={item.id} className="dialog-list-row">
          <input type="checkbox" checked={ids.includes(item.id)}
            onChange={event => setIds(event.target.checked ? [...ids, item.id] : ids.filter(id => id !== item.id))} />
          <small className="dialog-row-meta">{item.shared ? '团队共识' : '项目经验'}</small>
          <span>{item.text}</span>
        </label>)}
      </div>
      <footer className="detail-footer">
        <button type="button" className="secondary-button" onClick={() => { decision.current = undefined; close(); }}>仅发送消息</button>
        <button type="button" className="primary-button" disabled={!ids.length}
          onClick={() => { decision.current = { ticket: preview.ticket, ids }; close(); }}>
          {ids.length ? '附带 ' + ids.length + ' 条并发送' : '附带记忆并发送'}
        </button>
      </footer>
    </>}
  </DetailDialog>;
}

export function useCliMemoryReview(threadId?: string) {
  const [preview, setPreview] = useState<CliMemoryPreview>();
  const pending = useRef<((result: Decision) => void) | null>(null);
  useLayoutEffect(() => {
    setPreview(undefined);
    return () => {
      pending.current?.(null);
      pending.current = null;
    };
  }, [threadId]);
  const finish = useCallback((result: Decision) => {
    pending.current?.(result);
    pending.current = null;
    setPreview(undefined);
  }, []);
  const review = useCallback((text: string) => new Promise<Decision>(resolve => {
    if (pending.current) return resolve(null);
    if (!threadId || !window.piApi.teamMemoryPreview) return resolve(undefined);
    pending.current = resolve;
    window.piApi.teamMemoryPreview(threadId, text).then(next => {
      if (pending.current !== resolve) return;
      if (next?.items.length) setPreview(next);
      else finish(undefined);
    }, () => {
      // A failed lookup must not block an ordinary send or attach any reference.
      if (pending.current === resolve) finish(undefined);
    });
  }), [finish, threadId]);
  return { review, dialog: preview && <Review preview={preview} finish={finish} /> };
}
