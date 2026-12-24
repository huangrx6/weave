import assert from 'node:assert/strict';
import test from 'node:test';
import { currentDiffPaths, turnFileChanges } from '../../web/src/features/team/thread-turn-changes.ts';

const cwd = '/projects/weave';
const edit = (path, options) => ({ kind: 'tool', name: 'edit', arguments: { path }, status: 'completed', ...options });
const turn = (steps, fields) => ({ kind: 'agent_turn', turnNo: 1, payload: { steps, ...fields } });

test('turn changes stay on one answer, even for parallel answers with the same turn and tool id', () => {
  const a = turn([edit('src/index.ts', { id: 't1' })], { userEventId: 'a', diffStats: { totalAdded: 900 } });
  const b = turn([edit('test/index.ts', { id: 't1' })], { userEventId: 'b' });
  assert.deepEqual(turnFileChanges(a, cwd).map(file => file.path), ['src/index.ts']);
  assert.deepEqual(turnFileChanges(b, cwd).map(file => file.path), ['test/index.ts']);
  assert.deepEqual(turnFileChanges({ ...a, kind: 'user_message' }, cwd), []);
  assert.deepEqual(turnFileChanges(turn([], { diffStats: { files: ['not-this-turn.ts'] } }), cwd), []);
});

test('only confirmed edits count, including completed operations before an interruption', () => {
  const answer = turn([
    edit('read.ts', { name: 'read' }),
    edit('shell.ts', { name: 'bash', output: 'edited shell.ts' }),
    edit('view.ts', { name: 'str_replace_editor', arguments: { command: 'view', path: 'view.ts' } }),
    edit('ambiguous.ts', { name: 'str_replace_editor' }),
    edit('pending.ts', { status: 'running' }),
    edit('failed.ts', { status: 'failed' }),
    edit('unknown.ts', { status: undefined }),
    edit('ok.ts', { status: 'success' }),
    { kind: 'text', text: '已修改 example.ts' },
  ], { stopped: true });
  assert.deepEqual(turnFileChanges(answer, cwd).map(file => file.path), ['ok.ts']);
});

test('repeated calls are counted once, separate edits are cumulative, and a trace mirror is ignored', () => {
  const patch = '@@ -4 +4,2 @@\n-old\n+new\n+extra';
  const first = edit('./src/./index.ts', { id: 'one', patch });
  const second = edit(cwd + '/src/index.ts', { id: 'two', patch: '-1 old\n+1 new' });
  const answer = turn([first, first, second, edit('test/index.ts')], { toolCalls: [first, second] });
  const [file, other] = turnFileChanges(answer, cwd);
  assert.equal(file.path, 'src/index.ts');
  assert.equal(file.edits, 2);
  assert.equal(file.patches.length, 2);
  assert.equal(file.added, 3);
  assert.equal(file.removed, 2);
  assert.equal(file.completeCounts, true);
  assert.equal(other.completeCounts, false);
  assert.equal(other.path, 'test/index.ts');
});

test('write content and clipped traces do not produce fabricated or partial totals', () => {
  const answer = turn([], { toolCalls: [
    { name: 'write', status: 'done', arguments: { file_path: 'src/a.ts', content: 'one\ntwo\nthree' } },
    edit('src/a.ts', { patch: '+four' }),
    edit('src/b.ts', { patch: '@@ -1 +1 @@\n-one\n+two\n...' }),
  ] });
  const [first, second] = turnFileChanges(answer, cwd);
  assert.equal(first.edits, 2);
  assert.equal(first.patches.length, 1);
  assert.equal(first.completeCounts, false);
  assert.equal(second.completeCounts, false);
  assert.equal(second.patches[0].truncated, true);
});

test('project paths and current diff links match exactly and never fall back to a suffix', () => {
  const answer = turn([
    edit('../outside.ts'), edit('/projects/weave-copy/a.ts'), edit('/other/a.ts'), edit('a'.repeat(400)),
    edit('src/b.ts…'), edit('https://example.com/file.ts'), edit('src\\a.ts'), edit('src/a.ts'),
  ]);
  assert.deepEqual(turnFileChanges(answer, cwd).map(file => file.path), ['src/a.ts']);
  const find = currentDiffPaths([{ path: 'other/a.ts' }, { path: 'src/b.ts', added: 290 }], cwd);
  assert.equal(find('src/a.ts'), undefined);
  assert.equal(find('src/b.ts'), 'src/b.ts');
  const root = 'D:\\Project';
  const windows = turn([edit('d:\\project\\Src\\Index.ts'), edit('src/index.ts')]);
  const files = turnFileChanges(windows, root);
  assert.equal(files.length, 1);
  assert.equal(currentDiffPaths([{ path: 'src/index.ts' }], root)(files[0].path), 'src/index.ts');
});

test('a multi-file patch keeps its per-file hunks and statistics separate', () => {
  const patch = [
    'diff --git a/old.ts b/old.ts', '--- a/old.ts', '+++ /dev/null', '@@ -1 +0,0 @@', '-old',
    'diff --git a/new.ts b/new.ts', '--- /dev/null', '+++ b/new.ts', '@@ -0,0 +1 @@', '+new',
  ].join('\n');
  const files = turnFileChanges(turn([edit(undefined, { name: 'apply_patch', patch })]), cwd);
  assert.deepEqual(files.map(({ path, added, removed }) => [path, added, removed]), [
    ['old.ts', 0, 1], ['new.ts', 1, 0],
  ]);
  assert.doesNotMatch(files[0].patches[0].patch, /new.ts/);
});

test('single-file tool arguments win over a shortened diff label', () => {
  const patch = 'diff --git a/index.ts b/index.ts\n--- a/index.ts\n+++ b/index.ts\n@@ -1 +1 @@\n-a\n+b';
  const files = turnFileChanges(turn([edit('src/index.ts', { patch })]), cwd);
  assert.deepEqual(files.map(file => file.path), ['src/index.ts']);
});

test('explicit patch operations preserve file names with spaces and ignore failed requests', () => {
  const patch = [
    '*** Begin Patch', '*** Update File: lib/index.ts', '@@', '-old', '+new',
    '*** Add File: docs/New page.md', '+a', '+b', '*** End Patch',
  ].join('\n');
  const op = edit(undefined, { name: 'apply_patch', patch });
  assert.deepEqual(turnFileChanges(turn([{ ...op, status: 'failed' }]), cwd), []);
  assert.deepEqual(turnFileChanges(turn([op]), cwd).map(({ path, added, removed }) => [path, added, removed]), [
    ['lib/index.ts', 1, 1], ['docs/New page.md', 2, 0],
  ]);
});
