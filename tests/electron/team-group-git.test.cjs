'use strict';

require('./helpers/isolated-studio-data.cjs');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { acquireManagedWorktree, completeManagedWorktree } = require('../../electron/main/domains/subagents/index.cjs');
const {
  createThread, getThread, updateThread, inspectThreadDiff, appendThreadEvent, cleanupGroupSource, saveTeamSettings,
} = require('../../electron/main/domains/team/index.cjs');
const {
  buildGroupCandidate, restoreGroupCandidate, checkGroupCandidate, mergeGroupCandidate, discardGroupCandidate, inspectGroupPublication,
} = require('../../electron/main/domains/team/team-group-git.cjs');

test.after(closeStudioDatabase);

function fixture({ manual = false } = {}) {
  const repo = fs.mkdtempSync(path.join(process.env.PI_STUDIO_USER_DATA, 'group-'));
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
  const run = (...args) => git(repo, ...args);
  run('init', '-q', '-b', 'main');
  run('config', 'user.name', 'Test');
  run('config', 'user.email', 'test@example.com');
  run('config', 'commit.gpgSign', 'false');
  fs.writeFileSync(path.join(repo, 'tracked'), 'alpha\nbeta\ngamma\ndelta\nepsilon\n');
  fs.writeFileSync(path.join(repo, 'obsolete'), 'old\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), '*.ignored\n');
  run('add', '.');
  run('commit', '-qm', 'base');
  getStudioDatabase().upsertWorkspace({ cwd: repo, name: 'integration' });
  const parent = createThread(repo, { kind: 'orchestrator', title: 'Plan' });
  if (manual) appendThreadEvent(parent.id, { kind: 'user_message', content: 'Plan', payload: { launchMode: 'plan' } });
  async function worker(key, write) {
    const thread = createThread(repo, { kind: 'worker', title: key, parentThreadId: parent.id, isolation: 'worktree' });
    const tree = await acquireManagedWorktree('', {
      workspace: repo, id: 'team-thread-' + thread.id, name: key, branchName: 'pi-team/t' + thread.seqNo + '-' + key,
      parentConversationId: 'team:' + fs.realpathSync(repo),
    });
    write(name => path.join(tree.path, name));
    await completeManagedWorktree(tree.id);
    return updateThread(thread.id, {
      worktreeId: tree.id, branchName: tree.branchName, baseBranch: 'main', displayState: 'ready', internalSubstate: 'in_review',
    });
  }
  async function build(...workers) {
    return buildGroupCandidate(repo, await Promise.all(workers.map(async thread => ({
      id: thread.id, title: thread.title, worktreeId: thread.worktreeId, branchName: thread.branchName,
      baseBranch: thread.baseBranch, revision: (await inspectThreadDiff(thread.id)).revision,
    }))));
  }
  const rootFile = name => path.join(repo, name);
  const version = () => run('rev-parse', 'HEAD');
  return { repo, git, run, worker, build, rootFile, version, parent };
}

test('group integrates disjoint old and new base changes, deletions and untracked binary additions into exactly one commit', async () => {
  const { worker, rootFile, run, version, build } = fixture();
  const binary = Buffer.from([0, 1, 2, 128, 255]);
  const first = await worker('one', file => {
    fs.writeFileSync(file('tracked'), 'new alpha\nbeta\ngamma\ndelta\nepsilon\n');
    fs.writeFileSync(file('binary 中文'), binary);
  });
  fs.appendFileSync(rootFile('tracked'), 'from target\n');
  run('commit', '-qam', 'advance main');
  const second = await worker('two', file => {
    fs.writeFileSync(file('tracked'), 'alpha\nbeta\ngamma\ndelta\nnew epsilon\nfrom target\n');
    fs.unlinkSync(file('obsolete'));
    fs.writeFileSync(file('new file'), 'added\n');
  });
  const head = version();
  const before = await Promise.all([inspectThreadDiff(first.id), inspectThreadDiff(second.id)]);
  const group = await build(first, second);
  assert.equal(await checkGroupCandidate(group), true);
  assert.equal(version(), head);
  assert.equal(group.head, head);
  assert.equal(group.diff.changedFiles, 4);
  assert.ok(group.diff.files.some(f => f.path === 'binary 中文' && f.binary));
  assert.ok(group.diff.files.some(f => f.path === 'obsolete' && f.status === 'deleted'));
  assert.match(group.diff.patch, /new epsilon/);
  assert.equal(fs.readFileSync(path.join(group.cwd, 'tracked'), 'utf8'), 'new alpha\nbeta\ngamma\ndelta\nnew epsilon\nfrom target\n');
  assert.deepEqual(await Promise.all([inspectThreadDiff(first.id), inspectThreadDiff(second.id)]), before);
  assert.equal(run('status', '--porcelain'), '');
  await assert.rejects(mergeGroupCandidate(group, 'merge', async () => false), /验收已失效/);
  assert.equal(version(), head);
  // User merge defaults cannot turn publication into just a staged patch.
  run('config', 'branch.main.mergeOptions', '--squash');
  const published = await mergeGroupCandidate(group, 'all together', () => checkGroupCandidate(group));
  assert.equal(published.sha, version());
  assert.equal(published.branch, 'main');
  assert.equal(run('log', '-1', '--format=%T %P'), group.tree + ' ' + head);
  assert.equal(run('rev-list', '--count', 'HEAD'), '3');
  assert.deepEqual(fs.readFileSync(rootFile('binary 中文')), binary);
  assert.equal(fs.existsSync(rootFile('obsolete')), false);
  assert.equal(run('status', '--porcelain'), '');
  assert.equal((await discardGroupCandidate(group)).removed, true);
  assert.equal(fs.existsSync(group.cwd), false);
});

test('overlap fails with file and worker identity, discards the failed candidate and leaves both sources and main unchanged', async () => {
  const { worker, version, repo, build, run } = fixture();
  const first = await worker('first', file => fs.writeFileSync(file('tracked'), 'A\n'));
  const second = await worker('second', file => fs.writeFileSync(file('tracked'), 'B\n'));
  const head = version();
  const before = run('worktree', 'list', '--porcelain');
  await assert.rejects(build(first, second), /second.*冲突.*tracked/);
  assert.equal(version(), head);
  assert.equal(run('worktree', 'list', '--porcelain'), before);
  assert.equal(run('status', '--porcelain'), '');
  assert.match((await inspectThreadDiff(first.id)).patch, /\+A/);
  assert.match((await inspectThreadDiff(second.id)).patch, /\+B/);
  const stale = await inspectThreadDiff(first.id);
  const source = getStudioDatabase().getManagedWorktree(first.worktreeId);
  fs.writeFileSync(path.join(source.path, 'tracked'), 'changed\n');
  await assert.rejects(buildGroupCandidate(repo, [{ ...first, revision: stale.revision }]), /重新查看/);
});

test('candidate file or index changes invalidate review and default cleanup preserves those files', async () => {
  const { worker, git, build, version } = fixture();
  const member = await worker('one', file => fs.writeFileSync(file('new'), 'A\n'));
  const head = version();
  for (const mutation of ['new', 'ignored', 'tracked', 'staged']) {
    const group = await build(member);
    if (mutation === 'new') fs.writeFileSync(path.join(group.cwd, 'local'), 'outside change');
    if (mutation === 'ignored') fs.writeFileSync(path.join(group.cwd, 'new.ignored'), 'outside change');
    if (mutation === 'tracked') fs.writeFileSync(path.join(group.cwd, 'new'), 'outside change');
    if (mutation === 'staged') git(group.cwd, 'restore', '--staged', '--', 'new');
    if (mutation !== 'ignored') {
      await assert.rejects(checkGroupCandidate(group), /候选/);
      await assert.rejects(mergeGroupCandidate(group, 'merge', async () => {}), /候选/);
    }
    assert.equal((await discardGroupCandidate(group)).removed, false);
    assert.ok(fs.existsSync(group.cwd));
    assert.equal((await discardGroupCandidate(group, { force: true })).removed, true);
    assert.equal(version(), head);
  }
});

test('target commits, branch switches and staged or ignored edits cannot be overwritten', async () => {
  const { worker, rootFile, run, version, build } = fixture();
  const member = await worker('one', file => {
    fs.appendFileSync(file('.gitignore'), '!new.ignored\n');
    fs.writeFileSync(file('new.ignored'), 'A\n');
  });
  const head = version();
  const group = await build(member);
  const merge = () => mergeGroupCandidate(group, 'merge', async () => {});
  fs.writeFileSync(rootFile('tracked'), 'local staged\n');
  run('add', 'tracked');
  fs.appendFileSync(rootFile('tracked'), 'local unstaged\n');
  const before = run('diff', '--cached');
  await assert.rejects(merge(), /本地改动/);
  assert.equal(version(), head);
  assert.equal(run('diff', '--cached'), before);
  assert.match(fs.readFileSync(rootFile('tracked'), 'utf8'), /unstaged/);
  run('restore', '--staged', '--worktree', '--', 'tracked');
  fs.writeFileSync(rootFile('new.ignored'), 'must be preserved\n');
  await assert.rejects(merge());
  assert.equal(fs.readFileSync(rootFile('new.ignored'), 'utf8'), 'must be preserved\n');
  assert.equal(version(), head);
  fs.unlinkSync(rootFile('new.ignored'));
  run('switch', '-qc', 'other');
  await assert.rejects(merge(), /目标分支/);
  run('switch', '-q', 'main');
  run('commit', '-q', '--allow-empty', '-m', 'advance');
  await assert.rejects(merge(), /目标分支/);
  assert.equal((await discardGroupCandidate(group)).removed, true);
  const { worktreeId, branch, head: current, tree } = await build(member);
  const token = { worktreeId, branch, head: current, tree };
  run('commit', '-q', '--allow-empty', '-m', 'advance again');
  await assert.rejects(restoreGroupCandidate(token), /目标分支/);
  assert.deepEqual(await discardGroupCandidate(token), { removed: true });
  assert.deepEqual(await discardGroupCandidate(token), { removed: true });
});

test('resume uses only the registered worktree and pinned tree, and cannot be redirected at a worker', async () => {
  const { worker, build } = fixture();
  const member = await worker('one', file => fs.writeFileSync(file('new'), 'A\n'));
  const candidate = await build(member);
  const { worktreeId, head, branch, tree } = candidate;
  const token = { worktreeId, head, branch, tree };
  const restored = await restoreGroupCandidate(token);
  assert.deepEqual(restored, candidate);
  await assert.rejects(restoreGroupCandidate({ ...token, worktreeId: member.worktreeId }), /候选工作树/);
  fs.writeFileSync(path.join(candidate.cwd, 'new'), 'unreviewed\n');
  await assert.rejects(restoreGroupCandidate(token), /候选实际内容/);
  assert.equal((await discardGroupCandidate(token)).removed, false);
  assert.equal((await discardGroupCandidate(restored)).removed, false);
  assert.equal((await discardGroupCandidate(restored, { force: true })).removed, true);
  await assert.rejects(restoreGroupCandidate(token), /候选工作树/);
});

test('a concurrent duplicate approval cannot publish twice and a linked checkout cannot serve as the target', async () => {
  const { worker, run, build } = fixture();
  const member = await worker('one', file => fs.writeFileSync(file('new'), 'A\n'));
  const group = await build(member);
  const record = getStudioDatabase().getManagedWorktree(member.worktreeId);
  await assert.rejects(buildGroupCandidate(record.path, [member]), /主工作区/);
  const publish = () => mergeGroupCandidate(group, 'merge', async () => {});
  const results = await Promise.allSettled([publish(), publish()]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(run('rev-list', '--count', 'HEAD'), '2');
  assert.equal((await discardGroupCandidate(group)).removed, true);
});

test('a commit hook that changes the approved tree stops before publication', async () => {
  const { worker, rootFile, build, version, run } = fixture();
  const member = await worker('one', file => fs.writeFileSync(file('new'), 'A\n'));
  const group = await build(member);
  const head = version();
  run('config', 'core.hooksPath', rootFile('.git/hooks'));
  fs.writeFileSync(rootFile('.git/hooks/pre-commit'), '#!/bin/sh\necho unexpected > hook-change\ngit add hook-change\n', { mode: 0o755 });
  await assert.rejects(mergeGroupCandidate(group, 'merge', async () => {}), /实际提交/);
  assert.equal(version(), head);
  assert.equal(run('status', '--porcelain'), '');
  assert.equal((await discardGroupCandidate(group)).removed, false);
  assert.equal((await discardGroupCandidate(group, { force: true })).removed, true);
});

test('a late rejection between detached commit and publication never moves the target', async () => {
  const { worker, build, version, run } = fixture();
  const member = await worker('one', file => fs.writeFileSync(file('new'), 'A\n'));
  const group = await build(member);
  const head = version();
  let calls = 0;
  await assert.rejects(mergeGroupCandidate(group, 'merge', async () => {
    if (++calls > 1) throw new Error('成员已收到新指令');
  }), /成员已收到新指令/);
  assert.equal(calls, 2);
  assert.equal(version(), head);
  assert.equal(run('status', '--porcelain'), '');
  assert.equal((await discardGroupCandidate(group)).removed, true);
});

test('an interrupted confirmation reuses the exact detached commit and recovers its publication after later commits', async () => {
  const { worker, repo, build, run, version } = fixture();
  const member = await worker('one', file => fs.writeFileSync(file('new'), 'A\n'));
  const group = await build(member);
  const { worktreeId, branch, head, tree } = group;
  const token = { worktreeId, branch, head, tree };
  await assert.rejects(mergeGroupCandidate(group, 'first', () => true, async sha => {
    token.preparedSha = sha;
    assert.equal(version(), head);
    throw new Error('shutdown before publication');
  }), /shutdown before publication/);
  const sha = token.preparedSha;
  assert.equal(run('log', '-1', '--format=%T %P', sha), tree + ' ' + head);
  assert.deepEqual(await inspectGroupPublication(repo, token), { status: 'prepared', sha, branch });
  const restored = await restoreGroupCandidate(token);
  await assert.rejects(mergeGroupCandidate(restored, 'second', () => true, () => false), /保存/);
  assert.equal(version(), head);
  const published = await mergeGroupCandidate(restored, 'retry', () => true, prepared => assert.equal(prepared, sha));
  assert.equal(published.sha, sha);
  assert.equal(version(), sha);
  assert.equal(run('log', '-1', '--format=%s'), 'first');
  assert.equal(run('rev-list', '--count', 'HEAD'), '2');
  assert.deepEqual(await inspectGroupPublication(repo, token), { status: 'published', sha, branch });
  assert.equal((await discardGroupCandidate(token)).removed, true);
  run('commit', '-q', '--allow-empty', '-m', 'advance');
  run('switch', '-qc', 'other', head);
  assert.deepEqual(await inspectGroupPublication(repo, token), { status: 'published', sha, branch });
  await assert.rejects(inspectGroupPublication(repo, { ...token, tree: run('rev-parse', head + '^{tree}') }), /实际提交/);
});

test('a prepared commit on another branch is not a delivery and changed candidate files survive recovery cleanup', async () => {
  const { worker, repo, build, run, version } = fixture();
  const member = await worker('one', file => fs.writeFileSync(file('new'), 'A\n'));
  const group = await build(member);
  const { worktreeId, branch, head, tree } = group;
  const token = { worktreeId, branch, head, tree };
  await assert.rejects(mergeGroupCandidate(group, 'candidate', () => true, sha => {
    token.preparedSha = sha;
    return false;
  }), /保存/);
  assert.equal(version(), head);
  run('branch', 'other', token.preparedSha);
  assert.equal((await inspectGroupPublication(repo, token)).status, 'prepared');
  const external = path.join(group.cwd, 'personal');
  fs.writeFileSync(external, 'keep me\n');
  assert.equal((await inspectGroupPublication(repo, token)).status, 'stale');
  assert.equal((await discardGroupCandidate(token)).removed, false);
  assert.equal(fs.readFileSync(external, 'utf8'), 'keep me\n');
  fs.unlinkSync(external);
  run('commit', '-q', '--allow-empty', '-m', 'unrelated');
  assert.equal((await inspectGroupPublication(repo, token)).status, 'stale');
  assert.equal((await discardGroupCandidate(token)).removed, true);
});

test('source cleanup uses the original target revision and preserves staged, ignored, changed or user-retained data', async () => {
  const { worker, parent, build, version, git, run } = fixture({ manual: true });
  const member = await worker('cleanable', file => fs.writeFileSync(file('new'), 'reviewed\n'));
  const { path: cwd, branchName } = getStudioDatabase().getManagedWorktree(member.worktreeId);
  const { revision } = await inspectThreadDiff(member.id);
  const group = await build(member);
  const clean = () => cleanupGroupSource(member.id, group.head, revision);
  assert.equal((await clean()).removed, false);
  await mergeGroupCandidate(group, 'merge', () => true);
  await discardGroupCandidate(group);
  for (const thread of [member, parent]) updateThread(thread.id, { displayState: 'settled', internalSubstate: 'merged' });
  assert.equal((await cleanupGroupSource(member.id, version(), revision)).removed, false);
  assert.equal((await cleanupGroupSource(member.id, group.head, 'old-revision')).removed, false);
  saveTeamSettings({ autoCleanupWorktreeOnDelivery: false });
  try {
    assert.equal((await clean()).removed, false);
  } finally {
    saveTeamSettings({ autoCleanupWorktreeOnDelivery: true });
  }
  run('worktree', 'lock', cwd);
  assert.equal((await clean()).removed, false);
  run('worktree', 'unlock', cwd);
  const lock = path.join(git(cwd, 'rev-parse', '--absolute-git-dir'), 'index.lock');
  fs.writeFileSync(lock, '', { flag: 'wx' });
  assert.equal((await clean()).removed, false);
  fs.unlinkSync(lock);
  git(cwd, 'add', 'new');
  assert.equal((await clean()).removed, false);
  assert.equal(git(cwd, 'diff', '--cached', '--name-only'), 'new');
  git(cwd, 'restore', '--staged', '--', 'new');
  const local = path.join(cwd, 'local.ignored');
  fs.writeFileSync(local, 'private');
  assert.equal((await clean()).removed, false);
  assert.equal(fs.readFileSync(local, 'utf8'), 'private');
  fs.unlinkSync(local);
  fs.writeFileSync(path.join(cwd, 'new'), 'other\n');
  assert.equal((await clean()).removed, false);
  fs.writeFileSync(path.join(cwd, 'new'), 'reviewed\n');
  assert.deepEqual(await clean(), { removed: true });
  assert.equal(fs.existsSync(cwd), false);
  assert.equal(run('branch', '--list', branchName), '');
  assert.equal(getThread(member.id).internalSubstate, 'merged');
  assert.equal(getThread(member.id).worktreeId, '');
  assert.equal(getThread(member.id).branchName, '');
  assert.deepEqual(await clean(), { removed: true });
});

test('even a reviewed source commit is retained as independent history on its branch', async () => {
  const { worker, parent, build, git, run } = fixture({ manual: true });
  const member = await worker('committed', file => fs.writeFileSync(file('new'), 'reviewed\n'));
  const { path: cwd, branchName } = getStudioDatabase().getManagedWorktree(member.worktreeId);
  git(cwd, 'add', 'new');
  git(cwd, 'commit', '-qm', 'user history');
  const extra = git(cwd, 'rev-parse', 'HEAD');
  const { revision } = await inspectThreadDiff(member.id);
  const group = await build(member);
  await mergeGroupCandidate(group, 'merge', () => true);
  await discardGroupCandidate(group);
  for (const thread of [member, parent]) updateThread(thread.id, { displayState: 'settled', internalSubstate: 'merged' });
  assert.equal((await cleanupGroupSource(member.id, group.head, revision)).removed, false);
  assert.equal(run('rev-parse', branchName), extra);
  assert.equal(fs.existsSync(cwd), true);
  assert.equal(getThread(member.id).worktreeId, member.worktreeId);
});
