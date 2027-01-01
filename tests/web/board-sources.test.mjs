import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readerSource } from '../../web/src/features/board/space/source-reader.ts';
import { selectPassages, visiblePassages } from '../../web/src/features/board/space/source-selection.ts';
import { excerpt } from '../../web/src/features/board/reader/material.ts';

const item = { roomId: 'room', sourceId: 'turn', versionId: 'v1', title: '检查', kind: 'answer',
  status: 'complete', author: '测试', excerpt: '摘要' };
const body = { ...item, blocks: [
  { id: 'q', role: 'question', text: '是否执行成功？' },
  { id: 'a', role: 'answer', text: '重试\r\n🚀重试' },
  { id: 'b', role: 'answer', text: '仍须查验' },
], references: [{ ...item, sourceId: 'parent' }] };
const span = (blockId, start, end) => ({ blockId, start, end });

test('cross-block selection uses LF, precise UTF-16 offsets and never includes labels or other source bodies', () => {
  const source = { ...body, part: 'answer' };
  const passages = visiblePassages(source);
  assert.deepEqual(passages.map(block => block.text), ['重试\n🚀重试', '仍须查验']);
  const selection = selectPassages(source, passages, [[5, 7], [0, 2]]);
  assert.deepEqual(selection, { ...item, ranges: [span('a', 5, 7), span('b', 0, 2)], excerpt: '重试\n仍须' });
  assert.equal(selectPassages(source, passages, [[4, 7], [0, 2]]), null);
  assert.equal(selectPassages({ ...source, status: 'running' }, passages, [[0, 2], [0, 2]]), null);
  assert.deepEqual(visiblePassages({ ...body, part: 'question' }).map(block => block.id), ['q']);
});

test('invalid or revoked excerpts never fall back to full text', () => {
  for (const ranges of [[], [span('x', 0, 1)], [span('a', 3, 4)], [span('a', -1, 3)],
    [span('a', 5, 7), span('a', 6, 7)], [span('b', 0, 1), span('a', 0, 1)]]) {
    assert.deepEqual(visiblePassages({ ...body, ranges }), []);
  }
  assert.deepEqual(visiblePassages({ ...body, status: 'unavailable' }), []);
  assert.deepEqual(visiblePassages({ ...body, blocks: [body.blocks[0], body.blocks[0]] }), []);
});

test('reselecting repeated words in the reader preserves original coordinates and validates the quote and version', () => {
  const source = { ...body, ranges: [span('a', 0, 2), span('a', 5, 7)] };
  const passages = visiblePassages(source);
  const result = selectPassages(source, passages, [[0, 0], [0, 1]]);
  assert.deepEqual(result.ranges, [span('a', 5, 6)]);
  const reader = readerSource(source);
  const material = excerpt(reader.document, [span(reader.document.blocks[1].blockId, 0, 1)]);
  assert.deepEqual(reader.resolve(material), result);
  assert.throws(() => reader.resolve({ ...material, versionId: 'v2' }));
  assert.throws(() => reader.resolve({ ...material, quote: '试' }));
  assert.throws(() => reader.resolve({ ...material, scopeKey: 'other' }));
});
