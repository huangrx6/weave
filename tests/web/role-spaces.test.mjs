import assert from 'node:assert/strict';
import test from 'node:test';
import { groupRoleSpaces, matchingRoles } from '../../web/src/features/team/role-spaces.ts';

const bots = [
  { id: 'a', name: '设计师', description: '验收交互', engineId: 'codex' },
  { id: 'b', name: '设计师', title: '图标', engineId: 'pi-studio' },
  { id: 'c', name: '产品经理', engineId: 'pi-studio' },
];
const memberships = [
  { roleId: 'a', roomId: '1', title: '移动端', project: '商城' },
  { roleId: 'b', roomId: '1', title: '移动端', project: '商城' },
  { roleId: 'a', roomId: '2', title: '移动端', project: '官网' },
];
const groups = groupRoleSpaces(memberships);

test('role membership uses IDs across same-name roles and spaces and keeps activity order', () => {
  assert.deepEqual(groups.get('a'), [memberships[0], memberships[2]]);
  assert.deepEqual(groups.get('b'), [memberships[1]]);
  assert.equal(groups.has('c'), false);
});

test('directory search combines role, engine, project and workspace names', () => {
  const search = value => matchingRoles(bots, groups, value).map(bot => bot.id);
  assert.deepEqual(search('  '), ['a', 'b', 'c']);
  assert.deepEqual(search('移动端'), ['a', 'b']);
  assert.deepEqual(search(' CODEX  验收 官网 '), ['a']);
  assert.deepEqual(search('Weave 商城 图标'), ['b']);
  assert.deepEqual(search('移动端 产品'), []);
});
