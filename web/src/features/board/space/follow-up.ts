import type { BoardDocument, BoardCard, SourceSummary, FollowUpInput, BoardScope, FollowUpPreview } from './board-contract.ts';
import { materialIssue, materialKey, materialOrigins, toRef, uniqueMaterials } from './materials.ts';

// Only actual conversation predecessors can extend scope. A citation, sibling
// assignment or response that happened later never grants further history.
export function conversationPaths(doc: BoardDocument) {
  const cards = new Map(doc.cards.map(c => [c.id, c]));
  const parent = new Map<string, string>();
  for (const edge of doc.history ?? []) {
    if (edge.evidence === 'parent' || (edge.evidence === 'task' && !parent.has(edge.to))) parent.set(edge.to, edge.from);
  }
  const origin = materialOrigins(doc.cards);
  function preceding(card: BoardCard) {
    const id = card.parentId || parent.get(card.id);
    if (id) return id;
    if (card.source?.kind === 'explanation' && card.materials.length) return origin(card.materials[0]);
  }
  function previous(item: SourceSummary) {
    const id = origin(item);
    const card = id && cards.get(id);
    return card ? preceding(card) : undefined;
  }
  function path(item: SourceSummary) {
    const trail: SourceSummary[] = [];
    const seen = new Set([origin(item)]);
    let id = previous(item);
    while (id) {
      const card = cards.get(id);
      if (seen.has(id)) throw Error('这条上文存在循环，请仅引用本轮。');
      if (!card?.source || card.invalidated || card.hidden || materialIssue(card.source)) {
        throw Error('部分上文尚未完成或已不可用，请仅引用本轮。');
      }
      seen.add(id);
      trail.push(card.source);
      id = preceding(card);
    }
    return trail.reverse();
  }
  function recipient(item?: SourceSummary) {
    const seen = new Set<string>();
    while (item && !seen.has(item.sourceId)) {
      if (item.threadId || item.memberId) return item.threadId || item.memberId;
      seen.add(item.sourceId);
      const id = previous(item);
      item = id ? cards.get(id)?.source : undefined;
    }
  }
  return { previous, path, recipient };
}

export function expandContext(doc: BoardDocument, draft: BoardCard) {
  const include = new Set(draft.includeHistory);
  const paths = conversationPaths(doc);
  const ordered = draft.materials.flatMap(item => include.has(item.sourceId) ? [...paths.path(item), item] : [item]);
  const materials = uniqueMaterials(ordered);
  for (const item of [...materials, ...draft.attachments]) {
    const problem = materialIssue(item);
    if (problem) throw Error(item.title + ' · ' + problem);
  }
  return { materials, duplicates: ordered.length - materials.length };
}

export function followUpInput(scope: BoardScope, doc: BoardDocument, draft: BoardCard, recipientId: string, text: string): FollowUpInput {
  if (!recipientId || !text.trim() || draft.kind !== 'draft' || draft.invalidated || draft.hidden || draft.requestId) {
    throw Error('问题已变化，请重新选择。');
  }
  const { materials } = expandContext(doc, draft);
  if ([...materials, ...draft.attachments].some(item => item.roomId !== scope.roomId)) throw Error('材料来自其他工作空间');
  const selected = new Set(materials.map(materialKey));
  const attachments = uniqueMaterials(draft.attachments).filter(ref => !selected.has(materialKey(ref)));
  return { ...scope, target: { roomId: scope.roomId, recipientId, kind: 'message' }, text: text.trim(),
    materials: materials.map(toRef), attachments: attachments.map(toRef),
    followUp: { draftId: draft.id, parentId: draft.parentId } };
}

export function verifyPreview(input: FollowUpInput, result: FollowUpPreview) {
  const refs = [...input.materials, ...input.attachments];
  if (!result.digest || result.text !== input.text || result.target.recipientId !== input.target.recipientId ||
    result.target.roomId !== input.roomId || result.target.kind !== 'message' || result.followUp?.draftId !== input.followUp.draftId ||
    result.followUp.parentId !== input.followUp.parentId || result.items.length !== refs.length ||
    result.items.some((item, i) => materialKey(item.ref) !== materialKey(refs[i]))) throw Error('接收人或引用内容有变化，请重新预览。');
}
