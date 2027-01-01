import test from 'node:test';
import assert from 'node:assert/strict';
import { filterSidebarWorkspaces } from '../../web/src/shell/sidebar/sidebar-filter.ts';

const workspaces = [
  { name: 'Studio', cwd: '/projects/studio', sessionCount: 101, sessions: [
    ...Array.from({ length: 100 }, (_, index) => ({ id: `s${index}`, title: `历史任务 ${index}`, pinned: index === 19, running: index === 42 })),
    { id: 'archived', title: '只在归档中', archived: true, running: true, pinned: true },
  ] },
  { name: 'Library', cwd: '/projects/library', sessionCount: 1, sessions: [{ id: 'other', title: '检查依赖', pinned: true, running: true }] },
  { name: 'Empty', cwd: '/projects/empty', sessions: [] },
];

test('title search narrows a large workspace to matching sessions without changing source order or metadata', () => {
  const original = structuredClone(workspaces);
  const filtered = filterSidebarWorkspaces(workspaces, '  历史任务 42  ', 'all');
  assert.equal(filtered.length, 1);
  assert.deepEqual(filtered[0].sessions.map(session => session.id), ['s42']);
  assert.equal(filtered[0].sessionCount, 101);
  assert.equal(filtered[0].sessions[0], workspaces[0].sessions[42]);
  assert.deepEqual(workspaces, original);
});

test('workspace name and path match all eligible sessions; status filters intersect with text search', () => {
  assert.equal(filterSidebarWorkspaces(workspaces, 'STUDIO', 'all')[0].sessions.length, 100);
  assert.deepEqual(filterSidebarWorkspaces(workspaces, '/PROJECTS/STUDIO', 'running')[0].sessions.map(session => session.id), ['s42']);
  assert.deepEqual(filterSidebarWorkspaces(workspaces, '', 'pinned').flatMap(item => item.sessions.map(session => session.id)), ['s19', 'other']);
  assert.deepEqual(filterSidebarWorkspaces(workspaces, '历史任务 19', 'running'), []);
});

test('archived titles cannot create matches and empty workspaces only survive unfiltered or workspace-name searches', () => {
  assert.deepEqual(filterSidebarWorkspaces(workspaces, '只在归档中', 'all'), []);
  assert.equal(filterSidebarWorkspaces(workspaces, '', 'all').length, 3);
  assert.equal(filterSidebarWorkspaces(workspaces, 'empty', 'all').length, 1);
  assert.deepEqual(filterSidebarWorkspaces(workspaces, 'empty', 'running'), []);
  assert.deepEqual(filterSidebarWorkspaces([], '', 'all'), []);
});

test('linked worktrees share a project expansion key and retain their own execution paths', async () => {
  const { sidebarProjectKey } = await import('../../web/src/shell/sidebar/sidebar-projects.ts');
  const main = { cwd: '/repo', name: '设计工具', worktree: { projectRoot: '/repo', branch: 'dev', main: true }, sessions: [] };
  const other = { cwd: '/w/fix', name: 'fix', worktree: { projectRoot: '/repo', branch: 'feat/search', main: false },
    sessions: [{ title: '按钮对齐' }, { title: '检查构建' }] };
  const workspaceKey = item => sidebarProjectKey(item.worktree.projectRoot);
  assert.equal(workspaceKey(main), 'project:/repo');
  assert.equal(workspaceKey(other), workspaceKey(main));
  assert.deepEqual(filterSidebarWorkspaces([main, other], 'feat/search', 'all').map(item => item.cwd), ['/w/fix']);
  const [match] = filterSidebarWorkspaces([main, other], '按钮', 'all');
  assert.equal(match.cwd, '/w/fix');
  assert.equal(workspaceKey(match), workspaceKey(main));
  assert.deepEqual(match.sessions, [{ title: '按钮对齐' }]);
});

test('team rooms do not appear or match in the conversations sidebar filter', () => {
  const group = { cwd: '/project', name: 'project', sessions: [], rooms: [{ id: '1', name: '设计评审' }, { id: '2', name: '开发' }] };
  assert.deepEqual(filterSidebarWorkspaces([group], '评审', 'all'), []);
  assert.deepEqual(filterSidebarWorkspaces([group], '', 'running'), []);
  assert.deepEqual(filterSidebarWorkspaces([group], '', 'pinned'), []);
});
