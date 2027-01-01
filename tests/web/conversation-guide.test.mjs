import assert from 'node:assert/strict';
import test from 'node:test';
import {
  guideExcerpt, guideQuestion, guideTarget, hasGuideTarget, publicGuideText,
} from '../../web/src/features/conversation/outline/guide-model.ts';

const fields = [
  { kind: 'question', eventId: 'q', text: '如何处理回执？' },
  { kind: 'answer', eventId: 'a', text: '请先完成写入。'.repeat(20) + '不应丢弃回执。' + '后续步骤。'.repeat(20) },
  { kind: 'task', eventId: 'a', text: '校对回执' },
  { kind: 'file', eventId: 'a', text: 'one/receipt.ts' },
  { kind: 'file', eventId: 'a', text: 'two/receipt.ts' },
];
const row = { id: 'q', number: 127, question: fields[0].text, excerpt: guideExcerpt(fields[1].text), status: '已回答', fields };

test('a reference keeps its event and public text offsets after renumbering', () => {
  const field = fields[1];
  const start = field.text.indexOf('回执');
  const target = guideTarget('chat', { row, field, range: { start, end: start + 2, text: '回执' } });
  assert.equal(target.eventId, 'a');
  assert.equal(fields[1].text.slice(target.range.start, target.range.end), '回执');
  assert.equal(hasGuideTarget([{ ...row, number: 12 }], target), true);
  assert.equal(hasGuideTarget([{ ...row, fields: fields.slice(2) }], target), false);
  assert.equal(hasGuideTarget([{ ...row, id: 'another' }], target), false);
  assert.equal(hasGuideTarget([], target), false);
});

test('a file with the same basename cannot replace the original reference', () => {
  const target = guideTarget('chat', { row, field: fields.at(-1) });
  assert.equal(target.label, 'two/receipt.ts');
  assert.equal(hasGuideTarget([{ ...row, fields: fields.slice(0, -1) }], target), false);
});

test('only visible reference names enter questions and excerpts keep negation and truncation', () => {
  assert.equal(guideQuestion('<skill name="demo" location="/private">hidden</skill> 公开内容'), '/skill:demo 公开内容');
  assert.match(guideExcerpt('**不能**重发。' + '请复核。'.repeat(40)), /^不能重发。.*…$/);
  assert.equal(guideExcerpt(''), '');
  const masked = publicGuideText([
    'Authorization: Bearer PRIVATE_TOKEN', 'STUDIO_API_KEY=PRIVATE_VALUE', '{"password":"PRIVATE VALUE"}',
    'https://user:PRIVATE@host/path', 'ghp_PRIVATE_TOKEN', '访问令牌：PRIVATE', '-----BEGIN PRIVATE KEY-----\nPRIVATE',
  ].join('\n'));
  assert.doesNotMatch(masked, /PRIVATE/);
  assert.match(masked, /host\/path/);
});
