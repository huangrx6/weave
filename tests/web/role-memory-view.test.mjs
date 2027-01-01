import assert from 'node:assert/strict';
import test from 'node:test';
import {
  filterMemories, projectFilters, referencedMemories, searchMemories, searchSpaces,
} from '../../web/src/features/team/role-memory-view.ts';

const active = { id: 'a', project: 'demo', projectKey: '1acbee', text: '运行 pnpm dev', revision: 2, status: 'active' };
const pending = { ...active, id: 'b', status: 'pending' };
const shared = { ...active, id: 'c', projectKey: '2bcdef', shared: true, readOnly: true };
const items = [active, pending, shared];

test('memory references keep the exact order and revision, without recovering forgotten or changed records', () => {
  assert.deepEqual(referencedMemories(items, ['c', 'a'], [2, 2]), [shared, active]);
  assert.deepEqual(referencedMemories(items, ['forgotten', 'a', 'c', 'b'], [1, 1, 2, 2]), [shared]);
  assert.deepEqual(referencedMemories(items, ['a'], []), []);
});

test('an unversioned selection only opens suggestions that are still awaiting review', () => {
  assert.deepEqual(referencedMemories(items, ['a', 'b', 'c']), [pending]);
  assert.deepEqual(referencedMemories([{ ...pending, status: 'active' }], ['b']), []);
});

test('a repeated project label never combines different projects in the role library', () => {
  const choices = projectFilters(items);
  assert.equal(choices.length, 2);
  assert.notEqual(choices[0].label, choices[1].label);
  assert.deepEqual(filterMemories(items, active.projectKey), { project: [active], team: [], pending: [pending] });
  assert.deepEqual(filterMemories(items, shared.projectKey), { project: [], team: [shared], pending: [] });
  assert.deepEqual(filterMemories(items, ''), { project: [active], team: [shared], pending: [pending] });
});

test('memory search matches the displayed content, source or project within the selected scope', () => {
  const proposal = { ...pending, text: '优先使用 Vite', sourceTitle: '构建约定' };
  const library = [active, proposal, shared];
  assert.deepEqual(searchMemories(library, '  '), library);
  assert.deepEqual(searchMemories(library, ' Demo '), library);
  assert.deepEqual(searchMemories(library, 'PNPM'), [active, shared]);
  assert.deepEqual(searchMemories(library, '构建'), [proposal]);
  assert.deepEqual(searchMemories(library, '手动添加'), [active]);
  assert.deepEqual(searchMemories(library, '团队提供'), [shared]);
  assert.deepEqual(filterMemories(searchMemories(library, 'PNPM'), active.projectKey), { project: [active], team: [], pending: [] });
});

test('pending changes to shared facts stay in review and never enter either published category', () => {
  const change = { ...pending, shared: true, replaces: shared.id };
  const owned = { ...shared, id: 'mine', readOnly: false };
  assert.deepEqual(filterMemories([active, change, shared, owned], ''), {
    project: [active], team: [shared, owned], pending: [change],
  });
});

test('workspace-only projects are filterable and task search preserves separate rooms in the same project', () => {
  const task = { id: 'task', title: '整理 Vite 配置', state: '进行中' };
  const room = { roomId: 'first', project: 'demo', projectKey: 'third', title: '对话', state: '处理中',
    tasks: [task, { id: 'second', title: '发布', state: '未开始' }] };
  const spaces = [room, { ...room, roomId: 'second', tasks: [] }];
  const choices = projectFilters([...items, ...spaces]);
  assert.equal(choices.length, 3);
  assert.equal(new Set(choices.map(option => option.label)).size, 3);
  assert.deepEqual(searchSpaces(spaces, '  VITE '), [{ ...room, tasks: [task] }]);
  assert.deepEqual(searchSpaces(spaces, '进行中'), [{ ...room, tasks: [task] }]);
  assert.deepEqual(searchSpaces(spaces, '已删除'), []);
  assert.deepEqual(searchSpaces(spaces, '对话'), spaces);
  assert.equal(room.tasks.length, 2);
});

test('search cannot reveal withheld text, other roles’ sources or changed reference revisions', () => {
  assert.deepEqual(searchMemories([{ ...active, redacted: true }], 'pnpm'), []);
  assert.deepEqual(searchMemories([{ ...shared, sourceTitle: '隐藏的来源' }], '来源'), []);
  assert.deepEqual(searchMemories(referencedMemories(items, ['a', 'c'], [1, 2]), 'dev'), [shared]);
  assert.deepEqual(searchMemories(referencedMemories(items, ['a', 'b']), 'dev'), [pending]);
});
