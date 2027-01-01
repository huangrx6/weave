import test from 'node:test';
import assert from 'node:assert/strict';
import { threadStudioLocation } from '../../web/src/features/team/thread-studio-location.ts';

const project = '/projects/weave';
const thread = { workspace: project, isolation: 'worktree', worktreeId: '', executionHostId: 'local' };
const pending = { kind: 'worktree_pending', cwd: project, branch: 'dev', hadMissingWorktree: false };
const bound = { ...thread, worktreeId: 'thread-1' };
const worktree = { kind: 'worktree', cwd: '/managed/one', branch: 'feature' };

test('a local thread without an active worktree opens its project before creation or after cleanup', () => {
  const selected = threadStudioLocation(thread, project, pending);
  assert.deepEqual(selected, { kind: 'project', cwd: project, branch: 'dev', pending: true });
  for (const location of [null, undefined, { ...pending, kind: 'shared' }]) {
    const target = threadStudioLocation(thread, project, location);
    assert.equal(target.kind, 'project');
    assert.equal(target.cwd, project);
    assert.equal(target.pending, false);
  }
});

test('only the current, explicitly bound worktree can provide a separate editor root', () => {
  assert.deepEqual(threadStudioLocation(bound, project, worktree),
    {kind: 'worktree', cwd: worktree.cwd, branch: worktree.branch});
  for (const location of [null, undefined, pending, { ...worktree, cwd: '' },
    { ...worktree, cwd: project }, { ...pending, kind: 'shared' }, { ...worktree, hadMissingWorktree: true }]) {
    assert.equal(threadStudioLocation(bound, project, location).kind, 'missing');
  }
  for (const location of [worktree, { ...pending, hadMissingWorktree: true }, { ...pending, cwd: '/different' }]) {
    assert.equal(threadStudioLocation(thread, project, location).kind, 'missing');
  }
  assert.equal(threadStudioLocation(thread, '/different', pending).kind, 'missing');
});

test('remote threads never launch the local project or use a local tree', () => {
  for (const location of [null, worktree, pending]) {
    assert.equal(threadStudioLocation({...bound, executionHostId:'remote-1'}, project, location).kind, 'remote');
  }
});

test('only a workspace member may borrow its own room’s resolved tree without a personal binding', () => {
  const member = { ...thread, roomId: 'r', parentThreadId: 'r', isolation: 'workspace' };
  assert.deepEqual(threadStudioLocation(member, project, worktree),
    { kind: 'worktree', cwd: worktree.cwd, branch: worktree.branch });
  assert.equal(threadStudioLocation(member, project, pending).kind, 'project');
  for (const patch of [{ parentThreadId: 'another' }, { roomId: '' }, { isolation: 'worktree' }]) {
    assert.equal(threadStudioLocation({ ...member, ...patch }, project, worktree).kind, 'missing');
  }
  for (const location of [null, { ...worktree, cwd: '' }, { ...worktree, hadMissingWorktree: true }]) {
    assert.equal(threadStudioLocation(member, project, location).kind, 'missing');
  }
  assert.equal(threadStudioLocation({ ...member, executionHostId: 'other' }, project, worktree).kind, 'remote');
});
