import assert from 'node:assert/strict';
import test from 'node:test';
import { branchNameProblem, worktreeFolderProblem } from '../../web/src/features/git/git-names.ts';

test('branch prompts distinguish existing local branches from remote refs', () => {
  const refs = [{ name: 'main' }, { name: 'origin/main', remote: true }];
  assert.match(branchNameProblem('main', refs), /同名/);
  for (const name of ['', 'origin/main', 'feature/界面-1', 'fix/review.v2']) {
    assert.equal(branchNameProblem(name, refs), '', name);
  }
});

test('branch prompts catch invalid ref syntax before invoking git', () => {
  for (const name of ['HEAD', '-x', '.bad', 'ab..cd', 'trail.', 'a/.b', 'a//b', '/b', 'a/', 'a b',
    'a.lock/b', 'a@{1}', 'a~2', 'a^', 'a:b', 'a?b', 'a*b', 'a[b', 'a\\b', 'a\nb', 'a'.repeat(1025)]) {
    assert.ok(branchNameProblem(name, []), name);
  }
});

test('worktree folder validation accepts one directory name and catches reserved names', () => {
  for (const name of ['', 'repo-v2', '项目 1', 'a.b', '.review', 'auxiliary']) {
    assert.equal(worktreeFolderProblem(name), '', name);
  }
  for (const name of ['.', '..', 'x.', 'bad/name', 'd:\\repo', 'CON', 'lpt1.log', 'nul', 'x|y', 'a?b']) {
    assert.ok(worktreeFolderProblem(name), name);
  }
});
