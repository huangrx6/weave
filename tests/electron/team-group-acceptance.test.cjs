'use strict';

require('./helpers/isolated-studio-data.cjs');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { projectDataDirectory, projectDataDirectoryName } = require('../../electron/main/core/studio-paths.cjs');
const team = require('../../electron/main/domains/team/index.cjs');

test.after(async () => {
  await team.shutdownTeamOrchestrator();
  await team.shutdownTeamMcpBridge();
  closeStudioDatabase();
});

// Each worker has one half of the change. The new test can pass only in the
// combined checkout, never in the original repo or the test writer's checkout.
const implementation = 'module.exports = 42;\n';
const spec = [
  "const test = require('node:test');",
  "const assert = require('node:assert/strict');",
  "test('integrated answer', () => assert.equal(require('./answer.cjs'), 42));",
  '',
].join('\n');

async function plan(t, { tests = spec, includeReader = false, rename = false } = {}) {
  // A nested node --test otherwise detects recursion and skips the whole run.
  const context = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  t.after(() => { if (context !== undefined) process.env.NODE_TEST_CONTEXT = context; });
  const repo = fs.mkdtempSync(path.join(process.env.PI_STUDIO_USER_DATA, 'acceptance-'));
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgSign', 'false');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.weave/\n.weave-dev/\n');
  fs.writeFileSync(path.join(repo, 'answer.cjs'), 'module.exports = 0;\n');
  if (rename) {
    git('config', 'diff.renames', 'true');
    fs.writeFileSync(path.join(repo, 'legacy.md'), 'answer documentation\n');
  }
  git('add', '.');
  git('commit', '-qm', 'base');
  const head = git('rev-parse', 'HEAD');
  getStudioDatabase().upsertWorkspace({ cwd: repo, name: 'acceptance' });
  const nodes = [{ key: 'impl', title: '实现', isolation: 'worktree', writePaths: ['answer.cjs'] }];
  if (rename) nodes[0].writePaths.push('legacy.md', 'docs.md');
  if (tests) nodes.push({ key: 'spec', title: '测试', isolation: 'worktree', writePaths: ['answer.test.cjs'] });
  if (includeReader) nodes.push({ key: 'read', title: '说明', isolation: 'workspace', dependsOnKeys: ['impl'] });
  const checkouts = new Map();
  team.setThreadExecutorForTest(async ({ thread, worktreeInfo }) => {
    if (thread.kind === 'orchestrator') return { status: 'completed', summary: JSON.stringify({ nodes }) };
    checkouts.set(thread.title, worktreeInfo.cwd);
    if (thread.title === '实现') {
      fs.writeFileSync(path.join(worktreeInfo.cwd, 'answer.cjs'), implementation);
      if (rename) fs.renameSync(path.join(worktreeInfo.cwd, 'legacy.md'), path.join(worktreeInfo.cwd, 'docs.md'));
    }
    if (thread.title === '测试') fs.writeFileSync(path.join(worktreeInfo.cwd, 'answer.test.cjs'), tests);
    return { status: 'completed', summary: '完成' };
  });
  t.after(async () => {
    await team.waitForTeamExecutionsForTest();
    team.setThreadExecutorForTest(null);
  });
  const { id } = require('./helpers/legacy-team-plan.cjs')(repo, {
    title: '整组验收', prompt: '实现答案并补充测试', launchMode: 'plan', engineId: 'pi-studio',
  });
  // Release this case's member and candidate checkouts before the next
  // plan. The isolated database enforces the same global cap as the app.
  t.after(() => team.deleteThreadCascade(id));
  await team.waitForTeamExecutionsForTest();
  const proposal = team.listThreadEvents(id).find(e => e.kind === 'plan_proposal');
  assert.ok(proposal, team.getThread(id).lastError);
  const { threads } = team.approveThreadPlan(id, proposal.id, { autoAdvance: false });
  await team.waitForTeamExecutionsForTest();
  for (const thread of threads) {
    const worker = team.getThread(thread.id);
    assert.equal(worker.displayState, 'ready', worker.lastError);
  }
  const receipt = () => team.getThreadEvent(proposal.id).payload.groupAcceptance;
  return { repo, git, head, id, threads, checkouts, receipt };
}

test('a manual plan verifies the combined checkout and requires one explicit confirmation for one local commit', async t => {
  const { id, repo, git, head, threads, receipt } = await plan(t, { includeReader: true });
  assert.equal((await team.inspectGroup(id)).status, 'available');
  const [first, second, reader] = threads;
  const initial = team.listThreadEvents(id).find(e => e.payload.launchMode === 'plan');
  assert.throws(() => team.deleteThreadRound(id, { roundId: initial.id }), /计划分工|起始记录/);
  await assert.rejects(team.buildGroup(first.id), /项目经理/);
  for (const mode of ['merge', 'apply', 'pr']) {
    await assert.rejects(team.deliverThreadWorktree(first.id, { mode }), /整组/);
  }
  const candidate = await team.buildGroup(id);
  const { revision } = candidate;
  assert.equal(candidate.status, 'candidate');
  assert.equal(candidate.canMerge, false);
  assert.equal(candidate.head, head);
  assert.equal(candidate.branch, 'main');
  assert.equal(candidate.diff.changedFiles, 2);
  assert.equal(candidate.diff.worktreeId, '');
  assert.match(candidate.diff.patch, /module.exports = 42/);
  assert.match(candidate.diff.patch, /integrated answer/);
  assert.equal(candidate.members.find(m => m.id === reader.id).state, 'result');
  await assert.rejects(team.mergeGroup(id, revision, true), /验证/);
  const verified = await team.verifyGroup(id, revision);
  assert.equal(verified.verification.ok, true, JSON.stringify(verified.verification));
  assert.match(verified.verification.stdout, /integrated answer/);
  assert.equal(verified.canMerge, true);
  for (const confirmation of [undefined, false, 'true']) {
    await assert.rejects(team.mergeGroup(id, revision, confirmation), /确认/);
  }
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(fs.existsSync(path.join(repo, 'answer.test.cjs')), false);
  const candidatePath = getStudioDatabase().getManagedWorktree(receipt().worktreeId).path;
  const merging = team.mergeGroup(id, revision, true);
  const workerTurn = team.listThreadEvents(first.id).find(e => e.kind === 'agent_turn');
  assert.throws(() => team.deleteThreadRound(first.id, { answerEventId: workerTurn.id }), /正在合入/);
  await assert.rejects(team.mergeGroup(id, revision, true), /进行/);
  const merged = await merging;
  assert.equal(merged.status, 'merged');
  assert.equal(merged.canMerge, false);
  assert.equal(merged.sha, git('rev-parse', 'HEAD'));
  assert.equal(git('log', '-1', '--format=%T %P'), receipt().tree + ' ' + head);
  assert.equal(git('rev-list', '--count', 'HEAD'), '2');
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(fs.existsSync(candidatePath), false);
  assert.equal(fs.readFileSync(path.join(repo, 'answer.cjs'), 'utf8'), implementation);
  assert.equal(fs.readFileSync(path.join(repo, 'answer.test.cjs'), 'utf8'), spec);
  for (const threadId of [id, first.id, second.id]) {
    assert.equal(team.getThread(threadId).displayState, 'settled');
    assert.equal(team.getThread(threadId).internalSubstate, 'merged');
    assert.equal(team.getThread(threadId).worktreeId, '', merged.message);
  }
  assert.equal(git('worktree', 'list', '--porcelain').split('worktree ').length - 1, 1, merged.message);
  assert.equal(git('branch', '--list', 'pi-team/*'), '');
  assert.equal(team.getThread(reader.id).internalSubstate, 'accepted');
  const deliveries = team.listThreadEvents(id).filter(e => e.payload.delivery);
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].payload.delivery.sha, merged.sha);
  await assert.rejects(team.mergeGroup(id, revision, true), /已整组|重复/);
  await assert.rejects(team.buildGroup(id), /已整组|重复/);
  assert.equal(git('rev-parse', 'HEAD'), merged.sha);
});

test('renamed files stay individually reviewable before and after publication, even with Git rename detection enabled', async t => {
  const { id, repo, threads } = await plan(t, { rename: true });
  function assertPaths(diff) {
    assert.equal(diff.files.find(f => f.path === 'legacy.md')?.status, 'deleted');
    assert.equal(diff.files.find(f => f.path === 'docs.md')?.status, 'added');
    const paths = [...diff.patch.matchAll(/^diff --git a\/(.+) b\/\1$/gm)].map(m => m[1]);
    assert.deepEqual(paths.sort(), diff.files.map(f => f.path).sort());
  }
  assertPaths(await team.inspectThreadDiff(threads[0].id));
  const { revision, diff } = await team.buildGroup(id);
  assertPaths(diff);
  assert.equal((await team.verifyGroup(id, revision)).canMerge, true);
  const merged = await team.mergeGroup(id, revision, true);
  assertPaths(merged.diff);
  assert.equal(merged.diff.patch, diff.patch);
  assert.equal(fs.existsSync(path.join(repo, 'legacy.md')), false);
  assert.equal(fs.readFileSync(path.join(repo, 'docs.md'), 'utf8'), 'answer documentation\n');
});

test('missing tests and failing tests both block publication, even when the default command exits zero', async t => {
  for (const run of [
    { tests: '', exitCode: 0, message: /没有通过任何用例/ },
    { tests: spec.replace(', 42)', ', 43)'), exitCode: 1, message: /integrated answer/ },
  ]) {
    await t.test('exit ' + run.exitCode, async t => {
      const { id, git, head } = await plan(t, run);
      const { revision } = await team.buildGroup(id);
      const { canMerge, verification } = await team.verifyGroup(id, revision);
      assert.equal(verification.ok, false);
      assert.equal(verification.exitCode, run.exitCode);
      assert.match(verification.stdout + verification.stderr, run.message);
      assert.equal(canMerge, false);
      await assert.rejects(team.mergeGroup(id, revision, true), /验证/);
      assert.equal(git('rev-parse', 'HEAD'), head);
    });
  }
});

test('a changed worker result invalidates the accepted revision even when paths and statistics stay the same', async t => {
  const { id, git, head, checkouts, threads } = await plan(t);
  const { revision } = await team.buildGroup(id);
  assert.equal((await team.verifyGroup(id, revision)).canMerge, true);
  const file = path.join(checkouts.get('实现'), 'answer.cjs');
  fs.writeFileSync(file, 'module.exports = 43;\n');
  const stale = await team.inspectGroup(id);
  assert.equal(stale.status, 'stale');
  assert.equal(stale.canMerge, false);
  await assert.rejects(team.mergeGroup(id, revision, true), /变化/);
  const next = await team.buildGroup(id);
  assert.notEqual(next.revision, revision);
  assert.equal(next.verification, null);
  assert.equal(next.canMerge, false);
  await assert.rejects(team.verifyGroup(id, revision), /变化/);
  await assert.rejects(team.reviewGroup(id, revision), /变化/);
  await assert.rejects(team.mergeGroup(id, revision, true), /变化/);
  assert.equal((await team.verifyGroup(id, next.revision)).verification.ok, false);
  team.updateThread(threads[0].id, { verifyStatus: 'failed' });
  const blocked = await team.inspectGroup(id);
  assert.equal(blocked.status, 'pending');
  assert.equal(blocked.members.find(m => m.id === threads[0].id).state, 'blocked');
  await assert.rejects(team.buildGroup(id), /阻塞/);
  assert.equal(git('rev-parse', 'HEAD'), head);
});

test('a later target commit requires rebuilding on the new head and running verification again', async t => {
  const { id, repo, git } = await plan(t);
  const { revision } = await team.buildGroup(id);
  assert.equal((await team.verifyGroup(id, revision)).canMerge, true);
  fs.writeFileSync(path.join(repo, 'local.txt'), 'workspace edit\n');
  git('add', 'local.txt');
  git('commit', '-qm', 'local change');
  const advanced = git('rev-parse', 'HEAD');
  assert.equal((await team.inspectGroup(id)).status, 'stale');
  await assert.rejects(team.mergeGroup(id, revision, true), /分支|变[更化]/);
  const next = await team.buildGroup(id);
  assert.equal(next.head, advanced);
  assert.equal(next.canMerge, false);
  await assert.rejects(team.mergeGroup(id, next.revision, true), /验证/);
  assert.equal(git('rev-parse', 'HEAD'), advanced);
  assert.equal(fs.readFileSync(path.join(repo, 'local.txt'), 'utf8'), 'workspace edit\n');
});

test('a worker branch switch or empty commit invalidates the group even with an identical patch', async t => {
  const { id, threads, checkouts, git, head } = await plan(t);
  const { revision } = await team.buildGroup(id);
  assert.equal((await team.verifyGroup(id, revision)).canMerge, true);
  const original = await team.inspectThreadDiff(threads[0].id);
  const inWorker = (...args) => git('-C', checkouts.get('实现'), ...args);
  inWorker('switch', '-qc', 'other-worker');
  assert.equal((await team.inspectThreadDiff(threads[0].id)).patch, original.patch);
  assert.equal((await team.inspectGroup(id)).status, 'stale');
  await assert.rejects(team.mergeGroup(id, revision, true), /变化/);
  inWorker('switch', '-q', original.branchName);
  assert.equal((await team.inspectGroup(id)).canMerge, true);
  inWorker('commit', '-q', '--allow-empty', '-m', 'new worker head');
  assert.equal((await team.inspectThreadDiff(threads[0].id)).patch, original.patch);
  assert.equal((await team.inspectGroup(id)).status, 'stale');
  await assert.rejects(team.mergeGroup(id, revision, true), /变化/);
  assert.equal(git('rev-parse', 'HEAD'), head);
});

test('workspace setup must be trusted by content and run only inside the integration checkout', async t => {
  const { id, repo, git, head, receipt } = await plan(t, { tests: '' });
  const folder = projectDataDirectoryName();
  fs.mkdirSync(projectDataDirectory(repo), { recursive: true });
  const configure = settings => fs.writeFileSync(projectDataDirectory(repo, 'worktree-setup.json'), JSON.stringify(settings));
  const setupCommand = 'node -e "require(\'fs\').mkdirSync(\'' + folder + '/prepared\', { recursive: true })"';
  const verifyCommand = 'node -e "require(\'fs\').statSync(\'' + folder + '/prepared\'); console.log(process.cwd(), \'token=private-value\')"';
  configure({ setupCommand, verifyCommand });
  const untrusted = await team.buildGroup(id);
  assert.match(untrusted.message, /信任/);
  await assert.rejects(team.verifyGroup(id, untrusted.revision), /信任/);
  const candidatePath = () => getStudioDatabase().getManagedWorktree(receipt().worktreeId).path;
  assert.equal(fs.existsSync(projectDataDirectory(candidatePath(), 'prepared')), false);
  team.trustWorktreeSetupConfig(repo, true);
  assert.equal((await team.inspectGroup(id)).status, 'stale');
  const trusted = await team.buildGroup(id);
  const checked = await team.verifyGroup(id, trusted.revision);
  assert.equal(checked.canMerge, true, checked.verification.stderr);
  assert.equal(checked.verification.command, verifyCommand);
  assert.match(checked.verification.stdout, /已隐藏/);
  assert.ok(!checked.verification.stdout.includes(candidatePath()));
  assert.doesNotMatch(checked.verification.stdout, /private-value/);
  assert.equal(fs.existsSync(projectDataDirectory(candidatePath(), 'prepared')), true);
  assert.equal(fs.existsSync(projectDataDirectory(repo, 'prepared')), false);
  configure({ setupCommand: 'node -e "process.exit(9)"', verifyCommand });
  assert.equal(team.readWorktreeSetupStatus(repo).trusted, false);
  await assert.rejects(team.mergeGroup(id, trusted.revision, true), /变化/);
  team.trustWorktreeSetupConfig(repo, true);
  const replacement = await team.buildGroup(id);
  const failed = await team.verifyGroup(id, replacement.revision);
  assert.equal(failed.canMerge, false);
  assert.equal(failed.verification.exitCode, 9);
  assert.match(failed.verification.stderr, /初始化失败/);
  assert.equal(git('rev-parse', 'HEAD'), head);
});

function report(verdict, notes = []) {
  return { status: 'completed', summary: JSON.stringify({ verdict, summary: '验收意见', notes }) };
}

test('stopping a recheck immediately invalidates old approval and never affects a newer job', async t => {
  const { id, git, head, receipt } = await plan(t);
  const { revision } = await team.buildGroup(id);
  team.setThreadExecutorForTest(async () => report('approved'));
  await team.verifyGroup(id, revision);
  const first = await team.reviewGroup(id, revision);
  assert.equal(first.canMerge, true);
  const repeated = await team.reviewGroup(id, revision);
  assert.deepEqual(repeated.review, first.review);
  assert.notEqual(repeated.evidenceId, first.evidenceId);
  await assert.rejects(team.mergeGroup(id, revision, true, first.evidenceId), /验收结果已变化/);
  await assert.rejects(team.verifyGroup(id, revision, 'bad job'), /无效/);
  assert.equal(team.stopGroupCheck(id, 'late'), false);
  const stopped = assert.rejects(team.verifyGroup(id, revision, 'old'), /验证已停止/);
  assert.equal(team.stopGroupCheck(id, 'old'), true);
  assert.equal(team.stopGroupCheck(id, 'old'), false);
  await stopped;
  assert.equal(receipt().verification, null);
  await assert.rejects(team.mergeGroup(id, revision, true), /验证/);
  const next = team.verifyGroup(id, revision, 'new');
  assert.equal(team.stopGroupCheck(id, 'old'), false);
  assert.equal((await next).canMerge, true);

  const cancelled = assert.rejects(team.reviewGroup(id, revision, 'stop-early'), /初审已停止/);
  assert.equal(team.stopGroupCheck(id, 'stop-early'), true);
  await cancelled;
  const incomplete = await team.inspectGroup(id);
  assert.equal(incomplete.review, null);
  assert.equal(incomplete.canMerge, false);
  assert.match(incomplete.message, /初审未完成/);
  await assert.rejects(team.mergeGroup(id, revision, true), /初审/);
  team.setThreadExecutorForTest(async ({ signal }) => {
    const busy = await team.inspectGroup(id);
    assert.equal(busy.busyId, 'stop-running');
    assert.equal(busy.review, null);
    assert.doesNotMatch(busy.message, /上次初审/);
    assert.equal(team.stopGroupCheck(id, 'stop-early'), false);
    assert.equal(team.stopGroupCheck(id, busy.busyId), true);
    assert.equal(signal.aborted, true);
    return report('approved');
  });
  await assert.rejects(team.reviewGroup(id, revision, 'stop-running'), /初审已停止/);
  assert.equal((await team.inspectGroup(id)).canMerge, false);
  team.setThreadExecutorForTest(async () => report('approved'));
  assert.equal((await team.reviewGroup(id, revision)).canMerge, true);
  await assert.rejects(team.mergeGroup(id, revision, true, first.evidenceId), /验收结果已变化/);
  assert.equal(git('rev-parse', 'HEAD'), head);
});

test('an unsupported patch stays available for manual inspection after a cancelled review request', async t => {
  const { id, git, head, checkouts } = await plan(t);
  fs.appendFileSync(path.join(checkouts.get('实现'), 'answer.cjs'), '// ' + 'x'.repeat(73000) + '\n');
  const { revision } = await team.buildGroup(id);
  assert.equal((await team.verifyGroup(id, revision)).canMerge, true);
  const cancelled = assert.rejects(team.reviewGroup(id, revision, 'early'), /初审已停止/);
  assert.equal(team.stopGroupCheck(id, 'early'), true);
  await cancelled;
  await assert.rejects(team.reviewGroup(id, revision), /补丁过大/);
  const manual = await team.inspectGroup(id);
  assert.equal(manual.review, null);
  assert.equal(manual.canMerge, true);
  assert.equal(git('rev-parse', 'HEAD'), head);
});

test('stopping a live command closes its child processes before releasing the group', async t => {
  const { id, git, head, repo } = await plan(t);
  const marker = path.join(process.env.PI_STUDIO_USER_DATA, 'running.pid');
  fs.mkdirSync(projectDataDirectory(repo), { recursive: true });
  const childCode = "process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(require('node:path').join(process.env.PI_STUDIO_USER_DATA, 'running.pid'), String(process.pid)); setTimeout(() => process.exit(2), 20000)";
  // Keep a parent shell around so killing only the immediate child cannot pass.
  const verifyCommand = 'node -e "' + childCode + '" && echo done';
  fs.writeFileSync(projectDataDirectory(repo, 'worktree-setup.json'), JSON.stringify({ verifyCommand }));
  team.trustWorktreeSetupConfig(repo, true);
  const { revision } = await team.buildGroup(id);
  const check = assert.rejects(team.verifyGroup(id, revision, 'process'), /验证已停止/);
  try {
    for (let i = 0; i < 200 && !fs.existsSync(marker); i++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(fs.existsSync(marker), 'command reached the long-running child');
  } finally {
    team.stopGroupCheck(id, 'process');
    await check;
  }
  const pid = Number(fs.readFileSync(marker, 'utf8'));
  assert.ok(pid > 0);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  const current = await team.inspectGroup(id);
  assert.equal(current.busyId, '');
  assert.equal(current.verification, null);
  assert.equal(current.canMerge, false);
  assert.equal(git('rev-parse', 'HEAD'), head);
});

test('blocking AI feedback survives rebuilding the same tree, comments and interrupted re-reviews', async t => {
  const { id, repo, checkouts, git, head } = await plan(t);
  const { revision } = await team.buildGroup(id);
  await team.verifyGroup(id, revision);
  team.setThreadExecutorForTest(async ({ task, worktreeInfo, bot, prompt }) => {
    assert.equal(task.fileAccess, 'read-only');
    assert.equal(task.ephemeral, true);
    assert.equal(task.resetSession, true);
    assert.equal(bot.enableTeamMcp, false);
    assert.notEqual(worktreeInfo.cwd, repo);
    assert.ok(!Array.from(checkouts.values()).includes(worktreeInfo.cwd));
    assert.match(prompt, /module.exports = 42/);
    assert.match(prompt, /integrated answer/);
    return report('approved', [{ filePath: 'answer.cjs', severity: 'must_fix', body: '需要修复' }]);
  });
  const blocked = await team.reviewGroup(id, revision);
  assert.equal(blocked.review.verdict, 'changes_requested');
  assert.match(blocked.review.summary, /需要修复/);
  assert.equal(blocked.canMerge, false);
  await assert.rejects(team.mergeGroup(id, revision, true), /初审|阻塞/);
  const rebuilt = await team.buildGroup(id);
  assert.equal(rebuilt.review.verdict, 'changes_requested');
  assert.equal((await team.verifyGroup(id, rebuilt.revision)).canMerge, false);
  team.setThreadExecutorForTest(async () => report('commented'));
  assert.equal((await team.reviewGroup(id, rebuilt.revision)).canMerge, false);
  team.setThreadExecutorForTest(async () => ({ status: 'completed', summary: 'looks fine' }));
  await assert.rejects(team.reviewGroup(id, rebuilt.revision), /完整结论/);
  const incomplete = await team.inspectGroup(id);
  assert.equal(incomplete.canMerge, false);
  assert.match(incomplete.message, /初审未完成/);
  team.setThreadExecutorForTest(async () => report('approved'));
  const approved = await team.reviewGroup(id, rebuilt.revision);
  assert.equal(approved.canMerge, true);
  assert.equal(git('rev-parse', 'HEAD'), head);
});

test('a concurrent edit invalidates an in-flight review and a second operation cannot race it', async t => {
  const { id, git, head, checkouts, receipt } = await plan(t);
  const { revision } = await team.buildGroup(id);
  await team.verifyGroup(id, revision);
  team.setThreadExecutorForTest(async () => {
    const busy = await team.inspectGroup(id);
    assert.equal(busy.busy, 'review');
    assert.equal(busy.canMerge, false);
    await assert.rejects(team.mergeGroup(id, revision, true), /进行/);
    await assert.rejects(team.buildGroup(id), /进行/);
    await assert.rejects(team.deleteThreadCascade(id), /验收/);
    fs.appendFileSync(path.join(checkouts.get('实现'), 'answer.cjs'), '// follow-up\n');
    return report('approved');
  });
  await assert.rejects(team.reviewGroup(id, revision), /变化/);
  assert.equal(receipt().review, null);
  const stale = await team.inspectGroup(id);
  assert.equal(stale.status, 'stale');
  assert.equal(stale.busy, '');
  assert.equal(git('rev-parse', 'HEAD'), head);
});

// Use a fresh process so the candidate cache and SQLite connection cannot
// accidentally supply missing information from the first run.
function inspectAfterRestart(id) {
  const file = require.resolve('../../electron/main/domains/team/index.cjs');
  const script = [
    'const team = require(process.argv[1]);',
    'team.recoverTeamThreadsOnStartup();',
    'team.inspectGroup(process.argv[2]).then(snapshot => process.stdout.write(JSON.stringify(snapshot)));',
  ].join('\n');
  return JSON.parse(execFileSync(process.execPath, ['-e', script, file, id], { encoding: 'utf8', timeout: 30000 }));
}

test('restarting recovers the exact verified candidate and the final delivery receipt without an in-memory cache', async t => {
  const { id } = await plan(t);
  const { revision } = await team.buildGroup(id);
  const verified = await team.verifyGroup(id, revision);
  const restored = inspectAfterRestart(id);
  assert.equal(restored.status, 'candidate');
  assert.equal(restored.revision, revision);
  assert.equal(restored.canMerge, true);
  assert.deepEqual(restored.diff, verified.diff);
  assert.deepEqual(restored.verification, verified.verification);
  const merged = await team.mergeGroup(id, restored.revision, true);
  const delivered = inspectAfterRestart(id);
  assert.equal(delivered.status, 'merged');
  assert.equal(delivered.sha, merged.sha);
  assert.equal(delivered.diff.patch, verified.diff.patch);
  assert.equal(delivered.canMerge, false);
});

test('after Git succeeds and recording the receipt fails, a fresh process reconciles exactly once without another commit', async t => {
  const { id, git, threads, receipt } = await plan(t);
  const { revision } = await team.buildGroup(id);
  assert.equal((await team.verifyGroup(id, revision)).canMerge, true);
  const db = getStudioDatabase().db;
  db.exec("CREATE TEMP TRIGGER fail_delivery BEFORE UPDATE OF internal_substate ON weave_team_threads " +
    "WHEN NEW.internal_substate = 'merged' BEGIN SELECT RAISE(ABORT, 'receipt write failed'); END");
  try {
    await assert.rejects(team.mergeGroup(id, revision, true), /receipt write failed|回执|恢复|已合入/);
  } finally {
    db.exec('DROP TRIGGER fail_delivery');
  }
  const sha = git('rev-parse', 'HEAD');
  assert.equal(git('rev-list', '--count', 'HEAD'), '2');
  assert.equal(receipt().preparedSha, sha);
  assert.ok(!receipt().sha);
  assert.equal(team.listThreadEvents(id).filter(e => e.payload.delivery).length, 0);
  const recovered = inspectAfterRestart(id);
  assert.equal(recovered.status, 'merged');
  assert.equal(recovered.sha, sha);
  assert.equal(recovered.canMerge, false);
  assert.equal(recovered.diff.changedFiles, 2);
  assert.equal(receipt().sha, sha);
  for (const thread of [{ id }, ...threads]) assert.equal(team.getThread(thread.id).internalSubstate, 'merged');
  assert.equal((await team.inspectGroup(id)).sha, sha);
  await assert.rejects(team.mergeGroup(id, revision, true), /已整组|重复/);
  assert.equal(team.listThreadEvents(id).filter(e => e.payload.delivery).length, 1);
  assert.equal(git('rev-parse', 'HEAD'), sha);
});
