import assert from 'node:assert/strict';
import test from 'node:test';
import { conflictSides, groupChanges, hasMarkers, syncBlock } from '../../web/src/features/git/git-review.ts';

test('review keeps the two versions of a partial change separate and never stages conflicts in bulk', () => {
  const partial = { path: 'ui/main.ts', previousPath: 'old/main.ts', index: 'R', worktree: 'M' };
  const fresh = { path: 'notes.md', index: '?', worktree: '?' };
  const conflict = { path: 'ui/styles.css', index: 'U', worktree: 'U', conflict: true };
  const files = [partial, fresh, conflict];
  assert.deepEqual(groupChanges(files), { conflict: [conflict], worktree: [partial, fresh], index: [partial] });
  assert.deepEqual(groupChanges(files, ' OLD/ '), { conflict: [], worktree: [partial], index: [partial] });
});

test('conflict choices preserve surrounding changes and CRLF with diff3, multiple hunks and no trailing newline', () => {
  const lines = ['first', '<<<<<<< HEAD', 'a', '||||||| base', 'x', '=======', 'b', '>>>>>>> in',
    'middle', '<<<<<<< HEAD', 'c', '=======', '>>>>>>> in', 'last'];
  const text = lines.join('\r\n');
  assert.ok(hasMarkers(text));
  assert.deepEqual(conflictSides(text), { count: 2, ours: 'first\r\na\r\nmiddle\r\nc\r\nlast', theirs: 'first\r\nb\r\nmiddle\r\nlast' });
  assert.equal(conflictSides('<<<<<<< HEAD\n<<<<<<< HEAD\nbad\n=======\nb\n>>>>>>> in'), null);
  assert.equal(conflictSides('<<<<<<< HEAD\na\n'), null);
  assert.equal(hasMarkers('Title\n=======\n'), false);
});

test('sync review protects dirty pulls, ff-only divergence and incoming commits on push', () => {
  const preview = { operation: 'pull', incoming: 1, outgoing: 0, dirty: false, mergeMode: 'ff-only' };
  assert.equal(syncBlock(preview), '');
  assert.match(syncBlock({ ...preview, dirty: true }), /贮藏/);
  assert.match(syncBlock({ ...preview, outgoing: 1 }), /分叉/);
  assert.match(syncBlock({ ...preview, operation: 'push', outgoing: 1 }), /拉取/);
  assert.equal(syncBlock({ ...preview, operation: 'push', incoming: 0, outgoing: 1 }), '');
});
