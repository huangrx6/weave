import assert from 'node:assert/strict';
import test from 'node:test';
import { splitBranchDirectory } from '../../web/src/features/git/git-branch-directory.ts';

const refs = (...names) => names.map(name => ({ name, remote: false }));

test('the status panel groups shared paths and keeps individual branches in their original order', () => {
  const items = refs('dev', 'main', 'backup/a', 'backup/b', 'backup/c', 'fix/one', 'work');
  const { branches, folders } = splitBranchDirectory(items, 'dev');
  assert.deepEqual(branches.map(b => b.name), ['dev', 'main', 'fix/one', 'work']);
  assert.deepEqual(folders, [{ path: 'backup/', children: items.slice(2, 5) }]);
  assert.equal(folders[0].children[0], items[2]);
});

test('the current branch stays visible exactly once even inside a nested directory', () => {
  const items = refs('feat/ui/current', 'main', 'feat/ui/a', 'feat/ui/b', 'feat/parser/v1');
  const root = splitBranchDirectory(items, items[0].name);
  assert.deepEqual(root.branches, items.slice(0, 2));
  const [feat] = root.folders;
  assert.deepEqual(feat.children, items.slice(2));
  const nested = splitBranchDirectory(feat.children, items[0].name, feat.path);
  assert.deepEqual(nested.branches, [items[4]]);
  assert.deepEqual(nested.folders, [{ path: 'feat/ui/', children: items.slice(2, 4) }]);
  assert.deepEqual(splitBranchDirectory(items.slice(0, 3), items[0].name).folders, []);
});

test('remote names alone never become folders and different remotes stay separate', () => {
  const items = ['origin/dev', 'origin/main', 'fork/backup/one', 'origin/backup/one', 'origin/backup/two']
    .map(name => ({ name, remote: true }));
  const { branches, folders } = splitBranchDirectory(items, 'origin/backup/one');
  assert.deepEqual(branches, items.slice(0, 3));
  assert.deepEqual(folders, [{ path: 'origin/backup/', children: items.slice(3) }]);
});
