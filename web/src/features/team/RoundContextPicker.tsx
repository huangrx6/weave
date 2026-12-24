import { useMemo, useState } from 'react';
import { Check, ChevronDown, GitBranch, Search, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { stripMarkdownPreview } from '../../shared/markdown/markdown-preview';
import { useModalDialog } from '../../shared/ui/useModalDialog';
import { readableComposerReferences } from '../conversation/composer/references';
import { MAX_PICKED_TURNS, type projectRounds, type RoundContext } from './thread-rounds';
import { roundSummary, matchRound } from './round-index';
import './styles/round-context.css';

type Props = {
  context: RoundContext;
  transcript: ReturnType<typeof projectRounds>;
  branch: boolean;
  cwd: string;
  onChange: (ids: string[] | null) => void;
  disabled: boolean;
};

// Show exactly what the user chose for an earlier question, independently
// of the draft in the composer. Inspecting a source never changes the selection.
export function RoundHistorySource({ ids, transcript, onLocate }: {
  ids: unknown[];
  transcript: Props['transcript'];
  onLocate: (id: string) => void;
}) {
  if (!ids.length) return <span className="round-history">未带历史</span>;
  const sources = ids.map(id => typeof id === 'string' ? transcript.byId.get(id) : undefined);
  const labels = sources.map(source => source ? '#' + (transcript.rounds.indexOf(source) + 1) : '已移除');
  return <details className="round-history">
    <summary><ChevronDown size={13} aria-hidden />引用 {labels.length <= 3 ? labels.join('、') : labels.length + ' 轮上下文'}</summary>
    <div>
      {sources.map((source, index) => {
        if (!source) return <span key={index}>该轮已移除</span>;
        const label = stripMarkdownPreview(readableComposerReferences(source.prompt)) || '查看本轮';
        return <button key={source.id} type="button" title={label} onClick={() => onLocate(source.id)}>
          <span>{labels[index]}</span> {label}
        </button>;
      })}
    </div>
  </details>;
}

function ContextDialog({ context, transcript, cwd, onChange, onClose, disabled }: Props & { onClose: () => void }) {
  const { dialogRef, onKeyDown, dismiss } = useModalDialog();
  const [draft, setDraft] = useState<string[] | null>(context.manual ? context.ids : null);
  const [search, setSearch] = useState('');
  const selection = new Set(draft ?? context.path);
  const term = search.trim().toLowerCase();
  const index = useMemo(() => transcript.rounds.flatMap((round, i) => round.turnId
    ? [{ id: round.turnId, number: i + 1, entry: roundSummary(round, cwd) }]
    : []).reverse(), [transcript, cwd]);
  const entries = index.flatMap(({id, number, entry}) => {
    const hit = matchRound(entry, number, term);
    if (!hit) return [];
    return [{ id, number, title: entry.title, detail: hit.detail, status: entry.tone === 'answered' ? '' : entry.status }];
  });
  const missing = entries.filter(item => !selection.has(item.id));
  const room = Math.max(0, MAX_PICKED_TURNS - selection.size);
  const tooMany = draft !== null && selection.size > MAX_PICKED_TURNS;
  const close = () => void dismiss(onClose);
  return createPortal(
    <dialog ref={dialogRef} className="round-context-dialog" aria-label="选择上下文" onKeyDown={onKeyDown}
      onCancel={event => { event.preventDefault(); close(); }}>
      <header>
        <GitBranch size={17} /><h2>选择上下文</h2>
        <button type="button" className="icon-button" aria-label="关闭上下文选择" onClick={close}><X size={16} /></button>
      </header>
      <div className="round-context-modes">
        <button type="button" aria-pressed={draft === null} onClick={() => setDraft(null)}>沿当前路径</button>
        <button type="button" aria-pressed={draft !== null && draft.length > 0} onClick={() => setDraft([...(selection.size ? selection : context.path)])}>自选轮次</button>
        <button type="button" aria-pressed={draft?.length === 0} onClick={() => setDraft([])}>不带历史</button>
      </div>
      <div className="round-context-find">
        <Search size={15} />
        <input type="search" autoFocus value={search} onChange={e => setSearch(e.target.value)}
          placeholder="搜索提问、回答、文件或 #轮次" aria-label="搜索轮次" />
        {entries.length > 0 && <button type="button" disabled={missing.length > 0 && room === 0}
          onClick={() => setDraft(missing.length
            ? [...selection, ...missing.slice(0, room).map(e => e.id)]
            : [...selection].filter(id => !entries.some(e => e.id === id)))}>
          {missing.length ? !room ? '已达上限' : missing.length > room ? '选前 ' + room + ' 项' : '全选结果' : '取消选中'}
        </button>}
      </div>
      <div className="round-context-list">
        {!entries.length && <p>没有匹配的轮次</p>}
        {entries.map(({id, number, title, detail, status}) => {
          const checked = selection.has(id);
          return <button type="button" key={id} role="checkbox" aria-checked={checked} disabled={!checked && !room}
            onClick={() => setDraft(checked ? [...selection].filter(x => x !== id) : [...selection, id])}>
            <span className="round-context-check">{checked && <Check size={12} />}</span>
            <span>#{number}</span>
            <span><strong>{title}</strong>{detail && <small>{detail}</small>}</span>
            {status ? <span>{status}</span> : context.path.has(id) && <span>{draft === null ? '当前路径' : '原路径'}</span>}
          </button>;
        })}
      </div>
      <footer>
        <span role="status">{tooMany ? '自选最多 ' + MAX_PICKED_TURNS + ' 轮，请减少选择' :
          draft === null ? '跟随路径 · ' + selection.size + ' 轮' :
          draft.length === 0 ? '下一条消息不带历史' : '仅引用所选 ' + selection.size + ' 轮，按时间排序'}</span>
        <button type="button" onClick={close}>取消</button>
        <button type="button" className="primary-button" disabled={disabled || tooMany}
          onClick={() => { onChange(draft); close(); }}>应用</button>
      </footer>
    </dialog>, document.body);
}

export function RoundContextPicker(props: Props) {
  const [open, setOpen] = useState(false);
  const { context, transcript, branch } = props;
  const index = context.end ? transcript.rounds.indexOf(context.end) + 1 : 0;
  const label = context.stale ? '请重新选择' : context.manual
    ? (context.ids.length ? '自选 ' + context.ids.length + ' 轮' : '不带历史')
    : branch ? '从第 ' + index + ' 轮继续' : '上下文';
  return <div className="round-context-trigger" data-selected={context.manual || branch}>
    <button type="button" onClick={() => setOpen(true)} disabled={props.disabled} title={label + ' · 选择上下文'}
      aria-label={'选择上下文，' + label} aria-haspopup="dialog" aria-expanded={open}>
      <GitBranch size={15} /><span>{label}</span><ChevronDown size={12} />
    </button>
    {context.manual && <button type="button" aria-label="恢复自动上下文" title="恢复自动上下文"
      disabled={props.disabled} onClick={() => props.onChange(null)}><X size={13}/></button>}
    {open && <ContextDialog {...props} onClose={() => setOpen(false)} />}
  </div>;
}
