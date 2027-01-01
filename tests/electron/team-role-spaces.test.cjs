'use strict';

require('./helpers/isolated-studio-data.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { saveTeamBot, deleteTeamBot } = require('../../electron/main/domains/team/team-store.cjs');
const { createThread, listChildThreads, updateThread, appendThreadEvent, deleteThreadRows } =
  require('../../electron/main/domains/team/team-thread-store.cjs');
const { createIdleRoom, setLeader, approveRoomPlan } = require('../../electron/main/domains/team/team-room-board.cjs');
const { MANAGER, listRoleSpaces } = require('../../electron/main/domains/team/team-role-spaces.cjs');
const { teamMemory } = require('../../electron/main/domains/team/team-memory.cjs');

test.after(closeStudioDatabase);
function project(t) {
  const cwd = fs.mkdtempSync(path.join(process.env.PI_STUDIO_USER_DATA, 'rooms-'));
  getStudioDatabase().upsertWorkspace({ cwd, name: '同名项目' });
  t.after(() => getStudioDatabase().removeWorkspace(cwd));
  return cwd;
}

test('the same role may manage one space and participate in others, including identically named projects', t => {
  const a = project(t), b = project(t);
  const role = saveTeamBot({ name: '设计师', engineId: 'pi-studio' });
  const manager = saveTeamBot({ name: '协调员', engineId: 'pi-studio' });
  const lead = createIdleRoom(a, '方案', { botPresetId: role.id }, [], 'workspace');
  const first = createIdleRoom(a, '验收', { botPresetId: manager.id }, [role.id], 'workspace');
  const other = createIdleRoom(b, '验收', { botPresetId: manager.id }, [role.id], 'workspace');
  createThread(a, { title: '普通线程', botPresetId: role.id });
  createThread(a, { title: '旧版匿名席位', kind: 'worker', parentThreadId: lead.id, engineId: 'codex' });
  const all = listRoleSpaces();
  const spaces = listRoleSpaces(role.id);
  assert.equal(all.length, 5);
  assert.deepEqual(all.filter(space => space.roleId === role.id), spaces);
  assert.equal(spaces.length, 3);
  assert.equal(spaces.find(space => space.manager).roomId, lead.id);
  assert.equal(new Set(spaces.map(space => space.projectKey)).size, 2);
  assert.ok(spaces.every(space => space.project === '同名项目' && !space.tasks.length && space.state === '未开始'));
  assert.ok(spaces.every(space => space.projectKey === teamMemory({ threadId: space.roomId }).projectKey));
  assert.deepEqual(listRoleSpaces(role.id, other.id), spaces.filter(space => space.roomId === other.id));
  assert.deepEqual(teamMemory({ roleId: role.id }).spaces, spaces);
  assert.deepEqual(teamMemory({ threadId: listChildThreads(other.id)[0].id }).spaces, listRoleSpaces(role.id, other.id));
  assert.ok(!JSON.stringify(all).includes(a) && !JSON.stringify(all).includes(b));
  for (const id of ['', {}, null, '不存在']) assert.deepEqual(listRoleSpaces(id), []);
  updateThread(first.id, { displayState: 'settled', internalSubstate: 'archived' });
  assert.deepEqual(listRoleSpaces(role.id, first.id), []);
  deleteThreadRows(listChildThreads(other.id)[0].id);
  assert.deepEqual(listRoleSpaces(role.id, other.id), []);
  assert.equal(listRoleSpaces(role.id).length, 1);
  setLeader(lead, { botPresetId: manager.id });
  assert.deepEqual(listRoleSpaces(role.id), []);
  assert.equal(listRoleSpaces(manager.id, lead.id)[0].manager, true);
});

test('an active membership protects the Bot until removed and leaves the built-in manager intact', t => {
  const cwd = project(t);
  const role = saveTeamBot({ name: '分析员', engineId: 'codex' });
  const room = createIdleRoom(cwd, '调研', { engineId: 'pi-studio' }, [role.id], 'workspace');
  assert.equal(listRoleSpaces(MANAGER).length, 1);
  assert.equal(teamMemory({ threadId: room.id }).roleId, MANAGER);
  assert.equal(listRoleSpaces(role.id).length, 1);
  assert.throws(() => deleteTeamBot(role.id), /移除成员/);
  require('../../electron/main/domains/team/team-thread-orchestrator.cjs').removeRoomMember(room.id, listChildThreads(room.id)[0].id);
  deleteTeamBot(role.id);
  assert.deepEqual(listRoleSpaces(role.id), []);
  assert.equal(listRoleSpaces().length, 1);
  assert.equal(listRoleSpaces(MANAGER)[0].manager, true);
});

test('a direct conversation can be active on an idle room, with sensitive titles withheld', t => {
  const cwd = project(t);
  const role = saveTeamBot({ name: '编辑', engineId: 'pi-studio' });
  const room = createIdleRoom(cwd, 'API_KEY=sample-do-not-display', { engineId: 'pi-studio' }, [role.id], 'workspace');
  updateThread(listChildThreads(room.id)[0].id, { displayState: 'running' });
  const [active] = listRoleSpaces(role.id);
  assert.equal(active.state, '运行中');
  assert.equal(active.title, '工作空间名称已隐藏');
  assert.doesNotMatch(JSON.stringify(active), /sample-do-not-display/);
});

test('tasks stay with their assignee across multiple seats, and only card titles and states cross the bridge', t => {
  const cwd = project(t);
  const member = saveTeamBot({ name: '研发', engineId: 'pi-studio' });
  const reviewer = saveTeamBot({ name: '审查员', engineId: 'pi-studio' });
  const room = createIdleRoom(cwd, '开发', { engineId: 'pi-studio' }, [member.id, reviewer.id], 'workspace');
  const plan = appendThreadEvent(room.id, { kind: 'plan_proposal', content: '私有原文' });
  const roles = [member, member, member, reviewer];
  const nodes = ['准备', '实现', '验证', '审查员专属'].map((title, i) => ({
    title, key: 'task-' + i, description: '私有要求', inputKeys: [], dependsOnKeys: [],
    isolation: i === 1 ? 'worktree' : 'workspace', writePaths: [], botPresetId: roles[i].id,
  }));
  const { event } = approveRoomPlan(room, plan, nodes, roles, true);
  const [workspace, worktree] = event.payload.createdThreadIds;
  assert.notEqual(workspace, worktree);
  const read = () => {
    const spaces = listRoleSpaces(member.id);
    assert.equal(spaces.length, 1);
    assert.equal(spaces[0].tasks.length, 3);
    assert.doesNotMatch(JSON.stringify(spaces), /审查员专属|私有/);
    return Object.fromEntries(spaces[0].tasks.map(task => [task.title, task.state]));
  };
  assert.deepEqual(read(), { 准备: '已分配', 实现: '已分配', 验证: '排队中' });
  assert.deepEqual(listRoleSpaces(MANAGER)[0].tasks, []);
  assert.equal(listRoleSpaces(reviewer.id)[0].tasks[0].title, '审查员专属');
  updateThread(workspace, { displayState: 'needs_you' });
  updateThread(worktree, { displayState: 'running', worktreeId: '私有副本' });
  assert.deepEqual(read(), { 准备: '待处理', 实现: '运行中', 验证: '排队中' });
  const update = getStudioDatabase().db.prepare(
    'UPDATE weave_team_room_tasks SET status=?, result_json=? WHERE id=?');
  const [first, second, third] = event.payload.taskIds;
  update.run('blocked', null, first);
  update.run('done', JSON.stringify({ checkout: '私有副本', summary: '私有结果' }), second);
  update.run('cancelled', null, third);
  updateThread(workspace, { displayState: 'ready' });
  assert.deepEqual(read(), { 准备: '受阻', 实现: '待合并', 验证: '已取消' });
  updateThread(worktree, { worktreeId: '' });
  assert.equal(read().实现, '已完成');
});
