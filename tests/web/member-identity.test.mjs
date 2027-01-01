import assert from 'node:assert/strict';
import test from 'node:test';
import { assignedNames, draftMembers, memberNames, projectManagerLabel, roomLeaderAvatar, teamParticipants, visibleDraftMembers } from '../../web/src/features/team/member-identity.ts';
import { projectThreadTasks } from '../../web/src/features/team/thread-task-board.ts';
import { roomChoices, taskMemberChoices } from '../../web/src/features/team/room-choices.ts';
import { defaultPorcelain, porcelainId } from '../../web/src/features/subagents/porcelain-avatars.ts';

const bots = {
  dev: { id: 'dev', name: '前端开发', engineId: 'pi-studio' },
  review: { id: 'review', name: '审查员', engineId: 'codex' },
  remote: { id: 'remote', name: '远程开发', engineId: 'codex', executionHostId: 'build-host' },
};
const engines = { 'pi-studio': { shortName: 'Weave' }, codex: { shortName: 'Codex' } };
const worker = { id: 'a', seqNo: 3, botPresetId: 'dev', engineId: 'pi-studio', title: '调整登录页面' };

test('project manager labels keep a custom role without repeating the default title', () => {
  assert.equal(projectManagerLabel(), '项目经理');
  assert.equal(projectManagerLabel('项目经理'), '项目经理');
  assert.equal(projectManagerLabel('产品经理'), '项目经理 · 产品经理');
});

test('member names follow the selected bot through task changes and follow-up conversations', () => {
  const followUp = { ...worker, title: '核对用户权限', displayState: 'running', updatedAt: 400 };
  const name = (item, presets = bots) => memberNames([item], presets, engines).get(item.id);
  assert.equal(name(worker), '前端开发');
  assert.equal(name(followUp), '前端开发');
  assert.equal(name(worker, {}), 'Weave');
  const custom = { ...worker, botPresetId: '', engineId: 'custom-runner' };
  assert.equal(name(custom), 'custom-runner');
  assert.equal(name({ ...custom, engineId: '' }), '成员');
});

test('deleted presets retain a verified assignment name, never another task title', () => {
  const plan = { kind: 'plan_proposal', resolved: true, payload: {
    nodes: [{ assigneeName: '原审查员' }, { assigneeName: '原开发者' }], createdThreadIds: ['b', 'a'],
  } };
  const saved = assignedNames([plan]);
  assert.equal(memberNames([worker], {}, engines, saved).get(worker.id), '原开发者');
  assert.equal(memberNames([worker], bots, engines, saved).get(worker.id), '前端开发');
  assert.equal(assignedNames([{ ...plan, resolved: false }]).size, 0);
  assert.equal(assignedNames([{ ...plan, payload: { ...plan.payload, createdThreadIds: ['a'] } }]).size, 0);
});

test('separate conversations using the same bot or engine stay distinguishable in creation order', () => {
  const other = { ...worker, id: 'b', seqNo: 4, title: '实现搜索' };
  const one = { ...worker, id: 'c', seqNo: 5, engineId: 'codex', botPresetId: '' };
  const two = { ...one, id: 'd', seqNo: 6, botPresetId: 'deleted' };
  const members = [two, other, one, worker];
  const names = memberNames(members, bots, engines);
  assert.deepEqual(members.map(m => names.get(m.id)), ['Codex 2', '前端开发 2', 'Codex 1', '前端开发 1']);
  assert.equal(names.get(worker.id), '前端开发 1');
  assert.equal(memberNames([...members].reverse(), bots, engines).get(other.id), '前端开发 2');
});

test('draft and dispatched members keep the same portraits regardless of activity order', () => {
  const lead = { id: 'lead', engineId: 'codex' };
  const presets = { ...bots, review: { ...bots.review, avatarId: 'weave-19' } };
  const members = [worker, { ...worker, id: 'b', seqNo: 4 },
    { ...worker, id: 'c', seqNo: 5, botPresetId: 'review', engineId: 'codex' }];
  const draft = draftMembers([{ botPresetId: 'dev' }, { botPresetId: 'dev' }, { assigneeName: '审查员' }],
    presets, lead.engineId, engines);
  const people = teamParticipants(lead, [...members].reverse(), presets, engines);
  assert.equal(people.get(lead.id).avatarId, 'porcelain-pebble-focus-ink');
  assert.equal(people.get('c').avatarId, 'weave-19');
  assert.notEqual(people.get('a').avatarId, people.get('b').avatarId);
  assert.deepEqual(members.map(member => people.get(member.id).avatarId), draft.map(row => row.avatarId));
  assert.equal(presets.dev.avatarId, undefined);
});

test('drafts use the resolved executor, inherit the lead engine, and mark missing assignments', () => {
  const nodes = [
    { key: 'a', title: '修复页面', botPresetId: 'dev' },
    { key: 'b', title: '检查权限', assigneeName: '审查员' },
    { key: 'c', title: '更新手册' },
    { key: 'd', title: '检查数据', engineId: 'pi-studio' },
    { key: 'e', title: '核对接口', botPresetId: 'missing' },
  ];
  const rows = draftMembers(nodes, bots, 'pi-studio', engines);
  assert.deepEqual(rows.map(row => row.name), ['前端开发', '审查员', 'Weave 1', 'Weave 2', '待指定执行者']);
  assert.deepEqual(rows.map(row => row.node.key), ['a', 'b', 'c', 'd', 'e']);
  assert.equal(rows[4].unresolved, true);
  assert.equal(rows[4].engineId, '');
});

test('a custom preset cannot collide with the lead label or a numbered name', () => {
  const presets = {
    ...bots, lead: { id: 'lead', name: '项目经理' }, numbered: { id: 'numbered', name: '前端开发 1' },
  };
  const members = ['lead', 'dev', 'dev', 'numbered'].map((botPresetId, i) => ({
    ...worker, botPresetId, id: String(i), seqNo: i,
  }));
  const names = memberNames(members, presets, engines);
  assert.deepEqual([...names.values()], ['项目经理 1', '前端开发 2', '前端开发 3', '前端开发 1']);
});

test('custom lead colours and silhouettes stay reserved through dispatch', () => {
  const chosen = 'porcelain-square-smile-rose';
  const lead = { id: 'lead', engineId: 'codex', botPresetId: 'owner' };
  const presets = { ...bots, owner: { id: 'owner', name: '经理', avatarId: chosen } };
  const [draft] = draftMembers([{ botPresetId: 'dev' }], presets, lead.engineId, engines, chosen);
  const team = teamParticipants(lead, [worker], presets, engines);
  assert.equal(team.get(lead.id).avatarId, chosen);
  assert.doesNotMatch(draft.avatarId, /-square-|-rose$/);
  assert.equal(team.get(worker.id).avatarId, draft.avatarId);
});

test('a workspace lead keeps its chosen role portrait under the 项目经理 heading, or the default ink portrait', () => {
  const lead = { id: 'root', roomId: 'root', engineId: 'codex', botPresetId: 'owner' };
  const owner = { id: 'owner', name: '项目协调', avatarId: 'weave-00' };
  const face = porcelainId(defaultPorcelain(owner.name));
  assert.equal(roomLeaderAvatar(lead, owner), face);
  assert.equal(roomLeaderAvatar(lead, { ...owner, avatarId: undefined }), face);
  assert.equal(roomLeaderAvatar(lead, { ...owner, avatarId: 'weave-13' }), 'weave-13');
  assert.deepEqual(teamParticipants(lead, [worker], { ...bots, owner }, engines).get(lead.id),
    { avatarId: face, name: '项目经理', engineId: 'codex' });
  const bare = { ...lead, botPresetId: '' };
  const ink = porcelainId(defaultPorcelain('项目经理'));
  assert.equal(roomLeaderAvatar(bare), ink);
  const people = teamParticipants(bare, [worker], bots, engines);
  assert.equal(people.get(bare.id).avatarId, ink);
  const draft = draftMembers([{ key: 'first', botPresetId: 'dev' }], bots, bare.engineId, engines, '',
    { model: '', members: [], people: new Map() });
  assert.equal(people.get(worker.id).avatarId, draft[0].avatarId);
});

test('room drafts group by resolved preset, engine, effective model and worktree, preserving every task key', () => {
  const nodes = [
    { key: 'a', botPresetId: 'review' },
    { key: 'b', assigneeName: '审查员', model: 'agent-model', isolation: 'workspace' },
    { key: 'c', botPresetId: 'review', isolation: 'worktree' },
    { key: 'd', botPresetId: 'review', model: 'alternative' },
    { key: 'e' },
    { key: 'f', engineId: 'codex', model: 'lead-model' },
    { key: 'g', engineId: 'pi-studio' },
    { key: 'h', botPresetId: 'unknown' },
    { key: 'i', botPresetId: 'unknown' },
  ];
  const presets = { ...bots, review: { ...bots.review, engineModel: 'agent-model' } };
  const groups = draftMembers(nodes, presets, 'codex', engines, undefined,
    { model: 'lead-model', members: [], people: new Map() });
  assert.deepEqual(groups.map(member => member.taskKeys), [['a', 'b'], ['c'], ['d'], ['e', 'f'], ['g'], ['h'], ['i']]);
  assert.deepEqual(groups.slice(0, 3).map(member => member.name), ['审查员 1', '审查员 2', '审查员 3']);
  assert.ok(groups.slice(-2).every(member => member.unresolved));
  assert.equal(draftMembers(nodes, presets, 'codex', engines).length, nodes.length, 'legacy plans keep separate workers');
});

test('任务选择和草稿复用未使用的邀请，首个任务锁定模型，远端成员不占本地名额', () => {
  const dev = { ...bots.dev, engineModel: 'new' };
  const member = { ...worker, isolation: 'workspace', model: 'old', unusedInvitation: true };
  const choices = members => taskMemberChoices(roomChoices([dev], [], undefined, undefined, members), members, 'workspace');
  assert.equal(choices([{ ...member, model: '' }])[0].joined, true);
  assert.equal(choices([{ ...member, unusedInvitation: false }]).find(o => o.model === 'new').joined, false);
  assert.deepEqual(choices([{ ...member, executionHostId: 'remote' }]).map(o => o.joined), [false]);
  const ids = models => draftMembers(models.map((model, i) => ({ model, key: String(i), botPresetId: dev.id })),
    { dev }, 'pi-studio', engines, '', { model: '', members: [member], people: new Map() }).map(g => g.memberId);
  assert.deepEqual(ids(['', 'new', 'old']), [member.id, undefined]);
  assert.deepEqual(ids(['old', '']), [member.id, undefined]);
  assert.deepEqual(ids(['other', '']), [undefined, member.id]);
});

test('later room drafts keep the existing conversation identity and add only new bindings to the roster', () => {
  const lead = { id: 'root', roomId: 'root', engineId: 'codex', model: 'lead-model' };
  const member = { ...worker, model: '', isolation: 'workspace' };
  const people = teamParticipants(lead, [member], bots, engines);
  const [reused, added] = draftMembers([
    { key: 'one', botPresetId: 'dev' }, { key: 'two', assigneeName: '前端开发' },
    { key: 'three', botPresetId: 'dev', isolation: 'worktree' },
  ], bots, lead.engineId, engines, undefined, { model: lead.model, members: [member], people });
  assert.equal(reused.memberId, member.id);
  assert.deepEqual(reused.taskKeys, ['one', 'two']);
  assert.equal(reused.avatarId, people.get(member.id).avatarId);
  assert.equal(reused.name, people.get(member.id).name);
  assert.equal(added.memberId, undefined);
  assert.notEqual(added.name, reused.name);
  assert.equal(added.avatarId, reused.avatarId, 'A second checkout does not change the role portrait');
});

test('room roster and board resolve only eligible draft members, including exact legacy CLI bindings', () => {
  const thread = { id: 'lead', roomId: 'lead', botPresetId: 'review', engineId: 'codex', model: 'fast' };
  const members = [{ id: 'old', engineId: 'codex', model: 'fast', botPresetId: '', isolation: 'workspace' }];
  const people = teamParticipants(thread, members, bots, engines);
  const proposal = [
    { key: 'empty' },
    { key: 'manager', assigneeName: '审查员' },
    { key: 'remote', botPresetId: 'remote' },
    { key: 'removed', botPresetId: 'deleted', engineId: 'codex' },
    { key: 'engine', engineId: 'pi-studio' },
    { key: 'model', engineId: 'codex', model: 'other' },
    { key: 'checkout', engineId: 'codex', isolation: 'worktree' },
    { key: 'old', engineId: 'codex' },
    { key: 'edit', botPresetId: 'dev' },
    { key: 'verify', assigneeName: '前端开发' },
  ].map(node => ({ ...node, title: node.key }));
  const visible = visibleDraftMembers(proposal, bots, thread, members, people, engines);
  assert.deepEqual(visible.map(row => row.taskKeys), [['old'], ['edit', 'verify']]);
  assert.equal(visible[0].memberId, 'old');
  assert.equal(visible[0].name, people.get('old').name);
  assert.equal(visible[1].name, '前端开发');
  const { lanes } = projectThreadTasks({ thread, members, bots, proposal });
  assert.equal(lanes.todo.length, proposal.length);
  assert.deepEqual(lanes.todo.filter(t => !t.attention).map(t => t.proposalKey), visible.flatMap(row => row.taskKeys));
  for (const task of lanes.todo.filter(t => t.attention)) {
    assert.equal(task.assignee, '待指定执行者');
    assert.equal(task.engineId, '');
  }
  const legacy = visibleDraftMembers(proposal, bots, { ...thread, roomId: '' }, [], new Map(), engines);
  assert.equal(legacy.length, proposal.length, 'Non-room plans keep their original executor choices');
});
