'use strict';
require('./helpers/isolated-studio-data.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const team = require('../../electron/main/domains/team/index.cjs');
const {
  handleTeamThreadCreate, handleRoomInvitations, handleRoomLeaderSelection, handleTeamThreadUpdate, threadRoster,
  handleBlackboardList, handleBlackboardUpsert, handleBlackboardDelete,
} = require('../../electron/main/domains/team/ipc.cjs');
const { roomBoard, agentBoard, projectRoomAssignments } = require('../../electron/main/domains/team/team-room-board.cjs');
const { teamMemory } = require('../../electron/main/domains/team/team-memory.cjs');
const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const wait = team.waitForTeamExecutionsForTest;

function project(t, git = false) {
  const dir = fs.mkdtempSync(path.join(process.env.PI_STUDIO_USER_DATA, 'room-'));
  if (git) {
    const run = (...args) => execFileSync('git', ['-C', dir, ...args]);
    run('init', '-q', '-b', 'main');
    run('config', 'user.name', 'Test');
    run('config', 'user.email', 'test@example.com');
    fs.writeFileSync(path.join(dir, 'base'), 'base');
    run('add', 'base');
    run('-c', 'commit.gpgSign=false', 'commit', '-qm', 'base');
  }
  getStudioDatabase().upsertWorkspace({ cwd: dir });
  t.after(async () => {
    await wait();
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    closeStudioDatabase();
  });
  return dir;
}

test('workspace creation reuses saved roles across rooms while each conversation stays idle and independent', async t => {
  const repo = project(t);
  const lead = team.saveTeamBot({ name: '空间负责人', engineId: 'codex', engineModel: 'demo-lead', engineReasoning: 'high',
    defaultIsolation: 'workspace' });
  const member = team.saveTeamBot({ name: '空间审阅', engineId: 'codex', engineModel: 'demo-member', engineReasoning: 'medium',
    defaultIsolation: 'worktree' });
  const local = team.saveTeamBot({ name: '空间设计', engineId: 'pi-studio' });
  const calls = [];
  team.setThreadExecutorForTest(async ({ thread }) => {
    calls.push(thread.id);
    return { status: 'completed', summary: '已回复' };
  });
  const input = { launchMode: 'direct', isolation: 'worktree', autoStart: false,
    botPresetId: lead.id, memberBotIds: [member.id, local.id] };
  const one = await handleTeamThreadCreate(repo, { ...input, title: '第一间' });
  const two = await handleTeamThreadCreate(repo, { ...input, title: '第二间', isolation: undefined });
  await team.pumpThreadQueue();
  await wait();
  assert.deepEqual(calls, []);
  closeStudioDatabase();
  for (const room of [one, two]) {
    assert.equal(room.roomId, room.id);
    assert.equal(room.kind, 'orchestrator');
    assert.equal(room.botPresetId, lead.id);
    assert.equal(room.engineId, 'codex');
    assert.equal(room.model, 'demo-lead');
    assert.equal(room.reasoning, 'high');
    assert.equal(room.isolation, 'worktree');
    assert.equal(room.internalSubstate, 'draft');
    assert.equal(room.worktreeId, '');
    const children = team.listChildThreads(room.id);
    assert.equal(children[0].reasoning, 'medium');
    assert.equal(children[0].isolation, 'workspace');
    assert.deepEqual(children.map(t => [t.botPresetId, t.engineId, t.model, t.internalSubstate]), [
      [member.id, 'codex', 'demo-member', 'waiting_task'], [local.id, 'pi-studio', '', 'waiting_task'],
    ]);
    for (const thread of [room, ...children]) {
      assert.equal(thread.displayState, 'ready');
      assert.deepEqual(team.listThreadEvents(thread.id), []);
    }
    assert.deepEqual(roomBoard(room.id).tasks, []);
  }
  assert.notEqual(team.listChildThreads(one.id)[0].id, team.listChildThreads(two.id)[0].id);
  team.saveTeamBot({ ...member, engineModel: 'another-model' });
  const [reused] = handleRoomInvitations(one.id, [{ botPresetId: member.id }]);
  assert.equal(reused.id, team.listChildThreads(one.id)[0].id);
  assert.equal(team.listChildThreads(one.id).length, 2);
});

test('first assignment uses the updated Bot model without duplicating an unused member', async t => {
  const repo = project(t);
  const role = team.saveTeamBot({ name: '独立核对', engineId: 'pi-studio' });
  const lead = team.saveTeamBot({ name: '测试经理', engineId: 'pi-studio' });
  const room = await team.createAndStartThread(repo, { title: '改模型后派发', botPresetId: lead.id, memberBotIds: [role.id] });
  const [original] = team.listChildThreads(room.id);
  assert.equal(original.unusedInvitation, true);
  assert.equal(team.getThread(room.id).unusedInvitation, undefined);
  const calls = [];
  team.setThreadExecutorForTest(async ({ thread, bot }) => {
    calls.push([thread.id, thread.model, bot.runtimeOverrides.defaultThinking]);
    return { status: 'completed', summary: '已完成核对' };
  });
  team.saveTeamBot({ id: role.id, revision: role.revision, model: 'demo/flash', runtimeOverrides: { defaultThinking: 'high' } });
  const plan = team.editRoomPlan(room.id);
  team.approveThreadPlan(room.id, plan.id, { autoAdvance: false, nodesOverride: [
    { title: '核对规则', botPresetId: role.id, writePaths: [] },
    { title: '复查反例', botPresetId: role.id, writePaths: [] },
  ] });
  await wait();
  assert.deepEqual(team.listChildThreads(room.id).map(member => member.id), [original.id]);
  assert.equal(team.getThread(original.id).unusedInvitation, undefined);
  assert.deepEqual(calls, Array(2).fill([original.id, 'demo/flash', 'high']));
});

test('an earlier card locks its invited model before execution starts in the same approval', async t => {
  const repo = project(t);
  const lead = team.saveTeamBot({ name: '多模型分工负责人', engineId: 'codex' });
  const role = team.saveTeamBot({ name: '核对员', engineId: 'codex', engineModel: 'before' });
  const room = await team.createAndStartThread(repo, { title: '同批不同模型', botPresetId: lead.id, memberBotIds: [role.id] });
  const [original] = team.listChildThreads(room.id);
  team.setThreadExecutorForTest(async () => ({ status: 'completed', summary: '已核对' }));
  team.saveTeamBot({ ...role, engineModel: 'after' });
  const plan = team.editRoomPlan(room.id);
  team.approveThreadPlan(room.id, plan.id, { autoAdvance: false, nodesOverride: [
    { title: '指定原模型', botPresetId: role.id, model: 'before', writePaths: [] },
    { title: '使用新模型', botPresetId: role.id, writePaths: [] },
  ] });
  await wait();
  const cards = roomBoard(room.id).tasks;
  assert.equal(cards[0].memberId, original.id);
  assert.deepEqual(cards.map(card => team.getThread(card.memberId).model), ['before', 'after']);
});

test('first approval preserves a used member and keeps explicit task models separate', async t => {
  const repo = project(t);
  const lead = team.saveTeamBot({ name: '负责人', engineId: 'codex' });
  const role = team.saveTeamBot({ name: '检查员', engineId: 'codex', engineModel: 'before' });
  const room = await team.createAndStartThread(repo, { title: '先私聊', botPresetId: lead.id, memberBotIds: [role.id] });
  const [original] = team.listChildThreads(room.id);
  team.setThreadExecutorForTest(async () => ({ status: 'completed', summary: '完成核对' }));
  team.sendThreadMessage(original.id, { content: '请先解释一下原始条件' });
  await wait();
  assert.ok(team.listThreadEvents(original.id).length);
  team.saveTeamBot({ ...role, engineModel: 'after' });
  const plan = team.editRoomPlan(room.id);
  team.approveThreadPlan(room.id, plan.id, { autoAdvance: false, nodesOverride: [
    { title: '核查反例', botPresetId: role.id, model: 'explicit', writePaths: [] },
    { title: '核查规则', botPresetId: role.id, writePaths: [] },
  ] });
  await wait();
  assert.equal(team.getThread(original.id).model, 'before');
  assert.deepEqual(roomBoard(room.id).tasks.map(t => team.getThread(t.memberId).model), ['explicit', 'after']);
});

test('workspace IPC accepts saved local roles or the default lead and rejects stale or duplicate rosters atomically', async t => {
  const repo = project(t);
  const before = getStudioDatabase().getSetting('studio.teamSettings.v1', {});
  t.after(() => {
    getStudioDatabase().setSetting('studio.teamSettings.v1', before);
    closeStudioDatabase();
  });
  team.saveTeamSettings({ defaultEngineId: 'pi-studio', engines: { opencode: { enabled: false } } });
  const lead = team.saveTeamBot({ name: '项目经理候选人', engineId: 'codex', engineModel: 'lead-model' });
  const role = team.saveTeamBot({ name: '成员候选', engineId: 'codex' });
  const remote = team.saveTeamBot({ name: '远端候选', engineId: 'codex', executionHostId: 'ssh-host' });
  const disabled = team.saveTeamBot({ name: '停用候选', engineId: 'opencode' });
  for (const input of [
    { engineId: 'codex' }, { kind: 'orchestrator', engineId: 'codex' }, { launchMode: 'plan', engineId: 'codex' },
    { botPresetId: lead.id, model: 'another-model' }, { botPresetId: 'missing' },
    { memberBotIds: 'invalid' }, { memberBotIds: [null] }, { memberBotIds: [role.id, role.id] },
    { memberBotIds: [role.id, 'missing'] }, { memberBotIds: [role.id, remote.id] },
    { memberBotIds: [role.id, disabled.id] }, { botPresetId: role.id, memberBotIds: [role.id] },
    { memberBotIds: [role.id], prompt: '不要执行' },
  ]) {
    await assert.rejects(handleTeamThreadCreate(repo, input));
  }
  assert.deepEqual(team.listThreads(repo), []);
  const room = await handleTeamThreadCreate(repo, { memberBotIds: [] });
  assert.equal(room.kind, 'standalone');
  assert.equal(room.engineId, 'pi-studio');
  assert.equal(room.botPresetId, '');
  assert.equal(room.title, '新工作空间');
  for (const bad of [{ engineId: 'codex' }, { botPresetId: role.id, permissionMode: 'full_auto' },
    { useDefault: true, engineId: 'codex' }, { botPresetId: role.id, engineId: 'opencode' }]) {
    assert.throws(() => handleRoomInvitations(room.id, [{ botPresetId: lead.id }, bad]));
    await assert.rejects(handleRoomLeaderSelection(room.id, bad));
  }
  assert.deepEqual(team.listChildThreads(room.id), []);
  assert.equal((await handleRoomLeaderSelection(room.id, { botPresetId: lead.id })).model, 'lead-model');
  assert.throws(() => handleRoomInvitations(room.id, [{ botPresetId: lead.id }]), /项目经理/);
  handleRoomInvitations(room.id, [{ botPresetId: role.id }]);
  await assert.rejects(handleRoomLeaderSelection(room.id, { botPresetId: role.id }), /成员/);
  const reset = await handleRoomLeaderSelection(room.id, { useDefault: true });
  assert.equal(reset.botPresetId, '');
  assert.equal(reset.engineId, 'pi-studio');
  assert.equal(reset.model, '');
  assert.equal(team.listChildThreads(room.id).length, 1);
});

test('member removal keeps conversation, work, role and citations while a new invitation gets a fresh thread', async t => {
  const { renderRoleDocument } = require('../../electron/main/domains/team/role-documents.cjs');
  const cwd = project(t, true);
  const role = team.saveTeamBot({ name: '导航复核', engineId: 'codex' });
  const room = await handleTeamThreadCreate(cwd, { memberBotIds: [role.id], title: '导航验收' });
  const [worker] = team.listChildThreads(room.id);
  const memory = teamMemory({ threadId: worker.id, action: 'save', text: '导航需要支持键盘操作' });
  team.setThreadExecutorForTest(async () => ({ status: 'completed', summary: '导航已验收' }));
  const plan = team.editRoomPlan(room.id);
  const approve = id => team.approveThreadPlan(room.id, id, { autoAdvance: false, nodesOverride: [
    { title: '检查导航', botPresetId: role.id, writePaths: [] },
  ] });
  approve(plan.id);
  assert.throws(() => team.removeRoomMember(room.id, worker.id), /看板任务/);
  await wait();
  const events = team.listThreadEvents(worker.id);
  const before = roomBoard(room.id);
  assert.equal(before.tasks[0].status, 'done', team.getThread(worker.id).lastError);
  assert.equal(before.tasks[0].memberId, worker.id);
  const taskExport = { roleId: role.id, projectKey: memory.projectKey, section: 'tasks' };
  assert.match(renderRoleDocument(taskExport).content, /检查导航/);
  const rootWorktree = team.getThread(room.id).worktreeId;
  assert.ok(rootWorktree);
  const retired = team.removeRoomMember(room.id, worker.id);
  assert.equal(retired.displayState, 'settled');
  assert.equal(retired.internalSubstate, 'removed');
  closeStudioDatabase();
  team.recoverTeamThreadsOnStartup();
  assert.deepEqual(threadRoster(room.id), { children: [], removedMembers: [retired] });
  assert.deepEqual(team.listThreads(cwd).map(t => t.id), [room.id]);
  assert.deepEqual(team.listChildThreads(room.id), []);
  assert.deepEqual(roomBoard(room.id).tasks, before.tasks);
  assert.deepEqual(agentBoard(room).members.map(t => t.id), [room.id]);
  assert.equal(team.getThread(room.id).worktreeId, rootWorktree);
  assert.equal(team.getTeamBot(role.id).id, role.id);
  assert.deepEqual(teamMemory({ roleId: role.id }).spaces, []);
  assert.throws(() => renderRoleDocument(taskExport), /没有可导出/);
  assert.throws(() => renderRoleDocument({ ...taskExport, threadId: worker.id }), /Bot 不可用/);
  assert.match(renderRoleDocument({ ...taskExport, section: 'project' }).content, /导航需要支持键盘操作/);
  const port = team.createBoardSourcePort(getStudioDatabase().db);
  assert.ok(port.project(room.id, worker.id).records.length);
  assert.ok(!port.authorizeHandoff({ target: { roomId: room.id, recipientId: worker.id } }));
  assert.throws(() => team.appendPeerQuestion(room, null, { targetThreadId: worker.id, question: '复查' }), /其他成员/);
  assert.throws(() => team.sendThreadMessage(worker.id, { content: '旧窗口追问' }), /已从工作空间移除/);
  assert.throws(() => team.dispatchThread(worker.id), /已从工作空间移除/);
  assert.throws(() => team.deleteThreadRound(worker.id, {}), /已从工作空间移除/);
  assert.throws(() => handleTeamThreadUpdate(worker.id, { title: '改名' }), /已从工作空间移除/);
  assert.throws(() => team.removeRoomMember(room.id, worker.id), /已从工作空间移除/);
  assert.deepEqual(team.listThreadEvents(worker.id), events);
  const [fresh] = handleRoomInvitations(room.id, [{ botPresetId: role.id }]);
  assert.notEqual(fresh.id, worker.id);
  assert.deepEqual(team.listThreadEvents(fresh.id), []);
  assert.doesNotMatch(renderRoleDocument(taskExport).content, /检查导航/);
  assert.deepEqual(teamMemory({ threadId: fresh.id }).items, memory.items);
  assert.deepEqual(threadRoster(room.id), { children: [fresh], removedMembers: [retired] });
  const next = approve(team.editRoomPlan(room.id).id);
  await wait();
  assert.deepEqual(next.threads.map(t => t.id), [fresh.id]);
  assert.deepEqual(team.listThreadEvents(worker.id), events);
  await team.deleteThreadCascade(room.id);
  assert.equal(team.getThread(worker.id), null);
  assert.equal(team.getThread(fresh.id), null);
});

test('only an idle ordinary member of this workspace can be removed, and an empty roster remains editable', async t => {
  const cwd = project(t);
  const role = team.saveTeamBot({ name: '可移除成员', engineId: 'codex' });
  const room = await handleTeamThreadCreate(cwd, { memberBotIds: [role.id] });
  const other = await handleTeamThreadCreate(cwd, { memberBotIds: [role.id] });
  const [member] = team.listChildThreads(room.id);
  const remove = () => team.removeRoomMember(room.id, member.id);
  for (const id of [null, '', room.id, other.id, team.listChildThreads(other.id)[0].id]) {
    assert.throws(() => team.removeRoomMember(room.id, id), /普通成员/);
  }
  assert.throws(() => team.removeRoomMember(member.id, member.id), /主对话/);
  for (const patch of [{ displayState: 'running' }, { displayState: 'pending' }, { verifyStatus: 'running' }, { worktreeId: '保留工作树' }]) {
    const current = team.updateThread(member.id, patch);
    assert.throws(remove);
    assert.deepEqual(team.getThread(member.id), current);
    team.updateThread(member.id, { displayState: 'ready', verifyStatus: 'none', worktreeId: '' });
  }
  remove();
  assert.equal(team.setRoomLeader(room.id, { botPresetId: role.id }).botPresetId, role.id);
  assert.equal(team.listChildThreads(other.id).length, 1);
  const [invited] = team.addRoomMembers(room.id, [{ engineId: 'codex' }]);
  const request = team.appendThreadEvent(invited.id, { kind: 'escalation', content: '待确认' });
  assert.throws(() => team.removeRoomMember(room.id, invited.id), /待确认/);
  team.updateThreadEvent(request.id, { resolved: true });
  team.removeRoomMember(room.id, invited.id);
  assert.throws(() => team.setRoomLeader(room.id, { engineId: 'codex' }), /已开始对话/);
});

test('removed members stay read-only for stale windows, tools, peer messages and terminals', async t => {
  const { executeTeamBridgeTool } = require('../../electron/main/domains/team/engines/team-mcp-bridge.cjs');
  const cwd = project(t);
  const role = team.saveTeamBot({ name: '历史审阅', engineId: 'codex' });
  const room = await handleTeamThreadCreate(cwd, { memberBotIds: [role.id] });
  const [member] = team.listChildThreads(room.id);
  const event = team.appendThreadEvent(member.id, { kind: 'user_message', content: '原请求', resolved: true });
  const annotation = team.saveReviewAnnotation({ scopeKind: 'team_thread', scopeId: member.id, body: '历史批注' });
  const memory = teamMemory({ threadId: member.id, action: 'save', text: '保留审阅要点' });
  assert.throws(() => handleTeamThreadUpdate(member.id, { internalSubstate: 'removed' }));
  const waiting = team.createThread(cwd, { dependsOnIds: [member.id] });
  assert.throws(() => team.removeRoomMember(room.id, member.id), /依赖该成员/);
  team.setThreadDependencies(waiting.id, []);
  team.removeRoomMember(room.id, member.id);
  for (const attempt of [
    () => team.setThreadDependencies(waiting.id, [member.id]),
    () => team.postThreadEscalation(member.id, { question: '旧提问' }),
    () => team.appendPeerQuestion(member, null, { targetThreadId: room.id, question: '旧消息' }),
    () => team.updateThreadEvent(event.id, { content: '改写' }),
    () => team.updateThread(member.id, { displayState: 'ready' }),
    () => team.deleteThreadRows(member.id),
    () => team.deleteThreadRoundEvents(member.id, { roundId: event.id }),
    () => team.saveReviewAnnotation({ id: annotation.id, body: '覆盖' }),
    () => team.consumeDraftAnnotations('team_thread', member.id),
    () => team.deleteReviewAnnotation(annotation.id),
    () => team.assertRoomCommandAllowed(member),
    () => executeTeamBridgeTool('team_publish_result', { key: 'late', summary: '延迟结果' }, { taskId: member.id }),
  ]) assert.throws(attempt, /已从工作空间移除/);
  await assert.rejects(team.startThreadTerminal(member.id), /已从工作空间移除/);
  assert.throws(() => teamMemory({ threadId: member.id, action: 'clear' }));
  assert.deepEqual(teamMemory({ roleId: role.id }).items, memory.items);
  assert.deepEqual(team.listThreadEvents(room.id), []);
  assert.deepEqual(team.listThreadEvents(member.id), [event]);
  assert.deepEqual(team.listReviewAnnotations('team_thread', member.id), [annotation]);
});

test('a command waiting for port allocation cannot launch after a concurrent member removal', async t => {
  const cwd = project(t);
  const room = await handleTeamThreadCreate(cwd, { memberBotIds: [] });
  const [member] = team.addRoomMembers(room.id, [{ engineId: 'codex' }]);
  const command = team.runThreadWorktreeCommand(member.id, 'echo unexpected > ran.txt');
  team.removeRoomMember(room.id, member.id);
  await assert.rejects(command, /已从工作空间移除/);
  assert.equal(team.getAllocatedWorktreePort(member.id), 0);
  assert.equal(fs.existsSync(path.join(cwd, 'ran.txt')), false);
});

test('room approval rejects unbound assignees and the lead, but can reuse exact legacy members or reassign an old plan', async t => {
  const repo = project(t);
  const lead = team.saveTeamBot({ name: '分工负责人', engineId: 'codex' });
  const worker = team.saveTeamBot({ name: '分工执行者', engineId: 'codex' });
  const room = await handleTeamThreadCreate(repo, { botPresetId: lead.id, memberBotIds: [] });
  const [old] = team.addRoomMembers(room.id, [{ engineId: 'codex' }]);
  const plan = team.proposeThreadPlan(room.id, { nodes: [{ title: '历史分工', engineId: 'pi-studio' }] });
  assert.throws(() => team.approveThreadPlan(room.id, plan.id), /重新选择 Bot/);
  for (const assignment of [{}, { botPresetId: lead.id }, { engineId: 'opencode' },
    { engineId: 'codex', model: 'other' }, { engineId: 'codex', isolation: 'worktree' }]) {
    assert.throws(() => team.approveThreadPlan(room.id, plan.id, { nodesOverride: [
      { title: '有效分工', botPresetId: worker.id }, { title: '无效分工', ...assignment },
    ] }), /重新选择 Bot/);
    assert.deepEqual(team.listChildThreads(room.id).map(child => child.id), [old.id]);
    assert.deepEqual(roomBoard(room.id).tasks, []);
    assert.equal(team.getThreadEvent(plan.id).resolved, false);
  }
  team.setThreadExecutorForTest(async () => ({ status: 'completed', summary: '已完成' }));
  const approval = team.approveThreadPlan(room.id, plan.id, { autoAdvance: false, nodesOverride: [
    { title: '现有成员', engineId: 'codex' }, { title: '改由角色执行', botPresetId: worker.id },
  ] });
  await wait();
  assert.equal(approval.threads[0].id, old.id);
  assert.equal(approval.threads[1].botPresetId, worker.id);
});

test('discarding unsubmitted manual drafts keeps an unused room editable and preserves the invited roster', async t => {
  const room = await team.createAndStartThread(project(t), { engineId: 'pi-studio' });
  assert.equal(room.title, '新工作空间');
  const [member] = team.addRoomMembers(room.id, [{ engineId: 'codex' }]);
  for (let i = 0; i < 2; i++) {
    const plan = team.editRoomPlan(room.id);
    assert.equal(plan.payload.manualAssignment, true);
    assert.equal(plan.payload.nodes[0].title, '');
    assert.throws(() => team.approveThreadPlan(room.id, plan.id), /标题/);
    team.editRoomPlan(room.id, { cancelPlanId: plan.id });
    assert.equal(team.getThreadEvent(plan.id).payload.discardedDraft, true);
    assert.throws(() => team.approveThreadPlan(room.id, plan.id), /取消/);
    assert.equal(team.getThread(room.id).internalSubstate, 'draft');
    assert.equal(team.setRoomLeader(room.id, { engineId: 'codex' }).engineId, 'codex');
  }
  assert.deepEqual(roomBoard(room.id).tasks, []);
  assert.equal(team.listChildThreads(room.id)[0].id, member.id);
  team.setThreadExecutorForTest(async () => ({ status: 'completed', summary: '已处理' }));
  team.sendThreadMessage(room.id, { content: '检查' });
  await wait();
  const later = team.editRoomPlan(room.id);
  team.editRoomPlan(room.id, { cancelPlanId: later.id });
  assert.equal(team.getThread(room.id).internalSubstate, 'answered');
  assert.throws(() => team.setRoomLeader(room.id, { engineId: 'pi-studio' }), /已开始对话/);
});

test('empty rooms can select a lead, invite idle members, talk privately and reuse them for approved work', async t => {
  const repo = project(t, true);
  const role = team.saveTeamBot({ name: '界面校对', engineId: 'claude-code', engineModel: 'sonnet',
    engineReasoning: 'high', enginePermissionMode: 'workspace_auto', defaultIsolation: 'worktree' });
  const calls = [];
  team.setThreadExecutorForTest(async ({ thread, task, worktreeInfo, prompt }) => {
    calls.push({ id: thread.id, task, prompt, cwd: worktreeInfo.cwd });
    return { status: 'completed', summary: '完成' + calls.length, engineSessionId: 'cli-' + thread.id };
  });
  const room = await team.createAndStartThread(repo, { title: '优化', launchMode: 'direct', engineId: 'pi-studio' });
  assert.equal(room.roomId, room.id);
  assert.equal(room.title, '优化');
  assert.equal(room.internalSubstate, 'draft');
  assert.equal(room.displayState, 'ready');
  assert.equal(room.worktreeId, '');
  const [worker, cli] = team.addRoomMembers(room.id, [{ botPresetId: role.id }, { engineId: 'opencode' }, { botPresetId: role.id }]);
  assert.equal(worker.model, 'sonnet');
  assert.equal(worker.permissionMode, 'cli_default');
  assert.equal(worker.reasoning, 'high');
  assert.equal(worker.isolation, 'workspace');
  assert.equal(worker.displayState, 'ready');
  assert.equal(worker.internalSubstate, 'waiting_task');
  assert.equal(cli.engineId, 'opencode');
  assert.equal(team.addRoomMembers(room.id, [{ engineId: 'opencode' }])[0].id, cli.id);
  assert.throws(() => team.setRoomLeader(room.id, { botPresetId: role.id }), /成员/);
  const alternate = team.saveTeamBot({ name: '备选项目经理', engineId: 'claude-code' });
  const configured = team.setRoomLeader(room.id, { botPresetId: alternate.id });
  assert.equal(configured.id, room.id);
  assert.equal(configured.permissionMode, 'cli_default');
  const lead = team.setRoomLeader(room.id, { engineId: 'codex', model: 'room-model', reasoning: 'high' });
  assert.equal(lead.kind, 'orchestrator');
  assert.equal(lead.botPresetId, '');
  assert.equal(lead.permissionMode, 'cli_default');
  assert.equal(lead.isolation, 'worktree');
  assert.equal(lead.worktreeId, '');
  assert.equal(lead.engineId, 'codex');
  assert.equal(lead.model, 'room-model');
  assert.equal(lead.reasoning, 'high');
  const roster = roomBoard(room.id).members;
  assert.deepEqual(roster.map(m => m.id), [lead.id, worker.id, cli.id]);
  assert.equal(roster[0].name, '项目经理');
  await team.pumpThreadQueue();
  await wait();
  assert.deepEqual(calls, []);
  for (const thread of [lead, worker, cli]) assert.deepEqual(team.listThreadEvents(thread.id), []);
  assert.deepEqual(roomBoard(room.id).tasks, []);
  closeStudioDatabase();
  assert.equal(team.listChildThreads(room.id).length, 2);
  team.sendThreadMessage(worker.id, { content: '先私下核对用词' });
  await wait();
  assert.equal(calls.length, 1, team.getThread(worker.id).lastError);
  assert.ok(team.getThread(lead.id).worktreeId);
  assert.match(calls[0].prompt, /先私下核对用词/);
  assert.equal(calls[0].task.displayText, '先私下核对用词');
  assert.match(calls[0].prompt, /opencode/);
  assert.equal(calls[0].task.fileAccess, undefined);
  assert.deepEqual(team.listThreadEvents(lead.id), []);
  assert.throws(() => team.setRoomLeader(room.id, { engineId: 'opencode' }), /已开始对话/);
  const plan = team.editRoomPlan(room.id);
  const approved = team.approveThreadPlan(room.id, plan.id, { autoAdvance: false, nodesOverride: [
    { title: '检查导航', botPresetId: role.id, writePaths: [], acceptanceCriteria: '指出重复入口' },
    { title: '设计菜单', botPresetId: role.id, writePaths: ['menu'], acceptanceCriteria: '保留键盘操作' },
  ] });
  await wait();
  assert.deepEqual(approved.threads.map(t => t.id), [worker.id]);
  assert.deepEqual(roomBoard(room.id).tasks.map(t => t.status), ['done', 'done']);
  for (const call of calls.slice(1)) {
    assert.equal(call.task.engineSessionId, '');
    assert.equal(call.task.resetSession, true);
    assert.doesNotMatch(call.prompt, /先私下核对用词|完成1/);
  }
  assert.equal(calls[1].task.fileAccess, 'read-only');
  assert.equal(calls[1].task.displayText, '检查导航\n\n验收要求\n指出重复入口');
  assert.equal(calls[2].task.displayText, '设计菜单\n\n验收要求\n保留键盘操作');
  assert.equal(calls[1].prompt.match(/检查导航/g)?.length, 1);
  assert.match(calls[1].prompt, /本次没有分配写入文件/);
  assert.match(calls[1].prompt, /team_publish_result/);
  assert.doesNotMatch(calls[1].prompt, /保留键盘操作|"planId"|零污染交付/);
  const assignments = team.listThreadEvents(worker.id).filter(e => e.payload.roomAssignment);
  assert.deepEqual(assignments.map(e => e.payload.roomAssignment.acceptanceCriteria), ['指出重复入口', '保留键盘操作']);
  const legacy = structuredClone(assignments);
  for (const e of legacy) delete e.payload.roomAssignment;
  const repeat = { ...legacy[0], id: 'human-repeat' };
  assert.deepEqual(projectRoomAssignments(worker, [...legacy, repeat], roomBoard(room.id)), [...assignments, repeat]);
  assert.equal(legacy[0].payload.roomAssignment, undefined);
  team.sendThreadMessage(room.id, { launchMode: 'direct', content: '继续优化导航' });
  await wait();
  assert.deepEqual(calls.map(c => c.id), [worker.id, worker.id, worker.id, room.id]);
  assert.equal(calls[3].task.fileAccess, undefined);
  assert.match(calls[3].prompt, /继续优化导航/);
  assert.doesNotMatch(calls[3].prompt, /先私下核对用词/);
  assert.equal(team.getThread(room.id).title, '优化');
  assert.equal(new Set(calls.map(c => c.cwd)).size, 1);
  assert.notEqual(calls[0].cwd, repo);
  await team.deleteThreadCascade(room.id);
});

test('empty room choices reject wrong owners, old or remote bindings and untrusted fields atomically', async t => {
  const repo = project(t);
  const role = team.saveTeamBot({ name: '远端成员', engineId: 'codex', executionHostId: 'ssh-host' });
  const local = team.saveTeamBot({ name: '本地成员', engineId: 'codex' });
  const studio = getStudioDatabase();
  const before = studio.getSetting('studio.teamSettings.v1', {});
  t.after(() => {
    getStudioDatabase().setSetting('studio.teamSettings.v1', before);
    closeStudioDatabase();
  });
  team.saveTeamSettings({ defaultEngineId: 'pi-studio', engines: { opencode: { enabled: false } } });
  const room = await team.createAndStartThread(repo, { launchMode: 'direct', title: '需求研究' });
  assert.equal(room.engineId, 'pi-studio');
  const legacy = team.createThread(repo, { title: '旧线程' });
  assert.throws(() => team.addRoomMembers(legacy.id, [{ engineId: 'codex' }]), /主对话/);
  assert.throws(() => team.setRoomLeader('missing', { engineId: 'codex' }), /主对话/);
  for (const bad of [null, {}, { engineId: 'custom-acp' }, { engineId: 'custom-cli' },
    { engineId: 'opencode' }, { botPresetId: 'missing' }, { botPresetId: role.id },
    { botPresetId: local.id, engineId: 'claude-code' }, { engineId: 'codex', permissionMode: 'full_auto' }]) {
    assert.throws(() => team.addRoomMembers(room.id, [{ engineId: 'pi-studio' }, bad]));
    assert.throws(() => team.setRoomLeader(room.id, bad));
  }
  assert.deepEqual(team.listChildThreads(room.id), []);
  assert.deepEqual(team.getThread(room.id), room);
  const [member] = team.addRoomMembers(room.id, [{ botPresetId: local.id }]);
  assert.throws(() => team.addRoomMembers(member.id, [{ engineId: 'codex' }]), /主对话/);
  assert.throws(() => team.setRoomLeader(member.id, { engineId: 'codex' }), /主对话/);
  const custom = team.saveTeamBot({ name: '自定义角色', engineId: 'custom-cli',
    customEngine: { binaryPath: '/not-executed' } });
  team.setRoomLeader(room.id, { botPresetId: custom.id });
  const plan = team.editRoomPlan(room.id);
  for (const engineId of [undefined, 'custom-cli']) {
    assert.throws(() => team.approveThreadPlan(room.id, plan.id, {
      nodesOverride: [{ title: '缺少具体角色', engineId, writePaths: ['src'] }],
    }), /自定义 Bot/);
  }
  assert.deepEqual(roomBoard(room.id).tasks, []);
  assert.deepEqual(team.listChildThreads(room.id).map(t => t.id), [member.id]);
});

test('first direct question in a named empty room needs no plan or members', async t => {
  const repo = project(t);
  const calls = [];
  team.setThreadExecutorForTest(async ({ task, prompt }) => {
    calls.push({ task, prompt });
    return { status: 'completed', summary: '回复' };
  });
  const room = await team.createAndStartThread(repo, { title: '测试', engineId: 'codex' });
  team.sendThreadMessage(room.id, { content: '诊断页面布局', launchMode: 'direct' });
  await wait();
  assert.equal(calls.length, 1, team.getThread(room.id).lastError);
  assert.equal(calls[0].task.displayText, '诊断页面布局');
  assert.ok(calls[0].prompt.startsWith('诊断页面布局'));
  assert.equal(calls[0].prompt.match(/诊断页面布局/g)?.length, 1);
  assert.doesNotMatch(calls[0].prompt, /任务看板|"members"|近期对话|本轮补充指令|Weave 智能体线程/);
  assert.equal(calls[0].task.fileAccess, undefined);
  assert.deepEqual(team.listThreadEvents(room.id).map(e => e.kind), ['user_message', 'agent_turn']);
  assert.equal(team.getThread(room.id).title, '测试');
  assert.equal(team.getThread(room.id).internalSubstate, 'answered');
  assert.throws(() => team.setRoomLeader(room.id, { engineId: 'pi-studio' }), /已开始对话/);
});

test('the solo manager can work independently, recommend roles and return to solo after cancellation', async t => {
  const repo = project(t, true);
  const lead = team.saveTeamBot({ name: '财务负责人', engineId: 'codex' });
  const audit = team.saveTeamBot({ name: '财务复核', description: '独立验收', engineId: 'codex', instructions: '角色私有指令' });
  const unavailable = team.saveTeamBot({ name: '不可用执行者', engineId: 'opencode' });
  const plan = { summary: '建议独立验收', nodes: [{ key: 'verify', title: '复核', botPresetId: audit.id, writePaths: [] }] };
  const calls = [];
  team.setThreadExecutorForTest(async ({ task, prompt, worktreeInfo }) => {
    calls.push({ task, prompt });
    if (calls.length === 1) fs.writeFileSync(path.join(worktreeInfo.cwd, 'base'), '修改名称');
    const summary = calls.length === 2 ? ['```pi-dag', JSON.stringify(plan), '```'].join('\n')
      : calls.length === 3 ? JSON.stringify(plan) : '修改完成';
    return { status: 'completed', summary };
  });
  const { id } = await team.createAndStartThread(repo, { title: '财务', prompt: '修改名称', botPresetId: lead.id });
  await wait();
  assert.equal(team.getThread(id).changedFiles, 1);
  assert.equal(fs.readFileSync(path.join(repo, 'base'), 'utf8'), 'base');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].task.fileAccess, undefined);
  assert.equal(calls[0].task.requirePlanApproval, false);
  assert.match(calls[0].prompt, /亲自完成/);
  assert.match(calls[0].prompt, /不要调用提案工具/);
  assert.ok(calls[0].prompt.includes(audit.id));
  assert.ok(!calls[0].prompt.includes(lead.id) && !calls[0].prompt.includes(unavailable.id));
  assert.doesNotMatch(calls[0].prompt, /角色私有指令/);
  team.sendThreadMessage(id, { content: '还需要一份独立验收报告' });
  await wait();
  const proposal = team.listThreadEvents(id).find(e => e.kind === 'plan_proposal');
  assert.ok(proposal?.payload.roomPlan, team.getThread(id).lastError);
  assert.equal(team.getThreadEvent(proposal.payload.answerEventId).payload.finalContent, plan.summary);
  assert.equal(team.getThread(id).internalSubstate, 'awaiting_plan');
  assert.deepEqual(team.listChildThreads(id), []);
  assert.deepEqual(roomBoard(id).tasks, []);
  team.editRoomPlan(id, { cancelPlanId: proposal.id });
  team.sendThreadMessage(id, { content: '给我看一下 JSON 示例' });
  await wait();
  assert.equal(calls.length, 3);
  assert.equal(calls.at(-1).task.fileAccess, undefined);
  assert.equal(team.listThreadEvents(id).filter(e => e.kind === 'plan_proposal').length, 1);
  assert.deepEqual(team.listChildThreads(id), []);
  assert.deepEqual(roomBoard(id).tasks, []);
});

test('a failed first manager reply retires its tool proposal without inviting anyone', async t => {
  const repo = project(t);
  const { id } = await team.createAndStartThread(repo, { title: '校对', engineId: 'pi-studio' });
  const botPresetId = team.saveTeamBot({ name: '质检', engineId: 'pi-studio' }).id;
  team.setThreadExecutorForTest(async () => {
    team.proposeThreadPlan(id, { nodes: [{ key: 'qa', title: '复核', botPresetId, writePaths: [] }] });
    throw new Error('生成分工时连接中断');
  });
  team.sendThreadMessage(id, { content: '上线前需要独立验收' });
  await wait();
  const event = team.listThreadEvents(id).find(e => e.kind === 'plan_proposal');
  assert.equal(team.getThread(id).internalSubstate, 'failed');
  assert.ok(event?.resolved && event.payload.interrupted);
  assert.throws(() => team.approveThreadPlan(id, event.id));
  assert.deepEqual(team.listChildThreads(id), []);
  assert.deepEqual(roomBoard(id).tasks, []);
});

test('planning identifies available members by binding and proposes tasks without creating more members', async t => {
  const repo = project(t, true);
  const role = team.saveTeamBot({ name: '技术复核', engineId: 'pi-studio' });
  const room = await team.createAndStartThread(repo, { title: '校对', engineId: 'codex', model: 'demo' });
  const [member, cli] = team.addRoomMembers(room.id, [{ botPresetId: role.id }, { engineId: 'codex' }]);
  const nodes = ['检查', '复核'].map((title, i) => ({ key: 'task-' + i, title, botPresetId: role.id, writePaths: [] }));
  let planningPrompt;
  team.setThreadExecutorForTest(async ({ prompt }) => {
    planningPrompt = prompt;
    return { status: 'completed', summary: JSON.stringify({ nodes }) };
  });
  team.sendThreadMessage(room.id, { content: '请现有团队来处理', launchMode: 'plan' });
  await wait();
  assert.match(planningPrompt, /已加入的可用成员/);
  assert.match(planningPrompt, /可用角色中选择 botPresetId/);
  assert.doesNotMatch(planningPrompt, /可选本地引擎/);
  assert.ok(planningPrompt.includes(JSON.stringify({ botPresetId: role.id, isolation: 'workspace' })));
  assert.ok(planningPrompt.includes(JSON.stringify({ engineId: 'codex', model: 'demo', isolation: 'workspace' })));
  const proposal = team.listThreadEvents(room.id).find(e => e.kind === 'plan_proposal');
  assert.ok(proposal, team.getThread(room.id).lastError);
  assert.match(proposal.content, /2 项任务/);
  assert.deepEqual(roomBoard(room.id).tasks, []);
  assert.deepEqual(team.listChildThreads(room.id).map(t => t.id).sort(), [member.id, cli.id].sort());
});

test('manager uses a renamed role and proposes its new engine only as an invitation', async t => {
  const repo = project(t);
  const lead = team.saveTeamBot({ name: '研发主管', engineId: 'codex' });
  const role = team.saveTeamBot({ name: '设计顾问', engineId: 'codex', engineModel: 'first-model' });
  const { id } = await team.createAndStartThread(repo, { title: '架构', botPresetId: lead.id, memberBotIds: [role.id] });
  const [original] = team.listChildThreads(id);
  const renamed = team.saveTeamBot({ ...role, name: '系统架构顾问' });
  const runs = [];
  let joined, available;
  team.setThreadExecutorForTest(async ({ thread, prompt }) => {
    if (thread.id !== id) {
      runs.push(thread.id);
      return { status: 'completed', summary: '完成核查' };
    }
    const roster = label => JSON.parse(prompt.split(label)[1].split('\n')[0]).filter(r => r.botPresetId === role.id);
    joined = roster('已加入成员：');
    available = roster('可邀请角色（批准后加入）：');
    const person = joined[0] || available[0];
    if (!person) return { status: 'completed', summary: '未找到负责人' };
    const nodes = [{ key: 'check', title: '核查架构', botPresetId: person.botPresetId, assigneeName: person.name,
      engineId: person.engineId, model: person.model, isolation: person.isolation, writePaths: [] }];
    return { status: 'completed', summary: ['```pi-dag', JSON.stringify({ nodes }), '```'].join('\n') };
  });
  const propose = async content => {
    team.sendThreadMessage(id, { content });
    await wait();
    return team.listThreadEvents(id).find(e => e.kind === 'plan_proposal' && !e.resolved);
  };
  const first = await propose('梳理架构');
  assert.equal(joined[0]?.name, renamed.name);
  assert.equal(joined[0].model, original.model);
  assert.deepEqual(available, []);
  team.approveThreadPlan(id, first.id, { autoAdvance: false });
  await wait();
  assert.deepEqual(runs, [original.id]);

  team.saveTeamBot({ id: renamed.id, revision: renamed.revision, engineId: 'pi-studio', model: 'demo/new' });
  const second = await propose('深入分析注册流程');
  assert.deepEqual(joined, []);
  assert.equal(available[0]?.engineId, 'pi-studio');
  assert.deepEqual(team.listChildThreads(id).map(m => m.id), [original.id]);
  assert.deepEqual(runs, [original.id]);
  const { threads: [added] } = team.approveThreadPlan(id, second.id, { autoAdvance: false });
  await wait();
  assert.notEqual(added.id, original.id);
  assert.equal(added.engineId, 'pi-studio');
  assert.equal(added.model, 'demo/new');
  assert.equal(team.getThread(original.id).engineId, 'codex');
  assert.deepEqual(runs, [original.id, added.id]);
});

test('a room keeps one checkout and member identity but only passes approved inputs between cards', async t => {
  const repo = project(t, true);
  const bot = team.saveTeamBot({ name: '界面设计', engineId: 'claude-code' });
  const docs = team.saveTeamBot({ name: '记录员', engineId: 'opencode' });
  const nodes = [
    { key: 'test', title: '复核', botPresetId: bot.id, dependsOnKeys: ['ui'], writePaths: [],
      acceptanceCriteria: ['保留菜单', '核查间距'] },
    { key: 'ui', title: '调整留白', botPresetId: bot.id, writePaths: ['ui'] },
    { key: 'docs', title: '记录', botPresetId: docs.id, dependsOnKeys: ['test'], writePaths: ['notes'] },
  ];
  const calls = [];
  team.setThreadExecutorForTest(async ({ task, thread, worktreeInfo, prompt }) => {
    const cwd = worktreeInfo.cwd;
    calls.push({ id: thread.id, task, cwd, prompt });
    if (task.requirePlanApproval) return { status: 'completed', summary: JSON.stringify({ nodes }) };
    if (thread.parentThreadId && task.fileAccess !== 'read-only') {
      fs.writeFileSync(path.join(cwd, thread.engineId === 'opencode' ? 'notes' : 'ui'), 'ok');
    }
    return { status: 'completed', summary: '完成任务' + calls.length, engineSessionId: 'cli-' + task.id };
  });
  const root = await team.createAndStartThread(repo, { title: '优化', prompt: '检查界面', engineId: 'codex' });
  await wait();
  assert.equal(root.roomId, root.id);
  const first = team.getThread(root.id);
  assert.ok(first.worktreeId, first.lastError);
  team.sendThreadMessage(root.id, { content: '再分工', launchMode: 'plan' });
  await wait();
  const plan = team.listThreadEvents(root.id).find(e => e.kind === 'plan_proposal');
  assert.ok(plan?.payload.roomPlan, team.getThread(root.id).lastError);
  const approved = team.approveThreadPlan(root.id, plan.id);
  await wait();
  assert.equal(approved.threads.length, 2);
  const [reader, writer] = approved.threads;
  assert.equal(calls[1].task.fileAccess, 'read-only');
  assert.deepEqual(calls.map(c => c.id), [root.id, root.id, reader.id, reader.id, writer.id, root.id]);
  assert.equal(calls[3].task.engineSessionId, '');
  assert.equal(calls[3].prompt.match(/完成任务3/g)?.length, 1);
  assert.match(calls[4].prompt, /完成任务4/);
  assert.doesNotMatch(calls[4].prompt, /完成任务3/);
  assert.match(calls[2].prompt, /记录/);
  assert.equal(calls[3].task.fileAccess, 'read-only');
  assert.equal(calls[5].task.fileAccess, 'read-only');
  assert.match(calls[5].prompt, /再分工/);
  assert.match(calls[5].prompt, /工作间当前有 2 个变更文件.*确认合入原分支/);
  assert.equal(plan.payload.nodes[0].acceptanceCriteria, '保留菜单\n核查间距');
  assert.doesNotMatch(calls[4].prompt, /确认合入原分支/);
  assert.equal(team.listThreadEvents(root.id).at(-1).payload.roomSummaryPlanId, plan.id);
  assert.equal(new Set(calls.map(c => c.cwd)).size, 1);
  assert.notEqual(calls[0].cwd, repo);
  assert.equal(fs.existsSync(path.join(repo, 'ui')), false);
  assert.equal(team.getThread(root.id).changedFiles, 2);
  const snapshot = roomBoard(root.id);
  assert.deepEqual(snapshot.tasks.map(t => t.status), ['done','done','done']);
  assert.equal(new Set(snapshot.tasks.map(t => t.answerId)).size, 3);
  closeStudioDatabase();
  assert.deepEqual(roomBoard(root.id), snapshot);
  team.sendThreadMessage(root.id, { content: '继续直接执行', launchMode: 'direct' });
  await wait();
  assert.equal(calls[6].task.fileAccess, undefined);
  assert.equal(calls[6].cwd, calls[0].cwd);
  const draft = team.editRoomPlan(root.id);
  team.approveThreadPlan(root.id, draft.id, { nodesOverride: [nodes[1]], autoAdvance: false });
  await wait();
  assert.equal(calls[7].id, reader.id);
  assert.equal(calls[7].task.engineSessionId, '');
  assert.doesNotMatch(calls[7].prompt, /完成任务3|完成任务4/);
  assert.equal(team.listChildThreads(root.id).length, 2);
  assert.equal(roomBoard(root.id).tasks.length, 4);
  assert.deepEqual(roomBoard(root.id).tasks.slice(0, 3), snapshot.tasks);
  assert.equal(team.getThread(root.id).title, '优化');
  await team.deleteThreadCascade(root.id);
  assert.equal(roomBoard(root.id), null);
});

test('two disjoint writers share the room in parallel, then an unscoped writer runs alone', async t => {
  const repo = project(t, true);
  const release = Promise.withResolvers();
  const parallel = Promise.withResolvers();
  const calls = [];
  const active = new Set();
  team.setThreadExecutorForTest(async ({ thread, worktreeInfo }) => {
    const name = thread.engineId;
    calls.push({ name, cwd: worktreeInfo.cwd, others: [...active] });
    active.add(name);
    if (active.size === 2) parallel.resolve();
    await release.promise;
    fs.writeFileSync(path.join(worktreeInfo.cwd, name), name);
    active.delete(name);
    return { status: 'completed', summary: '已写入' };
  });
  const { id } = await team.createAndStartThread(repo, { title: '优化', engineId: 'codex' });
  const draft = team.editRoomPlan(id);
  const nodes = [{ title: '界面', engineId: 'codex', writePaths: ['codex'] },
    { title: '文档', engineId: 'opencode', writePaths: ['opencode'] },
    { title: '整理', engineId: 'claude-code' }].map(node => ({
      ...node, botPresetId: team.saveTeamBot({ name: node.title + '专员', engineId: node.engineId }).id,
    }));
  team.approveThreadPlan(id, draft.id, { nodesOverride: nodes, autoAdvance: false });
  const timeout = setTimeout(() => parallel.reject(new Error('成员未并行启动')), 20000);
  try {
    await parallel.promise;
    assert.deepEqual(roomBoard(id).tasks.map(t => t.status), ['running', 'running', 'queued']);
  } finally {
    clearTimeout(timeout);
    release.resolve();
  }
  await wait();
  assert.equal(calls.length, 3);
  assert.equal(calls[2].name, 'claude-code');
  assert.deepEqual(calls[2].others, []);
  assert.equal(new Set(calls.map(c => c.cwd)).size, 1);
  assert.equal(team.getThread(id).changedFiles, 3);
  await team.deleteThreadCascade(id);
});

test('manual edits stay within their unmerged legacy group and never modify room deliveries', t => {
  const repo = project(t);
  const room = team.createThread(repo, { room: true, kind: 'orchestrator' });
  const member = team.createThread(repo, { kind: 'worker', parentThreadId: room.id });
  const shared = team.upsertBlackboardEntry(room.id, { producerThreadId: member.id, key: 'output', summary: '正式交付' });
  const edit = { key: 'output', summary: '人工更新' };
  for (const owner of [room.id, member.id]) {
    assert.throws(() => handleBlackboardUpsert(owner, edit), /只读/);
    assert.throws(() => handleBlackboardDelete(owner, edit.key), /只读/);
  }
  const root = team.createThread(repo, { kind: 'orchestrator' });
  team.appendThreadEvent(root.id, { kind: 'user_message', content: '计划', payload: { launchMode: 'plan' }, resolved: true });
  const worker = team.createThread(repo, { kind: 'worker', parentThreadId: root.id });
  for (const foreign of [room.id, member.id, 'unknown']) {
    assert.throws(() => handleBlackboardUpsert(worker.id, { ...edit, producerThreadId: foreign }), /来源/);
  }
  assert.deepEqual(handleBlackboardList(root.id), []);
  assert.deepEqual(handleBlackboardList(room.id), [shared]);
  assert.deepEqual(team.getThread(member.id).resultEnvelope, shared);
  handleBlackboardUpsert(root.id, edit);
  assert.deepEqual(handleBlackboardDelete(worker.id, edit.key), { ok: true });
  const saved = handleBlackboardUpsert(worker.id, { ...edit, producerThreadId: worker.id });
  assert.deepEqual(team.getThread(worker.id).resultEnvelope, saved);
  team.updateThread(root.id, { displayState: 'settled', internalSubstate: 'merged' });
  assert.throws(() => handleBlackboardUpsert(root.id, edit), /已合入/);
  assert.throws(() => handleBlackboardDelete(worker.id, edit.key), /已合入/);
  assert.deepEqual(handleBlackboardList(root.id), [saved]);
});

test('room handoffs resolve dotted and Chinese task names before selecting fields, including on retry', async t => {
  const repo = project(t);
  const { id } = await team.createAndStartThread(repo, { title: '多语言交接', engineId: 'codex' });
  const botPresetId = team.saveTeamBot({ name: '金额复验', engineId: 'codex' }).id;
  const inputs = [];
  team.setThreadExecutorForTest(async ({ thread, task }) => {
    const name = task.displayText;
    const entries = require('../../electron/main/domains/team/team-room-board.cjs').turnInputs(thread).entries;
    inputs.push(entries.map(e => e.data));
    if (inputs.length === 4) throw new Error('重试一次');
    const result = { key: 'result', summary: name, data: { amount: name, note: '仅全量交接' } };
    return { status: 'completed', summary: ['```pi-result', JSON.stringify(result), '```'].join('\n') };
  });
  const nodes = ['net', 'net.tax', '退款'].map(key => ({ key, title: key, botPresetId }));
  nodes.push({ key: 'check', title: '复核', botPresetId, dependsOnKeys: ['net', 'net.tax', '退款'],
    inputKeys: ['net.tax.amount', '退款.amount'] });
  nodes.push({ key: 'whole', title: '完整核对', botPresetId, dependsOnKeys: ['net.tax', '退款', 'check'],
    inputKeys: ['net.tax.amount', 'net.tax', '退款', '退款.amount'] });
  const plan = team.editRoomPlan(id);
  const { threads: [member] } = team.approveThreadPlan(id, plan.id, { nodesOverride: nodes, autoAdvance: false });
  await wait();
  assert.equal(roomBoard(id).tasks[3].status, 'blocked');
  team.dispatchThread(member.id);
  await wait();
  assert.deepEqual(inputs[3], [{ amount: 'net.tax' }, { amount: '退款' }]);
  assert.deepEqual(inputs[4], inputs[3]);
  assert.deepEqual(inputs[5], [{ amount: 'net.tax', note: '仅全量交接' }, { amount: '退款', note: '仅全量交接' }]);
});

test('the same output key from two turns cannot replace a dependency or a previous batch result', async t => {
  const repo = project(t);
  const inputs = [];
  team.setThreadExecutorForTest(async ({ thread }) => {
    inputs.push(require('../../electron/main/domains/team/team-room-board.cjs').turnInputs(thread).entries);
    const result = { key: 'output', summary: '完成', data: { serial: inputs.length, detail: '内部' } };
    return { status: 'completed', summary: ['```pi-result', JSON.stringify(result), '```'].join('\n') };
  });
  const { id } = await team.createAndStartThread(repo, { title: '优化', engineId: 'codex' });
  const botPresetId = team.saveTeamBot({ name: '比较分析', engineId: 'codex' }).id;
  const nodes = [{ key: 'a', title: 'A', botPresetId }, { key: 'b', title: 'B', botPresetId },
    { key: 'c', title: '比较', botPresetId, dependsOnKeys: ['a', 'b'], inputKeys: ['a.serial', 'b.serial'] }];
  const plans = [];
  for (let i = 0; i < 2; i++) {
    const plan = team.editRoomPlan(id);
    plans.push(plan.id);
    team.approveThreadPlan(id, plan.id, { nodesOverride: nodes, autoAdvance: false });
    await wait();
    assert.deepEqual(inputs[i * 3], []);
    assert.deepEqual(inputs[i * 3 + 2].map(e => e.data), [{ serial: i * 3 + 1 }, { serial: i * 3 + 2 }]);
  }
  assert.equal(team.listChildThreads(id).length, 1);
  const [member] = team.listChildThreads(id);
  const other = team.createThread(repo, { room: true });
  assert.deepEqual(handleBlackboardList(member.id).map(e => e.data.serial), [6]);
  for (const options of [null, {}, { planId: '' }, { planId: '  ' }, { planId: 1 }]) {
    assert.deepEqual(handleBlackboardList(id, options), []);
  }
  for (const [i, planId] of plans.entries()) {
    const entries = handleBlackboardList(id, { planId });
    assert.deepEqual(entries, handleBlackboardList(member.id, { planId }));
    assert.deepEqual(handleBlackboardList(other.id, { planId }), []);
    assert.deepEqual(entries.map(e => e.roomTaskId), team.getThreadEvent(planId).payload.taskIds);
    assert.deepEqual(entries.map(e => e.data.serial), [1, 2, 3].map(n => n + i * 3));
    for (const e of entries) {
      assert.equal(e.rootThreadId, id);
      assert.equal(e.producerThreadId, member.id);
      assert.equal(e.key, 'output');
      assert.ok(!('checkout' in e));
    }
  }
  await team.deleteThreadCascade(id);
});

test('ordinary manager chat answers and clarifies without promoting JSON examples to plans', async t => {
  const repo = project(t);
  const room = await team.createAndStartThread(repo, { title: '出库', engineId: 'claude-code' });
  const bot = team.saveTeamBot({ name: '库存核对', engineId: 'codex' });
  team.addRoomMembers(room.id, [{ botPresetId: bot.id }]);
  const calls = [];
  const example = JSON.stringify({ nodes: [{ key: 'count', title: '盘点', botPresetId: bot.id }] });
  team.setThreadExecutorForTest(async ({ task, prompt }) => {
    calls.push({ task, prompt });
    return { status: 'completed', summary: calls.length === 1 ? '实际数量是多少？' : example };
  });
  const question = { content: '出库数量不对', requestId: crypto.randomUUID() };
  team.sendThreadMessage(room.id, question);
  await wait();
  team.sendThreadMessage(room.id, question);
  assert.throws(() => team.sendThreadMessage(room.id, { ...question, launchMode: 'direct' }), /请求 ID/);
  team.sendThreadMessage(room.id, { content: '举个 JSON 例子' });
  await wait();
  assert.equal(calls.length, 2);
  for (const { task, prompt } of calls) {
    assert.equal(task.fileAccess, 'read-only');
    assert.equal(task.manualLead, true);
    assert.equal(task.requirePlanApproval, false);
    assert.ok(prompt.includes(bot.id));
    assert.match(prompt, /直接回答.*追问/);
    assert.doesNotMatch(prompt, /计划分工 · 等待用户批准/);
  }
  assert.equal(team.getThread(room.id).internalSubstate, 'answered');
  assert.deepEqual(team.listThreadEvents(room.id).map(e => e.kind),
    ['user_message', 'agent_turn', 'user_message', 'agent_turn']);
  assert.deepEqual(roomBoard(room.id).tasks, []);
});

test('a staffed manager can work alone, recommend one new specialist and reuse the existing reviewer', async t => {
  const repo = project(t, true);
  const lead = team.saveTeamBot({ name: '店长', engineId: 'codex' });
  const reviewer = team.saveTeamBot({ name: '门店复核', engineId: 'codex', engineModel: 'custom-review' });
  const idle = team.saveTeamBot({ name: '导出', engineId: 'codex' });
  const specialist = team.saveTeamBot({ name: '翻译', engineId: 'codex', description: '日语本地化', instructions: '私有指令' });
  const { id } = await team.createAndStartThread(repo, { title: '门店', botPresetId: lead.id, memberBotIds: [reviewer.id, idle.id] });
  const initial = team.listChildThreads(id);
  const qa = initial.find(c => c.botPresetId === reviewer.id);
  const messages = [];
  const recommendation = { summary: '补充翻译，沿用质检', nodes: [
    { key: 'translate', title: '撰写日语通知', botPresetId: specialist.id, writePaths: ['notice'] },
    { key: 'check', title: '检查', botPresetId: reviewer.id, model: qa.model, isolation: qa.isolation, dependsOnKeys: ['translate'], writePaths: [] },
  ] };
  const fenced = ['```pi-dag', JSON.stringify(recommendation), '```'].join('\n');
  let rejected;
  team.setThreadExecutorForTest(async ({ thread, task, prompt, worktreeInfo }) => {
    messages.push({ id: thread.id, task, prompt, cwd: worktreeInfo.cwd });
    if (thread.id !== id) return { status: 'completed', summary: '已完成' };
    if (task.displayText === '发布日文通知') return { status: 'completed', summary: fenced };
    if (task.displayText === '汇总本批任务的结果') {
      try { team.proposeThreadPlan(id, recommendation); } catch (e) { rejected = e.message; }
      return { status: 'completed', summary: '验收完毕，原方案如下\n' + fenced };
    }
    fs.writeFileSync(path.join(worktreeInfo.cwd, 'base'), task.displayText);
    return { status: 'completed', summary: '已改名' };
  });
  const send = async content => {
    team.sendThreadMessage(id, { content });
    await wait();
  };
  await send('南门店');
  const first = messages[0];
  assert.ok(first, team.getThread(id).lastError);
  assert.equal(first.task.fileAccess, undefined);
  assert.equal(first.task.allowWorkspaceEdits, undefined);
  assert.equal(first.task.manualLead, undefined);
  assert.notEqual(first.cwd, repo);
  assert.equal(fs.readFileSync(path.join(first.cwd, 'base'), 'utf8'), '南门店');
  assert.deepEqual(roomBoard(id).tasks, []);
  assert.match(first.prompt, /亲自完成并验证/);
  assert.match(first.prompt, /已加入成员：.*custom-review/);
  const invite = first.prompt.split('可邀请角色（批准后加入）：')[1].split('\n')[0];
  assert.ok(JSON.parse(invite).some(role => role.botPresetId === specialist.id));
  for (const role of [lead, reviewer, idle]) assert.ok(!invite.includes(role.id));
  assert.doesNotMatch(first.prompt, /私有指令/);
  await send('发布日文通知');
  const plan = team.listThreadEvents(id).find(e => e.kind === 'plan_proposal');
  assert.ok(plan && !plan.resolved);
  assert.deepEqual(team.listChildThreads(id).map(m => m.id), initial.map(m => m.id));
  assert.deepEqual(roomBoard(id).tasks, []);
  team.approveThreadPlan(id, plan.id, { allowWorkspaceEdits: true });
  await wait();
  const seats = team.listChildThreads(id);
  assert.equal(seats.length, 3);
  const translator = seats.find(c => c.botPresetId === specialist.id);
  const tasks = roomBoard(id).tasks;
  assert.deepEqual(tasks.map(t => [t.status, t.memberId]), [['done', translator.id], ['done', qa.id]]);
  assert.equal(messages.at(-1).task.fileAccess, 'read-only');
  assert.match(rejected, /汇总期间/);
  assert.equal(team.listThreadEvents(id).filter(e => e.kind === 'plan_proposal').length, 1);
  await send('北门店');
  assert.equal(messages.at(-1).task.fileAccess, undefined);
  assert.equal(messages.at(-1).task.allowWorkspaceEdits, undefined);
  assert.equal(messages.at(-1).cwd, first.cwd);
  assert.equal(fs.readFileSync(path.join(first.cwd, 'base'), 'utf8'), '北门店');
  assert.equal(fs.readFileSync(path.join(repo, 'base'), 'utf8'), 'base');
  assert.deepEqual(roomBoard(id).tasks, tasks);
  assert.equal(messages.length, 6);
});

test('a manager cannot take write access while a private member turn uses the shared checkout', async t => {
  const repo = project(t, true);
  const lead = team.saveTeamBot({ name: '门店主管', engineId: 'codex' });
  const member = team.saveTeamBot({ name: '门店排版', engineId: 'codex', defaultIsolation: 'workspace' });
  const { id } = await team.createAndStartThread(repo, { title: '门店', botPresetId: lead.id, memberBotIds: [member.id] });
  const [writer] = team.listChildThreads(id);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const observed = Promise.withResolvers();
  team.setThreadExecutorForTest(async ({ thread, task }) => {
    if (thread.id === writer.id) {
      started.resolve();
      await release.promise;
    } else observed.resolve(task);
    return { status: 'completed', summary: '已处理' };
  });
  const timeout = setTimeout(() => {
    started.resolve();
    observed.reject(new Error(team.getThread(writer.id).lastError || team.getThread(id).lastError || '经理未收到追问'));
  }, 20000);
  try {
    team.sendThreadMessage(writer.id, { content: '调整排版' });
    await started.promise;
    assert.deepEqual(roomBoard(id).tasks, []);
    team.sendThreadMessage(id, { content: '现在进展如何？' });
    const task = await observed.promise;
    assert.equal(task.fileAccess, 'read-only');
    assert.equal(task.allowWorkspaceEdits, undefined);
  } finally {
    clearTimeout(timeout);
    release.resolve();
    await wait();
  }
});

test('direct, selected and private room turns cannot share write access or resume a writable session', async t => {
  const repo = project(t, true);
  const lead = team.saveTeamBot({ name: '分工主管', engineId: 'codex' });
  const role = team.saveTeamBot({ name: '架构顾问', engineId: 'codex' });
  const { id } = await team.createAndStartThread(repo, { title: '系统梳理', botPresetId: lead.id, memberBotIds: [role.id] });
  const [member] = team.listChildThreads(id);
  const calls = [];
  let gate;
  team.setThreadExecutorForTest(async ({ task, thread, prompt }) => {
    calls.push({ task, prompt });
    if (gate) {
      if (gate.writer === thread.id) await gate.release.promise;
      else gate.observed.resolve({ task, prompt });
    }
    return { status: 'completed', summary: '确认接口边界', engineSessionId: 'session-' + thread.id };
  });
  team.sendThreadMessage(id, { content: '初步梳理', launchMode: 'direct' });
  await wait();
  const anchor = team.listThreadEvents(id).find(e => e.kind === 'agent_turn');
  assert.equal(team.getThread(id).engineSessionId, 'session-' + id);
  for (const [writer, reader, input] of [
    [member.id, id, { launchMode: 'direct' }],
    [member.id, id, { requestId: 'selected', contextAnswerIds: [anchor.id] }],
    [id, member.id, {}],
  ]) {
    gate = { writer, release: Promise.withResolvers(), observed: Promise.withResolvers() };
    const timeout = setTimeout(() => gate.observed.reject(new Error(team.getThread(reader).lastError || '未进入只读对话')), 20000);
    const start = calls.length;
    try {
      // Start both before either checkout has finished preparing.
      team.sendThreadMessage(writer, { content: '更新文档' });
      team.sendThreadMessage(reader, { ...input, content: '查看进度' });
      const { task, prompt } = await gate.observed.promise;
      assert.equal(task.fileAccess, 'read-only');
      assert.equal(task.allowWorkspaceEdits, undefined);
      assert.equal(task.resetSession, true);
      assert.equal(task.engineSessionId, '');
      assert.equal(task.conversationId, '');
      assert.doesNotMatch(prompt, /审查本批成果|用户已批准分工/);
      if (input.contextAnswerIds) assert.match(prompt, /确认接口边界/);
    } finally {
      clearTimeout(timeout);
      gate.release.resolve();
      await wait();
      gate = undefined;
    }
    assert.equal(calls.slice(start).find(c => c.task.id === writer).task.fileAccess, undefined);
  }
  team.sendThreadMessage(member.id, { content: '继续更新文档' });
  await wait();
  assert.equal(calls.at(-1).task.fileAccess, undefined);
});

test('a correction can refer to the approved goal beyond the last eight messages without reopening old deliveries', async t => {
  const repo = project(t, true);
  const { id } = await team.createAndStartThread(repo, { title: '日结', engineId: 'codex' });
  const botPresetId = team.saveTeamBot({ name: '账务核对', engineId: 'codex' }).id;
  const calls = [];
  let revision = false;
  team.setThreadExecutorForTest(async ({ thread, prompt, task }) => {
    calls.push({ prompt, task, member: thread.id !== id });
    const keys = revision ? ['net'] : ['merchant', 'net'];
    const proposeRevision = revision && thread.id === id && task.displayText === '退款更正为 455 分';
    const plan = JSON.stringify({
      summary: revision ? '沿用门店资料，仅复算净额' : '核对门店和净额',
      nodes: keys.map(key => ({ key, title: key, botPresetId, writePaths: [] })),
    });
    const summary = task.requirePlanApproval ? plan : proposeRevision ? ['```pi-dag', plan, '```'].join('\n')
      : thread.id === id ? '核对完毕' : revision ? '已按新退款计算' : '首批成员结果';
    return { status: 'completed', summary, engineSessionId: 'cli-' + thread.id };
  });
  async function propose(content, options = {}) {
    team.sendThreadMessage(id, { content, launchMode: 'plan', ...options });
    await wait();
    const event = team.listThreadEvents(id).find(e => e.kind === 'plan_proposal' && !e.resolved);
    assert.ok(event, team.getThread(id).lastError);
    return event;
  }
  const initial = await propose('收款 1250 和 399 分，退款 305 分');
  team.approveThreadPlan(id, initial.id);
  await wait();
  const delivered = handleBlackboardList(id, { planId: initial.id });
  assert.equal(delivered.length, 2);
  for (let i = 0; i < 5; i++) {
    team.sendThreadMessage(id, { content: '进度如何' });
    await wait();
  }
  revision = true;
  const revisionPlan = await propose('退款更正为 455 分', { launchMode: undefined });
  assert.equal(team.getThread(id).internalSubstate, 'awaiting_plan');
  assert.equal(revisionPlan.payload.summaryInAnswer, true);
  assert.equal(team.getThreadEvent(revisionPlan.payload.answerEventId).payload.finalContent, '沿用门店资料，仅复算净额');
  assert.equal(calls.at(-1).task.requirePlanApproval, false);
  const planning = calls.at(-1);
  // An ordinary follow-up in a managed checkout uses the lead's original
  // permissions. The proposal itself must still wait for approval.
  assert.equal(planning.task.fileAccess, undefined);
  assert.equal(planning.task.allowWorkspaceEdits, undefined);
  assert.match(planning.prompt, /需要分工时只读/);
  assert.match(planning.prompt, /最近一批的原需求[\s\S]*1250 和 399 分/);
  assert.match(planning.prompt, /只安排需重做或复验的任务/);
  assert.equal(roomBoard(id).tasks.length, 2);
  team.approveThreadPlan(id, revisionPlan.id);
  await wait();
  assert.equal(calls.filter(c => c.member).length, 3);
  const [worker, summary] = calls.slice(-2);
  assert.doesNotMatch(worker.prompt, /首批成员结果|沿用门店资料/);
  assert.match(summary.prompt, /本批计划说明[^\n]*不能作为验收证据[\s\S]*沿用门店资料/);
  assert.match(summary.prompt, /已按新退款计算/);
  assert.doesNotMatch(summary.prompt, /首批成员结果|退款 305 分/);
  assert.deepEqual(handleBlackboardList(id, { planId: initial.id }), delivered);
  await propose('完全独立的要求', { requestId: crypto.randomUUID(), contextAnswerIds: [] });
  assert.doesNotMatch(calls.at(-1).prompt, /最近一批任务|首批成员结果|退款更正为|已按新退款计算/);
  await team.deleteThreadCascade(id);
});

test('plain JSON only carries the matching final text receipt of a read-only assignment', async t => {
  const { id } = await team.createAndStartThread(project(t), { title: '核查结果', engineId: 'codex' });
  const botPresetId = team.saveTeamBot({ name: '核查', engineId: 'codex' }).id;
  const receipt = { key: 'check', summary: '关键证据', data: { proof: 'index.cjs' }, artifacts: [] };
  const fence = value => ['```json', JSON.stringify(value), '```'].join('\n');
  let reply;
  team.setThreadExecutorForTest(async () => ({ status: 'completed', summary: '正文\n' + reply }));
  for (reply of [fence(receipt), fence({ ...receipt, key: 'other' }), fence(receipt) + '\n示例',
    fence(receipt) + '\n' + fence(receipt), fence({ ...receipt, artifacts: [{ ref: 'example' }] })]) {
    const plan = team.editRoomPlan(id);
    team.approveThreadPlan(id, plan.id, { autoAdvance: false, nodesOverride: [
      { key: 'check', title: '只读核查', botPresetId, writePaths: [] },
    ] });
    await wait();
    const [result] = handleBlackboardList(id, { planId: plan.id });
    assert.deepEqual(result.data, reply === fence(receipt) ? receipt.data : {});
    assert.deepEqual(result.artifacts, []);
  }
  reply = fence({ ...receipt, summary: '核心证据仍有缺口', data: { status: 'blocked' } });
  const plan = team.editRoomPlan(id);
  team.approveThreadPlan(id, plan.id, { nodesOverride: [
    { key: 'check', title: '复核', botPresetId, writePaths: [] },
  ] });
  await wait();
  assert.equal(roomBoard(id).tasks.at(-1).status, 'blocked');
  assert.equal(team.listChildThreads(id)[0].lastError, '核心证据仍有缺口');
});

test('manager receives intact evidence beyond 4000 characters and can distinguish oversized excerpts', async t => {
  const repo = project(t);
  const { id } = await team.createAndStartThread(repo, { title: '核验材料', engineId: 'codex' });
  const botPresetId = team.saveTeamBot({ name: '核查成员', engineId: 'claude-code' }).id;
  let data, review;
  team.setThreadExecutorForTest(async ({ thread, prompt }) => {
    if (thread.id === id) {
      review = prompt;
      return { status: 'completed', summary: '已核验' };
    }
    const result = { key: 'check', summary: '核查完成', data };
    return { status: 'completed', summary: ['```pi-result', JSON.stringify(result), '```'].join('\n') };
  });
  for (const size of [5_000, 13_000]) {
    data = { finding: '已核实', details: 'x'.repeat(size), source: 'registry.cjs#createRegistry', limitations: '未运行' };
    team.approveThreadPlan(id, team.editRoomPlan(id).id, {
      nodesOverride: [{ key: 'check', title: '核查入口', botPresetId, writePaths: [] }],
    });
    await wait();
    if (size === 5_000) {
      assert.deepEqual(JSON.parse(review.match(/```json\n([^\n]+)\n```/)[1]), data);
    } else {
      assert.match(review, /中间已省略[\s\S]*已核实[\s\S]*registry\.cjs#createRegistry[\s\S]*未运行/);
      assert.ok(!review.includes(data.details));
    }
  }
});

test('reused task keys stay local to the batch in assignments and summaries, including a detached CLI', async t => {
  const repo = project(t);
  const { id } = await team.createAndStartThread(repo, { title: '产品联调', engineId: 'codex' });
  const botPresetId = team.saveTeamBot({ name: '核查工程师', engineId: 'claude-code' }).id;
  const calls = [];
  let batch;
  team.setThreadExecutorForTest(async ({ thread, prompt, task }) => {
    calls.push({ prompt, task, plans: agentBoard(thread).tasks.map(card => card.planId) });
    return thread.id === id
      ? { status: 'completed', summary: batch + '汇总', engineSessionId: 'manager-session' }
      : { status: 'completed', summary: batch + '核查结果' };
  });
  for (batch of ['旧版', '新版']) {
    const plan = team.editRoomPlan(id);
    team.approveThreadPlan(id, plan.id, { nodesOverride: [
      { key: 'check', title: '核查接口', description: batch + '要求', botPresetId, writePaths: [] },
    ] });
    await wait();
    const [assignment, summary] = calls.slice(-2);
    assert.ok(summary, JSON.stringify(roomBoard(id)));
    assert.match(assignment.prompt, new RegExp(batch + '要求'));
    assert.equal(summary.task.displayText, '汇总本批任务的结果');
    assert.equal(team.listThreadEvents(id).at(-1).payload.roomSummaryPlanId, plan.id);
    assert.equal(summary.task.fileAccess, 'read-only');
    assert.equal(summary.task.engineSessionId, '', 'an earlier manager session also contains the previous batch');
    assert.match(summary.prompt, new RegExp(batch + '核查结果'));
    for (const call of [assignment, summary]) {
      if (batch === '新版') assert.doesNotMatch(call.prompt, /旧版/);
      assert.deepEqual(call.plans, [plan.id]);
    }
  }
  assert.equal(calls.length, 4);
  assert.deepEqual(roomBoard(id).tasks.map(card => card.summary), ['旧版核查结果', '新版核查结果']);
  team.sendThreadMessage(id, { content: '对比这两批的核查结果' });
  await wait();
  assert.match(calls[4].prompt, /旧版核查结果/);
  assert.equal(calls[4].plans.length, 2);
  assert.equal(calls[4].task.fileAccess, 'read-only');
  assert.equal(calls[4].task.requirePlanApproval, false);
  assert.equal(team.listThreadEvents(id).filter(e => e.kind === 'plan_proposal').length, 2);
  await team.deleteThreadCascade(id);
});

test('Durable and CLI team_read_context group only current deliveries by member during a summary', async t => {
  const repo = project(t);
  const { bindThreadExecution } = require('../../electron/main/core/conversation-owner.cjs');
  const { createStudioTeamExtension } = require('../../electron/main/domains/team/extension.cjs');
  const { executeTeamBridgeTool } = require('../../electron/main/domains/team/engines/team-mcp-bridge.cjs');
  const read = createStudioTeamExtension({ defineTool: spec => spec, defineExtension: spec => spec, hook: (_, spec) => spec })
    .tools.find(tool => tool.name === 'team_read_context');
  const { id } = await team.createAndStartThread(repo, { title: '上下文检查', engineId: 'codex' });
  const a = team.saveTeamBot({ name: '文档校验', engineId: 'claude-code' });
  const b = team.saveTeamBot({ name: '界面校验', engineId: 'codex' });
  const contexts = [];
  team.setThreadExecutorForTest(async ({ thread, task, run }) => {
    const conversationId = 'bound-' + run.id;
    const unbind = bindThreadExecution(conversationId, thread.id, run.id);
    try {
      const native = (await read.execute({}, { conversationId })).details;
      const cli = JSON.parse(executeTeamBridgeTool('team_read_context', {}, { taskId: thread.id, answerEventId: run.id }));
      contexts.push({ native, cli });
    } finally {
      unbind();
    }
    return { status: 'completed', summary: task.displayText + '已完成', engineSessionId: 'cli-' + thread.id };
  });
  const draft = team.editRoomPlan(id);
  team.approveThreadPlan(id, draft.id, { autoAdvance: false, nodesOverride: [
    { key: 'check', title: '旧版文档', botPresetId: a.id, writePaths: [] },
  ] });
  await wait();
  const plan = team.editRoomPlan(id);
  team.approveThreadPlan(id, plan.id, { nodesOverride: [
    { key: 'check', title: '新版界面', botPresetId: b.id, writePaths: [] },
    { key: 'verify', title: '回归', botPresetId: b.id, writePaths: [], dependsOnKeys: ['check'] },
  ] });
  await wait();
  assert.equal(contexts.length, 4, team.getThread(id).lastError);
  for (const { native, cli } of contexts.slice(1)) {
    assert.deepEqual(native.children, cli.children);
    assert.deepEqual(native.board, cli.board);
    assert.deepEqual(native.blackboard, cli.blackboard);
    assert.deepEqual(cli.board.tasks.map(t => t.planId), [plan.id, plan.id]);
    assert.doesNotMatch(JSON.stringify(cli.children), /旧版文档/);
  }
  const summary = contexts.at(-1).cli;
  assert.deepEqual(summary.blackboard.entries.map(e => e.key), ['check', 'verify']);
  assert.match(summary.children.find(c => c.title === b.name).summary, /新版界面已完成[\s\S]*回归已完成/);
  team.sendThreadMessage(id, { content: '查一下所有人的最近一次回报' });
  await wait();
  assert.equal(contexts.at(-1).cli.children.find(c => c.title === a.name).summary, '旧版文档已完成');
  assert.equal(contexts.at(-1).native.board.tasks.length, 3);
  await team.deleteThreadCascade(id);

  const prior = team.createThread(repo, { kind: 'orchestrator', title: '旧统筹线程' });
  const child = team.createThread(repo, { kind: 'worker', title: '旧子线程', parentThreadId: prior.id });
  team.updateThread(child.id, { resultEnvelope: { key: 'report', summary: '已有交付' } });
  const legacy = JSON.parse(executeTeamBridgeTool('team_read_context', {}, { taskId: prior.id }));
  assert.equal('board' in legacy, false);
  assert.equal(legacy.children[0].summary, '已有交付');
  await team.deleteThreadCascade(prior.id);
});

test('an explicit blocked handoff from a successful CLI does not unlock review or publish a deliverable', async t => {
  const { id } = await team.createAndStartThread(project(t), { title: '账单导出', engineId: 'codex' });
  const dev = team.saveTeamBot({ name: '账务', engineId: 'codex' });
  const qa = team.saveTeamBot({ name: '复核', engineId: 'codex' });
  const calls = [];
  const reason = '工作区只读，候选实现验证通过，尚未落盘。';
  team.setThreadExecutorForTest(async ({ thread, prompt }) => {
    calls.push(thread.botPresetId || 'lead');
    if (calls.length === 1) {
      assert.match(prompt, /data.status.*blocked/);
      const result = { key: 'amount', summary: reason, data: { status: 'blocked', saved: false } };
      return { status: 'completed', summary: ['```pi-result', JSON.stringify(result), '```'].join('\n') };
    }
    return { status: 'completed', summary: '已完成' };
  });
  const { threads } = team.approveThreadPlan(id, team.editRoomPlan(id).id, { nodesOverride: [
    { key: 'amount', title: '金额', writePaths: [], botPresetId: dev.id },
    { key: 'review', title: '复核', writePaths: [], botPresetId: qa.id, dependsOnKeys: ['amount'] },
  ] });
  await wait();
  const member = team.getThread(threads.find(t => t.botPresetId === dev.id).id);
  assert.equal(member.lastError, reason);
  assert.equal(member.resultEnvelope, null);
  assert.equal(member.displayState, 'needs_you');
  assert.deepEqual(roomBoard(id).tasks.map(t => t.status), ['blocked', 'queued']);
  assert.equal(team.listThreadEvents(id).at(-1).payload.failed, true);
  assert.deepEqual(calls, [dev.id]);
  team.dispatchThread(member.id);
  await wait();
  assert.deepEqual(roomBoard(id).tasks.map(t => t.status), ['done', 'done']);
  assert.deepEqual(calls, [dev.id, dev.id, qa.id, 'lead']);
});

test('interrupted reservations stay blocked across peer retries and never unlock dependents on startup', async t => {
  const repo = project(t);
  const { id } = await team.createAndStartThread(repo, { title: '恢复分工', engineId: 'codex' });
  const left = team.saveTeamBot({ name: '恢复分工账务核对', engineId: 'codex' });
  const right = team.saveTeamBot({ name: '恢复分工发票核对', engineId: 'claude-code' });
  const calls = [];
  const prompts = [];
  team.setThreadExecutorForTest(async ({ task, prompt }) => {
    prompts.push(prompt);
    calls.push(task.displayText);
    return { status: 'completed', summary: '已核实' };
  });
  t.after(() => team.setSubagentActiveCounterForTest(null));
  team.setSubagentActiveCounterForTest(() => 32);
  const plan = team.editRoomPlan(id);
  team.approveThreadPlan(id, plan.id, { nodesOverride: [
    { key: 'amount', title: '金额', writePaths: [], botPresetId: left.id },
    { key: 'line', title: '明细', writePaths: [], botPresetId: right.id },
    { key: 'both', title: '联调', writePaths: [], botPresetId: right.id, dependsOnKeys: ['amount', 'line'] },
  ] });
  const [a, b] = roomBoard(id).tasks;
  // Simulate process death between recording a worker answer and sealing a result.
  const answer = team.appendThreadEvent(a.memberId, { kind: 'agent_turn', content: '未交接的回答',
    resolved: true, payload: { roomTaskId: a.id, hasAnswer: true } });
  team.updateThread(a.memberId, { displayState: 'ready', internalSubstate: 'answered' });
  closeStudioDatabase();
  team.setSubagentActiveCounterForTest(null);
  team.recoverTeamThreadsOnStartup();
  team.recoverTeamThreadsOnStartup();
  await team.pumpThreadQueue();
  await wait();
  assert.deepEqual(calls, []);
  assert.deepEqual(roomBoard(id).tasks.map(t => t.status), ['blocked', 'blocked', 'queued']);
  assert.equal(roomBoard(id).tasks[0].answerId, answer.id);
  assert.equal(handleBlackboardList(id, { planId: plan.id }).length, 0);
  team.dispatchThread(b.memberId);
  await wait();
  assert.deepEqual(calls, ['明细']);
  assert.equal(team.getThread(id).displayState, 'needs_you');
  team.dispatchThread(a.memberId);
  await wait();
  assert.deepEqual(calls, ['明细', '继续执行', '联调', '汇总本批任务的结果']);
  assert.match(prompts[1], /金额/);
  assert.match(prompts[1], /未交接的回答/);
  assert.doesNotMatch(prompts[3], /未交接的回答/);
  assert.deepEqual(roomBoard(id).tasks.map(t => t.status), ['done', 'done', 'done']);
});

test('queued summary interrupted before launch resumes only the completed batch read-only', async t => {
  const repo = project(t);
  const { id } = await team.createAndStartThread(repo, { title: '汇总恢复', engineId: 'codex' });
  const bot = team.saveTeamBot({ name: '汇总前核查', engineId: 'codex' });
  const calls = [];
  t.after(() => team.setSubagentActiveCounterForTest(null));
  team.setThreadExecutorForTest(async ({ thread, task }) => {
    calls.push(task);
    if (thread.id !== id) team.setSubagentActiveCounterForTest(() => 32);
    return { status: 'completed', summary: '核查通过' };
  });
  const plan = team.editRoomPlan(id);
  team.approveThreadPlan(id, plan.id, { nodesOverride: [
    { key: 'check', title: '核查', writePaths: [], botPresetId: bot.id },
  ] });
  await wait();
  assert.equal(team.getThread(id).internalSubstate, 'summary_queued');
  await team.shutdownTeamOrchestrator();
  closeStudioDatabase();
  team.setSubagentActiveCounterForTest(null);
  team.recoverTeamThreadsOnStartup();
  assert.equal(team.getThread(id).internalSubstate, 'interrupted');
  await team.pumpThreadQueue();
  await wait();
  assert.equal(calls.length, 1);
  team.dispatchThread(id, { trigger: 'resume' });
  await wait();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].fileAccess, 'read-only');
  assert.equal(calls[1].displayText, '汇总本批任务的结果');
  assert.equal(team.latestTurnEvent(id, 'agent_turn').payload.roomSummaryPlanId, plan.id);
  team.sendThreadMessage(id, { content: '继续核对日期' });
  await wait();
  assert.equal(calls[2].displayText, '继续核对日期');
});

test('a new room turn invalidates passing checkout checks but preserves unresolved objections', async t => {
  const repo = project(t, true);
  const { id } = await team.createAndStartThread(repo, { title: '版本验证', engineId: 'codex' });
  team.setThreadExecutorForTest(async () => ({ status: 'completed', summary: '已处理' }));
  team.sendThreadMessage(id, { content: '核对账目' });
  await wait();
  const passed = { verifyStatus: 'passed', verifySummary: { ok: true }, reviewVerdict: 'approved' };
  team.updateThread(id, passed);
  team.sendThreadMessage(id, { content: '修改账目' });
  assert.equal(team.getThread(id).verifyStatus, 'none');
  assert.equal(team.getThread(id).reviewVerdict, '');
  await wait();
  team.updateThread(id, passed);
  const bot = team.saveTeamBot({ name: '复核状态检查', engineId: 'codex' });
  const plan = team.editRoomPlan(id);
  team.approveThreadPlan(id, plan.id, { autoAdvance: false, nodesOverride: [
    { key: 'edit', title: '修改明细', botPresetId: bot.id, writePaths: ['base'] },
  ] });
  assert.equal(team.getThread(id).verifyStatus, 'none');
  assert.equal(team.getThread(id).reviewVerdict, '');
  await wait();
  team.updateThread(id, { verifyStatus: 'failed', reviewVerdict: 'changes_requested' });
  team.sendThreadMessage(id, { content: '解释一下原因' });
  await wait();
  assert.equal(team.getThread(id).reviewVerdict, 'changes_requested');
  assert.equal(team.getThread(id).verifyStatus, 'failed');
});

test('parallel tasks wait for a successful retry before one manager summary, which can itself be retried', async t => {
  const repo = project(t);
  const { id } = await team.createAndStartThread(repo, { title: '并行联调', engineId: 'codex' });
  const ui = team.saveTeamBot({ name: '界面复核', engineId: 'claude-code' });
  const api = team.saveTeamBot({ name: '接口复核', engineId: 'codex' });
  const summaries = [];
  const assignments = [];
  let firstAttempt = true;
  team.setThreadExecutorForTest(async ({ thread, task, prompt }) => {
    if (thread.id === id) {
      summaries.push({ task, prompt });
      if (summaries.length === 1) throw new Error('汇总暂不可用');
      return { status: 'completed', summary: '发布汇总' };
    }
    assignments.push(task.displayText);
    if (thread.botPresetId === ui.id && firstAttempt) {
      firstAttempt = false;
      throw new Error('旧错误已过期');
    }
    return { status: 'completed', summary: task.displayText + '通过', engineSessionId: 'cli-' + thread.id };
  });
  const plan = team.editRoomPlan(id);
  const { threads } = team.approveThreadPlan(id, plan.id, { nodesOverride: [
    { key: 'ui', title: '界面', writePaths: [], botPresetId: ui.id },
    { key: 'api', title: '接口', writePaths: [], botPresetId: api.id },
    { key: 'both', title: '联调', writePaths: [], botPresetId: api.id, dependsOnKeys: ['ui', 'api'] },
  ] });
  await wait();
  assert.deepEqual(roomBoard(id).tasks.map(t => t.status), ['blocked', 'done', 'queued'], JSON.stringify(roomBoard(id)));
  assert.deepEqual(handleBlackboardList(id, { planId: plan.id }).map(e => e.key), ['api']);
  assert.equal(summaries.length, 0);
  team.dispatchThread(threads.find(t => t.botPresetId === ui.id).id);
  assert.equal(roomBoard(id).tasks[0].status, 'running');
  assert.equal(roomBoard(id).tasks[0].summary, '');
  assert.equal(team.getThread(id).internalSubstate, 'orchestrating');
  assert.equal(team.getThread(id).lastError, '');
  await wait();
  assert.deepEqual(roomBoard(id).tasks.map(t => t.status), ['done', 'done', 'done']);
  assert.deepEqual(handleBlackboardList(id, { planId: plan.id }).map(e => e.key), ['ui', 'api', 'both']);
  assert.equal(summaries.length, 1);
  assert.equal(team.getThread(id).lastError, '汇总暂不可用');
  team.dispatchThread(id, { trigger: 'resume' });
  await wait();
  assert.equal(summaries.length, 2);
  const attempts = team.listThreadEvents(id).filter(e => e.kind === 'agent_turn');
  assert.deepEqual(attempts.map(e => e.payload.roomSummaryPlanId), [plan.id, plan.id]);
  assert.deepEqual(assignments.sort(), ['界面', '接口', '界面', '联调'].sort());
  for (const { task, prompt } of summaries) {
    assert.equal(task.fileAccess, 'read-only');
    assert.equal(task.displayText, '汇总本批任务的结果');
    assert.equal(task.requirePlanApproval, false);
    assert.doesNotMatch(prompt, /旧错误已过期/);
    for (const text of ['界面通过', '接口通过', '联调通过']) assert.ok(prompt.includes(text), prompt);
  }
  assert.equal(team.getThread(id).displayState, 'ready');
  await team.deleteThreadCascade(id);
});

test('blocked room work stays on its card and retries without duplicating successful results', async t => {
  const repo = project(t);
  let i = 0;
  team.setThreadExecutorForTest(async () => {
    if (++i === 1) throw new Error('暂不可用');
    return { status: 'completed', summary: '好了' };
  });
  const { id } = await team.createAndStartThread(repo, { title: '优化', engineId: 'codex' });
  const plan = team.editRoomPlan(id);
  const botPresetId = team.saveTeamBot({ name: '重试执行者', engineId: 'codex' }).id;
  const nodes = [{ key: 'a', title: 'A', botPresetId }, { key: 'b', title: 'B', botPresetId, dependsOnKeys: ['a'] }];
  const { threads: [member] } = team.approveThreadPlan(id, plan.id, { nodesOverride: nodes, autoAdvance: false });
  await wait();
  assert.deepEqual(roomBoard(id).tasks.map(t => t.status), ['blocked','queued']);
  assert.throws(() => team.editRoomPlan(id), /未完成/);
  team.dispatchThread(member.id);
  await wait();
  assert.equal(i, 3);
  assert.deepEqual(roomBoard(id).tasks.map(t => t.status), ['done','done']);
  assert.equal(team.getThread(id).displayState, 'ready');
  const draft = team.editRoomPlan(id);
  team.editRoomPlan(id, { cancelPlanId: draft.id });
  assert.throws(() => team.approveThreadPlan(id, draft.id));
  assert.equal(team.getThread(id).displayState, 'ready');
  await team.deleteThreadCascade(id);
});

test('a human clarification resumes only the asking card and releases the next one', async t => {
  const repo = project(t);
  let question;
  const inputs = [];
  team.setThreadExecutorForTest(async ({ thread, prompt }) => {
    inputs.push(prompt);
    if (!question) {
      question = team.postThreadEscalation(thread.id, { question: '先看哪个入口？' });
      return { status: 'completed', summary: '等待选择' };
    }
    return { status: 'completed', summary: '已核对' };
  });
  const { id } = await team.createAndStartThread(repo, { title: '优化', engineId: 'codex' });
  const plan = team.editRoomPlan(id);
  const botPresetId = team.saveTeamBot({ name: '入口核对', engineId: 'codex' }).id;
  const nodes = [{ key: '界面', title: '核对入口', botPresetId }, { key: 'test', title: '验证', botPresetId, dependsOnKeys: ['界面'] }];
  const { threads: [member] } = team.approveThreadPlan(id, plan.id, { nodesOverride: nodes, autoAdvance: false });
  await wait();
  assert.deepEqual(roomBoard(id).tasks.map(t => t.status), ['blocked', 'queued']);
  team.replyThreadEscalation(member.id, question.id, { reply: '先看首页' });
  await wait();
  assert.match(inputs[1], /先看首页/);
  assert.equal(inputs.length, 3);
  assert.deepEqual(roomBoard(id).tasks.map(t => t.status), ['done', 'done']);
  assert.throws(() => team.replyThreadEscalation(member.id, question.id, { reply: '更改' }));
  await team.deleteThreadCascade(id);
});

test('cancelling a batch retires every unanswered question on its cards without answering or resuming other prompts', async t => {
  const repo = project(t);
  const { id } = await team.createAndStartThread(repo, { title: '取消分工', engineId: 'codex' });
  const [other] = team.addRoomMembers(id, [{ engineId: 'claude-code' }]);
  const unrelated = team.postThreadEscalation(other.id, { question: '另一个话题' });
  const permission = team.appendThreadEvent(other.id, { kind: 'permission_request', content: '单独的权限请求' });
  const calls = [];
  const questions = [];
  team.setThreadExecutorForTest(async ({ thread, prompt }) => {
    calls.push(prompt);
    if (calls.length === 1) {
      for (const question of ['需要 A 吗？', '需要 B 吗？']) {
        questions.push(team.postThreadEscalation(thread.id, { question }));
      }
      return { status: 'completed', summary: '等待选择' };
    }
    return { status: 'completed', summary: '新对话' };
  });
  const proposal = team.editRoomPlan(id);
  const botPresetId = team.saveTeamBot({ name: '需求核对', engineId: 'codex' }).id;
  const { threads: [member] } = team.approveThreadPlan(id, proposal.id, { nodesOverride: [
    { key: 'a', title: '确认需求', botPresetId }, { key: 'b', title: '继续处理', botPresetId, dependsOnKeys: ['a'] },
  ] });
  await wait();
  assert.equal(team.getThread(member.id).internalSubstate, 'awaiting_answer');
  assert.equal(questions.length, 2);
  await team.editRoomPlan(id, { cancelPlanId: proposal.id });
  await wait();
  assert.equal(calls.length, 1);
  assert.deepEqual(roomBoard(id).tasks.map(t => t.status), ['cancelled', 'cancelled']);
  for (const { id: questionId } of questions) {
    const question = team.getThreadEvent(questionId);
    assert.equal(question.resolved, true);
    assert.equal(question.payload.cancelled, true);
    assert.equal(question.payload.reply, undefined);
    assert.throws(() => team.replyThreadEscalation(member.id, questionId, { reply: '迟到的回复' }), /未找到/);
  }
  assert.deepEqual(team.getThreadEvent(unrelated.id), unrelated);
  assert.deepEqual(team.getThreadEvent(permission.id), permission);
  assert.equal(team.getThread(member.id).displayState, 'ready');
  team.sendThreadMessage(member.id, { content: '重新提问' });
  await wait();
  assert.equal(calls.length, 2);
  assert.doesNotMatch(calls[1], /需要 [AB] 吗/);
  assert.equal(team.getThread(member.id).displayState, 'ready');
});

test('a private conversation does not publish fenced examples or inherit the last assignment', async t => {
  const repo = project(t);
  const { getBlackboardEntry, upsertBlackboardEntry } = require('../../electron/main/domains/team/team-thread-store.cjs');
  const { id } = await team.createAndStartThread(repo, { title: '协作', engineId: 'codex' });
  const [member] = team.addRoomMembers(id, [{ engineId: 'codex' }]);
  const prompts = [];
  team.setThreadExecutorForTest(async ({ prompt }) => {
    prompts.push(prompt);
    if (prompts.length === 3) {
      upsertBlackboardEntry(id, { producerThreadId: member.id, key: 'shared', summary: '明确共享的内容' });
    }
    const result = { key: 'result', summary: prompts.length === 2 ? '已交接' : '示例内容' };
    return { status: 'completed', summary: ['```pi-result', JSON.stringify(result), '```'].join('\n') };
  });
  team.sendThreadMessage(member.id, { content: '举例说明交接包' });
  await wait();
  assert.equal(prompts.length, 1, team.getThread(member.id).lastError);
  assert.doesNotMatch(prompts[0], /完成后请调用/);
  assert.ok(!getBlackboardEntry(id, 'result'));
  const proposal = team.editRoomPlan(id);
  team.approveThreadPlan(id, proposal.id, { autoAdvance: false, nodesOverride: [
    { title: '梳理', engineId: 'codex', acceptanceCriteria: '核查旧要求', inputKeys: ['old'], writePaths: [] },
  ] });
  await wait();
  assert.match(prompts[1], /核查旧要求/);
  assert.equal(getBlackboardEntry(id, 'result').summary, '已交接');
  assert.equal(team.getThread(member.id).acceptanceCriteria, '');
  assert.deepEqual(team.getThread(member.id).inputKeys, []);
  team.sendThreadMessage(member.id, { content: '共享指定内容，再举例说明' });
  await wait();
  assert.doesNotMatch(prompts[2], /核查旧要求|完成后请调用/);
  assert.equal(getBlackboardEntry(id, 'result').summary, '已交接');
  assert.equal(getBlackboardEntry(id, 'shared').summary, '明确共享的内容');
  assert.equal(team.listThreadEvents(id).filter(e => e.kind === 'child_receipt').length, 1);
});

test('cancelling before a slot opens keeps the card but never attaches its instructions to a later answer', async t => {
  const repo = project(t);
  const previous = getStudioDatabase().getSetting('studio.teamSettings.v1', {});
  team.saveTeamSettings({ maxConcurrentTasks: 1 });
  const { id } = await team.createAndStartThread(repo, { title: '排队', engineId: 'codex' });
  const started = Promise.withResolvers();
  const calls = [];
  team.setThreadExecutorForTest(async ({ signal, thread, prompt }) => {
    calls.push({ id: thread.id, prompt });
    if (calls.length > 1) return { status: 'completed', summary: '已答复' };
    started.resolve();
    return new Promise(resolve => signal.addEventListener('abort', () => resolve({ status: 'stopped' }), { once: true }));
  });
  const nodes = ['codex', 'claude-code'].map(engineId => ({
    botPresetId: team.saveTeamBot({ name: '排队执行者' + engineId, engineId }).id,
    title: '原任务' + engineId, description: '旧指令', acceptanceCriteria: '旧验收', engineId, writePaths: [],
  }));
  const plan = team.editRoomPlan(id);
  const timeout = setTimeout(() => started.reject(new Error('分工未开始')), 10000);
  try {
    team.approveThreadPlan(id, plan.id, { nodesOverride: nodes, autoAdvance: false });
    await started.promise;
    assert.equal(calls.length, 1);
  } finally {
    clearTimeout(timeout);
    await team.stopThread(id);
    getStudioDatabase().setSetting('studio.teamSettings.v1', previous);
  }
  await wait();
  const { tasks } = roomBoard(id);
  assert.deepEqual(tasks.map(task => task.status), ['cancelled', 'cancelled']);
  const running = tasks.find(task => task.memberId === calls[0].id);
  const waiting = tasks.find(task => task.memberId !== calls[0].id);
  assert.ok(team.listThreadEvents(running.memberId).some(e => e.kind === 'user_message' && e.payload.roomTaskId === running.id));
  assert.ok(team.listThreadEvents(running.memberId).some(e => e.kind === 'agent_turn' && e.payload.stopped));
  const before = team.listThreadEvents(waiting.memberId);
  assert.equal(before.length, 1);
  assert.equal(before[0].kind, 'system_notice');
  assert.equal(before[0].payload.roomTaskId, waiting.id);
  assert.equal(before[0].payload.cancelled, true);
  assert.equal(team.getThread(waiting.memberId).internalSubstate, 'waiting_task');
  team.sendThreadMessage(waiting.memberId, { content: '请回答新的问题' });
  await wait();
  assert.equal(calls.length, 2);
  assert.doesNotMatch(calls[1].prompt, /旧指令|旧验收|未开始执行/);
  const [, question, answer] = team.listThreadEvents(waiting.memberId);
  assert.equal(answer.payload.userEventId, question.id);
  assert.equal(answer.payload.userEventIds, undefined);
});

test('an independent manager or idle member chat stays read-only and the last receipt still triggers one review', async t => {
  const repo = project(t);
  const worker = team.saveTeamBot({ name: '分工执行', engineId: 'codex' });
  const idle = team.saveTeamBot({ name: '日常答疑', engineId: 'codex' });
  const manager = team.saveTeamBot({ name: '答疑经理', engineId: 'codex' });
  const { id } = await team.createAndStartThread(repo, { title: '优化', botPresetId: manager.id, memberBotIds: [idle.id] });
  const [member] = team.listChildThreads(id);
  const assigned = Promise.withResolvers();
  const chat = Promise.withResolvers();
  const working = Promise.withResolvers();
  const answering = Promise.withResolvers();
  const calls = [];
  team.setThreadExecutorForTest(async input => {
    calls.push(input);
    if (input.thread.botPresetId === worker.id) {
      working.resolve();
      await assigned.promise;
      return { status: 'completed', summary: '分工原始交付' };
    }
    if (input.task.roomSummary) return { status: 'completed', summary: '验收通过' };
    if (input.thread.id === id) {
      input.onSteerReady(async ({ text }) => assert.equal(text, '与分工无关的补充'));
      answering.resolve(input);
      await chat.promise;
    }
    return { status: 'completed', summary: '普通对话\n```pi-dag\n{"nodes":[{"key":"extra","title":"不该派发"}]}\n```' };
  });
  const plan = team.editRoomPlan(id);
  const { threads: [owner] } = team.approveThreadPlan(id, plan.id, { autoAdvance: true,
    nodesOverride: [{ key: 'work', title: '原始任务', botPresetId: worker.id, writePaths: [] }] });
  try {
    await working.promise;
    const question = { content: '另一个话题', roomChat: true, expectedRoomTaskId: null };
    assert.throws(() => team.sendThreadMessage(owner.id, question));
    assert.throws(() => team.sendThreadMessage(id, { ...question, launchMode: 'plan' }));
    team.sendThreadMessage(member.id, question);
    team.sendThreadMessage(id, { ...question, contextAnswerIds: [], requestId: 'scoped' });
    const direct = await answering.promise;
    assert.deepEqual(calls.slice(1).map(c => c.task.fileAccess), ['read-only', 'read-only']);
    assert.equal(direct.task.allowBackground, false);
    assert.equal(direct.task.canProposeRoomPlan, undefined);
    assert.match(direct.prompt, /另一个话题/);
    assert.equal((await direct.onPermissionRequest({})).allowed, false);
    assigned.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(roomBoard(id).tasks[0].status, 'done');
    assert.equal(team.getThread(id).internalSubstate, 'working');
    const steer = await team.sendThreadMessage(id, {
      roomChat: true, content: '与分工无关的补充', steerAnswerEventId: direct.run.id, requestId: 'steer-after-last-receipt',
    });
    assert.equal(steer.mode, 'steered');
    assert.equal(steer.event.payload.roomChatPlanId, plan.id);
    assert.equal(calls.length, 3);
  } finally {
    assigned.resolve();
    chat.resolve();
  }
  await wait();
  assert.equal(calls.length, 4);
  assert.equal(calls[3].task.roomSummary, true);
  assert.match(calls[3].prompt, /分工原始交付/);
  assert.doesNotMatch(calls[3].prompt, /另一个话题|与分工无关的补充|不该派发/);
  assert.equal(team.listThreadEvents(id).filter(e => e.kind === 'plan_proposal').length, 1);
  assert.equal(roomBoard(id).tasks.length, 1);
});

test('a manager question waiting for capacity stays independent of the review queued behind it', async t => {
  const repo = project(t);
  const worker = team.saveTeamBot({ name: '串行查证', engineId: 'codex' });
  const { id } = await team.createAndStartThread(repo, { title: '测试', engineId: 'codex' });
  const release = Promise.withResolvers();
  const calls = [];
  t.after(() => team.setSubagentActiveCounterForTest(null));
  team.setThreadExecutorForTest(async ({ task, thread, prompt }) => {
    calls.push({ task, thread, prompt });
    if (thread.parentThreadId) {
      await release.promise;
      team.setSubagentActiveCounterForTest(null);
    }
    return { status: 'completed', summary: '收到' };
  });
  const plan = team.editRoomPlan(id);
  team.approveThreadPlan(id, plan.id, { nodesOverride: [{ key: 'work', title: '查证', botPresetId: worker.id, writePaths: [] }] });
  try {
    team.setSubagentActiveCounterForTest(() => 50);
    team.sendThreadMessage(id, { roomChat: true, content: '排队中的另一个问题' });
    assert.equal(team.getThread(id).internalSubstate, 'queued');
    await assert.rejects(team.stopThread(id), /排队/);
    assert.equal(roomBoard(id).tasks[0].status, 'running');
  } finally {
    release.resolve();
  }
  await wait();
  assert.equal(calls.length, 3);
  assert.match(calls[1].prompt, /排队中的另一个问题/);
  assert.equal(calls[1].task.fileAccess, 'read-only');
  assert.equal(calls[2].task.roomSummary, true);
  assert.doesNotMatch(calls[2].prompt, /排队中的另一个问题/);
});

test('stopping a manager chat leaves assigned work running and later blocking receipts remain actionable', async t => {
  const repo = project(t);
  const { id } = await team.createAndStartThread(repo, { title: '测试', engineId: 'codex' });
  const worker = team.saveTeamBot({ name: '原执行成员', engineId: 'codex' });
  const finish = Promise.withResolvers();
  const started = Promise.withResolvers();
  team.setThreadExecutorForTest(async ({ thread, signal, run }) => {
    if (thread.id === id) {
      started.resolve(run.id);
      return new Promise(resolve => signal.addEventListener('abort', () => resolve({ status: 'stopped' }), { once: true }));
    }
    await finish.promise;
    throw new Error('测试阻塞');
  });
  const plan = team.editRoomPlan(id);
  team.approveThreadPlan(id, plan.id, { nodesOverride: [{ key: 'work', title: '原始分工', botPresetId: worker.id, writePaths: [] }] });
  try {
    team.sendThreadMessage(id, { content: '说点别的', roomChat: true });
    await team.stopThread(id, { answerEventId: await started.promise });
    assert.equal(team.getThread(id).internalSubstate, 'orchestrating');
    assert.equal(roomBoard(id).tasks[0].status, 'running');
  } finally {
    finish.resolve();
  }
  await wait();
  assert.equal(roomBoard(id).tasks[0].status, 'blocked');
  assert.equal(team.getThread(id).internalSubstate, 'failed');
  team.setThreadExecutorForTest(async () => ({ status: 'completed', summary: '另一个答案' }));
  team.sendThreadMessage(id, { content: '解释受阻原因', roomChat: true });
  await wait();
  assert.equal(team.getThread(id).internalSubstate, 'failed');
  assert.match(team.getThread(id).lastError, /原始分工/);
  assert.equal(roomBoard(id).tasks[0].status, 'blocked');
  await team.stopThread(id);
});

test('a room stop cancels active and queued cards together, keeps finished results and allows a new batch', async t => {
  const repo = project(t);
  const started = Promise.withResolvers();
  let count = 0;
  let reassignment;
  team.setThreadExecutorForTest(async ({ signal, prompt }) => {
    count++;
    if (count === 3) reassignment = prompt;
    if (count !== 2) return { status: 'completed', summary: '上批已交付', engineSessionId: 'kept-session' };
    started.resolve();
    return new Promise(resolve => signal.addEventListener('abort', () => resolve({ status: 'stopped' }), { once: true }));
  });
  const { id } = await team.createAndStartThread(repo, { title: '优化', engineId: 'codex' });
  const plan = team.editRoomPlan(id);
  assert.deepEqual(plan.payload.nodes[0].writePaths, []);
  const botPresetId = team.saveTeamBot({ name: '顺序执行者', engineId: 'codex' }).id;
  const nodes = [{ key: 'a', title: '第一项', botPresetId }, { key: 'b', title: '第二项', botPresetId, dependsOnKeys: ['a'] },
    { key: 'c', title: '第三项', botPresetId, dependsOnKeys: ['b'] }];
  const { threads: [member] } = team.approveThreadPlan(id, plan.id, { nodesOverride: nodes });
  await started.promise;
  try {
    assert.deepEqual(roomBoard(id).tasks.map(t => t.status), ['done', 'running', 'queued']);
    const old = team.listThreadEvents(member.id).find(e => e.kind === 'user_message');
    assert.throws(() => team.dispatchThread(member.id, { userEventId: old.id }), /不能跳过/);
    assert.throws(() => team.sendThreadMessage(id, { content: '强行写入' }), /分工/);
  } finally {
    await team.stopThread(id);
  }
  await wait();
  assert.equal(count, 2);
  assert.deepEqual(roomBoard(id).tasks.map(t => t.status), ['done', 'cancelled', 'cancelled']);
  const next = team.editRoomPlan(id);
  team.approveThreadPlan(id, next.id, { nodesOverride: nodes.slice(0, 1), autoAdvance: false });
  await wait();
  assert.equal(count, 3);
  assert.equal(roomBoard(id).tasks.at(-1).memberId, member.id);
  assert.doesNotMatch(reassignment, /上批已交付|第二项|第三项/);
  await team.deleteThreadCascade(id);
});

test('empty independent checkout can be reacquired on retry and unmerged work holds back dependants', async t => {
  const repo = project(t, true);
  let count = 0;
  team.setThreadExecutorForTest(async ({ worktreeInfo }) => {
    if (++count === 1) throw new Error('临时故障');
    if (count === 2) fs.writeFileSync(path.join(worktreeInfo.cwd, 'feature'), 'change');
    else assert.equal(fs.readFileSync(path.join(worktreeInfo.cwd, 'feature'), 'utf8'), 'change');
    return { status: 'completed', summary: '完成' };
  });
  const { id } = await team.createAndStartThread(repo, { title: '优化', engineId: 'codex' });
  const plan = team.editRoomPlan(id);
  const writer = team.saveTeamBot({ name: '独立编写', engineId: 'codex' });
  const reviewer = team.saveTeamBot({ name: '独立复核', engineId: 'codex' });
  const nodes = [{ key: 'a', title: '修改', botPresetId: writer.id, isolation: 'worktree', writePaths: ['feature'] },
    { key: 'b', title: '读取', botPresetId: reviewer.id, dependsOnKeys: ['a'], writePaths: [] }];
  const { threads: [member, reader] } = team.approveThreadPlan(id, plan.id, { nodesOverride: nodes, autoAdvance: false });
  await wait();
  assert.equal(roomBoard(id).tasks[0].status, 'blocked');
  assert.throws(() => team.sendThreadMessage(reader.id, { content: '提前开始' }), /分工/);
  team.dispatchThread(member.id);
  await wait();
  assert.equal(roomBoard(id).tasks[0].awaitingMerge, true, team.getThread(member.id).lastError);
  assert.equal(count, 2);
  const diff = await team.inspectThreadDiff(member.id);
  await team.deliverThreadWorktree(member.id, { mode: 'apply', expectedRevision: diff.revision });
  await wait();
  assert.equal(count, 3);
  assert.deepEqual(roomBoard(id).tasks.map(t => t.status), ['done', 'done']);
  assert.equal(roomBoard(id).tasks[0].awaitingMerge, undefined);
  await team.deleteThreadCascade(id);
});

test('v64 keeps pre-room history and clears ambiguous external resume IDs only once', async t => {
  const repo = project(t);
  const prior = team.createThread(repo, { title: '旧会话', engineId: 'codex' });
  const builtin = team.createThread(repo, { title: '内置', engineId: 'pi-studio' });
  team.updateThread(prior.id, { engineSessionId: 'old-bridge' });
  team.updateThread(builtin.id, { engineSessionId: 'builtin' });
  const message = team.appendThreadEvent(prior.id, { kind: 'user_message', content: '已有内容', resolved: true });
  getStudioDatabase().db.exec('DROP TABLE weave_team_room_tasks; DROP TABLE weave_team_collaboration_rooms; PRAGMA user_version = 63');
  closeStudioDatabase();
  assert.equal(team.getThread(prior.id).engineSessionId, '');
  assert.equal(team.getThread(builtin.id).engineSessionId, 'builtin');
  assert.equal(roomBoard(prior.id), null);
  assert.equal(team.listThreadEvents(prior.id)[0].id, message.id);
  team.updateThread(prior.id, { engineSessionId: 'native-cli' });
  closeStudioDatabase();
  assert.equal(team.getThread(prior.id).engineSessionId, 'native-cli');
  assert.deepEqual(getStudioDatabase().db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('invalid explicit room receipts block CLI dependants until a valid retry, plain replies still work', async t => {
  const { id } = await team.createAndStartThread(project(t), { title: '交接校验', engineId: 'codex' });
  const botPresetId = team.saveTeamBot({ name: '交接重试校验', engineId: 'codex' }).id;
  const receipt = { key: 'net', summary: '更正后的净额', data: { net: 1194 } };
  const fence = body => ['```pi-result', body, '```'].join('\n');
  const rejected = [
    [fence('{"key":"net"'), /无效/],
    [fence(JSON.stringify({ ...receipt, data: [] })), /无效/],
    [fence(JSON.stringify({ ...receipt, data: { text: 'x'.repeat(131073) } })), /128 KB/],
  ];
  const calls = [];
  team.setThreadExecutorForTest(async ({ prompt }) => {
    const index = calls.push(prompt) - 1;
    return { status: 'completed', summary: rejected[index]?.[0]
      ?? (index === rejected.length ? fence(JSON.stringify(receipt)) : '复核通过') };
  });
  const plan = team.editRoomPlan(id);
  const { threads: [member] } = team.approveThreadPlan(id, plan.id, { autoAdvance: false, nodesOverride: [
    { key: 'net', title: '重新计算', botPresetId, writePaths: [] },
    { key: 'check', title: '核对', botPresetId, writePaths: [], dependsOnKeys: ['net'] },
  ] });
  for (const [, reason] of rejected) {
    await wait();
    assert.deepEqual(roomBoard(id).tasks.map(card => card.status), ['blocked', 'queued']);
    assert.match(team.getThread(member.id).lastError, reason);
    assert.deepEqual(handleBlackboardList(id, { planId: plan.id }), []);
    team.dispatchThread(member.id);
  }
  await wait();
  assert.equal(calls.length, rejected.length + 2);
  assert.match(calls.at(-1), /"net":1194/);
  assert.deepEqual(roomBoard(id).tasks.map(card => card.status), ['done', 'done']);
  assert.deepEqual(handleBlackboardList(id, { planId: plan.id }).map(r => r.summary), [receipt.summary, '复核通过']);
});

test('a CLI tool publication takes precedence over a quoted room receipt', async t => {
  const { executeTeamBridgeTool } = require('../../electron/main/domains/team/engines/team-mcp-bridge.cjs');
  const { id } = await team.createAndStartThread(project(t), { title: '交接来源', engineId: 'codex' });
  const botPresetId = team.saveTeamBot({ name: '导出复核', engineId: 'codex' }).id;
  team.setThreadExecutorForTest(async ({ thread, run }) => {
    executeTeamBridgeTool('team_publish_result', { key: 'net', summary: '已更正', data: { net: 1194 } },
      { taskId: thread.id, answerEventId: run.id });
    const example = { key: 'net', summary: '更正前的值', data: { net: 1344 } };
    return { status: 'completed', summary: ['原始示例', '```pi-result', JSON.stringify(example), '```'].join('\n') };
  });
  const plan = team.editRoomPlan(id);
  team.approveThreadPlan(id, plan.id, { autoAdvance: false, nodesOverride: [
    { key: 'net', title: '更正净额', botPresetId },
  ] });
  await wait();
  assert.equal(roomBoard(id).tasks[0].status, 'done');
  assert.deepEqual(handleBlackboardList(id, { planId: plan.id }).map(r => r.data), [{ net: 1194 }]);
});
