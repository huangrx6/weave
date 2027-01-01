'use strict';

require('./helpers/isolated-studio-data.cjs');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { projectDataDirectoryName } = require('../../electron/main/core/studio-paths.cjs');
const { applyManagedWorktree } = require('../../electron/main/domains/subagents/index.cjs');
const {
  createThread, getThread, updateThread, getThreadEvent, appendThreadEvent, updateThreadEvent, listChildThreads, listThreadEvents,
} = require('../../electron/main/domains/team/team-thread-store.cjs');
const { saveTeamBot } = require('../../electron/main/domains/team/team-store.cjs');
const {
  deliverThreadWorktree, discardThreadWorktree, finalizeThreadWorktree, inspectThreadDiff, prepareThreadWorktree,
  resolveThreadExecutionCwd, runThreadWorktreeCommand, trustWorktreeSetupConfig,
} = require('../../electron/main/domains/team/team-worktree.cjs');
const {
  parallelPlanNodes, canShareParallelPath, createParallelMember, prepareParallelOptions, assertParallelDispatch,
  assertParallelMutationAllowed, inspectParallelOptions, performParallelAction, reserveParallelOptions,
} = require('../../electron/main/domains/team/team-parallel-options.cjs');

test.after(closeStudioDatabase);
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const write = (cwd, content, file = 'bill') => fs.writeFileSync(path.join(cwd, file), content);
const read = cwd => fs.readFileSync(path.join(cwd, 'bill'), 'utf8');
const cwd = id => resolveThreadExecutionCwd(getThread(id)).cwd;
const draft = roleId => ({
  goal: '修正账单金额', criteria: ['金额正确', '保留精度'],
  candidates: ['A', 'B'].map(id => ({ id, independent: true, roleId, requirement: '仅供' + id, writePaths: ['bill'] })),
});

const {
  approveThreadPlan, archiveThread, editRoomPlan, recoverTeamThreadsOnStartup, resumeRoomQueue,
  setThreadExecutorForTest, waitForTeamExecutionsForTest,
} = require('../../electron/main/domains/team/team-thread-orchestrator.cjs');
const board = require('../../electron/main/domains/team/team-room-board.cjs');
const { runGroupJob } = require('../../electron/main/domains/team/team-group-state.cjs');

function project({ nested = false, command = '' } = {}) {
  const repo = fs.mkdtempSync(path.join(process.env.PI_STUDIO_USER_DATA, 'parallel-'));
  const workspace = nested ? path.join(repo, '工作目录') : repo;
  fs.mkdirSync(workspace, { recursive: true });
  write(workspace, 'base\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.org');
  git(repo, 'config', 'user.name', 'Weave QA');
  git(repo, 'add', '.');
  git(repo, '-c', 'commit.gpgSign=false', 'commit', '-qm', 'base');
  const head = git(repo, 'rev-parse', 'HEAD');
  if (command) {
    const config = path.join(workspace, projectDataDirectoryName());
    fs.mkdirSync(config, { recursive: true });
    write(config, JSON.stringify({ verifyCommand: command }), 'worktree-setup.json');
    trustWorktreeSetupConfig(workspace, true);
  }
  const root = createThread(workspace, { title: '账单空间', kind: 'orchestrator', room: true,
    isolation: 'worktree', displayState: 'ready' });
  return { repo, workspace, head, root };
}

// Lower-level tests stop precisely at preflight and crash boundaries.
function fixture({ nested = false, command = '', handoffId } = {}) {
  const { repo, workspace, head, root } = project({ nested, command });
  const bot = saveTeamBot({ name: '本地实现者 ' + path.basename(repo), engineId: 'codex' });
  const options = draft(bot.id);
  const plan = appendThreadEvent(root.id, { kind: 'plan_proposal', payload: { parallelOptions: options, handoffId } });
  const scope = { roomId: root.id, batchId: plan.id };
  const nodes = parallelPlanNodes(options, plan.id);
  const members = nodes.map(node => createParallelMember(root, node).id);
  const taskIds = nodes.map(() => randomUUID());
  function approve() {
    updateThreadEvent(plan.id, { resolved: true, payload: { approvedAt: Date.now(), createdThreadIds: members, taskIds, nodes } });
    members.forEach((id, i) => getStudioDatabase().db.prepare(`INSERT INTO weave_team_room_tasks
      (id,root_thread_id,plan_event_id,member_thread_id,position,status,created_at,updated_at)
      VALUES(?,?,?,?,?,'queued',?,?)`).run(taskIds[i], root.id, plan.id, id, i, Date.now(), Date.now()));
  }
  async function stop(i, body, status = 'done') {
    const id = members[i];
    if (body) write(cwd(id), body);
    const result = await finalizeThreadWorktree(id, { status: status === 'blocked' ? 'failed' : 'finished' });
    const answer = appendThreadEvent(id, { kind: 'agent_turn', content: '结果', resolved: true,
      payload: { roomTaskId: taskIds[i], error: status === 'blocked' } });
    updateThread(id, { displayState: 'ready', ...(result.status === 'removed' && { worktreeId: '', branchName: '' }) });
    getStudioDatabase().db.prepare(`UPDATE weave_team_room_tasks SET status=?,answer_event_id=?,result_json=? WHERE id=?`)
      .run(status, answer.id, JSON.stringify({ checkout: getThread(id).worktreeId }), taskIds[i]);
  }
  return { repo, workspace, head, scope, members, approve, stop };
}

function action(group, i, kind) {
  const { roomId, batchId, criteria, candidates } = group;
  const { revision, id } = candidates[i];
  return { roomId, batchId, revision, candidateId: id, operationId: randomUUID(), kind,
    ...(kind === 'accept' && { checked: criteria }) };
}

function manualPlan(t, execute) {
  const { root, repo, head } = project();
  const bot = saveTeamBot({ name: '试做成员 ' + path.basename(repo), engineId: 'pi-studio' });
  const event = editRoomPlan(root.id);
  const scope = { roomId: root.id, batchId: event.id };
  const parallelOptions = draft(bot.id);
  const nodesOverride = parallelPlanNodes(parallelOptions, event.id);
  const approve = (overrides, read) => approveThreadPlan(root.id, event.id,
    { nodesOverride, parallelOptions, ...overrides }, null, read);
  setThreadExecutorForTest(execute);
  t.after(() => setThreadExecutorForTest(null));
  return { root, scope, repo, head, bot, approve, nodesOverride };
}

test('room approval reserves a pair atomically, guards regular delivery and never reuses a trial seat', async t => {
  const calls = [];
  const { root, scope, repo, head, bot, approve, nodesOverride } = manualPlan(t, async ({ thread, prompt, worktreeInfo }) => {
    const peers = listChildThreads(root.id);
    const own = board.currentTask(thread).node.candidateId;
    calls.push({ own, prompt, copies: peers.map(p => p.worktreeId), cwd: worktreeInfo.cwd });
    write(worktreeInfo.cwd, own + '\n');
    return { status: 'completed', summary: '成果 ' + own };
  });
  assert.throws(() => approve({ parallelOptions: undefined }), /唯一负责人/);
  assert.throws(() => approve({ autoDelivery: true }), /自动交付/);
  assert.throws(() => approve({ nodesOverride: nodesOverride.map(n => ({ ...n, isolation: 'workspace' })) }), /不一致/);
  assert.throws(() => approve({ boardHandoff: { handoffId: 'h' } }), /交接来源/);
  assert.equal(listChildThreads(root.id).length, 0);
  assert.equal(getThread(root.id).worktreeId, '');
  const { createBoardService, migrateBoardV1 } = require('../../electron/main/domains/board/index.cjs');
  const db = getStudioDatabase().db;
  migrateBoardV1(db);
  const record = { roomId: root.id, sourceId: 'answer', versionId: 'v1', kind: 'answer', title: '账单',
    blocks: [{ id: 'result', role: 'answer', text: '修正账单金额' }] };
  const service = createBoardService({ db, resolveRoom: ({ roomId }) => roomId === root.id && { roomId },
    readSource: () => record, authorizeSource: () => true, authorizeHandoff: ({ target }) => target.recipientId === root.id });
  const owner = { actor: 'local', windowId: 'window' };
  const client = service.client(owner);
  const { roomId, boardId } = await client.open({ roomId: root.id });
  const { handoffId, digest } = await client.prepareHandoff({ roomId, boardId, operationId: 'selected',
    target: { roomId, recipientId: roomId, kind: 'batch' }, materials: [service.publish(record)] });
  const boardHandoff = { handoffId, digest, boardId };
  const receipt = () => client.resolveHandoff({ roomId, boardId, handoffId });
  const pending = approve({ boardHandoff }, service.bindDelivery(owner, { roomId, ...boardHandoff }));
  assert.equal((await receipt()).state, 'draft');
  resumeRoomQueue(root.id);
  assert.deepEqual(board.roomBoard(root.id).tasks.map(t => t.status), ['queued', 'queued']);
  assert.ok(listChildThreads(root.id).every(p => !listThreadEvents(p.id).length));
  const { event, threads } = await pending;
  assert.deepEqual((await receipt()).receipt, { batchId: scope.batchId });
  assert.equal(event.payload.parallelTrial.phase, 'ready', JSON.stringify(event.payload.parallelTrial));
  assert.equal(event.payload.autoAdvance, false);
  assert.throws(() => approve(), /已审批/);
  await waitForTeamExecutionsForTest();
  const group = await inspectParallelOptions(scope);
  assert.deepEqual(group.candidates.map(c => c.status), ['manual', 'manual'], JSON.stringify(group));
  assert.deepEqual(calls.map(c => c.own).sort(), ['A', 'B']);
  for (const { own, prompt, copies, cwd: location } of calls) {
    assert.equal(new Set(copies.filter(Boolean)).size, 2);
    assert.equal(git(location, 'rev-parse', 'HEAD'), head);
    assert.ok(prompt.includes('仅供' + own) && !prompt.includes('仅供' + (own === 'A' ? 'B' : 'A')));
  }
  const [a, b] = threads;
  const diff = await inspectThreadDiff(a.id);
  await assert.rejects(deliverThreadWorktree(a.id, { mode: 'apply', expectedRevision: diff.revision }), /并行试做/);
  await assert.rejects(discardThreadWorktree(b.id, { force: true }), /并行试做/);
  assert.throws(() => archiveThread(root.id), /并行试做/);
  const accepted = await performParallelAction(action(group, 0, 'accept'));
  const winner = await performParallelAction(action(accepted, 0, 'apply'));
  assert.equal(read(cwd(root.id)), 'A\n');
  assert.equal(read(cwd(b.id)), 'B\n');
  assert.equal(git(repo, 'status', '--porcelain'), '');
  await assert.rejects(deliverThreadWorktree(root.id, { mode: 'merge' }), /并行试做/);
  const next = editRoomPlan(root.id);
  setThreadExecutorForTest(async () => ({ status: 'completed', summary: '普通任务' }));
  const third = approveThreadPlan(root.id, next.id, { autoAdvance: false,
    nodesOverride: [{ key: 'ordinary', title: '普通任务', botPresetId: bot.id, isolation: 'worktree' }] });
  assert.ok(!threads.some(p => p.id === third.threads[0].id));
  await waitForTeamExecutionsForTest();
  const historical = await inspectParallelOptions(scope);
  assert.equal(historical.winner, winner.winner);
  assert.ok(historical.candidates[1].canClean && !historical.candidates[1].canApply);
  await performParallelAction(action(historical, 1, 'clean'));
});

test('an unrelated read-only batch pauses an outstanding choice and completion restores it', async t => {
  const { root, scope, bot, approve } = manualPlan(t, async ({ thread, worktreeInfo }) => {
    write(worktreeInfo.cwd, board.currentTask(thread).node.candidateId + '\n');
    return { status: 'completed', summary: '候选' };
  });
  await approve();
  await waitForTeamExecutionsForTest();
  const original = await inspectParallelOptions(scope);
  const accepted = await performParallelAction(action(original, 0, 'accept'));
  const pending = Promise.withResolvers();
  t.after(() => pending.resolve());
  setThreadExecutorForTest(async () => {
    await pending.promise;
    return { status: 'completed', summary: '只读检查' };
  });
  const next = editRoomPlan(root.id);
  approveThreadPlan(root.id, next.id, { autoAdvance: false, nodesOverride: [{
    key: 'read', title: '只读检查', botPresetId: bot.id, isolation: 'workspace', writePaths: [],
  }] });
  assert.ok(!(await inspectParallelOptions(scope)).candidates[0].canApply);
  await assert.rejects(performParallelAction(action(accepted, 0, 'apply')), /不能合回/);
  pending.resolve();
  await waitForTeamExecutionsForTest();
  const available = await inspectParallelOptions(scope);
  assert.ok(available.candidates[0].canApply && available.candidates[1].canVerify);
  const reviewed = await performParallelAction(action(available, 1, 'accept'));
  assert.equal((await performParallelAction(action(reviewed, 1, 'apply'))).winner, 'B');
  assert.equal(read(cwd(root.id)), 'B\n');
});

test('declining a verified pair is versioned, retains both copies, and permits only explicit individual cleanup', async () => {
  const { scope, approve, stop, members } = fixture();
  approve();
  await prepareParallelOptions(scope);
  await stop(0, 'yes\n');
  await stop(1, 'no\n');
  const dirs = members.map(cwd);
  const before = await inspectParallelOptions(scope);
  const accepted = await performParallelAction(action(before, 0, 'accept'));
  const decline = { ...scope, kind: 'decline', revision: accepted.declineRevision, operationId: randomUUID() };
  assert.ok(decline.revision);
  await assert.rejects(performParallelAction({ ...decline, revision: before.declineRevision }), /已变化/);
  write(cwd(scope.roomId), 'unrelated change\n');
  const declined = await performParallelAction(decline);
  assert.ok(declined.declined && !declined.winner && !declined.declineRevision);
  assert.ok(declined.candidates.every(c => c.canClean && !c.canVerify && !c.canApply));
  assert.deepEqual(dirs.map(read), ['yes\n', 'no\n']);
  assert.ok((await performParallelAction(decline)).declined);
  await assert.rejects(performParallelAction(action(accepted, 0, 'apply')), /已放弃/);
  const removed = await performParallelAction(action(declined, 0, 'clean'));
  assert.ok(!fs.existsSync(dirs[0]) && fs.existsSync(dirs[1]));
  await performParallelAction(action(removed, 1, 'clean'));
  assert.ok(!fs.existsSync(dirs[1]));
  assert.equal(read(cwd(scope.roomId)), 'unrelated change\n');
  assert.equal(getThreadEvent(scope.batchId).payload.parallelTrial.receipts.length, 3);
});

test('cancellation during preparation prevents both dispatches even when the queue resumes', async t => {
  let calls = 0;
  const { root, scope, approve } = manualPlan(t, async () => { calls++; });
  const preparing = approve();
  await editRoomPlan(root.id, { cancelPlanId: scope.batchId });
  const result = await preparing;
  resumeRoomQueue(root.id);
  assert.equal(calls, 0);
  assert.equal(result.event.payload.cancelled, true);
  assert.ok(board.roomBoard(root.id).tasks.every(t => t.status === 'cancelled'));
  assert.ok(result.threads.every(p => !listThreadEvents(p.id).length));
  assert.equal(getThread(root.id).displayState, 'ready');
});

test('restart cannot dispatch unfinished preparation or lose a registered copy', async () => {
  const { scope, members, approve } = fixture();
  approve();
  reserveParallelOptions(scope);
  const first = await prepareThreadWorktree(getThread(members[0]));
  const event = getThreadEvent(scope.batchId);
  updateThreadEvent(event.id, { payload: { parallelTrial: {
    ...event.payload.parallelTrial, targetId: getThread(scope.roomId).worktreeId,
    baseline: git(first.cwd, 'rev-parse', 'HEAD'),
  } } });
  recoverTeamThreadsOnStartup();
  resumeRoomQueue(scope.roomId);
  const group = await inspectParallelOptions(scope);
  assert.equal(group.phase, 'blocked');
  assert.equal(group.candidates[0].branch, first.branchName);
  assert.ok(group.candidates[0].canClean);
  assert.ok(members.every(id => !listThreadEvents(id).length));
  assert.equal(getThread(members[1]).worktreeId, '');
});

test('a lost handoff at release rolls both assignments back and resume cannot dispatch either copy', async t => {
  let calls = 0;
  const { scope, root, approve } = manualPlan(t, async () => { calls++; });
  const binding = { handoffId: 'h', digest: 'd' };
  const result = await approve({ boardHandoff: binding }, (_batchId, dispatched) => {
    if (dispatched) throw new Error('来源已撤回');
    return { ...binding, target: { roomId: root.id, recipientId: root.id, kind: 'batch' }, state: 'draft' };
  });
  assert.equal(result.event.payload.parallelBlocked, true);
  resumeRoomQueue(root.id);
  assert.equal(calls, 0);
  assert.ok(result.threads.every(p => p.worktreeId && !listThreadEvents(p.id).length));
  const blocked = await inspectParallelOptions(scope);
  assert.equal(blocked.phase, 'blocked');
  assert.ok(blocked.candidates.every(c => c.canClean && !c.canApply));
  await editRoomPlan(root.id, { cancelPlanId: scope.batchId });
  assert.ok(board.roomBoard(root.id).tasks.every(t => t.status === 'cancelled'));
  assert.ok(result.threads.every(p => fs.existsSync(cwd(p.id))));
});

test('only two isolated alternatives in the same batch may share a file, without sharing private requirements', () => {
  const input = draft('local');
  const [a, b] = parallelPlanNodes(input, 'g');
  assert.equal(canShareParallelPath(a, b), true);
  assert.equal(canShareParallelPath(a, a), false);
  assert.equal(canShareParallelPath(a, { ...b, parallelGroupId: 'other' }), false);
  assert.equal(canShareParallelPath(a, { ...b, isolation: 'workspace' }), false);
  assert.equal(canShareParallelPath({}, {}), false);
  assert.doesNotMatch(a.description, /仅供B/);
  assert.doesNotMatch(b.description, /仅供A/);
  assert.throws(() => parallelPlanNodes({ ...input, autoDelivery: true }, 'g'), /自动交付/);
  assert.throws(() => parallelPlanNodes({ ...input, candidates: [input.candidates[0]] }, 'g'), /独立工作树/);
  for (const file of ['../other', '/absolute', '.git/config', 'a/*', 'C:\\outside']) {
    input.candidates[0].writePaths = [file];
    assert.throws(() => parallelPlanNodes(input, 'g'), /相对文件路径/);
  }
});

test('an approved same-role pair uses separate sessions and a common clean room baseline, even in a subdirectory', async () => {
  const { scope, members, approve, stop, head, repo } = fixture({ nested: true });
  await assert.rejects(prepareParallelOptions(scope), /批准/);
  assert.equal(getThread(scope.roomId).worktreeId, '');
  approve();
  const initial = await prepareParallelOptions(scope);
  assert.equal(initial.phase, 'running', JSON.stringify(initial));
  assert.equal(initial.baseline, head);
  assert.deepEqual(initial.candidates.map(c => c.status), ['queued', 'queued']);
  assert.equal(initial.candidates[0].roleId, initial.candidates[1].roleId);
  assert.notEqual(initial.candidates[0].taskId, initial.candidates[1].taskId);
  await assertParallelDispatch(scope);
  const [owner, a, b] = [scope.roomId, ...members].map(cwd);
  assert.equal(new Set([owner, a, b, repo]).size, 4);
  for (const dir of [owner, a, b]) assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
  assert.equal(JSON.stringify(initial).includes(process.env.PI_STUDIO_USER_DATA), false);
  assert.throws(() => assertParallelMutationAllowed(getThread(members[0]), { parallel: true }), /并行试做/);
  assert.doesNotThrow(() => assertParallelMutationAllowed(getThread(scope.roomId)));
  await stop(0, 'A\n');
  const running = await inspectParallelOptions(scope);
  assert.equal(running.candidates[0].status, 'manual');
  await assert.rejects(performParallelAction({ ...action(running, 0, 'accept'), checked: ['金额正确'] }), /逐项/);
  const accepted = await performParallelAction(action(running, 0, 'accept'));
  assert.equal(accepted.candidates[0].status, 'accepted');
  assert.equal(accepted.candidates[0].canApply, false);
  await stop(1, 'B\n', 'blocked');
  const finished = await inspectParallelOptions(scope);
  assert.equal(finished.phase, 'finished');
  assert.equal(finished.candidates[1].status, 'error');
  await assert.rejects(performParallelAction(action(finished, 1, 'apply')), /不能合回/);
  const decision = action(finished, 0, 'apply');
  const [applied, duplicate] = await Promise.all([performParallelAction(decision), performParallelAction(decision)]);
  assert.deepEqual(applied, duplicate);
  assert.equal(applied.winner, 'A');
  assert.equal(read(owner), 'A\n');
  assert.equal(read(b), 'B\n');
  assert.equal(git(repo, 'rev-parse', 'HEAD'), head);
  assert.equal(git(owner, 'rev-parse', 'HEAD'), head);
  assert.equal(git(repo, 'status', '--porcelain'), '');
  assert.ok(applied.candidates[1].bytes > 0);
  closeStudioDatabase();
  assert.equal((await performParallelAction(decision)).winner, 'A');
  await assert.rejects(performParallelAction(action(applied, 1, 'apply')), /已合回/);
  await assert.rejects(performParallelAction({ ...decision, candidateId: 'B' }), /标识/);
  const clean = action(applied, 1, 'clean');
  write(b, 'edited\n');
  await assert.rejects(performParallelAction(clean), /已变化/);
  assert.equal(read(b), 'edited\n');
  const cleaned = await performParallelAction(action(await inspectParallelOptions(scope), 1, 'clean'));
  assert.equal(cleaned.candidates[1].cleaned, true);
  assert.equal(cleaned.candidates[1].status, 'error');
  assert.equal(board.hasOpenTasks(scope.roomId), false);
  assert.deepEqual(cleaned.candidates[1].files, ['工作目录/bill']);
  assert.equal(fs.existsSync(b), false);
  assert.equal(git(repo, 'branch', '--list', applied.candidates[1].branch), '');
  assert.equal(read(owner), 'A\n');
  assert.equal(getThreadEvent(scope.batchId).payload.parallelTrial.receipts.length, 2);
});

test('preflight rejects inherited authorization, stale membership, denied sources, dirty rooms and late baseline drift', async () => {
  const { scope, approve, members } = fixture({ handoffId: 'receipt' });
  approve();
  const payload = patch => updateThreadEvent(scope.batchId, { payload: patch });
  payload({ autoDelivery: true });
  await assert.rejects(prepareParallelOptions(scope), /自动交付/);
  payload({ autoDelivery: false, createdThreadIds: [members[0], members[0]] });
  await assert.rejects(prepareParallelOptions(scope), /独立的任务/);
  payload({ createdThreadIds: members });
  await assert.rejects(prepareParallelOptions(scope), /交接来源/);
  assert.ok(members.every(id => !getThread(id).worktreeId));
  const owner = await prepareThreadWorktree(getThread(scope.roomId));
  write(owner.cwd, 'uncommitted\n');
  const options = { validateSources: async input => input.handoffId === 'receipt' && input.roomId === scope.roomId };
  const blocked = await prepareParallelOptions(scope, options);
  assert.equal(blocked.phase, 'blocked');
  assert.ok(blocked.candidates.every(item => !item.branch));
  assert.equal(read(owner.cwd), 'uncommitted\n');
  await assert.rejects(assertParallelDispatch(scope, options), /尚未准备/);
});

test('partial preparation retains both registered copies and never releases a worker on an invalid start', async () => {
  const { scope, members, approve } = fixture({ handoffId: 'h' });
  approve();
  let checks = 0;
  const options = { validateSources: async () => {
    if (++checks === 3) write(cwd(members[1]), 'drift\n');
    return true;
  } };
  const blocked = await prepareParallelOptions(scope, options);
  assert.equal(blocked.phase, 'blocked');
  assert.ok(blocked.candidates.every(c => c.branch && !c.canApply && c.canClean));
  await assert.rejects(assertParallelDispatch(scope, options), /尚未准备/);
  assert.equal(read(cwd(members[0])), 'base\n');
  assert.equal(read(cwd(members[1])), 'drift\n');
  assert.equal(read(cwd(scope.roomId)), 'base\n');
  const cleaned = await performParallelAction(action(blocked, 0, 'clean'));
  assert.equal(cleaned.candidates[0].cleaned, true);
  assert.equal(read(cwd(members[1])), 'drift\n');
});

test('trusted verification is per candidate, waits for both, and expires on additional edits', async () => {
  const { scope, approve, members, stop } = fixture({
    command: 'node -e "process.exit(require(\'node:fs\').readFileSync(\'bill\',\'utf8\').trim() === \'pass\' ? 0 : 1)"',
  });
  approve();
  await prepareParallelOptions(scope);
  await stop(0, 'pass\n');
  await stop(1, 'fail\n');
  const waiting = await inspectParallelOptions(scope);
  assert.deepEqual(waiting.candidates.map(item => item.status), ['pending', 'pending']);
  await assert.rejects(performParallelAction(action(waiting, 0, 'accept')), /验收方式/);
  const first = await performParallelAction(action(waiting, 0, 'verify'));
  assert.equal(first.candidates[0].status, 'passed');
  assert.equal(first.candidates[0].canApply, false);
  const finished = await performParallelAction({ ...action(first, 1, 'verify'), command: 'exit 0' });
  assert.deepEqual(finished.candidates.map(item => item.status), ['passed', 'failed']);
  assert.deepEqual(finished.candidates.map(item => item.canApply), [true, false]);
  write(cwd(members[0]), 'edited\n');
  await assert.rejects(performParallelAction(action(finished, 0, 'apply')), /已变化/);
  const stale = await inspectParallelOptions(scope);
  assert.equal(stale.candidates[0].status, 'pending');
  assert.equal(stale.candidates[0].canApply, false);
  const bothFailed = await performParallelAction(action(stale, 0, 'verify'));
  assert.ok(bothFailed.candidates.every(c => c.status === 'failed' && !c.canApply));
  assert.equal(read(cwd(scope.roomId)), 'base\n');
});

test('a cancelled peer, unrelated target changes, ignored files and out-of-scope writes cannot become accepted patches', async () => {
  const { scope, members, approve, stop } = fixture();
  approve();
  await prepareParallelOptions(scope);
  const [owner, a, b] = [scope.roomId, ...members].map(cwd);
  await stop(0, 'option\n');
  await stop(1, 'unfinished\n', 'cancelled');
  const finished = await inspectParallelOptions(scope);
  assert.equal(finished.candidates[1].status, 'cancelled');
  const accepted = await performParallelAction(action(finished, 0, 'accept'));
  const decision = action(accepted, 0, 'apply');
  await runGroupJob(scope.roomId, 'prepare', async () => {
    await assert.rejects(runThreadWorktreeCommand(members[0], 'echo check'), /正在准备/);
  });
  const lock = path.join(git(owner, 'rev-parse', '--absolute-git-dir'), 'index.lock');
  fs.writeFileSync(lock, '', { flag: 'wx' });
  await assert.rejects(performParallelAction(decision), /索引被占用/);
  fs.unlinkSync(lock);
  write(owner, 'later\n', 'other');
  await assert.rejects(performParallelAction(decision), /干净/);
  assert.equal(read(owner), 'base\n');
  fs.unlinkSync(path.join(owner, 'other'));
  write(a, 'outside\n', 'other');
  const invalid = await inspectParallelOptions(scope);
  assert.match(invalid.candidates[0].message, /范围/);
  assert.equal(invalid.candidates[0].canApply, false);
  assert.equal(read(b), 'unfinished\n');
  git(a, 'config', 'core.excludesFile', path.join(process.env.PI_STUDIO_USER_DATA, 'ignore'));
  write(process.env.PI_STUDIO_USER_DATA, 'cache\n', 'ignore');
  write(b, 'private data', 'cache');
  await assert.rejects(performParallelAction(action(invalid, 1, 'clean')), /忽略文件/);
  assert.equal(fs.readFileSync(path.join(b, 'cache'), 'utf8'), 'private data');
});

test('a text result has no apply action, and an interrupted decision is inspected without repeating Git writes', async () => {
  const { scope, members, approve, stop } = fixture();
  approve();
  await prepareParallelOptions(scope);
  await stop(0, 'A\n');
  await stop(1, null);
  const finished = await inspectParallelOptions(scope);
  assert.equal(finished.candidates[1].canApply, false);
  assert.equal(finished.candidates[1].files.length, 0);
  const accepted = await performParallelAction(action(finished, 0, 'accept'));
  const decision = action(accepted, 0, 'apply');
  const { parallelTrial } = getThreadEvent(scope.batchId).payload;
  const diff = await inspectThreadDiff(members[0]);
  const pending = { ...decision, threadId: members[0],
    patchHash: createHash('sha256').update(JSON.stringify(diff.patch)).digest('hex'),
    snapshot: { status: 'accepted', revision: decision.revision, files: ['bill'] } };
  updateThreadEvent(scope.batchId, { payload: { parallelTrial: { ...parallelTrial, pending } } });
  closeStudioDatabase();
  const recovered = await performParallelAction(decision);
  assert.equal(recovered.phase, 'unknown');
  assert.equal(recovered.operation.operationId, decision.operationId);
  await assert.rejects(performParallelAction({ ...decision, operationId: randomUUID() }), /未确认/);
  assert.equal(read(cwd(scope.roomId)), 'base\n');
  assert.equal(read(cwd(members[0])), 'A\n');
  const unwritten = await performParallelAction({ ...decision, kind: 'inspect' });
  assert.equal(unwritten.phase, 'finished');
  assert.match(unwritten.error, /未完成/);
  assert.equal((await performParallelAction(decision)).winner, undefined);
  assert.equal(read(cwd(scope.roomId)), 'base\n');
  // Simulate the other interruption point: Git finished but the room receipt
  // transaction did not. Inspection must resolve it without another apply.
  const retried = { ...pending, operationId: randomUUID() };
  const saved = getThreadEvent(scope.batchId).payload.parallelTrial;
  updateThreadEvent(scope.batchId, { payload: { parallelTrial: { ...saved, pending: retried } } });
  await applyManagedWorktree(diff.worktreeId, { expectedPatch: diff.patch });
  closeStudioDatabase();
  const receipt = await performParallelAction({ ...retried, kind: 'inspect' });
  assert.equal(receipt.winner, 'A');
  assert.equal(receipt.phase, 'applied');
  assert.equal(read(cwd(scope.roomId)), 'A\n');
  assert.equal(getThread(members[0]).worktreeId, '');
  assert.equal(getThreadEvent(scope.batchId).payload.parallelTrial.receipts.length, 2);
});
