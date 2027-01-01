import { useState } from 'react';
import { ArrowDown, ArrowUp, Ellipsis, Paperclip, ListTree, ScanText, X } from 'lucide-react';
import { ActionMenu, type MenuAction } from '../../../shared/ui/ActionMenu';
import { HintButton } from '../../../shared/ui/HintButton';
import type { SourceSummary } from './board-contract';
import { materialIssue, materialKey, materialRange } from './materials';
import { sourceDescription } from './source-index';
import './styles/draft.css';

type Props = {
  materials: SourceSummary[];
  label?: string;
  disabled?: boolean;
  onRead: (item: SourceSummary) => void;
  onChange?: (materials: SourceSummary[]) => void;
  onReplace?: (item: SourceSummary) => void;
  upstream?: (item: SourceSummary) => boolean;
  history?: string[];
  onHistory?: (history: string[]) => void;
};

/** The sent card uses the same ordered list, without mutating controls. */
export function BoardMaterials({ materials, label = '本次材料', onRead, onChange, onReplace, upstream, history = [], onHistory, disabled }: Props) {
  const [menu, setMenu] = useState<{ key: string; anchor: HTMLElement }>();
  if (!materials.length) return null;
  const move = (from: number, to: number) => {
    const next = materials.slice();
    next.splice(to, 0, next.splice(from, 1)[0]);
    onChange?.(next);
  };
  const list = <ol className="board-materials" aria-label={label}>
    {materials.map((item, i) => {
      const name = label + '第 ' + (i + 1) + ' 份';
      const key = materialKey(item);
      const unavailable = item.status === 'unavailable';
      const issue = materialIssue(item);
      const range = materialRange(item, item.kind === 'answer' ? '整轮' : '全文');
      const options: MenuAction[] = [];
      if (onReplace && !unavailable) options.push({ label: '改选范围', icon: ScanText, run: () => onReplace(item) });
      const included = history.includes(item.sourceId);
      if (onHistory && !unavailable && (included || upstream?.(item))) options.push({
        label: included ? '仅引用本轮' : '带上这条上文', icon: ListTree,
        run: () => onHistory(included ? history.filter(id => id !== item.sourceId) : [...history, item.sourceId]),
      });
      if (i > 0) options.push({ label: '上移', icon: ArrowUp, run: () => move(i, i - 1) });
      if (i < materials.length - 1) options.push({ label: '下移', icon: ArrowDown, run: () => move(i, i + 1) });
      const open = menu?.key === key && menu.anchor.isConnected && !disabled;
      return <li key={key} data-issue={!!issue} draggable={!!onChange && !disabled && materials.length > 1}
        onDragStart={e => { e.dataTransfer.setData('application/x-weave-reference', key); e.dataTransfer.effectAllowed = 'move'; }}
        onDragOver={e => { if (e.dataTransfer.types.includes('application/x-weave-reference')) e.preventDefault(); }}
        onDrop={e => {
          const source = e.dataTransfer.getData('application/x-weave-reference');
          const from = materials.findIndex(m => materialKey(m) === source);
          if (from < 0 || disabled || !onChange) return;
          e.preventDefault(); e.stopPropagation();
          move(from, i);
        }}>
        <button type="button" className="board-material-open" disabled={unavailable}
          title={unavailable ? undefined : [item.title, sourceDescription(item), range].filter(Boolean).join(' · ')}
          onClick={() => onRead(item)}>
          <span>{label === '附件' ? <Paperclip aria-label="附件" size={13} /> : i + 1}</span>
          <span>{unavailable ? '来源不可用' : [item.memberId && item.author, item.title].filter(Boolean).join(' · ')}</span>
          {!unavailable && <small>{issue || (included ? '含上文' : range)}</small>}
        </button>
        {onChange && <>
          {options.length > 0 && <>
            <HintButton className="icon-button is-compact" aria-label={name + '选项'} disabled={disabled}
              aria-haspopup="menu" aria-expanded={open}
              onClick={e => setMenu(open ? undefined : { key, anchor: e.currentTarget })}><Ellipsis aria-hidden /></HintButton>
            {open && <ActionMenu anchor={menu.anchor} placement="below" align="end"
              items={options} onClose={() => setMenu(undefined)} />}
          </>}
          <HintButton className="icon-button is-compact is-danger-hover" aria-label={'移除' + name}
            disabled={disabled} onClick={() => onChange(materials.filter((_, index) => index !== i))}><X aria-hidden /></HintButton>
        </>}
      </li>;
    })}
  </ol>;
  return onChange ? list : <details className="board-input-history">
    <summary>{label} · {materials.length} 份</summary>
    {list}
  </details>;
}
