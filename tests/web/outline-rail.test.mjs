import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildOutlineSlots, outlineItemId, previewStart, OUTLINE_MAX_SLOTS,
} from '../../web/src/features/conversation/outline/outline-clusters.ts';

test('the current question and its neighbours stay distinct at both cluster boundaries and in short panes', () => {
  for (let capacity = 8; capacity <= OUTLINE_MAX_SLOTS; capacity++) {
    for (const count of [0, 1, 20, capacity + 1, capacity + 2, 500]) {
      for (let active = 0; active < Math.max(1, count); active++) {
        const slots = buildOutlineSlots(count, active, capacity);
        assert.equal(slots.length, Math.min(count, capacity));
        let cursor = 0;
        for (const slot of slots) {
          if (slot.kind === 'dot') assert.equal(slot.index, cursor++);
          else {
            assert.equal(slot.startIndex, cursor);
            assert.ok(slot.count >= 2);
            assert.ok(slot.endIndex < active - 1 || slot.startIndex > active + 1);
            cursor += slot.count;
            assert.equal(slot.endIndex, cursor - 1);
          }
        }
        assert.equal(cursor, count);
      }
    }
  }
});

test('an open range follows the same events through repartition and renumbering, never a duplicate question', () => {
  const rows = Array.from({ length: 500 }, (_, i) => ({ id: 'question-' + i, question: '继续' }));
  const range = buildOutlineSlots(rows.length, 385).find(slot => slot.kind === 'cluster' && slot.endIndex >= 126);
  const ids = rows.slice(range.startIndex, range.endIndex + 1).map(outlineItemId);
  rows.push({ id: 'new', question: '继续' });
  assert.equal(previewStart(rows, range.startIndex, ids), range.startIndex);
  rows.shift();
  assert.equal(previewStart(rows, range.startIndex, ids), range.startIndex - 1);
  assert.equal(previewStart(rows, 126, ['question-126']), 125);
  rows.splice(125, 1);
  assert.equal(previewStart(rows, range.startIndex, ids), -1);
  assert.equal(previewStart(rows, 126, ['question-126']), -1);
  assert.equal(previewStart([], 126, ids), -1);
});

test('temporary outline source indices remain usable without a guide adapter', () => {
  const rows = [{ sourceIndex: 2 }, { sourceIndex: 9 }];
  assert.equal(previewStart(rows, 0, [9]), 1);
  assert.equal(previewStart(rows, 1, [3]), -1);
});
