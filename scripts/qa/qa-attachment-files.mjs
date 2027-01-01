// Exercise Save As over the real desktop bridge using isolated local files.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

await mkdir('.qa', { recursive: true });
const root = await mkdtemp(path.resolve('.qa/attachment-files-'));
const cwd = path.join(root, 'workspace');
const profile = path.join(root, 'profile');
const saved = path.join(root, 'saved');
let app, chooser;
try {
  for (const dir of [cwd, profile, saved]) await mkdir(dir);
  const bytes = Buffer.from([0, 1, 255, 0, 128, 9, 13, 10]);
  const movable = path.join(cwd, '副本.bin');
  await writeFile(path.join(cwd, '数据.bin'), bytes);
  await writeFile(movable, 'moved');
  await writeFile(path.join(cwd, '.env'), 'protected');
  const desktop = await launchTestDesktop(cwd, profile, 1120, 760, { extraArgs: ['--weave-qa-hidden'] });
  app = desktop.app;
  const { page } = desktop;
  const local = name => ({ source: 'workspace', cwd, path: name, name });
  const uploaded = await page.evaluate(data => window.piApi.saveUpload({
    sessionId: 'draft', name: '附件.bin', data,
  }), bytes.toString('base64'));
  const attachment = { source: 'attachment', path: uploaded.path, name: uploaded.name };

  // Override the choice only in this test's main process, never in a live profile.
  chooser = await app.evaluateHandle(({ dialog }, { expected, movable }) => {
    if (process.env.PI_STUDIO_USER_DATA !== expected) throw new Error('Expected isolated profile');
    const original = dialog.showSaveDialog;
    const state = { calls: [], next: null, restore: () => { dialog.showSaveDialog = original; } };
    dialog.showSaveDialog = async (_owner, options) => {
      state.calls.push(options.defaultPath);
      const filePath = state.next;
      state.next = null;
      if (state.moveSource) {
        state.moveSource = false;
        process.getBuiltinModule('node:fs').renameSync(movable, movable + '.moved');
      }
      return filePath ? { canceled: false, filePath } : { canceled: true };
    };
    return state;
  }, { expected: profile, movable });
  const save = async (payload, target = null) => {
    await chooser.evaluate((state, file) => { state.next = file; }, target);
    return page.evaluate(request => window.piApi.saveFileAs(request), payload);
  };
  const doc = local('数据.bin');
  const target = path.join(saved, 'copy.bin');
  const uploadTarget = path.join(saved, 'upload.bin');
  await writeFile(target, 'original');
  assert.equal((await save(doc, target)).canceled, false);
  assert.deepEqual(await readFile(target), bytes);
  assert.equal((await save(attachment, uploadTarget)).canceled, false);
  assert.deepEqual(await readFile(uploadTarget), bytes);
  assert.equal((await save(doc)).canceled, true);
  await assert.rejects(save(doc, path.join(cwd, doc.name)), /不同的保存位置/);
  // Losing the source during confirmation must not truncate an existing target.
  await chooser.evaluate(state => { state.moveSource = true; });
  await assert.rejects(save(local('副本.bin'), target));
  assert.equal(await readFile(movable + '.moved', 'utf8'), 'moved');
  const denied = [local('../saved/copy.bin'), local('.env'), local('.'), { ...doc, cwd: saved, path: target },
    { source: 'attachment', path: target }, { source: 'external', path: target }];
  if (process.platform !== 'win32') {
    await symlink(target, path.join(cwd, 'outside.bin'));
    denied.push(local('outside.bin'));
  }
  for (const request of denied) await assert.rejects(save(request));
  assert.deepEqual(await chooser.evaluate(state => state.calls), [doc.name, attachment.name, doc.name, doc.name, '副本.bin']);
  assert.deepEqual(await readFile(target), bytes);
  assert.deepEqual(await readFile(path.join(cwd, doc.name)), bytes);
  assert.deepEqual((await readdir(saved)).sort(), ['copy.bin', 'upload.bin']);
  console.log(JSON.stringify({ save: 'ok', cancellation: 'ok', access: 'ok', missingSource: 'ok' }));
} finally {
  await chooser?.evaluate(state => state.restore()).catch(() => {});
  await app?.close().catch(() => {});
  await rm(root, { recursive: true, force: true });
}
