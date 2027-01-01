import assert from 'node:assert/strict';
import test from 'node:test';
import {
  answerPassages, compareKey, readerOffsets, readerPair, readerRanges, visibleSources,
} from '../../web/src/features/board/compare/compare-reader.ts';
import {
  applyComposition, changeSelection, composeSelection, emptySelection, reconcileSelection, resolveMaterial,
} from '../../web/src/features/board/compare/compare-materials.ts';
import { followUpInput, verifyPreview } from '../../web/src/features/board/space/follow-up.ts';
import { patchCard } from '../../web/src/features/board/space/board-operations.ts';
import { toRef } from '../../web/src/features/board/space/materials.ts';

const scope = { roomId: 'room', boardId: 'board' };
const point = { x: 64, y: 72 };
const snapshot = () => ({
  ...scope, revision: 0, sourceRevision: 1, cards: [], groups: [], links: [],
  view: { x: 100, y: -60, zoom: 0.9, direction: 'down', selected: [] },
});
function source(id, text, extra = {}) {
  return {
    roomId: scope.roomId, sourceId: id, versionId: 'v1', title: id, kind: 'answer', status: 'complete',
    author: '开发', memberId: 'member-' + id, batchId: 'b1', excerpt: '不能拿摘要代替原文',
    blocks: [{ id: 'response', role: 'answer', text }], ...extra,
  };
}
const a = source('a', '方案一。左侧分类始终可见。', { latestVersionId: 'v2' });
const b = source('b', '每行显示四列，按宽度调整。');
const newer = source('a', '用户还没选用的新方案', { versionId: 'v2' });
const note = source('n', '笔记本宽度 1024 像素，卡片不能小于 200 像素。', { kind: 'note' });
const sources = [a, b, newer, note];
const range = (start, end, blockId = 'response') => ({ blockId, start, end });
const excerpt = (body, ...ranges) => ({ ...toRef(body), ranges });
const left = excerpt(a, range(4, 12));
const right = excerpt(b, range(0, 6));

test('在宽窗固定旧版本、切换右侧及交换左右，窄窗只切可见项，其他空间和重复版本不入列', () => {
  const original = [a, { ...b, roomId: 'other' }, b, newer, a, note];
  const pair = readerPair(original);
  assert.deepEqual(pair.candidates, [b, newer, note]);
  assert.deepEqual(visibleSources(pair, false), [a, b]);
  assert.deepEqual(visibleSources(pair, true), [a]);
  const switched = readerPair(original, { right: compareKey(newer), active: 'B' });
  assert.deepEqual(visibleSources(switched, true), [newer]);
  assert.deepEqual(visibleSources(switched, false), [a, newer]);
  const swapped = readerPair(original, { left: compareKey(switched.right), right: compareKey(switched.left) });
  assert.deepEqual(visibleSources(swapped, false), [newer, a]);
  assert.deepEqual(swapped.candidates, [a, b, note]);
  assert.deepEqual(visibleSources(readerPair([a], { active: 'B' }), true), [a]);
  assert.deepEqual(visibleSources(readerPair([]), false), []);
});

test('按 LF、UTF-16 和原段落坐标截取第二处相同句子，不能拼入原问题、扩大授权选段或切开代理对', () => {
  const body = source('repeated', '', { blocks: [
    { id: 'question', role: 'question', text: '原问题' },
    { id: 'response', role: 'answer', text: '同句\r\n🌕同句' },
    { id: 'tail', role: 'answer', text: '第三段' },
  ] });
  const ranges = [range(5, 7), range(0, 2, 'tail')];
  assert.deepEqual(answerPassages(body).map(item => item.text), ['同句\n🌕同句', '第三段']);
  assert.deepEqual(readerRanges(body, 5, 10), ranges);
  assert.deepEqual(readerOffsets(body, ranges), { start: 5, end: 10 });
  assert.equal(resolveMaterial([body], excerpt(body, ...ranges)).excerpt, '同句\n第三');
  assert.equal(resolveMaterial([body], toRef(body)), undefined);
  assert.equal(resolveMaterial([body], excerpt(body, range(0, 1, 'question'))), undefined);
  assert.equal(readerOffsets(body, [range(0, 1), range(5, 6)]), undefined);
  for (const [start, end] of [[-1, 2], [3, 4], [4, 7], [7, 8], [5, 12]]) {
    assert.equal(readerRanges(body, start, end), undefined);
  }
  const limited = { ...body, ranges: [range(3, 7)] };
  assert.deepEqual(readerRanges(limited, 2, 4), [range(5, 7)]);
  assert.equal(resolveMaterial([limited], excerpt(body, range(0, 2))), undefined);
  const streaming = { ...b, status: 'running' };
  assert.ok(answerPassages(streaming).length);
  assert.equal(resolveMaterial([streaming], toRef(b)), undefined);
});

test('材料按选择顺序去重、改选、重排、移除和撤销，撤权清除正文入口及可撤销的旧摘录', () => {
  const choose = (state, ref, replace) => changeSelection(state, sources, { type: 'choose', ref, replace });
  const first = choose(emptySelection, left);
  assert.equal(choose(first, left), first);
  const both = choose(first, right);
  const revised = choose(both, newer, 0);
  assert.deepEqual(revised.refs, [toRef(newer), right]);
  assert.deepEqual(changeSelection(revised, sources, { type: 'undo' }), both);
  const swapped = changeSelection(both, sources, { type: 'arrange', refs: [right, left] });
  assert.deepEqual(swapped.refs, [right, left]);
  assert.equal(changeSelection(both, sources, { type: 'arrange', refs: [right, note] }), both);
  const removed = changeSelection(swapped, sources, { type: 'arrange', refs: [right] });
  assert.deepEqual(changeSelection(removed, sources, { type: 'undo' }), swapped);
  const revoked = { ...a, status: 'unavailable', blocks: [] };
  assert.deepEqual(answerPassages(readerPair([a, revoked, b]).left), []);
  assert.equal(resolveMaterial([a, revoked], left), undefined);
  assert.equal(resolveMaterial([revoked, a, newer], toRef(newer)).excerpt, newer.blocks[0].text);
  for (const previous of [swapped, removed]) {
    const clean = reconcileSelection(previous, [revoked, b, newer]);
    assert.deepEqual(clean, { refs: [right], undo: [] });
    assert.deepEqual(changeSelection(clean, sources, { type: 'undo' }), clean);
  }
  assert.throws(() => composeSelection(scope, [revoked, b], [left, right], 'draft'), /失效/);
  const foreign = { ...note, roomId: 'other' };
  assert.throws(() => composeSelection(scope, [foreign], [foreign], 'draft'), /失效/);
});

test('比较差异仅预填一次，追加保留原文、材料顺序、附件和模型，另建笔记不改原稿', () => {
  const doc = snapshot();
  const original = {
    ...point, id: 'existing', kind: 'draft', title: '第三版', model: 'original', text: '先算阈值。',
    materials: [resolveMaterial(sources, note)], attachments: [{ ...note, sourceId: 'attachment', kind: 'file' }],
  };
  doc.cards.push(original);
  const before = structuredClone(doc);
  const input = composeSelection(scope, sources, [right, left], 'draft', original, true);
  const edited = patchCard(doc, original.id, { text: '另一窗口补充的限制' });
  assert.throws(() => applyComposition(edited, input, point, 'other-model'), /草稿已变化/);
  const next = applyComposition(doc, input, point, 'other-model');
  assert.deepEqual(doc, before);
  assert.equal(next.cards.length, 1);
  const [draft] = next.cards;
  assert.deepEqual(draft.materials.map(toRef), [toRef(note), right, left]);
  assert.deepEqual(draft.attachments, original.attachments);
  assert.equal(draft.model, original.model);
  assert.match(draft.text, /^先算阈值。\s+请比较/);
  const again = composeSelection(scope, sources, [right, left], 'draft', draft, true);
  assert.deepEqual(again.materials, draft.materials);
  assert.equal(again.text, draft.text);
  const withNote = applyComposition(next, composeSelection(scope, sources, [left], 'note'), point, 'model');
  assert.equal(withNote.cards.length, 2);
  assert.deepEqual(withNote.cards[0], draft);
  assert.equal(withNote.cards[1].kind, 'note');
  assert.deepEqual(withNote.cards[1].materials.map(toRef), [left]);
  const handoff = composeSelection(scope, sources, [left, newer], 'handoff');
  assert.deepEqual(handoff.materials.map(toRef), [left, toRef(newer)]);
  assert.throws(() => applyComposition(doc, handoff, point, 'model'), /分工草案/);
  for (const patch of [{ hidden: true }, { requestId: 'sent' }, { kind: 'answer' }]) {
    assert.throws(() => composeSelection(scope, sources, [left], 'draft', { ...draft, ...patch }), /草稿/);
  }
});

test('对照两段原文并加入笔记后，只生成发给选定成员的三份引用，不自动提交', () => {
  const initial = snapshot();
  const pair = readerPair(sources);
  const refs = [excerpt(pair.left, ...readerRanges(pair.left, 4, 12)), excerpt(pair.right, ...readerRanges(pair.right, 0, 6))];
  const input = composeSelection(scope, sources, refs, 'draft');
  const doc = applyComposition(initial, input, point, 'reader');
  assert.deepEqual(initial, snapshot());
  assert.equal(doc.cards.length, 1);
  const [draft] = doc.cards;
  assert.deepEqual(draft.materials.map(toRef), [left, right]);
  const withNote = applyComposition(doc, composeSelection(scope, sources, [note], 'draft', draft), point, 'other');
  const edited = patchCard(withNote, draft.id, { text: '请算出四列放不下时的切换条件。' });
  const card = edited.cards[0];
  const request = followUpInput(scope, edited, card, 'designer', card.text);
  assert.deepEqual(request.target, { kind: 'message', roomId: scope.roomId, recipientId: 'designer' });
  assert.deepEqual(request.materials, [left, right, toRef(note)]);
  assert.deepEqual(request.attachments, []);
  const items = request.materials.map(ref => ({ ref, text: resolveMaterial(sources, ref).excerpt }));
  assert.deepEqual(items.map(item => item.text), ['左侧分类始终可见', '每行显示四列', note.blocks[0].text]);
  const preview = { ...request, items, digest: 'preview' };
  verifyPreview(request, preview);
  assert.throws(() => verifyPreview(request, { ...preview, items: items.toReversed() }), /重新预览/);
  assert.equal(card.requestId, undefined);
});
