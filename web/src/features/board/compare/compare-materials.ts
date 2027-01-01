import type { BoardCard, BoardDocument, BoardScope, SourceBody, SourceRange, SourceRef, SourceSummary } from '../space/board-contract.ts';
import { addDraft, patchCard } from '../space/board-operations.ts';
import { materialKey, toRef, uniqueMaterials } from '../space/materials.ts';
import { sameVersion } from '../space/source-index.ts';
import { visiblePassages } from '../space/source-selection.ts';

export type Composition = {
  kind: 'draft' | 'note' | 'handoff';
  materials: SourceSummary[];
  text: string;
  draftId?: string;
  original?: string;
};

export function selectableRanges(source: SourceBody, ranges?: SourceRange[]) {
  if (!source.sourceId || !source.versionId || source.status !== 'complete') return false;
  const allowed = visiblePassages(source);
  if (!ranges && (source.ranges || allowed.some(block => block.role === 'question'))) return false;
  const parts = ranges ? visiblePassages({ ...source, ranges }) : allowed;
  return parts.some(block => block.text.trim()) && parts.every(part => part.role !== 'question' &&
    allowed.some(block => block.id === part.id && part.offset >= block.offset &&
      part.offset + part.text.length <= block.offset + block.text.length));
}

// Only the host owns bodies. Re-resolve offsets even when restoring a previous
// selection. A history entry cannot reintroduce a revoked excerpt or title.
export function resolveMaterial(sources: SourceBody[], ref: SourceRef): SourceSummary | undefined {
  if (ref.part === 'question' || (ref.part === 'excerpt' && !ref.ranges) ||
      sources.some(body => body.status === 'unavailable' && sameVersion(body, ref))) return;
  const match = sources.find(body => sameVersion(body, ref) &&
    (ref.ranges || toRef(body).part === toRef(ref).part) && selectableRanges(body, ref.ranges));
  if (!match) return;
  const { kind, title, status, author, batch, batchId, memberId, task, turn } = match;
  const excerpt = visiblePassages({ ...match, ranges: ref.ranges }).map(block => block.text).join('\n');
  return { ...toRef(ref), kind, title, status, author, batch, batchId, memberId, task, turn, excerpt };
}

export type Selection = { refs: SourceRef[]; undo: SourceRef[][] };
export const emptySelection: Selection = { refs: [], undo: [] };

export type SelectionChange =
  | { type: 'choose'; ref: SourceRef; replace?: number }
  | { type: 'arrange'; refs: SourceRef[] }
  | { type: 'undo' };

function sameRefs(a: SourceRef[], b: SourceRef[]) {
  return a.length === b.length && a.every((ref, i) => materialKey(ref) === materialKey(b[i]));
}

export function reconcileSelection(state: Selection, sources: SourceBody[]): Selection {
  const seen = new Set<string>();
  const valid = (ref: SourceRef) => {
    const key = materialKey(ref);
    if (seen.has(key)) return true;
    if (!resolveMaterial(sources, ref)) return false;
    seen.add(key);
    return true;
  };
  const refs = state.refs.filter(valid);
  // A revoked replacement must not turn into an undoable removal.
  if (refs.length !== state.refs.length || state.undo.some(row => !row.every(valid))) return { refs, undo: [] };
  return state;
}

export function changeSelection(previous: Selection, sources: SourceBody[], action: SelectionChange): Selection {
  const state = reconcileSelection(previous, sources);
  const refs = [...state.refs];
  switch (action.type) {
    case 'undo':
      return state.undo.length ? { refs: state.undo.at(-1)!, undo: state.undo.slice(0, -1) } : state;
    case 'choose': {
      if (!resolveMaterial(sources, action.ref)) return state;
      const next = toRef(action.ref);
      if (refs.some(ref => materialKey(ref) === materialKey(next))) return state;
      if (action.replace === undefined) refs.push(next);
      else if (refs[action.replace]) refs[action.replace] = next;
      break;
    }
    case 'arrange': {
      const remaining = new Set(refs.map(materialKey));
      if (!action.refs.every(ref => remaining.delete(materialKey(ref)))) return state;
      refs.splice(0, refs.length, ...action.refs.map(toRef));
      break;
    }
  }
  return sameRefs(refs, state.refs) ? state : { refs, undo: [...state.undo.slice(-49), state.refs] };
}

const differencePrompt = '请比较所选材料的差异，指出共识、冲突和需要核实的假设。';

// Open a normal board draft. No execution client belongs to this view.
export function composeSelection(scope: BoardScope, sources: SourceBody[], refs: SourceRef[],
  kind: Composition['kind'], draft?: BoardCard, compare = false): Composition {
  if (!scope.roomId || !scope.boardId || !refs.length) throw new Error('请先选择材料。');
  if (draft && (kind !== 'draft' || draft.kind !== 'draft' || draft.hidden || draft.requestId ||
    [...draft.materials, ...draft.attachments].some(ref => ref.roomId !== scope.roomId || ref.status === 'unavailable' ||
      sources.some(source => source.status === 'unavailable' && sameVersion(source, ref))))) {
    throw new Error('原草稿已变化，请重新选择。');
  }
  const items = refs.map(ref => {
    const item = ref.roomId === scope.roomId && resolveMaterial(sources, ref);
    if (!item) throw new Error('材料已失效，请重新选取。');
    return item;
  });
  const materials = uniqueMaterials([...(draft?.materials || []), ...items]);
  const original = draft?.text || '';
  const text = compare && !original.includes(differencePrompt) ? [original, differencePrompt].filter(Boolean).join('\n\n') : original;
  return { kind, materials, text, ...(draft && { draftId: draft.id, original: draftVersion(draft) }) };
}

function draftVersion(card: BoardCard) {
  return JSON.stringify([card.text, ...card.materials.map(ref => [materialKey(ref), ref.status])]);
}

export function applyComposition(doc: BoardDocument, input: Composition, point: { x: number; y: number }, model: string) {
  if (input.kind === 'handoff') throw new Error('请在分工草案中确认交接。');
  if (!input.draftId) return addDraft(doc, point, model, input.materials, input.kind, input.text);
  const card = doc.cards.find(item => item.id === input.draftId);
  if (input.kind !== 'draft' || !card || card.hidden || card.kind !== 'draft' || card.requestId ||
      draftVersion(card) !== input.original) throw new Error('原草稿已变化，请重新选择。');
  const next = patchCard(doc, card.id, { text: input.text, materials: input.materials });
  return { ...next, view: { ...next.view, selected: [card.id] } };
}
