import type {
  BoardCard, BoardDraft, BoardPreview, SourceRange, SourceRef, SourceSummary,
} from './board-contract.ts';

// Block order belongs to the source version. Only adjacent selections on
// that same block can be coalesced, never sort opaque block identifiers.
export function toRef({ roomId, sourceId, versionId, part, ranges }: SourceRef): SourceRef {
  const ref: SourceRef = { roomId, sourceId, versionId };
  if (!ranges) return part && part !== 'turn' ? { ...ref, part } : ref;
  const parts: SourceRange[] = [];
  for (const { blockId, start, end } of ranges) {
    const last = parts.at(-1);
    if (last && last.blockId === blockId && start === last.end && end > start) {
      last.end = end;
    } else {
      parts.push({ blockId, start, end });
    }
  }
  return { ...ref, ranges: parts };
}

export function materialKey(ref: SourceRef): string {
  return JSON.stringify(toRef(ref));
}

export function materialRange(ref: SourceRef, whole = '全文') {
  return ref.ranges ? '选段' : ref.part === 'question' ? '仅问题' : ref.part === 'answer' ? '仅回答' : whole;
}

export function uniqueMaterials<T extends SourceRef>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  return items.filter(item => {
    const key = materialKey(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// An excerpt can originate at its full card, but a full answer cannot
// originate at an arbitrary excerpt. Only visual edges may use a version
// retained on a card that is now displaying a newer answer.
export function materialOrigins(cards: readonly BoardCard[], includeVersions = false) {
  const origins = new Map<string, string>();
  const retained = new Map<string, string>();
  for (const card of cards) {
    if (card.hidden || !card.source || card.kind === 'draft') continue;
    origins.set(materialKey(card.source), card.id);
    if (includeVersions) {
      for (const old of card.versions ?? []) {
        if (old.roomId === card.source.roomId && old.sourceId === card.source.sourceId) retained.set(materialKey(old), card.id);
      }
    }
  }
  return (ref: SourceRef) => {
    const exact = materialKey(ref);
    const whole = ref.ranges?.length || ref.part ? materialKey({ ...ref, part: undefined, ranges: undefined }) : exact;
    return origins.get(exact) ?? origins.get(whole) ?? retained.get(exact) ?? retained.get(whole);
  };
}

export function overlappingMaterials(items: readonly SourceRef[]): [number, number][] {
  const pairs: [number, number][] = [];
  items.forEach((b, j) => {
    for (let i = 0; i < j; i++) {
      const a = items[i];
      if (a.roomId !== b.roomId || a.sourceId !== b.sourceId || a.versionId !== b.versionId) continue;
      if ((a.part === 'question' && b.part === 'answer') || (a.part === 'answer' && b.part === 'question')) continue;
      const other = b.ranges;
      if (!a.ranges || !other || a.ranges.some(x => other.some(y =>
        x.blockId === y.blockId && x.start < y.end && y.start < x.end))) pairs.push([i, j]);
    }
  });
  return pairs;
}

export function materialIssue(item: SourceSummary): string | undefined {
  if (item.status === 'failed') return '生成失败';
  if (item.status === 'paused') return '生成已暂停';
  if (item.status === 'stopped') return '已停止生成';
  if (item.status === 'unavailable') return '来源不可用';
  if (item.status === 'unknown') return '结果待确认';
  if (item.status !== 'complete') return '尚未完成';
  if (item.part === 'excerpt' && !item.ranges) return '选段无效';
  if (item.ranges && (!item.ranges.length || item.ranges.some(({ blockId, start, end }, i, all) =>
    !blockId || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start ||
    (i > 0 && blockId === all[i - 1].blockId && start < all[i - 1].end)))) return '选段无效';
}

// Compute the induced graph of *usable selections*. A failed downstream
// answer, manual association, or an unselected sibling cannot hide a leaf.
export function selectMaterials(cards: readonly BoardCard[], endsOnly = false) {
  const skipped: { id: string; title: string; reason: string }[] = [];
  const seen = new Set<string>();
  const usable = cards.filter(({ id, title, kind, hidden, source, text }) => {
    let reason = hidden ? '已移出画板' : kind === 'draft' ? '未发送的草稿'
      : kind === 'note' && !text.trim() ? '空笔记' : !source ? '来源不可用' : materialIssue(source);
    if (!reason && source) {
      const key = materialKey(source);
      if (seen.has(key)) reason = '重复材料';
      seen.add(key);
    }
    if (reason) skipped.push({ id, title, reason });
    return !reason;
  });
  const upstream = new Set<string>();
  if (endsOnly) {
    const origin = materialOrigins(usable);
    for (const card of usable) {
      for (const input of card.materials) {
        const id = origin(input);
        if (id && id !== card.id) upstream.add(id);
      }
    }
  }
  const materials: SourceSummary[] = [];
  for (const { id, title, source } of usable) {
    if (upstream.has(id)) skipped.push({ id, title, reason: '已被选区内其他内容引用' });
    else if (source) materials.push(source);
  }
  return { materials, skipped };
}

export function previewIssue(draft: BoardDraft, preview: BoardPreview): string | undefined {
  if (preview.issue) return preview.issue;
  if (preview.items.some(item => item.issue)) return '请先处理标记的材料或附件。';
  const inputs = [...draft.materials, ...draft.attachments];
  if (!preview.previewId || preview.model !== draft.model || preview.text !== draft.text
    || inputs.length !== preview.items.length || inputs.some((item, i) =>
      materialIssue(item) || materialKey(item) !== materialKey(preview.items[i].ref))) {
    return '预览和草稿不一致，请返回草稿核对后重新预览。';
  }
}
