import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectRecordLabel, projectContentsLabel } from '../../web/src/shell/spatial/boards.ts';
import {
  boardTabIndex, threadDestination, readSpatialRoute, SPATIAL_NAV_STORAGE_KEY, threadForRoute, writeSpatialRoute,
} from '../../web/src/shell/spatial/spatial-types.ts';
import { NAVIGATION_STORAGE_KEY } from '../../web/src/shell/layout/navigation-persistence.ts';

test('history shortcuts never activate a workspace tab, even with no history left', () => {
  for (const key of ['ArrowLeft', 'ArrowRight']) {
    for (const flag of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey', 'defaultPrevented', 'isComposing']) {
      assert.equal(boardTabIndex({ key, [flag]: true }, 1, 4), null, flag + ' ' + key);
    }
    assert.equal(boardTabIndex({ key, altKey: true, defaultPrevented: true }, 1, 4), null);
  }
  assert.equal(boardTabIndex({ key: 'ArrowLeft' }, 0, 4), 3);
  assert.equal(boardTabIndex({ key: 'ArrowRight' }, 3, 4), 0);
  assert.equal(boardTabIndex({ key: 'ArrowUp' }, 1, 4), 0);
  assert.equal(boardTabIndex({ key: 'ArrowDown' }, 1, 4), 2);
  assert.equal(boardTabIndex({ key: 'Home' }, 2, 4), 0);
  assert.equal(boardTabIndex({ key: 'End' }, 0, 4), 3);
});

test('room, group, legacy and remote histories have distinct names even with identical titles', () => {
  const base = { workspace: '/w', title: '检索', kind: 'standalone' };
  const roots = [
    { ...base, id: 'room', roomId: 'room' },
    { ...base, id: 'standalone' },
    { ...base, id: 'plan', kind: 'orchestrator', groupReview: true },
    { ...base, id: 'auto', kind: 'orchestrator', autoAdvance: true },
    { ...base, id: 'remote', executionHostId: 'other' },
  ];
  assert.deepEqual(roots.map(projectRecordLabel), ['工作空间', '对话', '计划组', '协作组', '远程执行']);
  assert.equal(projectContentsLabel(roots), '1 个工作空间 · 1 个对话 · 3 条其他记录');
  const member = { ...base, id: 'worker', parentThreadId: 'room', roomId: 'room' };
  const route = { level: 'board', tab: 'chat', cwd: '/w', threadId: 'worker' };
  assert.equal(threadForRoute({ ...route, cwd: '/other' }, [member, ...roots]), undefined);
  assert.deepEqual(threadDestination(route, [member, ...roots]), { ...route, threadId: 'room' });
  const project = { level: 'project', cwd: '/w' };
  assert.deepEqual(threadDestination(route, [{ ...member, roomId: 'wrong' }, ...roots]), project);
  assert.deepEqual(threadDestination(route, [{ ...member, parentThreadId: 'standalone' }, ...roots]), project);
});

test('retired launch restores its own gallery once and newer spatial navigation takes precedence', t => {
  const old = globalThis.window;
  t.after(() => { if (old) globalThis.window = old; else delete globalThis.window; });
  const store = new Map();
  globalThis.window = { localStorage: {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
  } };
  const legacy = teamRoute => store.set(NAVIGATION_STORAGE_KEY, JSON.stringify({ section: 'team', teamRoute }));
  legacy({ view: 'new', cwd: '/w', prompt: 'never replay' });
  assert.deepEqual(readSpatialRoute(), { level: 'project', cwd: '/w', createRoom: true });
  writeSpatialRoute(readSpatialRoute());
  assert.deepEqual(readSpatialRoute(), { level: 'project', cwd: '/w' });
  legacy({ view: 'thread', cwd: '/w', threadId: 't', tab: 'diff' });
  assert.deepEqual(readSpatialRoute(), { level: 'project', cwd: '/w' });
  store.delete(SPATIAL_NAV_STORAGE_KEY);
  assert.deepEqual(readSpatialRoute(), { level: 'board', cwd: '/w', threadId: 't', tab: 'diff' });
});
