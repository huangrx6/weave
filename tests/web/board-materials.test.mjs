import assert from 'node:assert/strict';
import test from 'node:test';
import { addDraft, patchCard } from '../../web/src/features/board/space/board-operations.ts';
import {
  materialIssue, materialKey, materialOrigins, overlappingMaterials,
  previewIssue, selectMaterials, toRef, uniqueMaterials,
} from '../../web/src/features/board/space/materials.ts';
import { followUpInput } from '../../web/src/features/board/space/follow-up.ts';

function followUp(card) {
  const draft = { id: 'new', kind: 'draft', ...card };
  return followUpInput({ roomId: 'room-a', boardId: 'board' }, { cards: [draft] }, draft, 'recipient', draft.text);
}

const source = (sourceId, extra) => ({
  roomId: 'room-a', sourceId, versionId: 'v1', status: 'complete', title: sourceId, kind: 'answer', excerpt: '', ...extra,
});
const range = (start, end, blockId = 'answer') => ({ blockId, start, end });
const card = (id, materials = []) => ({ id, kind: 'source', source: source(id), title: id, materials });

test('材料只携带空间、来源、版本和选段，按原文块顺序合并相邻范围，保留首次手选顺序', () => {
  const item = source('A', { ranges: [range(3, 6, 'z'), range(6, 8, 'z'), range(2, 5, 'a')], excerpt: '不能直接发送摘要' });
  const same = { ...item, title: '新名称', ranges: [range(3, 8, 'z'), range(2, 5, 'a')] };
  const otherVersion = { ...same, versionId: 'v2' };
  const otherRoom = { ...same, roomId: 'room-b' };
  assert.equal(materialKey(item), materialKey(same));
  assert.notEqual(materialKey(item), materialKey({ ...same, ranges: [...same.ranges].reverse() }));
  assert.deepEqual(uniqueMaterials([item, otherRoom, same, otherVersion]), [item, otherRoom, otherVersion]);
  const file = source('file', { kind: 'file' });
  const payload = followUp({ text: '逐项核对', model: 'model-a', materials: [otherVersion, item, same], attachments: [file, file] });
  assert.deepEqual(payload.materials, [
    { roomId: 'room-a', sourceId: 'A', versionId: 'v2', ranges: same.ranges },
    { roomId: 'room-a', sourceId: 'A', versionId: 'v1', ranges: same.ranges },
  ]);
  assert.deepEqual(payload.attachments, [toRef(file)]);
  item.ranges[0].start++;
  assert.equal(payload.materials[1].ranges[0].start, 3);
});

test('半开区间首尾相接不重叠。重叠选段与全文提示保留方式，错误范围不会退回全文', () => {
  const whole = source('a');
  const question = { ...whole, part: 'question' }, answer = { ...whole, part: 'answer' };
  assert.equal(materialKey(whole), materialKey({ ...whole, part: 'turn' }));
  assert.equal(uniqueMaterials([whole, question, answer]).length, 3);
  assert.deepEqual(overlappingMaterials([question, answer, whole]), [[0, 2], [1, 2]]);
  const part = (...ranges) => ({ ...whole, ranges });
  const inputs = [part(range(0, 4)), part(range(4, 7)), part(range(3, 5)), part(range(2, 3, 'other')), whole,
    { ...whole, roomId: 'room-b', versionId: 'v2' }];
  assert.deepEqual(overlappingMaterials(inputs), [[0, 2], [1, 2], [0, 4], [1, 4], [2, 4], [3, 4]]);
  for (const item of [{ ...whole, part: 'excerpt' }, part(), part(range(-1, 3)), part(range(2, 2)), part(range(1.5, 4)), part(range(1, 4), range(2, 6))]) {
    assert.ok(materialIssue(item));
    assert.notEqual(materialKey(item), materialKey(whole));
  }
});

test('优先找同范围摆放，其次找同版全文。历史版本仅供定位，不能替代新的取材选择', () => {
  const original = card('original');
  const excerpt = { ...original.source, ranges: [range(1, 4)] };
  const placement = { ...original, id: 'part', source: excerpt };
  const updated = { ...original, id: 'next', source: source('original', { versionId: 'v2' }), versions: [original.source] };
  assert.equal(materialOrigins([placement, original])(excerpt), 'part');
  assert.equal(materialOrigins([original, { ...placement, hidden: true }])(excerpt), 'original');
  assert.equal(materialOrigins([placement])(original.source), undefined);
  assert.equal(materialOrigins([updated])(excerpt), undefined);
  assert.equal(materialOrigins([updated], true)(excerpt), 'next');
  assert.equal(materialOrigins([original, updated], true)(excerpt), 'original');
});

test('只选末端仅取选区内已完成的引用方向，不计草稿、失败、邻居、历史版本或选择顺序', () => {
  const x = card('X'), y = card('Y', [x.source]), z = card('Z', [x.source]);
  const other = card('other', [{ ...y.source, versionId: 'v0' }]);
  const failed = { ...card('F', [y.source]), source: source('F', { status: 'failed' }) };
  const draft = { ...card('D', [x.source]), kind: 'draft', text: '' };
  assert.deepEqual(selectMaterials([y, x], true).materials, [y.source]);
  assert.deepEqual(selectMaterials([x, z, y], true).materials, [z.source, y.source]);
  assert.deepEqual(selectMaterials([y, x]).materials, [y.source, x.source]);
  const result = selectMaterials([failed, x, y, draft, other, { ...y, id: 'other-y' }], true);
  assert.deepEqual(result.materials, [y.source, other.source]);
  assert.deepEqual(result.skipped.map(s => s.id).sort(), ['D', 'F', 'X', 'other-y']);
  assert.ok(result.skipped.every(s => s.reason));
  for (const status of ['running', 'stopped', 'queued', 'unknown', 'stopping', 'unavailable']) {
    assert.deepEqual(selectMaterials([x, { ...y, source: { ...y.source, status } }], true).materials, [x.source]);
  }
});

test('预览核对问题、模型、附件、逐项次序、版本和权限，超限不丢草稿', () => {
  const draft = { model: 'm', text: '对照', materials: [source('a'), source('b')], attachments: [source('f', { kind: 'file' })] };
  const frozen = structuredClone(draft);
  const items = [...draft.materials, ...draft.attachments].map(item => ({ ref: toRef(item), text: '内容', title: item.title }));
  const preview = { previewId: 'p', model: 'm', text: '对照', estimatedTokens: 100, items };
  assert.equal(previewIssue(draft, preview), undefined);
  for (const change of [{ model: 'm2' }, { text: '修改' }, { attachments: [] }, { materials: [...draft.materials].reverse() },
    { materials: [source('a', { versionId: 'v2' }), source('b')] }, { materials: [source('a'), source('b', { status: 'unavailable' })] }]) {
    assert.ok(previewIssue({ ...draft, ...change }, preview));
  }
  assert.equal(previewIssue(draft, { ...preview, issue: '超过上限' }), '超过上限');
  assert.ok(previewIssue(draft, { ...preview, items: [{ ...items[0], issue: '已失效' }, ...items.slice(1)] }));
  assert.deepEqual(draft, frozen);
});

test('同一回答的全文和选段作为独立材料保留，预览前可识别重叠', () => {
  const whole = source('receipt');
  const part = { ...whole, ranges: [range(2, 4)] };
  const payload = followUp({ text: '对照', model: 'model', materials: [whole, part, whole], attachments: [] });
  assert.deepEqual(payload.materials, [toRef(whole), toRef(part)]);
  assert.deepEqual(overlappingMaterials(payload.materials), [[0, 1]]);
});

test('材料只包含本轮选择，显式追加上游不改变之前的预览，后续提问不递归继承', () => {
  const parts = ['retry', 'receipt'].map(id => source(id, { ranges: [range(0, 6)], excerpt: '绝不发送缓存摘要' }));
  const merged = card('merged', parts);
  const note = { ...card('note'), kind: 'note', text: '必须支持离线恢复' };
  const four = selectMaterials([merged, card('context'), card('worktree'), note]).materials;
  const doc = addDraft({ cards: [], groups: [], links: [], view: { direction: 'down', selected: [] } },
    { x: 0, y: 0 }, 'model', four, 'draft', '架构草案');
  const first = followUp(doc.cards[0]);
  assert.deepEqual(first.materials, ['merged', 'context', 'worktree', 'note'].map(id => toRef(source(id))));
  const edited = patchCard(doc, doc.cards[0].id, { materials: [...four, ...merged.materials] });
  const next = followUp(edited.cards[0]);
  assert.deepEqual(next.materials, [...first.materials, ...parts.map(toRef)]);
  assert.deepEqual(followUp(doc.cards[0]), first);
  const selected = selectMaterials([card('pressure'), card('cost'), card('plan', edited.cards[0].materials)]);
  const final = followUp({ ...edited.cards[0], materials: selected.materials, text: '最终取舍' });
  assert.deepEqual(final.materials, ['pressure', 'cost', 'plan'].map(id => toRef(source(id))));
});
