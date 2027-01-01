'use strict';

require('./helpers/isolated-studio-data.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { saveTeamBot } = require('../../electron/main/domains/team/team-store.cjs');
const { createIdleRoom, approveRoomPlan } = require('../../electron/main/domains/team/team-room-board.cjs');
const { appendThreadEvent, listChildThreads, deleteThreadRows, updateThread } =
  require('../../electron/main/domains/team/team-thread-store.cjs');
const { executionTurn } = require('../../electron/main/domains/team/team-turn-context.cjs');
const { teamMemory, prepareTurnMemory, previewCliMemory } = require('../../electron/main/domains/team/team-memory.cjs');
const { renderRoleDocument, exportRoleDocument } = require('../../electron/main/domains/team/role-documents.cjs');

test.after(closeStudioDatabase);
function project(t) {
  const cwd = fs.mkdtempSync(path.join(process.env.PI_STUDIO_USER_DATA, 'docs-'));
  getStudioDatabase().upsertWorkspace({ cwd, name: '同名项目' });
  t.after(() => getStudioDatabase().removeWorkspace(cwd));
  return cwd;
}

function outputDirectory(t) {
  // The actual save implementation protects Studio's own data directory.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-documents-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('role profile follows a CLI role across projects, separating SOUL and USER without copying chat content', t => {
  const profile = { personality: '直接但友好', instructions: '先复现，再定位', memory: '偏好中文摘要' };
  const { id: roleId } = saveTeamBot({ name: '调试员', engineId: 'codex', ...profile });
  assert.deepEqual(teamMemory({ roleId }).profile, profile);
  const soul = renderRoleDocument({ roleId, section: 'soul' });
  assert.equal(soul.file, 'SOUL.md');
  assert.match(soul.content, /## 性格与表达\n\n直接但友好[\s\S]+## 工作方式\n\n先复现，再定位/);
  assert.doesNotMatch(soul.content, /偏好中文摘要/);
  const user = renderRoleDocument({ roleId, section: 'user' });
  assert.equal(user.file, 'USER.md');
  assert.match(user.content, /偏好中文摘要/);
  assert.doesNotMatch(user.content, /直接但友好|先复现/);
  for (const cwd of [project(t), project(t)]) {
    const room = createIdleRoom(cwd, '调试', { engineId: 'pi-studio' }, [roleId], 'workspace');
    const [{ id: threadId }] = listChildThreads(room.id);
    appendThreadEvent(threadId, { kind: 'user_message', content: '当前工作空间私有问题' });
    assert.deepEqual(renderRoleDocument({ roleId, threadId, section: 'soul' }), soul);
    assert.deepEqual(renderRoleDocument({ roleId, threadId, section: 'user' }), user);
    assert.throws(() => renderRoleDocument({ roleId, threadId: room.id, section: 'soul' }), /变更/);
  }
  assert.throws(() => renderRoleDocument({ roleId, section: 'toString' }), /分类/);
});

test('a first experience can be saved in each joined project by opaque key and exported to a single MEMORY.md', async t => {
  const { id: roleId } = saveTeamBot({ name: '编译员', engineId: 'pi-studio' });
  const first = createIdleRoom(project(t), '前端', { botPresetId: roleId }, [], 'workspace');
  const second = createIdleRoom(project(t), '后端', { botPresetId: roleId }, [], 'workspace');
  const { spaces, items } = teamMemory({ roleId });
  assert.deepEqual(items, []);
  const a = spaces.find(space => space.roomId === first.id).projectKey;
  const b = spaces.find(space => space.roomId === second.id).projectKey;
  assert.notEqual(a, b);
  const save = (projectKey, text) => teamMemory({ roleId, action: 'save', projectKey, text });
  save(a, '用 pnpm 打包');
  save(b, '用 cargo 构建');
  assert.throws(() => save('unknown', '没有加入的项目'), /项目/);
  assert.equal(teamMemory({ threadId: second.id }).items[0].text, '用 cargo 构建');
  const request = { roleId, section: 'project', projectKey: a };
  assert.throws(() => renderRoleDocument({ ...request, threadId: second.id }), /没有可导出/);
  assert.throws(() => renderRoleDocument({ ...request, projectKey: undefined }), /没有可导出/);
  const dir = outputDirectory(t);
  const result = await exportRoleDocument(request, async ({ defaultPath, filters }) => {
    assert.equal(defaultPath, 'MEMORY.md');
    assert.deepEqual(filters[0].extensions, ['md']);
    return { filePath: path.join(dir, defaultPath) };
  });
  assert.deepEqual(result, { canceled: false });
  assert.deepEqual(fs.readdirSync(dir), ['MEMORY.md']);
  const target = path.join(dir, 'MEMORY.md');
  const doc = fs.readFileSync(target, 'utf8');
  assert.match(doc, /用 pnpm 打包/);
  assert.doesNotMatch(doc, /cargo/);
  for (const value of [a, b, roleId, first.id, first.workspace]) assert.ok(!doc.includes(value));
  if (process.platform !== 'win32') assert.equal(fs.statSync(target).mode & 0o077, 0);
});

test('TEAM is read-only for other roles, excludes source metadata and follows current project memberships', async t => {
  const { id: roleId } = saveTeamBot({ name: '验收员', engineId: 'pi-studio' });
  const owner = saveTeamBot({ name: '组长', engineId: 'pi-studio' });
  const room = createIdleRoom(project(t), '验收约定', { botPresetId: owner.id }, [roleId], 'workspace');
  const unrelated = createIdleRoom(project(t), '其他项目', { botPresetId: owner.id }, [], 'workspace');
  const source = appendThreadEvent(room.id, { kind: 'user_message', content: '原始提问不共享' });
  const { projectKey } = teamMemory({ threadId: room.id, action: 'save', shared: true,
    text: '验收附上截图', sourceEventId: source.id });
  teamMemory({ threadId: room.id, action: 'save', text: '个人工作笔记' });
  const other = teamMemory({ threadId: unrelated.id, action: 'save', shared: true, text: '其他项目约定' });
  assert.throws(() => teamMemory({ roleId, action: 'save', projectKey: other.projectKey, text: '越界记录' }), /项目/);
  const { items } = teamMemory({ roleId });
  assert.equal(items.length, 1);
  const [shared] = items;
  assert.equal(shared.readOnly, true);
  assert.equal(shared.text, '验收附上截图');
  for (const key of ['sourceEventId', 'sourceThreadId', 'sourceTitle']) assert.ok(!(key in shared));
  for (const action of ['forget', 'save']) {
    assert.throws(() => teamMemory({ roleId, action, id: shared.id, revision: shared.revision, text: '覆盖' }), /变更/);
  }
  const request = { roleId, projectKey, section: 'team' };
  const doc = renderRoleDocument(request);
  assert.equal(doc.file, 'TEAM.md');
  assert.match(doc.content, /验收附上截图/);
  assert.doesNotMatch(doc.content, /其他项目|原始提问|个人工作笔记|验收约定/);
  assert.throws(() => renderRoleDocument({ ...request, section: 'project' }), /没有可导出/);
  assert.throws(() => renderRoleDocument({ ...request, projectKey: other.projectKey }), /没有可导出/);
  const dir = outputDirectory(t);
  await assert.rejects(exportRoleDocument(request, async ({ defaultPath }) => {
    deleteThreadRows(listChildThreads(room.id)[0].id);
    return { filePath: path.join(dir, defaultPath) };
  }), /没有可导出/);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.deepEqual(teamMemory({ roleId }).items, []);
  assert.throws(() => renderRoleDocument(request), /没有可导出/);
  const personal = renderRoleDocument({ ...request, roleId: owner.id, section: 'project' });
  assert.match(personal.content, /个人工作笔记/);
  assert.doesNotMatch(personal.content, /验收附上截图/);
  assert.match(renderRoleDocument({ ...request, roleId: owner.id }).content, /验收附上截图/);
});

test('TASKS is scoped to this role and project, and to only the current workspace when opened in a thread', t => {
  const cwd = project(t);
  const member = saveTeamBot({ name: '程序员', engineId: 'pi-studio' });
  const reviewer = saveTeamBot({ name: '复核员', engineId: 'pi-studio' });
  const room = createIdleRoom(cwd, '开发', { engineId: 'pi-studio' }, [member.id, reviewer.id], 'workspace');
  createIdleRoom(cwd, '跟进', { botPresetId: member.id }, [], 'workspace');
  createIdleRoom(project(t), '不相关工作空间', { botPresetId: member.id }, [], 'workspace');
  const plan = appendThreadEvent(room.id, { kind: 'plan_proposal', content: '计划原文' });
  const roles = [member, reviewer];
  const nodes = ['完成实现', '复核员专属'].map((title, i) => ({
    title, key: 'card-' + i, description: '任务详情', inputKeys: [], dependsOnKeys: [],
    isolation: 'workspace', writePaths: [], botPresetId: roles[i].id,
  }));
  const { event } = approveRoomPlan(room, plan, nodes, roles, true);
  const [threadId] = event.payload.createdThreadIds;
  const { projectKey, spaces } = teamMemory({ threadId });
  assert.equal(spaces.length, 1);
  assert.deepEqual(spaces[0].tasks.map(task => task.title), ['完成实现']);
  const request = { roleId: member.id, projectKey, section: 'tasks' };
  const doc = renderRoleDocument(request);
  assert.equal(doc.file, 'TASKS.md');
  assert.match(doc.content, /## 跟进/);
  assert.match(doc.content, /已分配 · 完成实现/);
  assert.doesNotMatch(doc.content, /复核员专属|计划原文|任务详情|不相关工作空间/);
  const scoped = renderRoleDocument({ ...request, threadId });
  assert.match(scoped.content, /已分配 · 完成实现/);
  assert.doesNotMatch(scoped.content, /跟进|复核员专属/);
});

test('pending suggestions and previously stored sensitive values never enter exported experience', t => {
  const { id: roleId } = saveTeamBot({ name: '运营', engineId: 'pi-studio' });
  const room = createIdleRoom(project(t), '运营排查', { botPresetId: roleId }, [], 'workspace');
  const memory = input => teamMemory({ threadId: room.id, ...input });
  const { projectKey } = memory({ action: 'settings', learning: true });
  const user = appendThreadEvent(room.id, { kind: 'user_message', content: '以后这个项目统一用 pnpm dev 启动', resolved: true });
  const turn = executionTurn({ ...room, durableConversationId: 'test-' + room.id }, { userEventId: user.id });
  const answer = appendThreadEvent(room.id, { kind: 'agent_turn', content: '私有答复', resolved: true,
    payload: { ...turn.payload, hasAnswer: true } });
  assert.ok(prepareTurnMemory(room, turn, answer.id).finish());
  assert.equal(memory().items[0].status, 'pending');
  const { items } = memory({ action: 'save', text: '旧经验' });
  const legacy = items.find(row => row.text === '旧经验');
  getStudioDatabase().db.prepare('UPDATE weave_role_memories SET content=? WHERE id=?')
    .run('API_KEY=sample-do-not-display', legacy.id);
  assert.ok(memory().items.find(row => row.id === legacy.id).redacted);
  const request = { roleId, projectKey, section: 'project' };
  assert.throws(() => renderRoleDocument(request), /没有可导出/);
  memory({ action: 'save', text: '排查先看本地日志' });
  const { content } = renderRoleDocument(request);
  assert.match(content, /排查先看本地日志/);
  assert.doesNotMatch(content, /pnpm dev|私有答复|API_KEY|sample-do-not-display|已隐藏/);
});

test('cancellation, invalid target and edits during the native dialog leave existing files untouched', async t => {
  const { id: roleId } = saveTeamBot({ name: '校对', engineId: 'pi-studio', personality: '细致' });
  const dir = outputDirectory(t);
  const filePath = path.join(dir, 'SOUL.md');
  fs.writeFileSync(filePath, '保留内容');
  const request = { roleId, section: 'soul' };
  assert.deepEqual(await exportRoleDocument(request, async () => ({ filePath, canceled: true })), { canceled: true });
  await assert.rejects(exportRoleDocument(request, async () => ({ filePath: filePath + '.txt' })), /Markdown/);
  await assert.rejects(exportRoleDocument(request, async () => {
    saveTeamBot({ id: roleId, personality: '耐心' });
    return { filePath };
  }), /记忆已更新/);
  assert.deepEqual(fs.readdirSync(dir), ['SOUL.md']);
  assert.equal(fs.readFileSync(filePath, 'utf8'), '保留内容');
});

test('an archived workspace does not grant ongoing access to another role’s shared notes', t => {
  const owner = saveTeamBot({ name: '文档作者', engineId: 'pi-studio' });
  const reader = saveTeamBot({ name: '文档读者', engineId: 'codex' });
  const room = createIdleRoom(project(t), '文档', { botPresetId: owner.id }, [reader.id], 'workspace');
  const [member] = listChildThreads(room.id);
  const { projectKey } = teamMemory({ threadId: room.id, action: 'save', shared: true, text: '交付附上截图' });
  const request = { roleId: reader.id, threadId: member.id, projectKey, section: 'team' };
  assert.match(renderRoleDocument(request).content, /交付附上截图/);
  assert.equal(previewCliMemory(member.id, '验收附上截图')?.items[0]?.text, '交付附上截图');
  updateThread(room.id, { displayState: 'settled' });
  assert.equal(previewCliMemory(member.id, '验收附上截图'), null);
  assert.deepEqual(teamMemory({ threadId: member.id }).items, []);
  assert.throws(() => renderRoleDocument(request), /没有可导出/);
});
