import assert from 'node:assert/strict';
import test from 'node:test';
import { replyCodeDisclosure } from '../../web/src/features/conversation/transcript/reply-code-disclosure.ts';

const fence = (language, packet) => '```' + language + '\n' + JSON.stringify(packet, null, 2) + '\n```';
const handoff = { key: 'analysis', summary: '未验证运行结果', data: { status: 'blocked' } };
const plan = { summary: '核对边界后再实现', nodes: [{ key: 'first', title: '核对边界' }] };

test('explicit machine fences fold independently without changing code examples', () => {
  const text = [fence('pi-dag', plan), fence('pi-result', handoff), fence('json', handoff)].join('\n');
  const { labels, summary } = replyCodeDisclosure(text, false);
  assert.equal(labels.get('pi-dag'), '任务分工');
  assert.equal(labels.get('pi-result'), '交接数据');
  assert.equal(labels.get('json'), undefined);
  assert.equal(labels.get('constructor'), undefined);
  assert.equal(summary, undefined);
});

test('a delivery with no prose shows the reported summary once and keeps failed receipts inspectable', () => {
  for (const [language, packet] of [['pi-dag', plan], ['pi-result', handoff], ['json', handoff]]) {
    const source = fence(language, packet).replaceAll('\n', '\r\n');
    const only = replyCodeDisclosure(source, true);
    assert.equal(only.summary, packet.summary);
    assert.ok(only.labels.has(language));
    const withText = replyCodeDisclosure('说明\n\n' + source, true);
    assert.equal(withText.summary, undefined);
    assert.ok(withText.labels.has(language));
  }
});

test('legacy JSON folds only for a complete unambiguous delivery receipt', () => {
  const packet = fence('json', handoff);
  assert.ok(!replyCodeDisclosure(packet, false).labels.has('json'));
  for (const source of [
    packet + '\n后文', packet + '\n' + packet, '~~~json\n{}\n~~~\n' + packet,
    packet.slice(0, -1), fence('json', plan), fence('json', { ...handoff, data: [] }),
    fence('json', { ...handoff, key: '' }), fence('json', { ...handoff, example: true }),
    '```json\n{unexpected}\n```',
  ]) {
    const { labels, summary } = replyCodeDisclosure(source, true);
    assert.equal(labels.has('json'), false, source);
    assert.equal(summary, undefined);
  }
});
