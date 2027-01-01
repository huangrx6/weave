'use strict';

require('./helpers/isolated-studio-data.cjs');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { projectDataDirectory } = require('../../electron/main/core/studio-paths.cjs');
const team = require('../../electron/main/domains/team/index.cjs');
const delivery = require('../../electron/main/domains/team/team-delivery-batch.cjs');

const draft = { goal: '修正答案', scope: 'src', acceptanceCriteria: '答案应为 42' };
const implement = { key: 'answer', title: '实现答案', assigneeName: 'Builder', writePaths: ['src/answer.cjs'] };
const output = summary => ({ status: 'completed', summary });
const fence = (kind, payload) => output('```pi-' + kind + '\n' + JSON.stringify(payload) + '\n```');
const result = (key, data = {}) => fence('result', { key, summary: '完成', data });
const wait = team.waitForTeamExecutionsForTest;
const gitAt = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const write = (cwd, name, body) => fs.writeFileSync(path.join(cwd, name), body);

test('navigation links delivery records to the room only with matching request and receipt', t => {
  const cwd = process.env.PI_STUDIO_USER_DATA;
  t.after(() => closeStudioDatabase());
  getStudioDatabase().upsertWorkspace({ cwd });
  const room = team.createThread(cwd, { room: true });
  const root = team.createThread(cwd, { kind: 'orchestrator', title: '交付' });
  const worker = team.createThread(cwd, { kind: 'worker', parentThreadId: root.id });
  const unrelated = team.createThread(cwd, { kind: 'orchestrator', title: '交付' });
  const receipt = team.appendThreadEvent(room.id, { kind: 'system_notice', resolved: true });
  const origin = { roomId: room.id, batchId: receipt.id };
  const automation = { ...origin, threadId: root.id, signature: 'private' };
  const request = team.appendThreadEvent(root.id, { kind: 'user_message', payload: { automation } });
  const list = () => delivery.navigationThreads(team.listThreads(cwd));
  assert.ok(list().every(t => !t.deliveryOrigin));
  const deliveryBatch = { ...origin, threadId: root.id };
  team.updateThreadEvent(receipt.id, { payload: { deliveryBatch } });
  for (const { id } of [root, worker]) assert.deepEqual(list().find(t => t.id === id).deliveryOrigin, origin);
  assert.throws(() => delivery.assertConversation(root), /不能重放/);
  assert.throws(() => delivery.assertConversation(worker), /不能重放/);
  team.appendThreadEvent(root.id, { kind: 'user_message', payload: { automation } });
  assert.ok(list().every(t => !t.deliveryOrigin), 'no implicit link when more than one request matches');
  team.updateThreadEvent(receipt.id, { payload: { deliveryRequest: 'unknown' } });
  assert.ok(list().every(t => !t.deliveryOrigin));
  team.updateThreadEvent(receipt.id, { payload: { deliveryRequest: request.id, deliveryBatch: { ...deliveryBatch, requestId: 'other' } } });
  assert.ok(list().every(t => !t.deliveryOrigin));
  team.updateThreadEvent(receipt.id, { payload: { deliveryBatch } });
  const linked = list();
  for (const { id } of [root, worker]) assert.deepEqual(linked.find(t => t.id === id).deliveryOrigin, origin);
  assert.equal(linked.find(t => t.id === unrelated.id).deliveryOrigin, undefined);
  assert.equal(linked.find(t => t.id === room.id).deliveryOrigin, undefined);
  assert.ok(delivery.navigationThreads(team.listThreads(cwd).filter(t => t.id !== room.id)).every(t => !t.deliveryOrigin));
  team.updateThreadEvent(receipt.id, { payload: { deliveryBatch: { ...origin, threadId: unrelated.id } } });
  assert.ok(list().every(t => !t.deliveryOrigin));
});

async function project(t, { noTests = false } = {}) {
  const previous = process.env.PI_STUDIO_USER_DATA;
  const root = fs.mkdtempSync(path.join(previous, 'delivery-'));
  const repo = path.join(root, 'repo');
  process.env.PI_STUDIO_USER_DATA = root;
  // Allow the real nested node --test check inside the isolated checkout.
  const context = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  t.after(async () => {
    await team.shutdownTeamOrchestrator();
    team.setThreadExecutorForTest(null);
    closeStudioDatabase();
    if (context !== undefined) process.env.NODE_TEST_CONTEXT = context;
    process.env.PI_STUDIO_USER_DATA = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });

  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  const git = (...args) => gitAt(repo, ...args);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Delivery Test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgSign', 'false');
  write(repo, '.gitignore', '.weave/\n.weave-dev/\n');
  write(repo, 'src/answer.cjs', 'module.exports = 0;\n');
  if (!noTests) write(repo, 'answer.test.cjs', [
    "const test = require('node:test');",
    "test('answer', () => require('node:assert/strict').equal(require('./src/answer.cjs'), 42));",
    '',
  ].join('\n'));
  git('add', '.');
  git('commit', '-qm', 'base');
  const head = git('rev-parse', 'HEAD');
  getStudioDatabase().upsertWorkspace({ cwd: repo });
  const role = (name, roleKind) => team.saveTeamBot({ name, roleKind, engineId: 'pi-studio', enginePermissionMode: 'full_auto' });
  const lead = role('Lead', 'lead');
  const worker = role('Builder', 'worker');
  const reviewer = role('Reviewer', 'reviewer');
  const reader = role('Research', 'researcher');
  const newRoom = () => team.createAndStartThread(repo, {
    title: '修正功能', botPresetId: lead.id, memberBotIds: [worker.id, reader.id, reviewer.id],
  });
  const { id } = await newRoom();
  const calls = [];
  const execute = (overrides = {}) => team.setThreadExecutorForTest(async input => {
    const { thread, bot, worktreeInfo: { cwd } } = input;
    const phase = bot.id === reviewer.id ? 'review' : thread.id === id ? 'chat'
      : thread.kind === 'orchestrator' ? 'plan' : bot.id === reader.id ? 'research'
      : bot.id === lead.id ? 'integrate' : 'implement';
    calls.push({ ...input, phase, cwd });
    if (overrides[phase]) return overrides[phase](input);
    if (phase === 'review') return output(JSON.stringify({ verdict: 'approved', summary: '通过', notes: [] }));
    if (phase === 'research') return result('read');
    if (phase === 'integrate') return result('weave-integration', { ready: true });
    if (phase === 'implement') {
      write(cwd, 'src/answer.cjs', 'module.exports = 42;\n');
      return result('answer');
    }
    return fence('dag', { nodes: [{ ...implement, botPresetId: worker.id }] });
  });
  execute();
  const start = async () => delivery.start(id, (await delivery.preview(id, draft)).requestId);
  const finish = async batch => {
    await wait();
    return delivery.get(id, batch.batchId);
  };
  return { repo, git, head, id, newRoom, lead, worker, reviewer, reader, execute, calls, start, finish };
}

test('automatic rework preserves the source tree and only delivers the revised commit after another acceptance', async t => {
  const { git, calls, execute, start, finish } = await project(t);
  let round = 0;
  execute({
    implement: ({ worktreeInfo: { cwd } }) => {
      if (round) assert.match(fs.readFileSync(path.join(cwd, 'src/answer.cjs'), 'utf8'), /41/);
      write(cwd, 'src/answer.cjs', 'module.exports = ' + (round ? 42 : 41) + ';\n');
      return result('answer');
    },
    integrate: () => ++round === 1
      ? fence('result', { key: 'weave-integration', summary: '应改为 42', data: { ready: false, returnKeys: ['answer'] } })
      : result('weave-integration', { ready: true }),
  });
  const done = await finish(await start());
  assert.equal(done.stage, 'delivered', done.reason);
  assert.deepEqual(done.reworks, [{ titles: ['实现答案'], reason: '应改为 42' }]);
  assert.deepEqual(calls.map(c => c.phase), ['plan', 'implement', 'integrate', 'implement', 'integrate', 'review']);
  assert.equal(calls[1].cwd, calls[3].cwd);
  assert.match(calls[3].prompt, /应改为 42/);
  assert.match(calls[4].prompt, /应改为 42/);
  assert.equal(calls[3].task.resetSession, true);
  assert.equal(calls[4].task.resetSession, true);
  for (const call of calls.filter(c => c.phase === 'integrate')) {
    assert.match(call.prompt, /答案应为 42/);
    assert.match(call.prompt, /上游结果/);
    assert.doesNotMatch(call.prompt, /请勿修改已分给其他成员的文件|完成后用 team_publish_result/);
  }
  assert.match(git('show', 'HEAD:src/answer.cjs'), /42/);
});

test('a single final JSON research handoff with no artifacts is scoped to its approved analysis', async t => {
  const { execute, reader, start, finish, calls } = await project(t);
  execute({
    plan: () => fence('dag', { nodes: [
      { key: 'read', title: '核对', assigneeName: reader.name, writePaths: [] },
      { ...implement, dependsOnKeys: ['read'], inputKeys: ['read'] },
    ] }),
    research: () => output('已核对文件。\n```json\n{"key":"read","summary":"已核实路径","data":{"value":"实际断言"}}\n```'),
  });
  const done = await finish(await start());
  assert.equal(done.stage, 'delivered', done.reason);
  assert.match(calls.find(c => c.phase === 'implement').prompt, /实际断言/);
});

test('automatic rework reruns consumers of the rejected source, not independent tasks', async t => {
  const { execute, reader, calls, start, finish } = await project(t);
  const research = { key: 'read', title: '核对', assigneeName: reader.name, writePaths: [] };
  let reviews = 0;
  let reads = 0;
  execute({
    plan: () => fence('dag', { nodes: [
      research,
      { ...implement, dependsOnKeys: ['read'], inputKeys: ['read'] },
      { ...research, key: 'other', title: '独立核对' },
    ] }),
    research: ({ thread }) => thread.title === '独立核对' ? result('other')
      : result('read', { value: ++reads === 1 ? '原证据' : '新证据' }),
    integrate: () => ++reviews === 1
      ? result('weave-integration', { ready: false, returnKeys: ['read'] })
      : result('weave-integration', { ready: true }),
  });
  const done = await finish(await start());
  assert.equal(done.stage, 'delivered', done.reason);
  assert.equal(reads, 2);
  assert.equal(calls.filter(c => c.thread.title === '独立核对').length, 1);
  const workers = calls.filter(c => c.phase === 'implement');
  assert.equal(workers.length, 2);
  assert.match(workers[1].prompt, /新证据/);
  assert.doesNotMatch(workers[1].prompt, /原证据/);
});

test('automatic rework treats tool-only output as a failed attempt, never a handoff', async t => {
  const { calls, execute, start, finish } = await project(t);
  const invalid = '<tool_calls:6124c78e><tool_call:6124c78e>read</tool_call:6124c78e></tool_calls:6124c78e>';
  execute({ implement: () => output(invalid) });
  const batch = await finish(await start());
  assert.equal(batch.stage, 'manual');
  assert.equal(batch.reworks?.length, 2, batch.reason);
  assert.deepEqual(calls.map(c => c.phase), ['plan', 'implement', 'implement', 'implement']);
  const [worker] = batch.tasks;
  assert.ok(!team.getThread(worker.threadId).resultEnvelope);
  assert.ok(team.listThreadEvents(worker.threadId).every(e => !e.content.includes('<tool_calls')));
});

test('automatic rework retries a malformed integration receipt without re-running the source or bypassing review', async t => {
  const { calls, execute, start, finish } = await project(t);
  let attempts = 0;
  execute({
    integrate: () => ++attempts === 1 ? fence('result', {
      key: 'weave-integration', summary: '<tool_calls:6124c78e><tool_call:6124c78e>read', data: { ready: true },
    }) : result('weave-integration', { ready: true }),
  });
  const done = await finish(await start());
  assert.equal(done.stage, 'delivered', done.reason);
  assert.deepEqual(calls.map(c => c.phase), ['plan', 'implement', 'integrate', 'integrate', 'review']);
  assert.equal(calls[3].task.resetSession, true);
  assert.match(calls[3].prompt, /答案应为 42/);
  assert.match(calls[3].prompt, /上游结果/);
  assert.match(calls[3].prompt, /缺少有效交付/);
  assert.doesNotMatch(calls[3].prompt, /近期对话/);
  assert.equal(done.reworks.length, 1);
  assert.ok(team.listThreadEvents(calls[2].thread.id).every(e => !e.content.includes('<tool_calls')));
});

test('automatic rework cannot redirect an original assignment or extend its file scope', async t => {
  const { git, head, calls, execute, start, finish } = await project(t);
  execute({
    integrate: () => result('weave-integration', { ready: false, returnKeys: ['unknown'] }),
  });
  const wrongKey = await finish(await start());
  assert.equal(wrongKey.stage, 'manual');
  assert.match(wrongKey.reason, /原分工/);
  assert.equal(calls.filter(c => c.phase === 'implement').length, 1);

  let workerRuns = 0;
  execute({
    implement: ({ worktreeInfo: { cwd } }) => {
      write(cwd, 'src/answer.cjs', 'module.exports = 42;\n');
      if (++workerRuns === 2) write(cwd, 'src/unassigned.cjs', 'not authorized');
      return result('answer');
    },
    integrate: () => result('weave-integration', { ready: false, returnKeys: ['answer'] }),
  });
  const wrongFile = await finish(await start());
  assert.equal(wrongFile.stage, 'manual');
  assert.match(wrongFile.reason, /unassigned/);
  assert.equal(workerRuns, 2);
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.ok(!calls.some(c => c.phase === 'review'));
});

test('deleting a room disposes its delivery groups and copies without touching another room in the same repo', async t => {
  const { git, id, execute, start, finish, calls, newRoom } = await project(t);
  const other = await newRoom();
  execute({ integrate: () => result('weave-integration', { ready: false }) });
  const first = await finish(await start());
  assert.equal(first.stage, 'manual');
  assert.equal(first.reworks.length, 2);
  assert.match(first.reason, /退回上限/);
  assert.equal(calls.filter(c => c.phase === 'implement').length, 3);
  const dirs = [...new Set(calls.filter(c => c.phase === 'implement' || c.phase === 'integrate').map(c => c.cwd))];
  assert.ok(dirs.length === 2 && dirs.every(dir => fs.existsSync(dir)));
  execute();
  const done = await finish(await start());
  assert.equal(done.stage, 'delivered');
  await assert.rejects(team.deleteThreadCascade(first.tasks[0].threadId), /删除整组任务/);
  const ids = [id, ...[first, done].flatMap(b => [b.threadId, ...b.tasks.map(t => t.threadId)])];
  const deleted = await team.deleteThreadCascade(id);
  assert.ok(ids.every(item => deleted.deletedIds.includes(item) && !team.getThread(item)));
  assert.ok(ids.every(item => team.listThreadEvents(item).length === 0));
  assert.ok(dirs.every(dir => !fs.existsSync(dir)));
  assert.equal(git('rev-parse', 'HEAD'), done.receipt.sha);
  assert.ok(team.getThread(other.id));
});

test('deleting only a finished execution keeps the original receipt and removes its dead links', async t => {
  const { id, start, finish } = await project(t);
  const done = await finish(await start());
  assert.equal(done.stage, 'delivered');
  await team.deleteThreadCascade(done.threadId);
  const projection = delivery.get(id, done.batchId);
  assert.equal(projection.threadId, '');
  assert.deepEqual(projection.tasks, []);
  assert.deepEqual(projection.receipt, done.receipt);
  assert.ok((await team.deleteThreadCascade(id)).ok);
});

test('a pre-fix orphaned execution group can be deleted explicitly, but not replayed', async t => {
  const { id, execute, start, finish, calls } = await project(t);
  execute({ integrate: () => result('weave-integration', { ready: false }) });
  const failed = await finish(await start());
  const dir = calls.find(c => c.phase === 'implement').cwd;
  team.deleteThreadRows(id);
  assert.ok(fs.existsSync(dir));
  assert.throws(() => delivery.assertConversation(team.getThread(failed.threadId)), /不能重放/);
  assert.throws(() => delivery.assertEditable(team.getThread(failed.threadId)), /未找到/);
  const deleted = await team.deleteThreadCascade(failed.threadId);
  assert.ok(deleted.ok && failed.tasks.every(item => !team.getThread(item.threadId)));
  assert.ok(!fs.existsSync(dir));
});

test('room delivery binds a single preview, dispatches once and loses authority before ordinary messages and assignments', async t => {
  const { git, head, id, worker, lead, reviewer, reader, newRoom, calls, execute, finish } = await project(t);
  const other = await newRoom();
  const proposal = await delivery.preview(id, draft);
  assert.equal(proposal.branch, 'main');
  assert.equal(proposal.head, head);
  assert.equal(proposal.verifyCommand, 'node --test');
  assert.equal(proposal.reworkLimit, 2);
  assert.deepEqual(proposal.roles.map(r => r.id).sort(), [lead, reader, reviewer, worker].map(r => r.id).sort());
  assert.deepEqual(calls, []);
  assert.deepEqual(team.listThreadEvents(id), []);
  await assert.rejects(async () => delivery.start(other.id, proposal.requestId));
  await assert.rejects(async () => delivery.start(id, 'unknown'));
  const nodes = [
    { key: 'read', title: '核对', assigneeName: reader.name, writePaths: [] },
    { ...implement, dependsOnKeys: ['read'] },
  ];
  execute({ plan: () => fence('dag', { nodes }) });
  const submit = () => delivery.start(id, proposal.requestId);
  const [first, duplicate] = await Promise.all([submit(), submit()]);
  assert.equal(first.batchId, duplicate.batchId);
  assert.equal(first.threadId, duplicate.threadId);
  assert.notEqual(first.threadId, id);
  const done = await finish(first);
  assert.equal(done.stage, 'delivered', done.reason);
  assert.equal(done.roomId, id);
  assert.equal(done.requestId, proposal.requestId);
  assert.equal(done.receipt.branch, 'main');
  assert.equal(done.receipt.verified, true);
  assert.equal(done.receipt.review, 'approved');
  assert.equal(done.receipt.sha, git('rev-parse', 'HEAD'));
  assert.deepEqual(done.receipt.files.map(file => file.name), ['src/answer.cjs']);
  assert.equal(git('log', '-1', '--format=%P'), head);
  assert.equal(git('show', 'HEAD:src/answer.cjs'), 'module.exports = 42;');
  assert.equal(git('status', '--porcelain'), '');
  assert.deepEqual(calls.map(c => c.phase), ['plan', 'research', 'implement', 'integrate', 'review']);
  const [plan, research, workerCall, integration, review] = calls;
  for (const call of [plan, research, review]) assert.equal(call.task.fileAccess, 'read-only');
  assert.equal(integration.task.fileAccess, 'read-write');
  assert.notEqual(workerCall.cwd, integration.cwd);
  assert.equal(review.cwd, integration.cwd);
  assert.ok(done.patch && review.prompt.includes(done.patch));
  assert.match(review.prompt, /module.exports = 42/);
  assert.ok(plan.prompt.includes(draft.goal) && plan.prompt.includes(draft.acceptanceCriteria));
  for (const action of ['get', 'cancel', 'reconcile']) {
    await assert.rejects(async () => delivery[action](other.id, done.batchId));
  }

  // Lose just the final projection. The original write proof must suffice, without a second merge.
  const { deliveryBatch } = team.getThreadEvent(done.batchId).payload;
  team.updateThreadEvent(done.batchId, { payload: { deliveryBatch: { ...deliveryBatch, stage: 'merging', receipt: null } } });
  closeStudioDatabase();
  await team.recoverTeamThreadsOnStartup();
  const recovered = await delivery.reconcile(id, done.batchId);
  assert.equal(recovered.stage, 'delivered', recovered.reason);
  assert.equal(recovered.receipt.sha, done.receipt.sha);
  assert.equal((await submit()).batchId, done.batchId);
  assert.equal(calls.length, 5);

  execute({
    chat: ({ task }) => task.roomSummary ? output('普通汇总') : fence('dag', { nodes: [{ ...implement, botPresetId: worker.id }] }),
    implement: ({ worktreeInfo }) => {
      write(worktreeInfo.cwd, 'src/answer.cjs', 'module.exports = 43;\n');
      return result('answer');
    },
  });
  team.sendThreadMessage(id, { content: '再提一次普通分工' });
  await wait();
  const manual = team.listThreadEvents(id).find(e => e.kind === 'plan_proposal' && !e.resolved);
  assert.ok(manual, team.getThread(id).lastError);
  assert.equal(manual.payload.automation, undefined);
  assert.equal(calls.length, 6);
  team.approveThreadPlan(id, manual.id, { autoAdvance: true });
  await wait();
  assert.equal(calls.at(-1).task.roomSummary, true, team.getThread(id).lastError);
  assert.equal(calls.filter(c => c.phase === 'review').length, 1);
  assert.equal((await team.inspectThreadDiff(id)).changedFiles, 1);
  assert.equal(git('rev-parse', 'HEAD'), done.receipt.sha);
});

test('invalid scope, dirty targets, stale roles, unfinished decisions and pending room work never trigger a run', async t => {
  const { id, repo, git, calls, worker } = await project(t);
  for (const patch of [{ goal: ' ' }, { acceptanceCriteria: '' }, { scope: '' }, { scope: '../src' },
    { scope: 'src/**' }, { scope: repo }]) {
    await assert.rejects(async () => delivery.preview(id, { ...draft, ...patch }));
  }
  const preview = async () => delivery.preview(id, draft);
  const dismissed = await delivery.preview(id, draft, 11);
  await assert.rejects(delivery.start(id, dismissed.requestId, 22));
  delivery.dismiss(id, dismissed.requestId, 11);
  await assert.rejects(delivery.start(id, dismissed.requestId, 11));
  assert.deepEqual(team.listThreadEvents(id), []);
  const before = await preview();
  write(repo, 'dirty', '保留本地变更');
  await assert.rejects(preview);
  await assert.rejects(async () => delivery.start(id, before.requestId));
  fs.unlinkSync(path.join(repo, 'dirty'));
  write(repo, '.git/MERGE_HEAD', git('rev-parse', 'HEAD') + '\n');
  await assert.rejects(preview, /未完成的 Git 操作/);
  fs.unlinkSync(path.join(repo, '.git/MERGE_HEAD'));
  const onMain = await preview();
  git('switch', '-q', '-c', 'other');
  await assert.rejects(async () => delivery.start(id, onMain.requestId));
  git('switch', '-q', '--detach', 'HEAD');
  await assert.rejects(preview);
  git('switch', '-q', 'main');
  const stale = await preview();
  team.saveTeamBot({ id: worker.id, autoAcceptTasks: false });
  await assert.rejects(async () => delivery.start(id, stale.requestId));
  await assert.rejects(preview);
  team.saveTeamBot({ id: worker.id, autoAcceptTasks: true });
  const plan = team.editRoomPlan(id);
  await assert.rejects(preview);
  team.editRoomPlan(id, { cancelPlanId: plan.id });
  const tree = await team.prepareThreadWorktree(team.getThread(id));
  await preview();
  write(tree.cwd, 'unpublished', '必须保留');
  await assert.rejects(preview);
  assert.equal(fs.readFileSync(path.join(tree.cwd, 'unpublished'), 'utf8'), '必须保留');
  assert.deepEqual(calls, []);
});

test('only the selected material versions in this room can reach authorization', async t => {
  const { id, newRoom, calls } = await project(t);
  const other = await newRoom();
  const [member] = team.listChildThreads(id);
  const answer = (threadId, content) => team.appendThreadEvent(threadId, { kind: 'agent_turn', content, resolved: true });
  const first = answer(id, '这段未选');
  const selected = answer(member.id, '选中成员的回答');
  const foreign = answer(other.id, '其他空间中的回答');
  const preview = async (...materialIds) => delivery.preview(id, { ...draft, materialIds });
  await assert.rejects(() => preview(foreign.id));
  await assert.rejects(() => preview(selected.id, selected.id));
  const request = await preview(selected.id);
  assert.deepEqual(request.materials.map(m => m.text), [selected.content]);
  assert.ok(!JSON.stringify(request).includes(first.content));
  team.updateThreadEvent(selected.id, { content: '修订后的回答' });
  await assert.rejects(async () => delivery.start(id, request.requestId));
  assert.deepEqual(calls, []);
});

test('a board handoff remains a draft until authorized dispatch and pins the selected version throughout the batch', async t => {
  const { id, head, git, calls, finish } = await project(t);
  const { migrateBoardV1, createBoardService, registerBoardIpc, bindBoardDelivery } = require('../../electron/main/domains/board/index.cjs');
  const { EventEmitter } = require('node:events');
  const db = getStudioDatabase().db;
  migrateBoardV1(db);
  const record = { roomId: id, sourceId: 'answer', versionId: 'v1', kind: 'answer', title: '已选回答',
    blocks: [{ id: 'a', role: 'answer', text: '选中句子，未选句子' }] };
  let allowed = true;
  const service = createBoardService({
    db, resolveRoom: ({ roomId }) => roomId === id && { roomId },
    authorizeSource: () => allowed, readSource: () => record, authorizeHandoff: ({ target }) => target.recipientId === id,
  });
  const context = { actor: 'local', windowId: 'one' };
  const client = service.client(context);
  const handlers = new Map();
  const close = registerBoardIpc({ service, resolveContext: () => context, ipcMain: {
    handle: (key, fn) => handlers.set(key, fn), removeHandler: key => handlers.delete(key),
  } });
  t.after(close);
  const event = { sender: Object.assign(new EventEmitter(), { isDestroyed: () => false, send() {} }) };
  const { value: { roomId, boardId } } = await handlers.get('pi:board-open')(event, { roomId: id });
  const ref = service.publish(record);
  const { digest, handoffId } = await client.prepareHandoff({ roomId, boardId, operationId: 'draft',
    target: { kind: 'batch', roomId, recipientId: id },
    materials: [{ ...ref, ranges: [{ blockId: 'a', start: 0, end: 4 }] }], text: '初始草稿' });
  const boardHandoff = { boardId, digest, handoffId };
  const request = () => delivery.preview(id, { ...draft, boardHandoff }, 1, bindBoardDelivery(event, { ...boardHandoff, roomId }));
  const receipt = () => client.resolveHandoff({ roomId, boardId, handoffId });
  await assert.rejects(delivery.preview(id, { ...draft, boardHandoff }, 1));
  const first = await request();
  assert.match(first.materials[0].text, /选中句子/);
  assert.doesNotMatch(first.materials[0].text, /未选句子/);
  allowed = false;
  await assert.rejects(delivery.start(id, first.requestId, 1));
  allowed = true;
  assert.equal((await receipt()).state, 'draft');
  assert.deepEqual(calls, []);
  const second = await request();
  const done = await finish(await delivery.start(id, second.requestId, 1));
  assert.equal(done.stage, 'delivered', done.reason);
  assert.deepEqual((await receipt()).receipt, { batchId: done.batchId });
  await assert.rejects(request);
  assert.match(calls[0].prompt, /选中句子/);
  assert.doesNotMatch(calls[0].prompt, /未选句子/);
  assert.equal(git('rev-list', '--count', head + '..HEAD'), '1');
});

test('preflight binds the trusted command and runs it on the combined changes from independent workers', async t => {
  const { repo, head, id, calls, execute, finish } = await project(t, { noTests: true });
  const roomTree = await team.prepareThreadWorktree(team.getThread(id));
  fs.mkdirSync(projectDataDirectory(roomTree.cwd), { recursive: true });
  const privateFile = projectDataDirectory(roomTree.cwd, 'note.txt');
  fs.writeFileSync(privateFile, '保留空间里的用户内容');
  const config = projectDataDirectory(repo, 'worktree-setup.json');
  fs.mkdirSync(path.dirname(config), { recursive: true });
  const configure = command => fs.writeFileSync(config, JSON.stringify({ verifyCommand: command }));
  const longDraft = { ...draft, goal: '长'.repeat(8000), acceptanceCriteria: '集成和审查都要看到最后这句话' };
  const preview = async () => delivery.preview(id, longDraft);
  fs.writeFileSync(config, '{');
  await assert.rejects(preview);
  configure(['node', '--test']);
  await assert.rejects(preview);
  configure('node -e "process.exit(1)"');
  await assert.rejects(preview);
  team.trustWorktreeSetupConfig(repo, true);
  const previous = await preview();
  const command = 'node -e "require(\'node:assert/strict\').equal(require(\'./src/answer.cjs\'), require(\'./src/expected.cjs\'))"';
  configure(command);
  team.trustWorktreeSetupConfig(repo, true);
  await assert.rejects(async () => delivery.start(id, previous.requestId));
  assert.deepEqual(calls, []);
  const current = await preview();
  assert.equal(current.verifyCommand, command);
  // Each task starts from the same base. The command fails on either individual checkout.
  const expected = { ...implement, key: 'expected', title: '检查期望值', writePaths: ['src/expected.cjs'] };
  const baselines = [];
  execute({
    plan: () => fence('dag', { nodes: [implement, expected] }),
    implement: ({ thread, worktreeInfo: { cwd } }) => {
      const node = thread.title === expected.title ? expected : implement;
      baselines.push(gitAt(cwd, 'rev-parse', 'HEAD'));
      write(cwd, node.writePaths[0], 'module.exports = 42;\n');
      return result(node.key);
    },
  });
  const done = await finish(await delivery.start(id, current.requestId));
  assert.equal(done.stage, 'delivered', done.reason);
  for (const phase of ['integrate', 'review']) {
    assert.ok(calls.find(c => c.phase === phase).prompt.includes(longDraft.acceptanceCriteria), phase);
  }
  assert.deepEqual(baselines, [head, head]);
  assert.equal(new Set(calls.filter(c => c.phase === 'implement').map(c => c.cwd)).size, 2);
  assert.equal(done.receipt.verified, true);
  assert.equal(team.getThread(calls.find(c => c.phase === 'integrate').thread.id).verifySummary.command, command);
  assert.equal(gitAt(roomTree.cwd, 'rev-parse', 'HEAD'), done.receipt.sha, done.reason);
  assert.equal(getStudioDatabase().getManagedWorktree(roomTree.worktreeId).baseCommit, done.receipt.sha);
  assert.equal(fs.readFileSync(privateFile, 'utf8'), '保留空间里的用户内容');
  assert.equal((await preview()).head, done.receipt.sha);
});

for (const [label, nodes] of [
  ['model override', [{ ...implement, model: 'other/model' }]],
  ['engine override', [{ ...implement, engineId: 'codex' }]],
  ['shared worktree', [{ ...implement, isolation: 'workspace' }]],
  ['unbound role', [{ ...implement, botPresetId: 'invented' }]],
  ['research only', [{ key: 'read', title: '调研', assigneeName: 'Research' }]],
  ['cycle', [{ ...implement, dependsOnKeys: ['answer'] }]],
  ['write outside scope', [{ ...implement, writePaths: ['src-copy/answer.cjs'] }]],
  ['over 12 tasks', Array.from({ length: 13 }, (_, i) => ({ ...implement, key: 'k' + i, title: 't' + i }))],
]) {
  test('delivery refuses a plan with ' + label + ' before creating any child', async t => {
    const { execute, calls, start, finish, head, git } = await project(t);
    execute({ plan: () => fence('dag', { nodes }) });
    const batch = await finish(await start());
    assert.equal(batch.stage, 'manual', batch.reason);
    assert.ok(batch.reason);
    assert.deepEqual(calls.map(c => c.phase), ['plan']);
    assert.deepEqual(team.listChildThreads(batch.threadId), []);
    assert.equal(git('rev-parse', 'HEAD'), head);
  });
}

test('read-only chats in the source room do not pause a signed delivery or unlock its execution threads', async t => {
  const { id, git, execute, calls, start, finish, worker } = await project(t);
  const planned = Promise.withResolvers();
  const reply = Promise.withResolvers();
  execute({
    plan: async () => {
      await planned.promise;
      return fence('dag', { nodes: [{ ...implement, botPresetId: worker.id }] });
    },
    chat: async ({ signal }) => {
      signal.addEventListener('abort', reply.resolve, { once: true });
      await reply.promise;
      return output('独立问题的答复');
    },
  });
  const batch = await start();
  try {
    const question = { content: '当前的无关问题', roomChat: true };
    assert.throws(() => team.sendThreadMessage(batch.threadId, question));
    assert.throws(() => team.sendThreadMessage(id, { content: question.content }));
    assert.throws(() => team.dispatchThread(id));
    team.sendThreadMessage(id, { ...question, roomChatBatchId: 'forged' });
    await new Promise(resolve => setImmediate(resolve));
    const direct = calls.find(c => c.phase === 'chat');
    assert.equal(direct.task.fileAccess, 'read-only');
    assert.equal(direct.task.allowBackground, false);
    assert.equal(team.getThread(id).worktreeId, '');
    assert.equal(team.getThreadEvent(direct.run.id).payload.roomChatBatchId, batch.batchId);
    planned.resolve();
    const until = Date.now() + 60_000;
    while (!calls.some(c => c.phase === 'review') && delivery.active(id) && Date.now() < until) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(calls.some(c => c.phase === 'review'), (await delivery.get(id, batch.batchId)).reason);
    await team.stopThread(id, { answerEventId: direct.run.id });
  } finally {
    planned.resolve();
    reply.resolve();
  }
  const done = await finish(batch);
  assert.equal(done.stage, 'delivered', done.reason);
  assert.equal(git('show', 'HEAD:src/answer.cjs'), 'module.exports = 42;');
  assert.equal(calls.filter(c => c.phase === 'plan').length, 1);
  assert.equal(calls.filter(c => c.phase === 'implement').length, 1);
  assert.equal(team.getThread(id).internalSubstate, 'stopped');
});

test('cancellation revokes only the named batch before a late approval can publish', async t => {
  const { id, git, head, execute, calls, start, finish } = await project(t);
  const ready = Promise.withResolvers();
  const resume = Promise.withResolvers();
  execute({
    review: async ({ signal }) => {
      signal.addEventListener('abort', resume.resolve, { once: true });
      ready.resolve(signal);
      await resume.promise;
      return output(JSON.stringify({ verdict: 'approved', notes: [] }));
    },
  });
  const stale = await delivery.preview(id, draft);
  const batch = await start();
  try {
    const signal = await Promise.race([ready.promise, wait()]);
    assert.ok(signal, team.getThread(batch.threadId).lastError);
    assert.equal((await delivery.get(id, batch.batchId)).stage, 'reviewing');
    for (const threadId of [batch.threadId, ...team.listChildThreads(batch.threadId).map(child => child.id)]) {
      assert.throws(() => team.dispatchThread(threadId));
      assert.throws(() => team.sendThreadMessage(threadId, { content: '普通消息不能重放本批' }));
    }
    await assert.rejects(async () => delivery.start(id, stale.requestId));
    await assert.rejects(async () => delivery.preview(id, draft));
    await assert.rejects(async () => delivery.cancel(id, 'another-batch'));
    assert.equal(signal.aborted, false);
    await delivery.cancel(id, batch.batchId);
    assert.equal(signal.aborted, true);
  } finally {
    resume.resolve();
  }
  const stopped = await finish(batch);
  assert.equal(stopped.stage, 'cancelled', stopped.reason);
  assert.equal((await delivery.start(id, batch.requestId)).stage, 'cancelled');
  assert.equal((await delivery.reconcile(id, batch.batchId)).stage, 'cancelled');
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(calls.filter(c => c.phase === 'plan').length, 1);
});

test('stopping a bound execution revokes the batch, while a stale answer does not', async t => {
  const { id, git, head, execute, start, finish } = await project(t);
  const ready = Promise.withResolvers();
  const resume = Promise.withResolvers();
  execute({
    plan: async ({ signal }) => {
      signal.addEventListener('abort', resume.resolve, { once: true });
      ready.resolve(signal);
      await resume.promise;
      return fence('dag', { nodes: [implement] });
    },
  });
  const batch = await start();
  try {
    const signal = await Promise.race([ready.promise, wait()]);
    assert.ok(signal);
    await team.stopThread(batch.threadId, { answerEventId: 'stale' });
    assert.equal(signal.aborted, false);
    await team.stopThread(batch.threadId);
    assert.equal(signal.aborted, true);
  } finally { resume.resolve(); }
  assert.equal((await finish(batch)).stage, 'cancelled');
  assert.equal(delivery.active(id), undefined);
  assert.deepEqual(team.listChildThreads(batch.threadId), []);
  assert.equal(git('rev-parse', 'HEAD'), head);
});

test('a process exit during planning leaves an inspectable batch and never redispatches its original request', async t => {
  const { id, git, head, calls } = await project(t);
  closeStudioDatabase();
  // Exit inside the executor. A graceful orchestrator shutdown would persist a
  // cancellation and miss the real restart path with a still-streaming answer.
  const output = execFileSync(process.execPath, ['-e', `
    const team = require('./electron/main/domains/team/index.cjs');
    const delivery = require('./electron/main/domains/team/team-delivery-batch.cjs');
    const fs = require('node:fs');
    const roomId = process.argv[1];
    (async () => {
      const p = await delivery.preview(roomId, JSON.parse(process.argv[2]));
      const started = Promise.withResolvers();
      team.setThreadExecutorForTest(async () => {
        started.resolve();
        await new Promise(() => {});
      });
      const batch = await delivery.start(roomId, p.requestId);
      await started.promise;
      fs.writeSync(1, JSON.stringify({ requestId: p.requestId, batchId: batch.batchId }));
      process.exit(0);
    })();
  `, id, JSON.stringify(draft)], { cwd: path.resolve(__dirname, '../..'), encoding: 'utf8', timeout: 60_000 });
  const { requestId, batchId } = JSON.parse(output);
  await team.recoverTeamThreadsOnStartup();
  const stopped = await delivery.reconcile(id, batchId);
  assert.ok(['manual', 'checking'].includes(stopped.stage), stopped.stage);
  assert.ok(stopped.reason);
  assert.equal((await delivery.start(id, requestId)).batchId, batchId);
  assert.throws(() => team.dispatchThread(stopped.threadId));
  assert.throws(() => team.sendThreadMessage(stopped.threadId, { content: '继续上次执行' }));
  await team.pumpThreadQueue();
  await wait();
  assert.deepEqual(calls, []);
  assert.equal(git('rev-parse', 'HEAD'), head);
});

test('cancellation after publication starts checks the exact commit without rolling it back', async t => {
  const { id, git, head, repo, calls, start, finish } = await project(t);
  const publish = delivery.publish;
  let during;
  // Place a cancellation after the proof is durable, while the write is in flight.
  t.mock.method(delivery, 'publish', (config, proof, write) => publish(config, proof, async () => {
    during = await delivery.cancel(id, config.batchId);
    // A clean file may have a stale index stat cache. Refresh it without
    // staging anything before the two-tree checkout.
    fs.utimesSync(path.join(repo, 'src/answer.cjs'), 1000000000, 1000000000);
    return write();
  }));
  const done = await finish(await start());
  assert.equal(during?.stage, 'checking', done.reason);
  assert.equal(done.stage, 'delivered', done.reason);
  assert.equal((await delivery.cancel(id, done.batchId)).stage, 'delivered');
  assert.equal(done.receipt.sha, git('rev-parse', 'HEAD'));
  assert.equal(git('rev-list', '--count', head + '..HEAD'), '1');
  assert.equal(calls.filter(c => c.phase === 'review').length, 1);
});

for (const change of ['branch switch', 'untracked file', 'ignored file']) {
  test('publication refuses a last-moment ' + change + ' and preserves user content', async t => {
    const { repo, git, head, execute, start, finish } = await project(t);
    const added = 'src/new.cjs';
    execute({
      plan: () => fence('dag', { nodes: [{ ...implement, writePaths: [...implement.writePaths, added] }] }),
      implement: ({ worktreeInfo: { cwd } }) => {
        write(cwd, 'src/answer.cjs', 'module.exports = 42;\n');
        write(cwd, added, 'reviewed change\n');
        return result('answer');
      },
    });
    // Change the project *after* the final review and proof, before Git writes.
    const publish = delivery.publish;
    let changed = false;
    t.mock.method(delivery, 'publish', (config, proof, apply) => publish(config, proof, async () => {
      if (change === 'branch switch') {
        git('switch', '-q', '-c', 'user', head);
      } else {
        if (change === 'ignored file') {
          fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n/' + added + '\n');
        }
        write(repo, added, 'user content\n');
      }
      changed = true;
      return apply();
    }));
    const batch = await finish(await start());
    assert.ok(changed, batch.reason);
    assert.equal(batch.stage, 'manual', batch.reason);
    assert.ok(batch.reason && !batch.receipt);
    assert.ok(batch.pendingCommit);
    assert.equal((await delivery.reconcile(batch.roomId, batch.batchId)).stage, 'manual');
    assert.equal((await delivery.start(batch.roomId, batch.requestId)).batchId, batch.batchId);
    assert.equal(git('rev-parse', 'main'), head);
    assert.equal(git('rev-parse', 'HEAD'), head);
    assert.equal(git('diff', '--cached', '--name-only'), '');
    assert.equal(fs.readFileSync(path.join(repo, 'src/answer.cjs'), 'utf8'), 'module.exports = 0;\n');
    if (change === 'branch switch') {
      assert.equal(git('branch', '--show-current'), 'user');
      assert.equal(git('rev-parse', 'user'), head);
      assert.ok(!fs.existsSync(path.join(repo, added)));
    } else {
      assert.equal(fs.readFileSync(path.join(repo, added), 'utf8'), 'user content\n');
      assert.equal(git('status', '--porcelain', '--ignored', '--', added),
        (change === 'ignored file' ? '!! ' : '?? ') + added);
    }
  });
}

for (const scenario of ['no tests', 'blocked review', 'quoted approval', 'target moved', 'role changed', 'patch changed',
  'scope violation', 'wrong handoff', 'binary patch', 'oversized patch', 'not ready']) {
  test('delivery preserves the project and stops for inspection on ' + scenario, async t => {
    const { repo, id, git, head, worker, execute, calls, start, finish } = await project(t, { noTests: scenario === 'no tests' });
    let target = head;
    const reviewed = ['blocked review', 'quoted approval', 'target moved', 'role changed', 'patch changed'].includes(scenario);
    execute({
      implement: ({ worktreeInfo: { cwd } }) => {
        write(cwd, 'src/answer.cjs', 'module.exports = 42;\n');
        if (scenario === 'scope violation') write(cwd, 'src-copy.cjs', 'out of bounds');
        if (scenario === 'binary patch') write(cwd, 'src/data', Buffer.from([0, 1, 2]));
        if (scenario === 'oversized patch') write(cwd, 'src/log', 'x'.repeat(24001));
        return result(scenario === 'wrong handoff' ? 'another-task' : 'answer');
      },
      integrate: () => result('weave-integration', { ready: scenario !== 'not ready' }),
      review: ({ worktreeInfo: { cwd } }) => {
        if (scenario === 'quoted approval') return output('仅举例 {"verdict":"approved","notes":[]}，本次不同意。');
        if (scenario === 'target moved') {
          write(repo, 'user.txt', '保留用户提交');
          git('add', 'user.txt');
          git('commit', '-qm', 'user edit');
          target = git('rev-parse', 'HEAD');
        }
        if (scenario === 'patch changed') write(cwd, 'src/answer.cjs', 'module.exports = 99;\n');
        if (scenario === 'role changed') team.saveTeamBot({ id: worker.id, autoAcceptTasks: false });
        const notes = scenario === 'blocked review'
          ? [{ filePath: 'src/answer.cjs', startLine: 1, severity: 'must_fix', body: '必须修改' }] : [];
        return output(JSON.stringify({ verdict: 'approved', notes, summary: '完成审查' }));
      },
    });
    const batch = await finish(await start());
    assert.equal(batch.stage, 'manual', batch.reason);
    assert.ok(batch.reason);
    assert.ok(!batch.receipt);
    assert.equal(calls.filter(c => c.phase === 'review').length, reviewed ? 1 : 0, batch.reason);
    assert.equal(git('rev-parse', 'HEAD'), target);
    assert.equal(git('show', 'HEAD:src/answer.cjs'), 'module.exports = 0;');
    assert.equal(git('status', '--porcelain'), '');
    assert.equal((await delivery.start(id, batch.requestId)).batchId, batch.batchId);
    assert.ok(fs.existsSync(calls.find(c => c.phase === 'implement').cwd));
  });
}
