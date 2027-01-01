import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bindSave, closeTab, discardDraft, documentKey, localPath, onStudioSave, openTab, restoreTabs, saveAllStudioDrafts,
  saveDraft, studioDirty, studioOwner, updateDraft,
} from '../../web/src/features/dev-studio/editor-workspace.ts';
import {
  changeStats, patchesByPath, verifiedChanges,
} from '../../web/src/features/dev-studio/editor-changes.ts';
import { documentDrafts } from '../../web/src/shell/session/session-file.ts';

const source = text => ({ kind: 'text', size: text.length, text, path: 'main.ts', name: 'main.ts', mimeType: 'text/plain' });
const change = path => ({ path, status: 'modified', binary: false, added: 4, removed: 2 });

test('preview replaces one unpinned tab while pinning and closing preserve the active file', () => {
  const initial = restoreTabs('preview', null);
  const src = openTab(initial, 'app.ts');
  const preview = openTab(src, 'api.ts', true);
  const replaced = openTab(preview, 'client.ts', true);
  assert.deepEqual(replaced.paths, ['app.ts', 'client.ts']);
  const pinned = openTab(replaced, 'client.ts', false);
  assert.equal(pinned.preview, undefined);
  const next = openTab(pinned, 'index.ts', true);
  assert.deepEqual(next.paths, ['app.ts', 'client.ts', 'index.ts']);
  assert.equal(closeTab(next, 'index.ts').active, 'client.ts');
  assert.equal(closeTab(next, 'app.ts').active, 'index.ts');
});

test('restoring a layout rejects paths outside the workspace and keeps dirty files pinned', () => {
  const cwd = '/project';
  const owner = studioOwner(cwd, 'main');
  for (const path of ['', '/absolute', '../other', 'folder/../x', 'folder\\..\\x', 'C:/src', 'x\0y', '/', 42]) {
    assert.equal(localPath(path), false, path);
  }
  updateDraft(owner, cwd, 'src/new.py', source('A'), 'B');
  const tabs = restoreTabs(owner, JSON.stringify({ paths: ['a.js', 'a.js', '/tmp/a'], active: '/tmp/a', preview: 'src/new.py' }));
  assert.deepEqual(tabs.paths, ['a.js', 'src/new.py']);
  assert.equal(tabs.active, 'a.js');
  assert.equal(tabs.preview, undefined);
  assert.deepEqual(restoreTabs(owner, '{bad').paths, ['src/new.py']);
  discardDraft(owner, cwd, 'src/new.py');
});

test('save checks the original disk content, preserves a conflicted draft and isolates scope and worktree', async () => {
  const cwd = '/project', path = 'main.ts';
  const owner = studioOwner(cwd, 'feature');
  const key = documentKey(owner, cwd, path);
  updateDraft(owner, cwd, path, source('old'), 'first');
  updateDraft(owner, cwd, path, source('other edit'), 'second');
  assert.deepEqual(documentDrafts.inWorkspace(owner, cwd), [{ path, text: 'second' }]);
  assert.deepEqual(studioDirty(studioOwner('/other-worktree', 'feature')), []);
  assert.deepEqual(studioDirty(studioOwner(cwd, 'main')), []);
  const events = [];
  const stop = onStudioSave(key => events.push(key));
  const unbind = bindSave(key, async (value, expected) => {
    assert.equal(expected, 'old');
    assert.equal(value, 'second');
    throw new Error('conflict');
  });
  await assert.rejects(saveAllStudioDrafts(cwd, 'feature'), /conflict/);
  assert.equal(documentDrafts.get(key).text, 'second');
  assert.deepEqual(studioDirty(owner), [path]);
  assert.deepEqual(events, []);
  unbind();
  const success = bindSave(key, async () => {});
  await saveAllStudioDrafts(cwd, 'feature');
  assert.deepEqual(studioDirty(owner), []);
  assert.equal(documentDrafts.get(key), undefined);
  assert.deepEqual(events, [owner]);
  stop();
  success();
});

test('a concurrent keystroke survives saving, including undo to the original content', async () => {
  const cwd = '/worktree', path = 'main.ts', owner = studioOwner(cwd);
  const key = documentKey(owner, cwd, path);
  const file = source('old');
  updateDraft(owner, cwd, path, file, 'new');
  const gate = Promise.withResolvers();
  const unbind = bindSave(key, async () => gate.promise);
  const save = saveDraft(owner, cwd, path);
  assert.equal(save, saveDraft(owner, cwd, path));
  assert.throws(() => discardDraft(owner, cwd, path), /正在保存/);
  updateDraft(owner, cwd, path, file, 'old');
  gate.resolve();
  await assert.rejects(save, /再次保存/);
  assert.equal(documentDrafts.get(key).text, 'old');
  assert.equal(documentDrafts.get(key).base.text, 'new');
  unbind();
  discardDraft(owner, cwd, path);
});

test('saving a partial file is blocked without a disk write', async () => {
  const cwd = '/large', path = 'main.ts', owner = studioOwner(cwd);
  updateDraft(owner, cwd, path, { ...source('old'), truncated: true }, 'new');
  await assert.rejects(saveDraft(owner, cwd, path), /不完整/);
  assert.deepEqual(studioDirty(owner), [path]);
  discardDraft(owner, cwd, path);
});

const patch = [
  'diff --git a/lib/total price.ts b/lib/total price.ts',
  '--- a/lib/total price.ts',
  '+++ b/lib/total price.ts',
  '@@ -2,3 +2,4 @@ export function total(n) {',
  '   const value = n;',
  '-  return n;',
  '+  if (value < 0) return 0;',
  '+  return value;',
  ' }',
].join('\n');
const block = ['  const value = n;', '  if (value < 0) return 0;', '  return value;', '}'].join('\n');
const original = 'export function total(n) {\n' + block;

test('editor matches a complete post-image, moves with uniquely relocated context, and never guesses ambiguous anchors', () => {
  assert.equal(patchesByPath(patch).get('lib/total price.ts'), patch);
  const exact = verifiedChanges(patch, original);
  assert.deepEqual(exact, [{ start: 3, end: 4 }]);
  const moved = verifiedChanges(patch, ('// Shifted\n' + original).replaceAll('\n', '\r\n'));
  assert.deepEqual(moved, [{ start: 4, end: 5 }]);
  for (const stale of ['', original + '\n' + block, original.replace('value = n', 'value = 0')]) {
    assert.deepEqual(verifiedChanges(patch, stale), []);
  }
  assert.deepEqual(verifiedChanges(patch.replace('+2,4', '+2,7'), original), []);
  assert.deepEqual(verifiedChanges('@@ -1 +1 @@\n-old\n+// note', '// note'), [{ start: 1, end: 1 }]);
});

test('editor separates neighboring paths containing spaces and counts Git additions without headers', () => {
  const combined = patch + '\n' + patch.replaceAll('total price.ts', 'total tax.ts');
  const byFile = patchesByPath(combined);
  assert.deepEqual([...byFile.keys()], ['lib/total price.ts', 'lib/total tax.ts']);
  const file = { ...change('lib/total price.ts'), added: 0, removed: 0 };
  assert.deepEqual(changeStats(file, byFile.get(file.path)), { added: 2, removed: 1 });
  assert.equal(changeStats(file), undefined);
  assert.deepEqual(changeStats(change(file.path), patch), { added: 4, removed: 2 });
});

test('editor checks multiple hunks independently and handles the first and last lines', () => {
  const multi = '@@ -1 +1 @@\n-old\n+first()\n@@ -3 +3 @@\n-old\n+last()\n\\ No newline at end of file';
  assert.deepEqual(verifiedChanges(multi, 'first()\nx\nlast()'), [{ start: 1, end: 1 }, { start: 3, end: 3 }]);
  assert.deepEqual(verifiedChanges(multi, 'changed()\nx\nlast()'), [{ start: 3, end: 3 }]);
});
