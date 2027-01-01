import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectionSource, nextInspection } from '../../web/src/features/team/thread-inspection.ts';

const history = { kind: 'deliveries' };
const batch = { kind: 'delivery', batchId: 'b' };
const execution = { kind: 'execution', threadId: 'w', batchId: 'b' };
const task = { kind: 'task', memberId: 'm', taskId: 't' };

test('a new board selection replaces the path, nested visits backtrack without duplicates', () => {
  const path = [history, batch, execution];
  const diff = { ...execution, kind: 'diff' };
  assert.deepEqual(nextInspection(path, diff, true), [...path, diff]);
  assert.deepEqual(nextInspection(path, { ...batch }, true), [history, batch]);
  assert.deepEqual(nextInspection(path, task), [task]);
  assert.equal(nextInspection([task], { ...task, memberId: 'other' }, true).length, 2);
  assert.equal(nextInspection(path, { ...execution, batchId: 'old' }, true).length, 4);
});

test('execution records must belong to the visible room and batch in both projections', () => {
  const detail = { thread: { id: 'r' }, children: [{ id: 'm', roomId: 'r' }],
    deliveryBatches: [{ roomId: 'r', batchId: 'b', threadId: 'root', tasks: [{ threadId: 'w', name: '实现' }] }] };
  const child = inspectionSource(detail, 'w', 'b');
  const record = { thread: { id: 'w' }, deliveryOrigin: { roomId: 'r', batchId: 'b' } };
  assert.equal(child.matches(record), true);
  assert.equal(child.matches({ ...record, deliveryOrigin: { roomId: 'other', batchId: 'b' } }), false);
  assert.equal(child.matches({ ...record, deliveryOrigin: { roomId: 'r', batchId: 'old' } }), false);
  assert.equal(inspectionSource(detail, 'root', 'b').matches(record), false);
  assert.equal(inspectionSource(detail, 'w'), undefined);
  assert.equal(inspectionSource(detail, 'm', 'b'), undefined);
  assert.equal(inspectionSource(detail, 'm').matches({ thread: { id: 'm', parentThreadId: 'r' } }), true);
  assert.equal(inspectionSource(detail, 'm').matches({ thread: { id: 'm', parentThreadId: 'other' } }), false);
});
