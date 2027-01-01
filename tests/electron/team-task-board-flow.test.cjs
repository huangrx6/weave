'use strict';

require('./helpers/isolated-studio-data.cjs');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const team = require('../../electron/main/domains/team/index.cjs');
const { roomBoard } = require('../../electron/main/domains/team/team-room-board.cjs');

test('room retries unblock a dependent only after merge, but a later independent result can be summarized before merge', async t => {
  const repo = fs.mkdtempSync(path.join(process.env.PI_STUDIO_USER_DATA, 'billing-'));
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'amount'), '99\n');
  git('add', 'amount');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'base');
  const wait = team.waitForTeamExecutionsForTest;
  t.after(async () => {
    await wait();
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    closeStudioDatabase();
  });
  getStudioDatabase().upsertWorkspace({ cwd: repo });
  const { id } = await team.createAndStartThread(repo, { title: '账单金额', engineId: 'pi-studio' });
  const room = await team.prepareThreadWorktree(team.getThread(id));
  const amount = cwd => fs.readFileSync(path.join(cwd, 'amount'), 'utf8').trim();
  const writer = team.saveTeamBot({ name: '甲', engineId: 'pi-studio' });
  const reader = team.saveTeamBot({ name: '乙', engineId: 'pi-studio' });
  const edit = { key: 'edit', title: '修复账单金额', botPresetId: writer.id, isolation: 'worktree', writePaths: ['amount'] };
  const verify = { key: 'verify', title: '回归测试', botPresetId: reader.id, isolation: 'workspace',
    dependsOnKeys: [edit.key], writePaths: [] };
  const writes = [];
  const checks = [];
  const reports = [];
  const cards = () => roomBoard(id).tasks;
  team.setThreadExecutorForTest(async ({ thread, worktreeInfo: { cwd }, task }) => {
    if (thread.id === id) {
      reports.push({ access: task.fileAccess, pending: cards().filter(card => card.awaitingMerge).map(card => card.id) });
    } else if (thread.botPresetId === writer.id) {
      writes.push(cwd);
      if (writes.length === 1) throw new Error('首次修复失败');
      fs.writeFileSync(path.join(cwd, 'amount'), writes.length === 2 ? '100\n' : '101\n');
    } else {
      checks.push({ id: thread.botPresetId, cwd, amount: amount(cwd) });
    }
    return { status: 'completed', summary: '完成' };
  });

  const first = team.editRoomPlan(id);
  const approve = () => team.approveThreadPlan(id, first.id, { nodesOverride: [edit, verify] });
  approve();
  assert.throws(approve, /已审批/);
  await wait();
  const [failed, queued] = cards();
  assert.deepEqual(cards().map(card => card.status), ['blocked', 'queued']);
  assert.ok(failed.answerId);
  assert.equal(checks.length, 0);
  team.dispatchThread(failed.memberId, { expectedRoomTaskId: failed.id });
  await wait();
  const [retried] = cards();
  assert.equal(retried.id, failed.id);
  assert.notEqual(retried.answerId, failed.answerId);
  assert.equal(retried.awaitingMerge, true);
  assert.deepEqual(cards()[1], queued);
  assert.equal(writes.length, 2);
  assert.notEqual(writes[1], room.cwd);
  assert.equal(amount(room.cwd), '99');
  assert.deepEqual([checks, reports], [[], []]);

  const { revision } = await team.inspectThreadDiff(failed.memberId);
  await team.deliverThreadWorktree(failed.memberId, { mode: 'apply', expectedRevision: revision });
  team.resumeRoomQueue(id);
  await wait();
  const completed = cards();
  assert.deepEqual(completed.map(card => card.status), ['done', 'done']);
  assert.equal(completed[0].awaitingMerge, undefined);
  assert.deepEqual(checks, [{ id: reader.id, cwd: room.cwd, amount: '100' }]);
  assert.deepEqual(reports, [{ access: 'read-only', pending: [] }]);

  // Reusing the role and the task key must not relabel the old result or redirect an old cancellation.
  const second = team.editRoomPlan(id);
  team.approveThreadPlan(id, second.id, { nodesOverride: [edit] });
  await assert.rejects(team.editRoomPlan(id, { cancelPlanId: first.id }), /当前分工已变化/);
  await wait();
  const latest = cards().at(-1);
  assert.equal(latest.planId, second.id);
  assert.equal(latest.memberId, failed.memberId);
  assert.notEqual(latest.id, failed.id);
  assert.equal(latest.status, 'done');
  assert.equal(latest.awaitingMerge, true);
  assert.deepEqual(cards().slice(0, -1), completed);
  assert.deepEqual(reports, [{ access: 'read-only', pending: [] }, { access: 'read-only', pending: [latest.id] }]);
  assert.deepEqual(team.listThreadEvents(id).filter(event => event.kind === 'agent_turn')
    .map(event => event.payload.roomSummaryPlanId), [first.id, second.id]);
  assert.equal(checks.length, 1);
  assert.equal(writes.length, 3);
  assert.equal(amount(writes[2]), '101');
  assert.equal(amount(room.cwd), '100');
  assert.equal(git('status', '--porcelain'), '');
});
