'use strict';

require('./helpers/isolated-studio-data.cjs');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { backgroundProcesses } = require('../../electron/main/domains/terminal/index.cjs');
const { roomBoard } = require('../../electron/main/domains/team/team-room-board.cjs');
const { updateThreadEvent } = require('../../electron/main/domains/team/team-thread-store.cjs');
const {
  appendThreadEvent, approveThreadPlan, createThread, decideRoomReview, deliverThreadWorktree, discardThreadWorktree, finalizeThreadWorktree,
  getThread, groupWorktreePolicy, inspectThreadDiff, inspectThreadMergeConflicts, inspectThreadRuntimeLocation, listThreadEvents,
  prepareThreadWorktree, recoverTeamThreadsOnStartup, refreshRoomWorktreeStats, resolveThreadExecutionCwd, runThreadVerification, triggerThreadAutoReview,
  saveTeamBot, saveTeamSettings, sendThreadMessage, setThreadExecutorForTest, updateThread, waitForTeamExecutionsForTest,
} = require('../../electron/main/domains/team/index.cjs');

test.after(closeStudioDatabase);

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const read = (cwd, file) => fs.readFileSync(path.join(cwd, file), 'utf8');
const write = (cwd, file, body) => fs.writeFileSync(path.join(cwd, file), body);

function createRoom({ nested = false, withGit = true, kind = 'orchestrator' } = {}) {
  const repo = fs.mkdtempSync(path.join(process.env.PI_STUDIO_USER_DATA, 'room-'));
  const workspace = nested ? path.join(repo, '项目目录') : repo;
  fs.mkdirSync(workspace, { recursive: true });
  write(workspace, 'tracked', 'base\n');
  if (withGit) {
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.name', 'Room Test');
    git(repo, 'config', 'user.email', 'room@example.com');
    git(repo, 'add', '.');
    git(repo, 'commit', '-m', 'base');
  }
  const root = createThread(workspace, {
    title: '优化', kind, room: true, isolation: 'worktree', displayState: 'ready',
  });
  const member = (isolation = 'workspace') => createThread(workspace, {
    kind: 'worker', parentThreadId: root.id, title: '测试工程师', isolation, displayState: 'ready',
  });
  return { repo, root, member };
}

test('a room owns one checkout across planning, concurrent borrowers, restart and subsequent tasks', async () => {
  const { root, repo, member } = createRoom({ nested: true });
  const a = member();
  const b = member();
  assert.throws(() => resolveThreadExecutionCwd(a), /尚未就绪/);
  const [owner, borrowed, second] = await Promise.all([root, a, b].map(t => prepareThreadWorktree(t)));
  assert.ok(owner.worktreeId);
  assert.equal(groupWorktreePolicy(owner.worktreeId), 'locked');
  assert.equal(path.basename(owner.cwd), '项目目录');
  assert.notEqual(fs.realpathSync(owner.cwd), fs.realpathSync(root.workspace));
  assert.equal(borrowed.cwd, owner.cwd);
  assert.equal(second.cwd, owner.cwd);
  assert.equal(borrowed.worktreeId, '');
  assert.equal(borrowed.shared, true);
  assert.equal(git(repo, 'worktree', 'list', '--porcelain').match(/^worktree /gm).length, 2);
  assert.equal((await finalizeThreadWorktree(root.id)).changed, false);
  assert.equal(await finalizeThreadWorktree(a.id), null);
  await assert.rejects(discardThreadWorktree(a.id, { force: true }), /共享/);
  await assert.rejects(deliverThreadWorktree(a.id), /共享/);
  closeStudioDatabase();
  assert.equal(resolveThreadExecutionCwd(getThread(b.id)).cwd, owner.cwd);
  assert.equal((await inspectThreadRuntimeLocation(getThread(a.id))).cwd, owner.cwd);
  assert.equal((await prepareThreadWorktree(getThread(root.id))).worktreeId, owner.worktreeId);
  write(borrowed.cwd, 'tracked', 'room\n');
  assert.equal(read(second.cwd, 'tracked'), 'room\n');
  assert.equal(read(root.workspace, 'tracked'), 'base\n');
  assert.equal((await refreshRoomWorktreeStats(a)).changedFiles, 1);
  assert.equal((await inspectThreadDiff(a.id)).changedFiles, 0);
  assert.equal((await inspectThreadDiff(root.id)).changedFiles, 1);
  updateThread(b.id, { displayState: 'running', internalSubstate: 'working' });
  await assert.rejects(deliverThreadWorktree(root.id), /仍在执行/);
  await assert.rejects(discardThreadWorktree(root.id, { force: true }), /仍在执行/);
  updateThread(b.id, { displayState: 'ready' });
  git(repo, 'switch', '-q', '-c', 'other');
  await assert.rejects(deliverThreadWorktree(root.id), /分支已变化/);
  git(repo, 'switch', '-q', 'main');
  const { revision: expectedRevision } = await inspectThreadDiff(root.id);
  assert.deepEqual((await inspectThreadMergeConflicts(root.id, { expectedRevision })).conflicts, []);
  const result = await deliverThreadWorktree(root.id, { mode: 'merge', expectedRevision });
  assert.equal(result.targetBranch, 'main');
  assert.equal(listThreadEvents(root.id).at(-1).payload.targetBranch, 'main');
  assert.equal(read(root.workspace, 'tracked'), 'room\n');
  assert.equal(getThread(root.id).displayState, 'ready');
  assert.equal(getThread(root.id).worktreeId, '');
  const next = await prepareThreadWorktree(a);
  assert.notEqual(next.cwd, owner.cwd);
  assert.equal(read(next.cwd, 'tracked'), 'room\n');
  assert.equal((await inspectThreadDiff(root.id)).changedFiles, 0);
});

async function mergeRoom(t, { extra = false, unknown = false } = {}) {
  const { root, repo } = createRoom({ nested: true });
  const bot = saveTeamBot({ name: '合入验收 ' + root.id.slice(0, 8), engineId: 'pi-studio' });
  let version = 0;
  setThreadExecutorForTest(async ({ thread, worktreeInfo: { cwd }, task }) => {
    if (thread.id === root.id) return { status: 'completed', summary: '复核完成\n```pi-review\n{"verdict":"pass","items":[]}\n```' };
    if (task.displayText.includes('编码')) {
      write(cwd, 'tracked', 'version ' + ++version);
      if (extra) write(cwd, 'extra', 'unclaimed');
    } else write(cwd, 'test', read(cwd, 'tracked'));
    return { status: 'completed', summary: '完成' };
  });
  t.after(() => setThreadExecutorForTest(null));
  const run = async () => {
    const event = appendThreadEvent(root.id, { kind: 'plan_proposal', payload: { roomPlan: true, nodes: [
      { key: 'code', title: '编码', botPresetId: bot.id, writePaths: unknown ? undefined : ['tracked'] },
      { key: 'test', title: '测试', botPresetId: bot.id, writePaths: ['test'], dependsOnKeys: ['code'] },
    ] } });
    approveThreadPlan(root.id, event.id);
    await waitForTeamExecutionsForTest();
    assert.equal(roomBoard(root.id).review?.state, 'pending', getThread(root.id).lastError);
    return event;
  };
  const accept = () => decideRoomReview(root.id, roomBoard(root.id).review.eventId, { action: 'accept' });
  const merge = async () => {
    const { revision: expectedRevision } = await inspectThreadDiff(root.id);
    assert.ok(expectedRevision);
    await deliverThreadWorktree(root.id, { expectedRevision });
    const notice = listThreadEvents(root.id).at(-1);
    assert.equal(notice.kind, 'system_notice');
    assert.equal(notice.payload.deliveryMode, 'merge');
    assert.equal(notice.payload.targetBranch, 'main');
    return notice.payload;
  };
  return { root, repo, run, accept, merge };
}

test('a guarded room merge belongs to the accepted rework and survives restart', async t => {
  const { root, run, accept, merge } = await mergeRoom(t);
  const plan = await run();
  const previous = roomBoard(root.id);
  decideRoomReview(root.id, previous.review.eventId, {
    action: 'return', taskIds: [previous.tasks[0].id], feedback: '修正后重新验证',
  });
  await waitForTeamExecutionsForTest();
  const { review } = roomBoard(root.id);
  assert.notEqual(review.eventId, previous.review.eventId);
  accept();
  closeStudioDatabase();
  const receipt = await merge();
  assert.equal(receipt.roomMergePlanId, plan.id);
  assert.equal(receipt.roomMergeReviewEventId, review.eventId);
  assert.equal(read(root.workspace, 'test'), 'version 2');
});

for (const scenario of ['pending', 'undeclared paths', 'extra file', 'new content', 'new checkout', 'mixed batches',
  'non-room plan', 'automatic delivery', 'modified commit']) {
  test('a room merge remains independent without exact attribution: ' + scenario, async t => {
    const { root, repo, run, accept, merge } = await mergeRoom(t, {
      extra: scenario === 'extra file', unknown: scenario === 'undeclared paths',
    });
    const plan = await run();
    if (scenario !== 'pending') accept();
    if (scenario === 'new content') write(resolveThreadExecutionCwd(getThread(root.id)).cwd, 'tracked', 'later edit');
    if (scenario === 'new checkout') {
      await discardThreadWorktree(root.id, { force: true });
      const tree = await prepareThreadWorktree(getThread(root.id));
      write(tree.cwd, 'tracked', 'version 1');
      write(tree.cwd, 'test', 'version 1');
    }
    if (scenario === 'mixed batches') {
      await run();
      accept();
    }
    if (scenario === 'non-room plan') updateThreadEvent(plan.id, { payload: { roomPlan: false } });
    if (scenario === 'automatic delivery') updateThreadEvent(plan.id, { payload: { autoDelivery: true } });
    if (scenario === 'modified commit') {
      const hooks = path.join(repo, '.git', 'hooks');
      fs.mkdirSync(hooks, { recursive: true });
      git(repo, 'config', 'core.hooksPath', hooks);
      write(hooks, 'pre-commit', '#!/bin/sh\nif [ "$(git branch --show-current)" = main ]; then echo hook > hook && git add hook; fi\n');
      fs.chmodSync(path.join(hooks, 'pre-commit'), 0o755);
    }
    const receipt = await merge();
    if (scenario === 'modified commit') assert.equal(git(repo, 'show', 'HEAD:hook'), 'hook');
    assert.equal(receipt.roomMergePlanId, undefined);
    assert.equal(receipt.roomMergeReviewEventId, undefined);
  });
}

test('room reviews use the inspected checkout read-only and a must-fix finding blocks approval', async t => {
  const { root, member } = createRoom({ nested: true });
  const reviewer = saveTeamBot({ name: '验收员', engineId: 'codex' });
  const calls = [];
  setThreadExecutorForTest(async ({ task, worktreeInfo }) => {
    calls.push({ access: task.fileAccess, cwd: worktreeInfo.cwd, isolated: worktreeInfo.isolated });
    const note = { filePath: 'tracked', startLine: 1, severity: 'must_fix', body: '需修订' };
    return { status: 'completed', summary: JSON.stringify({ verdict: 'approved', summary: '存在问题', notes: [note] }) };
  });
  t.after(() => setThreadExecutorForTest(null));
  for (const subject of [root, member('worktree')]) {
    const tree = await prepareThreadWorktree(subject);
    write(tree.cwd, 'tracked', subject.id);
    await finalizeThreadWorktree(subject.id);
    const result = await triggerThreadAutoReview(subject.id, { reviewerBotId: reviewer.id });
    assert.deepEqual(calls.at(-1), { access: 'read-only', cwd: tree.cwd, isolated: true });
    assert.equal(result.verdict, 'changes_requested');
    assert.equal(getThread(subject.id).reviewVerdict, 'changes_requested');
  }
  assert.equal(read(root.workspace, 'tracked'), 'base\n');
});

test('room reviews cannot publish stale approval or notes after a file or answer changes', async t => {
  const { root } = createRoom();
  const tree = await prepareThreadWorktree(root);
  write(tree.cwd, 'tracked', 'first\n');
  await finalizeThreadWorktree(root.id);
  updateThread(root.id, { reviewVerdict: 'changes_requested' });
  t.after(() => setThreadExecutorForTest(null));
  for (const mutate of [
    () => write(tree.cwd, 'tracked', 'other\n'),
    () => appendThreadEvent(root.id, { kind: 'agent_turn', content: 'New answer' }),
  ]) {
    setThreadExecutorForTest(async () => {
      mutate();
      const note = { filePath: 'tracked', severity: 'suggestion', body: '旧版本意见' };
      return { status: 'completed', summary: JSON.stringify({ verdict: 'approved', summary: '旧版本通过', notes: [note] }) };
    });
    await assert.rejects(triggerThreadAutoReview(root.id), /重新审查|重新查看/);
    assert.equal(getThread(root.id).reviewVerdict, 'changes_requested');
    assert.ok(!listThreadEvents(root.id).some(event => event.payload.reviewId));
  }
});

test('room verification pins the checkout even without a caller-supplied revision', async () => {
  const { root } = createRoom({ nested: true });
  const tree = await prepareThreadWorktree(root);
  write(tree.cwd, 'tracked', 'first\n');
  await finalizeThreadWorktree(root.id);
  const diff = await inspectThreadDiff(root.id);
  const changed = await runThreadVerification(root.id, { command: 'echo other > tracked' });
  assert.equal(changed.ok, false);
  assert.equal(changed.summary.revision, diff.revision);
  assert.match(changed.summary.stderr, /验证期间/);
  assert.equal(getThread(root.id).verifyStatus, 'failed');
  // A crash can leave a persisted status, but only a live command owns the slot.
  updateThread(root.id, { verifyStatus: 'running' });
  recoverTeamThreadsOnStartup();
  assert.equal(getThread(root.id).verifyStatus, 'failed');
  assert.match(getThread(root.id).verifySummary.stderr, /中断/);
  const [retry] = await Promise.all([
    runThreadVerification(root.id, { command: 'echo checked' }),
    assert.rejects(runThreadVerification(root.id, { command: 'echo duplicate' }), /验证正在进行/),
  ]);
  assert.equal(retry.ok, true);
  assert.equal(retry.summary.revision, (await inspectThreadDiff(root.id)).revision);
  assert.notEqual(retry.summary.revision, diff.revision);
});

test('room merge pins both the reviewed patch and target while resolving conflicts', async () => {
  const { root, repo } = createRoom();
  const tree = await prepareThreadWorktree(root);
  write(tree.cwd, 'tracked', 'room\n');
  await finalizeThreadWorktree(root.id);
  const { revision } = await inspectThreadDiff(root.id);
  write(tree.cwd, 'tracked', 'changed\n');
  await assert.rejects(inspectThreadMergeConflicts(root.id, { expectedRevision: revision }), /重新查看/);
  assert.equal(git(tree.cwd, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'HEAD'));
  write(tree.cwd, 'tracked', 'room\n');
  write(repo, 'tracked', 'main\n');
  git(repo, 'commit', '-am', 'new base');
  await assert.rejects(deliverThreadWorktree(root.id, { mode: 'merge', expectedRevision: revision }), /重新查看/);
  const { revision: expectedRevision } = await inspectThreadDiff(root.id);
  const report = await inspectThreadMergeConflicts(root.id, { expectedRevision });
  assert.deepEqual(report.conflicts.map(c => c.filePath), ['tracked']);
  const resolvedFiles = { tracked: 'resolved\n' };
  write(tree.cwd, 'other', 'unseen\n');
  await assert.rejects(deliverThreadWorktree(root.id, { mode: 'merge', expectedRevision, resolvedFiles }), /重新查看/);
  assert.equal(read(repo, 'tracked'), 'main\n');
  fs.unlinkSync(path.join(tree.cwd, 'other'));
  const result = await deliverThreadWorktree(root.id, { mode: 'merge', expectedRevision, resolvedFiles });
  assert.equal(result.targetBranch, 'main');
  assert.equal(read(repo, 'tracked'), 'resolved\n');
  assert.equal(getThread(root.id).worktreeId, '');
  assert.equal((await inspectThreadDiff(root.id)).changed, false);
});

test('room merge preserves literal paths through conflict preview and resolution', async () => {
  const { root, repo } = createRoom();
  git(repo, 'config', 'core.quotePath', 'true');
  const file = process.platform === 'win32' ? '退款记录.txt' : '退款"记录"\t明细\n.txt';
  write(repo, file, 'base\n');
  git(repo, 'add', '--', file);
  git(repo, 'commit', '-m', 'add refund file');
  const tree = await prepareThreadWorktree(root);
  write(tree.cwd, file, '工作间\n');
  await finalizeThreadWorktree(root.id);
  write(repo, file, '原分支\n');
  git(repo, 'commit', '-am', 'adjust refund');
  const { revision: expectedRevision } = await inspectThreadDiff(root.id);
  const { conflicts } = await inspectThreadMergeConflicts(root.id, { expectedRevision });
  assert.deepEqual(conflicts.map(c => c.filePath), [file]);
  assert.equal(conflicts[0].kind, 'both_modified');
  assert.equal(conflicts[0].baseContent, 'base\n');
  assert.equal(conflicts[0].oursContent, '原分支\n');
  assert.equal(conflicts[0].theirsContent, '工作间\n');
  await deliverThreadWorktree(root.id, { expectedRevision, resolvedFiles: { [file]: '已合并\n' } });
  assert.equal(read(repo, file), '已合并\n');
  assert.equal(git(repo, 'status', '--porcelain'), '');
});

for (const [kind, bytes, attributes] of [
  ['binary', [0, 1]],
  ['invalid UTF-8', [0xff, 0xfe]],
  ['Git binary', 'valid ASCII bytes', 'tracked binary\n'],
]) {
  test(`room merge rejects ${kind} conflicts before text preview or direct resolution`, async () => {
    const { root, repo } = createRoom();
    if (attributes) {
      write(repo, '.gitattributes', attributes);
      git(repo, 'add', '.gitattributes');
      git(repo, 'commit', '-m', 'mark as binary');
    }
    const tree = await prepareThreadWorktree(root);
    const theirs = Buffer.from(bytes);
    write(tree.cwd, 'tracked', theirs);
    await finalizeThreadWorktree(root.id);
    write(repo, 'tracked', 'main\n');
    git(repo, 'commit', '-am', 'change original');
    const head = git(repo, 'rev-parse', 'HEAD');
    const { revision: expectedRevision } = await inspectThreadDiff(root.id);
    await assert.rejects(inspectThreadMergeConflicts(root.id, { expectedRevision }), /tracked.*(二进制|UTF-8)/);
    await assert.rejects(deliverThreadWorktree(root.id, {
      expectedRevision, resolvedFiles: { tracked: 'lossy edit\n' },
    }), /tracked.*(二进制|UTF-8)/);
    assert.equal(git(repo, 'rev-parse', 'HEAD'), head);
    assert.equal(git(repo, 'status', '--porcelain'), '');
    assert.equal(read(repo, 'tracked'), 'main\n');
    assert.deepEqual(fs.readFileSync(path.join(tree.cwd, 'tracked')), theirs);
    assert.equal(getThread(root.id).worktreeId, tree.worktreeId);
  });
}

test('room merge distinguishes deleting a file from keeping an empty file on either branch', async () => {
  const { root, repo } = createRoom();
  const cases = [
    ['left-delete', 'deleted_by_us', null],
    ['left-keep', 'deleted_by_us', ''],
    ['right-delete', 'deleted_by_them', null],
    ['right-keep', 'deleted_by_them', ''],
  ];
  for (const [file] of cases) write(repo, file, `original ${file}\n`);
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'add records');
  const tree = await prepareThreadWorktree(root);
  for (const [file, kind] of cases) {
    const leftDeleted = kind === 'deleted_by_us';
    fs.unlinkSync(path.join(leftDeleted ? repo : tree.cwd, file));
    write(leftDeleted ? tree.cwd : repo, file, '');
  }
  git(repo, 'commit', '-am', 'delete or clear records');
  await finalizeThreadWorktree(root.id);
  const { revision: expectedRevision } = await inspectThreadDiff(root.id);
  const { conflicts } = await inspectThreadMergeConflicts(root.id, { expectedRevision });
  assert.deepEqual(conflicts.map(c => [c.filePath, c.kind]), cases.map(([file, kind]) => [file, kind]));
  assert.ok(conflicts.every(c => c.oursContent === '' && c.theirsContent === ''));
  const resolvedFiles = Object.fromEntries(cases.map(([file, , result]) => [file, result]));
  await deliverThreadWorktree(root.id, { expectedRevision, resolvedFiles });
  for (const [file, , result] of cases) {
    assert.equal(fs.existsSync(path.join(repo, file)), result !== null);
    assert.equal(git(repo, 'ls-tree', '--name-only', 'HEAD', '--', file), result === null ? '' : file);
    if (result !== null) assert.equal(read(repo, file), result);
  }
  assert.equal(git(repo, 'status', '--porcelain'), '');
});

test('a managed command retains its clean member checkout and blocks mutations until stopped', async t => {
  const { root, member } = createRoom();
  const child = member('worktree');
  const tree = await prepareThreadWorktree(child);
  backgroundProcesses.start({
    threadId: child.id, roomId: root.id, command: 'pnpm run dev',
    execute: signal => new Promise(resolve => signal.addEventListener('abort', () =>
      resolve({ ok: false, error: { code: 'aborted' } }), { once: true })),
  });
  t.after(() => backgroundProcesses.dispose(child.id));
  assert.equal((await finalizeThreadWorktree(child.id)).status, 'finished');
  assert.equal(fs.existsSync(tree.cwd), true);
  await assert.rejects(discardThreadWorktree(child.id, { force: true }), /后台进程/);
  await assert.rejects(discardThreadWorktree(root.id, { force: true }), /后台进程/);
  await backgroundProcesses.dispose(child.id);
  await discardThreadWorktree(child.id, { force: true });
  assert.equal(fs.existsSync(tree.cwd), false);
});

test('an extra checkout starts at the room snapshot and only its own reviewed patch can return', async () => {
  const { root, repo, member } = createRoom();
  const owner = await prepareThreadWorktree(root);
  write(owner.cwd, 'tracked', 'staged\n');
  git(owner.cwd, 'add', 'tracked');
  write(owner.cwd, 'tracked', 'room\n');
  write(owner.cwd, 'untracked', 'new\n');
  const id = member('worktree').id;
  const additional = await prepareThreadWorktree(getThread(id));
  assert.notEqual(additional.cwd, owner.cwd);
  assert.equal(additional.baseBranch, owner.branchName);
  assert.equal(read(additional.cwd, 'tracked'), 'room\n');
  assert.equal(read(additional.cwd, 'untracked'), 'new\n');
  assert.equal((await inspectThreadDiff(id)).changed, false);
  write(additional.cwd, 'result', 'first\n');
  const stale = (await inspectThreadDiff(id)).revision;
  write(additional.cwd, 'result', 'final\n');
  await finalizeThreadWorktree(id);
  const diff = await inspectThreadDiff(id);
  assert.deepEqual(diff.files.map(f => f.path), ['result']);
  await assert.rejects(deliverThreadWorktree(root.id), /测试工程师.*合回工作空间/);
  await assert.rejects(discardThreadWorktree(root.id, { force: true }), /测试工程师/);
  await assert.rejects(deliverThreadWorktree(id, { mode: 'merge' }), /合回工作空间/);
  await assert.rejects(deliverThreadWorktree(id, { mode: 'apply', expectedRevision: stale }), /重新查看/);
  write(owner.cwd, 'parallel', 'room\n');
  await deliverThreadWorktree(id, { mode: 'apply', expectedRevision: diff.revision });
  assert.equal(getThread(id).worktreeId, '');
  assert.equal(getThread(root.id).changedFiles, 4);
  assert.equal(read(owner.cwd, 'result'), 'final\n');
  assert.equal(read(owner.cwd, 'parallel'), 'room\n');
  assert.equal(read(owner.cwd, 'tracked'), 'room\n');
  assert.equal(git(owner.cwd, 'show', ':tracked'), 'staged');
  assert.equal(git(owner.cwd, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'HEAD'));
  assert.equal(git(repo, 'status', '--porcelain'), '');
});

test('conflicting work in the room and extra checkout survives a rejected handoff', async () => {
  const { root, repo, member } = createRoom();
  const owner = await prepareThreadWorktree(root);
  const child = member('worktree');
  const separate = await prepareThreadWorktree(child);
  write(separate.cwd, 'tracked', 'member\n');
  write(owner.cwd, 'tracked', 'lead\n');
  await finalizeThreadWorktree(child.id);
  const diff = await inspectThreadDiff(child.id);
  await assert.rejects(deliverThreadWorktree(child.id, { mode: 'apply', expectedRevision: diff.revision }));
  assert.equal(read(separate.cwd, 'tracked'), 'member\n');
  assert.equal(read(owner.cwd, 'tracked'), 'lead\n');
  assert.equal(read(repo, 'tracked'), 'base\n');
  assert.equal(getThread(child.id).worktreeId, separate.worktreeId);
});

test('a retained delivery never becomes the checkout for the next task', async t => {
  const { root, repo } = createRoom({ kind: 'standalone' });
  saveTeamSettings({ autoCleanupWorktreeOnDelivery: false });
  t.after(() => saveTeamSettings({ autoCleanupWorktreeOnDelivery: true }));
  const owner = await prepareThreadWorktree(root);
  write(owner.cwd, 'tracked', 'delivered\n');
  await finalizeThreadWorktree(root.id);
  await deliverThreadWorktree(root.id);
  write(repo, 'later', 'after delivery\n');
  git(repo, 'add', 'later');
  git(repo, 'commit', '-m', 'new baseline');
  const next = await prepareThreadWorktree(getThread(root.id));
  assert.notEqual(next.worktreeId, owner.worktreeId);
  assert.equal(read(owner.cwd, 'tracked'), 'delivered\n');
  assert.equal(read(next.cwd, 'later'), 'after delivery\n');
  assert.equal((await inspectThreadDiff(root.id)).changed, false);
});

test('borrowers fail closed if a registered room checkout disappears', async () => {
  const { root, member } = createRoom();
  const child = member();
  const { cwd } = await prepareThreadWorktree(root);
  fs.renameSync(cwd, cwd + '-offline');
  assert.throws(() => resolveThreadExecutionCwd(child), /工作空间的工作树不可用/);
  await assert.rejects(prepareThreadWorktree(child), /工作空间的工作树不可用/);
  assert.equal((await inspectThreadRuntimeLocation(child)).hadMissingWorktree, true);
});

test('a non-Git room advertises no isolation and cannot silently create a writable extra checkout', async () => {
  const { root, member } = createRoom({ withGit: false });
  const borrower = member();
  const shared = await prepareThreadWorktree(borrower);
  const location = await inspectThreadRuntimeLocation(borrower);
  assert.equal(location.kind, 'shared');
  assert.equal(location.cwd, root.workspace);
  assert.equal(shared.isolated, false);
  assert.equal(shared.cwd, root.workspace);
  assert.equal(getThread(root.id).worktreeId, '');
  await assert.rejects(prepareThreadWorktree(member('worktree')), /本地 Git/);
  git(root.workspace, 'init', '-b', 'main');
  await assert.rejects(prepareThreadWorktree(root), /可用提交/);
});

test('only explicit approval grants a writable Codex invocation for that card, never its next conversation', async () => {
  const { root } = createRoom();
  const dir = fs.mkdtempSync(path.join(process.env.PI_STUDIO_USER_DATA, 'codex-args-'));
  const binaryPath = path.join(dir, 'codex');
  const capture = path.join(dir, 'args.jsonl');
  // Capture just the invocation options, without calling a provider or loading a CLI profile.
  fs.writeFileSync(binaryPath, `#!${process.execPath}
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('1.0.0'); process.exit(0); }
const flags = args.slice(0, args.indexOf('--'));
require('node:fs').appendFileSync(${JSON.stringify(capture)}, JSON.stringify(flags) + '\\n');
console.log(JSON.stringify({type: 'thread.started', thread_id: 'test-run-' + process.pid}));
console.log(JSON.stringify({type: 'item.completed', item: {type: 'agent_message', text: 'ok'}}));
`, { mode: 0o755 });
  const writer = saveTeamBot({ name: '编辑参数检查', engineId: 'codex',
    customEngine: { binaryPath, args: ['--no-color'] } });
  const approve = async (paths, options, isolation = 'workspace', automation = null) => {
    const event = appendThreadEvent(root.id, {
      kind: 'plan_proposal', resolved: false, payload: { roomPlan: true, nodes: [
        { key: 'edit', title: '检查编辑参数', botPresetId: writer.id, writePaths: paths, isolation, allowWorkspaceEdits: true },
      ] },
    });
    const approval = approveThreadPlan(root.id, event.id, { autoAdvance: false, ...options }, automation);
    await waitForTeamExecutionsForTest();
    const member = getThread(approval.threads[0].id);
    assert.equal(member.displayState, 'ready', member.lastError);
    assert.equal(member.permissionMode, 'cli_default');
    assert.equal(approval.event.payload.nodes[0].allowWorkspaceEdits, undefined);
    return { member, payload: approval.event.payload };
  };
  const before = await approve(['tracked']);
  assert.equal(before.payload.allowWorkspaceEdits, false);
  assert.ok(before.member.engineSessionId);
  const granted = await approve(['tracked'], { allowWorkspaceEdits: true });
  assert.equal(granted.payload.allowWorkspaceEdits, true);
  assert.deepEqual(granted.payload.workspaceEditTaskIds, granted.payload.taskIds);
  assert.equal(granted.member.id, before.member.id);
  assert.equal(granted.member.engineSessionId, '');
  sendThreadMessage(granted.member.id, { content: '解释刚才的检查' });
  await waitForTeamExecutionsForTest();
  const read = await approve([], { allowWorkspaceEdits: true });
  assert.deepEqual(read.payload.workspaceEditTaskIds, []);
  await approve(undefined, { allowWorkspaceEdits: true });
  await approve(['tracked'], { allowWorkspaceEdits: 'true' });
  const automatic = await approve(['tracked'], { allowWorkspaceEdits: true }, 'workspace', {});
  assert.equal(automatic.payload.allowWorkspaceEdits, false);
  const independent = await approve(['tracked'], { allowWorkspaceEdits: true }, 'worktree');
  assert.notEqual(independent.member.id, granted.member.id);
  assert.equal(independent.member.engineSessionId, '');
  const flags = fs.readFileSync(capture, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(flags.length, 8);
  assert.ok(flags[0].includes('--no-color'));
  assert.deepEqual(flags[1], ['exec', '--json', '--sandbox', 'workspace-write']);
  assert.deepEqual(flags[7], flags[1]);
  assert.deepEqual(flags[2], flags[0]);
  assert.deepEqual(flags[3], ['exec', '--json', '--sandbox', 'read-only']);
  for (const [i, args] of flags.entries()) {
    assert.doesNotMatch(args.join(' '), /dangerously/);
    if (i !== 1 && i !== 7) assert.doesNotMatch(args.join(' '), /workspace-write/);
  }
});

test('edit consent cannot make a non-Git fallback writable or affect other engines', async t => {
  const runs = [];
  setThreadExecutorForTest(async ({ task }) => {
    runs.push([task.allowWorkspaceEdits, task.fileAccess]);
    return { status: 'completed', summary: 'ok' };
  });
  t.after(() => setThreadExecutorForTest(null));
  for (const engineId of ['codex', 'antigravity-cli']) {
    const { root } = createRoom({ withGit: engineId !== 'codex' });
    const worker = saveTeamBot({ name: '检查' + engineId, engineId });
    const plan = appendThreadEvent(root.id, {
      kind: 'plan_proposal', resolved: false, payload: { roomPlan: true, nodes: [
        { key: 'edit', title: '检查编辑', botPresetId: worker.id, writePaths: ['tracked'] },
      ] },
    });
    approveThreadPlan(root.id, plan.id, { autoAdvance: false, allowWorkspaceEdits: true });
    await waitForTeamExecutionsForTest();
  }
  assert.deepEqual(runs, [[undefined, 'read-only'], [undefined, undefined]]);
});

test('an approved dependency waits for a reviewed handoff, rejects discard and resumes in the room', async t => {
  const { root, repo } = createRoom();
  const tree = await prepareThreadWorktree(root);
  const calls = [];
  setThreadExecutorForTest(async ({ worktreeInfo }) => {
    calls.push(worktreeInfo.cwd);
    if (worktreeInfo.shared) calls.push(read(worktreeInfo.cwd, 'result'));
    else write(worktreeInfo.cwd, 'result', 'from independent member');
    return { status: 'completed', summary: '完成' };
  });
  t.after(() => setThreadExecutorForTest(null));
  const writer = saveTeamBot({ name: '代码修改', engineId: 'pi-studio' });
  const tester = saveTeamBot({ name: '代码验证', engineId: 'pi-studio' });
  const event = appendThreadEvent(root.id, {
    kind: 'plan_proposal', resolved: false, payload: { roomPlan: true, nodes: [
      { key: 'edit', title: '独立修改', botPresetId: writer.id, isolation: 'worktree', writePaths: ['result'] },
      { key: 'test', title: '测试', botPresetId: tester.id, isolation: 'workspace', dependsOnKeys: ['edit'] },
    ] },
  });
  const { threads } = approveThreadPlan(root.id, event.id, { autoAdvance: false });
  await waitForTeamExecutionsForTest();
  assert.equal(calls.length, 1);
  assert.notEqual(calls[0], tree.cwd);
  assert.equal(getThread(root.id).displayState, 'needs_you');
  assert.equal(getThread(root.id).internalSubstate, 'orchestrating');
  const independent = threads.find(t => t.isolation === 'worktree');
  await assert.rejects(discardThreadWorktree(independent.id, { force: true }), /取消分工/);
  const { revision } = await inspectThreadDiff(independent.id);
  await deliverThreadWorktree(independent.id, { mode: 'apply', expectedRevision: revision });
  await waitForTeamExecutionsForTest();
  assert.deepEqual(calls.slice(1), [tree.cwd, 'from independent member']);
  assert.equal(getThread(root.id).displayState, 'ready');
  assert.equal(git(repo, 'status', '--porcelain'), '');
});

test('an independent member gets new upstream files and a later checkout does not block earlier deliveries', async t => {
  const { root, repo } = createRoom();
  const writer = saveTeamBot({ name: '账单输出', engineId: 'codex' });
  const reviewer = saveTeamBot({ name: '复验账单', engineId: 'codex' });
  const extra = { botPresetId: writer.id, isolation: 'worktree' };
  const calls = [];
  let report;
  let retry = false;
  setThreadExecutorForTest(async ({ worktreeInfo: { cwd }, task, prompt, thread }) => {
    if (thread.id === root.id) {
      report = prompt;
      return { status: 'completed', summary: '初稿待合回' };
    }
    const name = task.displayText;
    calls.push(name);
    if (name === '初稿') write(cwd, 'first', 'one');
    if (name === '更新') write(cwd, 'fee', 'two');
    if (name === '定稿') write(cwd, 'second', read(cwd, 'fee'));
    if (name === '补充') write(cwd, 'extra', 'three');
    if (name === '校对' && !retry) throw new Error('缺资料');
    if (name === '验收') calls.push(read(cwd, 'first'));
    return { status: 'completed', summary: '完成' };
  });
  t.after(() => setThreadExecutorForTest(null));
  const run = async (nodes, autoAdvance = false) => {
    const event = appendThreadEvent(root.id, { kind: 'plan_proposal', resolved: false, payload: { roomPlan: true, nodes } });
    const { threads } = approveThreadPlan(root.id, event.id, { autoAdvance });
    await waitForTeamExecutionsForTest();
    return threads;
  };
  const merge = async id => {
    const { revision } = await inspectThreadDiff(id);
    await deliverThreadWorktree(id, { mode: 'apply', expectedRevision: revision });
    await waitForTeamExecutionsForTest();
  };
  const [member] = await run([{ ...extra, key: 'draft', title: '初稿', writePaths: ['first'] }], true);
  assert.match(report, /初稿.*待合回工作间/);
  assert.doesNotMatch(report, /成员之间无需合并/);
  const firstTree = getThread(member.id).worktreeId;
  assert.ok(firstTree);
  const [checker] = await run([
    { key: 'fee', title: '更新', botPresetId: reviewer.id, writePaths: ['fee'] },
    { ...extra, key: 'final', title: '定稿', dependsOnKeys: ['fee'], writePaths: ['second'] },
    { key: 'prep', title: '检查定稿', botPresetId: reviewer.id, dependsOnKeys: ['final'], writePaths: [] },
    { ...extra, key: 'later', title: '补充', dependsOnKeys: ['prep'], writePaths: ['extra'] },
    { key: 'verify', title: '校对', botPresetId: reviewer.id, dependsOnKeys: ['prep'], writePaths: [] },
    { key: 'accept', title: '验收', botPresetId: reviewer.id, dependsOnKeys: ['final', 'verify'], writePaths: [] },
  ]);
  assert.deepEqual(calls, ['初稿', '更新']);
  assert.equal(roomBoard(root.id).tasks[2].awaitingOwnMerge, true);
  assert.equal(getThread(root.id).displayState, 'needs_you');
  await merge(member.id);
  assert.equal(roomBoard(root.id).tasks[2].status, 'done', getThread(member.id).lastError);
  assert.notEqual(getThread(member.id).worktreeId, firstTree);

  await merge(member.id);
  const cards = roomBoard(root.id).tasks;
  assert.equal(cards[2].awaitingMerge, undefined);
  assert.equal(cards[4].awaitingMerge, true);
  assert.equal(cards[5].status, 'blocked');
  assert.equal(getThread(root.id).internalSubstate, 'failed');
  retry = true;
  sendThreadMessage(checker.id, { content: '重新校对' });
  await waitForTeamExecutionsForTest();
  assert.deepEqual(calls.slice(-2), ['验收', 'one']);
  assert.equal(getThread(root.id).displayState, 'ready');
  assert.equal(git(repo, 'status', '--porcelain'), '');
});
