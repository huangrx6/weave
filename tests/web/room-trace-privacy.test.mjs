import assert from 'node:assert/strict';
import test from 'node:test';
import { boardProse, latestBoardRemark } from '../../web/src/features/team/board-reading.ts';
import { partitionRoomTraceSteps } from '../../web/src/features/team/room-trace-text.ts';

const textParts = parts => parts.map((text, i) => ({ kind: 'text', id: String(i), text }));
const trace = (parts, settled = false) => {
  const content = parts.join('\n\n');
  return partitionRoomTraceSteps(textParts(parts), content, { settled, finalContent: content });
};

test('every split in either reasoning marker keeps the visible text and hides the private block', () => {
  for (const name of ['think', 'THINKING']) {
    const open = '<' + name + '>';
    const close = '</' + name + '>';
    for (let i = 1; i < open.length; i++) {
      for (let j = 1; j < close.length; j++) {
        const parts = [open.slice(0, i), open.slice(i) + 'PRIVATE' + close.slice(0, j), close.slice(j) + '正文'];
        assert.equal(trace(parts).trailingText, '正文');
        assert.deepEqual(trace(parts, true), { processSteps: [], trailingText: '正文', hasInterleavedText: true });
        assert.equal(boardProse(parts.join('\r\n\r\n'), false), '正文');
      }
    }
  }
});

test('split tags retain the identity of earlier public remarks and never enter the live fallback', () => {
  const parts = ['前文。<th', 'in', 'k>PRIVATE', 'MORE</th', 'ink>进展。'];
  const steps = textParts(parts);
  const tool = { kind: 'tool', name: 'read', id: 'r' };
  const live = partitionRoomTraceSteps([...steps, tool], parts.join('\n\n'), { settled: false });
  assert.deepEqual(live.processSteps, [{ ...steps[0], text: '前文。' }, { ...steps[4], text: '进展。' }, tool]);
  assert.equal(latestBoardRemark(live.processSteps), '进展。');
  assert.equal(live.trailingText, '');
  assert.equal(steps[0].text, parts[0]);
  const privateParts = [...'<think>', 'PRIVATE', ...'</think>'];
  for (let i = 1; i <= privateParts.length; i++) {
    assert.equal(trace(privateParts.slice(0, i)).trailingText.trim(), '');
  }
});

test('fenced samples, inline code, comparisons and unrelated text survive ambiguous prefixes', () => {
  const examples = ['~~~xml', '<thi', 'nk>示例</think>', '~~~', '标记是 `<thinking>`', '还有 `<thi', 'nk>`。', 'a <', 'b', '<thi', 'ng>'];
  assert.equal(trace(examples).trailingText, examples.join('\n\n'));
  assert.equal(trace(examples, true).trailingText, examples.join('\n\n'));
  assert.equal(boardProse('a <', false), 'a <');
  const split = partitionRoomTraceSteps([
    ...textParts(['a <thi']), { kind: 'tool', name: 'read', id: 'r' }, ...textParts(['nk>正文']),
  ], '', { settled: false });
  assert.equal(split.processSteps[0].text, 'a <thi');
  assert.equal(split.trailingText, 'nk>正文');
});
