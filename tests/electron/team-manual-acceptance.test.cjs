'use strict';

require('./helpers/isolated-studio-data.cjs');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const {
  createThread, deliverThreadWorktree, finalizeThreadWorktree, getThread, inspectThreadDiff,
  prepareThreadWorktree, runThreadVerification, updateThread,
} = require('../../electron/main/domains/team/index.cjs');

test.after(closeStudioDatabase);

async function worker() {
  const repo = fs.mkdtempSync(path.join(process.env.PI_STUDIO_USER_DATA, 'acceptance-'));
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  git('init', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  fs.writeFileSync(path.join(repo, 'tracked'), 'old\n');
  git('add', 'tracked');
  git('commit', '-m', 'base');
  getStudioDatabase().upsertWorkspace({ cwd: repo, name: 'acceptance' });
  const parent = createThread(repo, { kind: 'orchestrator', title: 'Plan' });
  const thread = createThread(repo, { kind: 'worker', title: 'Task', parentThreadId: parent.id, isolation: 'worktree' });
  const tree = await prepareThreadWorktree(thread);
  const id = thread.id;
  updateThread(id, { worktreeId: tree.worktreeId, branchName: tree.branchName, baseBranch: tree.baseBranch });
  const file = name => path.join(tree.cwd, name);
  fs.writeFileSync(file('tracked'), 'new\n');
  fs.writeFileSync(file('binary'), Buffer.from([0, 1, 2, 3]));
  await finalizeThreadWorktree(id);
  updateThread(id, { displayState: 'ready', internalSubstate: 'in_review' });
  return { repo, id, file, git };
}

test('manual acceptance pins untracked binary content and only merges the reviewed version', async () => {
  const { repo, id, file, git } = await worker();
  const diff = await inspectThreadDiff(id);
  assert.ok(diff.revision);
  assert.ok(diff.files.some(f => f.path === 'binary' && f.binary));
  assert.equal((await inspectThreadDiff(id, { summaryOnly: true })).revision, undefined);
  const checks = await runThreadVerification(id, { expectedRevision: diff.revision, command: 'echo checked' });
  assert.equal(checks.ok, true);
  assert.equal(checks.summary.revision, diff.revision);

  fs.writeFileSync(file('binary'), Buffer.from([0, 1, 2, 4]));
  const changed = await inspectThreadDiff(id);
  assert.equal(changed.changedFiles, diff.changedFiles);
  assert.notEqual(changed.revision, diff.revision);
  await assert.rejects(runThreadVerification(id, { expectedRevision: diff.revision, command: 'echo no > ran' }), /重新查看/);
  await assert.rejects(deliverThreadWorktree(id, { expectedRevision: diff.revision }), /重新查看/);
  assert.equal(fs.existsSync(file('ran')), false);
  assert.equal(git('rev-list', '--count', 'HEAD'), '1');
  assert.equal(getThread(id).displayState, 'ready');

  const accepted = await deliverThreadWorktree(id, { expectedRevision: changed.revision, mode: 'merge' });
  assert.equal(accepted.thread.internalSubstate, 'merged');
  assert.deepEqual(fs.readFileSync(path.join(repo, 'binary')), Buffer.from([0, 1, 2, 4]));
  assert.equal(git('rev-list', '--count', 'HEAD'), '2');
});

test('manual merge blocks failed verification or an outstanding request for changes', async () => {
  const { id, git } = await worker();
  const { revision: expectedRevision } = await inspectThreadDiff(id);
  for (const status of [{ verifyStatus: 'failed' }, { verifyStatus: 'none', reviewVerdict: 'changes_requested' }]) {
    updateThread(id, status);
    await assert.rejects(deliverThreadWorktree(id, { expectedRevision }), /请先处理/);
    assert.equal(git('rev-list', '--count', 'HEAD'), '1');
  }
});

test('verification cannot certify files changed by the verification command', async () => {
  const { id } = await worker();
  const { revision } = await inspectThreadDiff(id);
  const result = await runThreadVerification(id, { expectedRevision: revision, command: 'echo changed > tracked' });
  assert.equal(result.ok, false);
  assert.match(result.summary.stderr, /验证期间/);
  assert.equal(getThread(id).verifyStatus, 'failed');
  await assert.rejects(deliverThreadWorktree(id, { expectedRevision: revision }), /重新查看/);
});

test('a worker commit with extra staged content cannot reach the target branch', async () => {
  const { id, file, git } = await worker();
  fs.writeFileSync(file('.gitignore'), 'local-only\n');
  fs.writeFileSync(file('local-only'), 'outside the reviewed diff');
  const { revision: expectedRevision, files } = await inspectThreadDiff(id);
  assert.ok(!files.some(f => f.path === 'local-only'));
  execFileSync('git', ['-C', file('.'), 'add', '--force', 'local-only']);
  await assert.rejects(deliverThreadWorktree(id, { expectedRevision }), /与验收版本不一致/);
  assert.equal(git('rev-list', '--count', 'HEAD'), '1');
  assert.equal(getThread(id).displayState, 'ready');
});

test('a new commit on the same destination branch invalidates the reviewed version', async () => {
  const { id, git } = await worker();
  const { revision: expectedRevision } = await inspectThreadDiff(id);
  git('commit', '--allow-empty', '-m', 'destination advanced');
  assert.notEqual((await inspectThreadDiff(id)).revision, expectedRevision);
  await assert.rejects(deliverThreadWorktree(id, { expectedRevision }), /重新查看/);
  assert.equal(git('rev-list', '--count', 'HEAD'), '2');
});

test('manual acceptance fails closed for a missing or detached worktree and a switched target branch', async () => {
  const { id, repo, git, file } = await worker();
  const { revision: expectedRevision } = await inspectThreadDiff(id);
  git('switch', '-q', '-c', 'other');
  await assert.rejects(deliverThreadWorktree(id, { expectedRevision }), /目标分支/);
  git('switch', '-q', 'main');
  fs.renameSync(file('.'), file('.') + '-offline');
  for (const detached of [false, true]) {
    if (detached) updateThread(id, { worktreeId: '' });
    await assert.rejects(runThreadVerification(id, { expectedRevision, command: 'echo no > ran' }), /工作树/);
    await assert.rejects(deliverThreadWorktree(id, { expectedRevision }), /工作树/);
    assert.equal(fs.existsSync(path.join(repo, 'ran')), false);
    assert.equal(getThread(id).displayState, 'ready');
  }
});
