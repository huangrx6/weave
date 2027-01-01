import { useLayoutEffect, useState } from 'react';
import { Undo2 } from 'lucide-react';
import { Select } from '../../../shared/ui/Select';
import type { BoardCard, BoardScope, SourceBody, SourceRef } from '../space/board-contract';
import { BoardMaterials } from '../space/BoardMaterials';
import { materialKey, toRef } from '../space/materials';
import { sameVersion } from '../space/source-index';
import { CompareReader } from './CompareReader';
import {
  changeSelection, composeSelection, emptySelection, reconcileSelection, resolveMaterial,
  type Composition, type SelectionChange,
} from './compare-materials';
import './styles/board-compare.css';

type Props = {
  scope: BoardScope;
  /** Approved versions only. Keep an old version here while it is still a candidate. */
  sources: SourceBody[];
  /** Additional authorized versions still referenced after an explicit switch. */
  retained?: SourceBody[];
  initialRef?: SourceRef;
  drafts?: BoardCard[];
  onCompose?: (input: Composition) => void;
  allowHandoff?: boolean;
  onExit: () => void;
  onOpenSource?: (ref: SourceRef) => void;
  onLatest?: (ref: SourceRef) => void;
};

export function BoardCompare(props: Props) {
  return <Comparison key={JSON.stringify([props.scope.roomId, props.scope.boardId])} {...props} />;
}

function Comparison({ scope, sources, retained = [], drafts = [], onCompose, allowHandoff, ...reader }: Props) {
  const [selection, setSelection] = useState(emptySelection);
  const [replace, setReplace] = useState<string>();
  const [reveal, setReveal] = useState<{ ref: SourceRef }>();
  const [draftId, setDraftId] = useState('');
  const [notice, setNotice] = useState('');
  const local = (body: SourceBody) => !!scope.roomId && !!scope.boardId && body.roomId === scope.roomId;
  const candidates = sources.filter(local);
  const available = [...candidates, ...retained.filter(local)];
  const revoked = available.filter(item => item.status === 'unavailable');
  const readable = available.filter(item => !revoked.some(source => sameVersion(source, item)));
  const current = reconcileSelection(selection, readable);
  const items = current.refs.map(ref => resolveMaterial(readable, ref)!);
  const index = items.findIndex(item => materialKey(item) === replace);
  const targets = drafts.filter(card => card.kind === 'draft' && !card.hidden && !card.requestId &&
    [...card.materials, ...card.attachments].every(ref => ref.roomId === scope.roomId && ref.status !== 'unavailable' &&
      !revoked.some(source => sameVersion(source, ref))));
  const target = targets.find(card => card.id === draftId);

  useLayoutEffect(() => {
    if (current !== selection) {
      setSelection(current);
      setNotice('来源或可见范围已变化，已清除失效的摘录。');
      setReplace(undefined);
      setReveal(undefined);
    }
  }, [current, selection]);

  function change(action: SelectionChange) {
    const next = changeSelection(current, readable, action);
    setNotice(action.type === 'choose' && next === current ? '材料已在清单中，或当前范围不可用。' : '');
    setSelection(next);
    setReplace(undefined);
  }

  function compose(kind: Composition['kind'], compare = false) {
    if (!onCompose) return;
    try {
      if (kind === 'draft' && draftId && !target) throw new Error('请重新选择草稿。');
      onCompose(composeSelection(scope, readable, current.refs, kind, kind === 'draft' ? target : undefined, compare));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '打开草稿失败，请重试。');
    }
  }

  return <div className="board-compare">
    <CompareReader {...reader} readOnly={!onCompose} reveal={reveal}
      sources={available.map(item => revoked.find(source => sameVersion(source, item)) || item)}
      onChoose={ref => change({ type: 'choose', ref, replace: index >= 0 ? index : undefined })} />
    {onCompose && (items.length > 0 || current.undo.length > 0 || notice) &&
      <div className="board-compare-inputs">
        <BoardMaterials materials={items} onRead={item => setReveal({ ref: toRef(item) })}
          onReplace={item => { setReplace(materialKey(item)); setReveal({ ref: toRef(item) }); }}
          onChange={next => change({ type: 'arrange', refs: next })} />
        {notice && <span role="status">{notice}</span>}
        {index >= 0 && <div className="board-compare-tools" role="status">
          重新选取材料，替换第 {index + 1} 份
          <button type="button" className="text-button" onClick={() => setReplace(undefined)}>取消改选</button>
        </div>}
        <div className="board-compare-tools">
          <button type="button" className="secondary-button is-compact" disabled={!current.undo.length}
            onClick={() => change({ type: 'undo' })}><Undo2 aria-hidden />撤销</button>
          {items.length > 0 && <>
            <button type="button" className="secondary-button is-compact"
              onClick={() => compose('note')}>新建笔记</button>
            {allowHandoff && <button type="button" className="secondary-button is-compact"
              onClick={() => compose('handoff')}>交给团队</button>}
            {(targets.length > 0 || draftId) && <Select label="追加到草稿" value={draftId}
              options={[{ value: '', label: '新问题' }, ...targets.map(card => ({ value: card.id, label: card.title }))]}
              onChange={setDraftId} />}
            {items.length >= 2 && <button type="button" className="secondary-button is-compact"
              onClick={() => compose('draft', true)}>比较差异</button>}
            <button type="button" className="primary-button is-compact"
              onClick={() => compose('draft')}>一起提问</button>
          </>}
        </div>
      </div>}
  </div>;
}
