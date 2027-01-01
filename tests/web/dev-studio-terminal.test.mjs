import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addShell, dropShell, nameShell, restoreShells, shellName } from '../../web/src/features/dev-studio/studio-terminal-sessions.ts';

test('标签使用实际 Shell，同名时追加稳定序号，切换页面和关闭相邻标签后保留', () => {
  const first = restoreShells(null, true);
  let sessions = addShell(addShell(first, true), true);
  const [a, b, c] = sessions.items;
  assert.equal(shellName(a), '本地');
  sessions = nameShell(sessions, a.id, 'zsh');
  sessions = nameShell(sessions, b.id, 'zsh');
  sessions = nameShell(sessions, c.id, 'bash');
  assert.equal(nameShell(sessions, b.id, 'zsh'), sessions);
  assert.deepEqual(sessions.items.map(shellName), ['zsh', 'zsh (2)', 'bash']);
  const next = restoreShells(JSON.stringify(dropShell(sessions, a.id)), true);
  assert.deepEqual(next.items.map(shellName), ['zsh (2)', 'bash']);
  assert.equal(nameShell(next, b.id, 'zsh'), next);
});

test('标签存储不保留路径、命令或额外元数据', () => {
  const sessions = restoreShells(null, false);
  const tab = sessions.items[0];
  const updated = nameShell(sessions, tab.id, '/workspace/bin/sh -l');
  assert.equal(shellName(updated.items[0]), '本地');
  assert.ok(!JSON.stringify(updated).includes('/workspace'));
  const raw = { ...sessions, items: [{ ...tab, shell: '/bin/bash', cwd: '/workspace' }] };
  assert.deepEqual(restoreShells(JSON.stringify(raw), false), sessions);
});

test('先恢复第二个会话也保留编号，最后一个关闭后从无编号的主会话重新开始', () => {
  let pair = addShell(restoreShells(null, false), false);
  const [a, b] = pair.items;
  pair = nameShell(pair, b.id, 'zsh');
  assert.equal(shellName(pair.items[1]), 'zsh (2)');
  pair = nameShell(pair, a.id, 'zsh');
  assert.equal(shellName(pair.items[0]), 'zsh');
  const empty = dropShell(dropShell(pair, a.id), b.id);
  const fresh = restoreShells(JSON.stringify(empty), false);
  assert.equal(fresh.items.length, 1);
  assert.notEqual(fresh.selected, a.id);
  assert.equal(shellName(nameShell(fresh, fresh.selected, 'zsh').items[0]), 'zsh');
});

test('新建终端分配独立会话，关闭选中的会话不影响相邻进程或复用编号', () => {
  const first = restoreShells(null, false);
  const second = addShell(first, false);
  const third = addShell(second, false);
  assert.equal(new Set(third.items.map(item => item.id)).size, 3);
  assert.equal(third.selected, third.items[2].id);
  const closed = dropShell({ ...third, selected: second.selected }, second.selected);
  assert.equal(closed.selected, third.selected);
  assert.equal(closed.items[0].id, first.selected);
  assert.equal(dropShell(closed, first.selected).selected, third.selected);
  const next = addShell(closed, false);
  assert.deepEqual(next.items.map(item => item.number), [1, 3, 4]);
  assert.deepEqual(restoreShells(JSON.stringify(next), false), next);
});

test('对话主终端独占线程通道，其余终端可单独关闭和恢复', () => {
  const shared = restoreShells(null, true);
  const pair = addShell(shared, true);
  assert.equal(shared.selected, 'thread');
  assert.match(pair.selected, /^studio:/);
  assert.deepEqual(restoreShells(JSON.stringify(pair), true), pair);
  const onlyExtra = dropShell(pair, 'thread');
  assert.equal(onlyExtra.selected, pair.selected);
  const restored = addShell(onlyExtra, true);
  assert.equal(restored.selected, 'thread');
  assert.equal(restored.items[0].id, pair.selected);
  const empty = dropShell(onlyExtra, pair.selected);
  assert.equal(empty.items.length, 0);
  assert.equal(empty.selected, '');
});

test('损坏的记录、重复身份和对话会话不会作为项目会话重新连接', () => {
  const thread = restoreShells(null, true);
  const session = restoreShells(null, false);
  for (const raw of ['{', JSON.stringify(thread), JSON.stringify({ ...session, selected: 'missing' }),
    JSON.stringify({ ...session, items: [...session.items, ...session.items] })]) {
    const restored = restoreShells(raw, false);
    assert.equal(restored.items.length, 1);
    assert.notEqual(restored.selected, session.selected);
    assert.match(restored.selected, /^studio:/);
  }
});
