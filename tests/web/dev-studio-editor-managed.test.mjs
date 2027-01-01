import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const local = createRequire(new URL('../../electron/main/domains/workspace/ipc.cjs', import.meta.url));
test('registered managed project under private storage can preview and save files without overwriting external edits', () => {
  const profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'weave-studio-managed-')));
  const original = process.env.PI_STUDIO_USER_DATA;
  process.env.PI_STUDIO_USER_DATA = profile;
  try {
    const { isProjectRoot } = local('./project-root.cjs');
    const { readFilePreview } = local('./file-preview.cjs');
    const { writeFileText, listDirectory } = local('./workspace.cjs');
    const { assertNotProtected } = local('./file-target.cjs');
    const root = path.join(profile, 'data', 'worktrees', 'project-id', 'working-tree');
    const workspace = path.join(profile, 'registered-owner');
    const database = {
      getWorkspace: cwd => cwd === workspace ? { cwd } : undefined,
      listManagedWorktrees: () => [{ workspace, path: root, status: 'active' }],
    };
    fs.mkdirSync(root, { recursive: true });
    const file = path.join(root, 'main.py');
    fs.writeFileSync(file, 'print(1)\n');
    assert.throws(() => assertNotProtected(file));
    assert.equal(isProjectRoot(root, database), true);
    assert.equal(isProjectRoot(profile, database), false);
    assert.equal(listDirectory(root, '.').entries.some(entry => entry.name === 'main.py'), true);
    const first = readFilePreview(root, 'main.py');
    assert.equal(first.text, 'print(1)\n');
    fs.writeFileSync(file, 'print(2)\n');
    assert.throws(() => writeFileText(root, 'main.py', 'print(3)\n', first.text), /文件已更新/);
    const replacement = readFilePreview(root, 'main.py');
    assert.equal(replacement.text, 'print(2)\n');
    assert.equal(writeFileText(root, 'main.py', 'print(3)\n', replacement.text).ok, true);
    assert.equal(readFilePreview(root, 'main.py').text, 'print(3)\n');
  } finally {
    if (original === undefined) delete process.env.PI_STUDIO_USER_DATA;
    else process.env.PI_STUDIO_USER_DATA = original;
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
