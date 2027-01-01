import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationPaths, expandContext, followUpInput, verifyPreview } from '../../web/src/features/board/space/follow-up.ts';

const scope = { roomId: 'weave', boardId: 'shared' };
function setup() {
  const cards = [...'ABCDE'].map(id => ({
    id, kind: 'source', materials: [], source: {
      roomId: scope.roomId, sourceId: id, versionId: '1', title: id, status: 'complete',
      kind: 'answer', threadId: 'member-' + id,
    },
  }));
  const history = ['AB', 'AC', 'BD', 'CE'].map(([from, to]) => ({ from, to, evidence: 'parent' }));
  history.push({ from: 'C', to: 'D', evidence: 'reference' });
  const draft = { id: 'ask', parentId: 'D', kind: 'draft', materials: cards.slice(3).map(c => c.source), attachments: [] };
  return { doc: { cards, history }, draft };
}

test('勾选的问答按用户指定的链路顺序展开，公共上文只发一次，旁支不会被自动带入', () => {
  const { doc, draft } = setup();
  const ids = () => expandContext(doc, draft).materials.map(m => m.sourceId).join('');
  assert.equal(ids(), 'DE');
  draft.includeHistory = ['D'];
  assert.equal(ids(), 'ABDE');
  draft.includeHistory.push('E');
  assert.equal(ids(), 'ABDCE');
  assert.equal(expandContext(doc, draft).duplicates, 1);
  draft.materials.reverse();
  assert.equal(ids(), 'ACEBD');
  assert.equal(conversationPaths(doc).recipient(draft.materials[0]), 'member-E');
});

test('问题与选段、接收人和草稿绑定，预览不能换人、换序或擅自扩大选区', () => {
  const { doc, draft } = setup();
  draft.materials[0] = { ...draft.materials[0], ranges: [{ blockId: 'answer', start: 1, end: 4 }] };
  const input = followUpInput(scope, doc, draft, 'member-C', '  比较这两种解释  ');
  const result = { ...input, digest: 'approved', items: input.materials.map(ref => ({ ref })) };
  assert.equal(input.text, '比较这两种解释');
  assert.equal(input.target.recipientId, 'member-C');
  verifyPreview(input, result);
  assert.throws(() => verifyPreview(input, { ...result, items: result.items.slice().reverse() }));
  assert.throws(() => verifyPreview(input, { ...result, target: { ...result.target, recipientId: 'member-A' } }));
  assert.throws(() => verifyPreview(input, { ...result, items: [{ ref: doc.cards[3].source }, result.items[1]] }));
  assert.throws(() => verifyPreview(input, { ...result, followUp: { ...input.followUp, draftId: 'other' } }));
  draft.materials = [];
  assert.deepEqual(followUpInput(scope, doc, draft, 'member-B', '新的问题').materials, []);
});

test('未完成、跨工作空间、循环或失效的上文须拒绝，解释追问默认发回源智能体', () => {
  const { doc, draft } = setup();
  const explanation = { roomId: scope.roomId, sourceId: 'plain', kind: 'explanation', versionId: '1', status: 'complete' };
  doc.cards.push({ kind: 'answer', id: 'detail', source: explanation, materials: [draft.materials[0]] });
  assert.equal(conversationPaths(doc).recipient(explanation), 'member-D');
  draft.includeHistory = ['D'];
  doc.cards[0].source.status = 'running';
  assert.throws(() => expandContext(doc, draft), /尚未完成/);
  doc.cards[0].source.status = 'complete';
  doc.cards[0].source.roomId = 'other';
  assert.throws(() => followUpInput(scope, doc, draft, 'member-D', '继续'), /工作空间/);
  doc.cards[0].source.roomId = scope.roomId;
  doc.cards[0].parentId = 'D';
  assert.throws(() => expandContext(doc, draft), /循环/);
  doc.cards[0].hidden = true;
  assert.throws(() => expandContext(doc, draft), /不可用/);
});
