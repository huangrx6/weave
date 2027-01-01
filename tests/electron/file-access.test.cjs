const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function loadResolver(project) {
  const calls = [];
  const filename = path.join(__dirname, '../../electron/main/domains/workspace/ipc.cjs');
  const loadDependency = createRequire(filename);
  const source = fs.readFileSync(filename, 'utf8');
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module,
    exports: module.exports,
    process,
    Buffer,
    require: (name) => {
      if (name === 'electron') {
        return {
          app: { getFileIcon: async () => ({ toDataURL: () => '' }) },
          BrowserWindow: class {},
          dialog: {},
          ipcMain: { handle: () => {} },
          shell: {},
        };
      }
      if (name === '../../core/studio-db.cjs') {
        return {
          getStudioDatabase: () => ({
            upsertWorkspace: () => {},
            // Only this workspace is open; anything else must be refused as a root.
            getWorkspace: (cwd) => (cwd === (project || '/workspace') ? { cwd } : undefined),
          }),
        };
      }
      if (name === '../../core/state.cjs') return { getWindow: () => undefined, DEFAULT_CWD: '/default-cwd' };
      if (name === './workspace.cjs') {
        return {
          workspaceFile: (cwd, requested) => {
            calls.push({ source: 'workspace', cwd, requested });
            return '/resolved/workspace';
          },
          searchWorkspaceFiles: async () => ({ files: [] }),
          listDirectory: () => ({ entries: [] }),
          readFileText: () => ({ text: '' }),
          readFilePreview: () => ({ kind: 'text', text: '' }),
        };
      }
      if (name === './file-preview.cjs') {
        return { readFilePreview: () => ({ kind: 'text', text: '' }), readFilePreviewAt: () => ({ kind: 'text', text: '' }) };
      }
      if (name === './file-target.cjs') {
        if (project) return loadDependency(name);
        const external = (requested, { cwd } = {}) => {
          calls.push({ source: 'external', cwd, requested });
          return '/resolved/external';
        };
        return {
          resolveUserTarget: external,
          resolveUserEntry: external,
          inspectUserEntry: (requested, { cwd } = {}) => {
            calls.push({ source: 'inspect', cwd, requested });
            return requested.startsWith('/real/') ? { target: requested, kind: 'directory' } : null;
          },
        };
      }
      if (name === '../conversation/index.cjs') {
        return {
          resolveAttachmentFile: (requested) => {
            calls.push({ source: 'attachment', requested });
            return '/resolved/attachment';
          },
          resolveTurnDiffAbsoluteFile: ({ sessionId, path: requested }) => {
            calls.push({ source: 'diff', sessionId, requested });
            return '/resolved/diff';
          },
        };
      }
      if (name === '../../core/external-url.cjs') return { normalizeExternalHttpUrl: (url) => url };
      if (name === './mac-apps.cjs') return {};
      return loadDependency(name);
    },
  }, { filename });
  return { ...module.exports, calls };
}

test('file operations route workspace, attachment, turn-diff, and external paths through their own guards', () => {
  const { resolveFileRequest, calls } = loadResolver();

  assert.equal(
    resolveFileRequest({ cwd: '/workspace', path: 'src/app.ts' }),
    '/resolved/workspace',
  );
  assert.equal(
    resolveFileRequest({ path: '/app/attachments/a.txt', source: 'attachment' }),
    '/resolved/attachment',
  );
  assert.equal(
    resolveFileRequest({
      path: '/workspace/changed.ts',
      source: 'diff',
      sessionId: 'session-a',
    }),
    '/resolved/diff',
  );
  assert.equal(
    resolveFileRequest({ path: '~/Downloads/report.xlsx', source: 'external', cwd: '/workspace' }),
    '/resolved/external',
  );
  assert.throws(
    () => resolveFileRequest({ path: '/tmp/file', source: 'guess' }),
    /文件来源无效/,
  );
  // An unopened root would turn the same channel into a general file reader.
  for (const cwd of ['/', '/tmp', '', undefined, 'relative/path']) {
    assert.throws(
      () => resolveFileRequest({ cwd, path: 'etc/hosts' }),
      /请选择已打开的工作区/,
      `expected workspace source to reject cwd ${String(cwd)}`,
    );
  }
  assert.deepEqual(calls, [
    { source: 'workspace', cwd: '/workspace', requested: 'src/app.ts' },
    { source: 'attachment', requested: '/app/attachments/a.txt' },
    {
      source: 'diff',
      sessionId: 'session-a',
      requested: '/workspace/changed.ts',
    },
    {
      source: 'external',
      cwd: '/workspace',
      requested: '~/Downloads/report.xlsx',
    },
  ]);
});

test('path candidates are inspected in input order and reject oversized or malformed batches', () => {
  const { inspectPathCandidates, calls } = loadResolver();
  // Objects built inside the vm context carry a foreign Object.prototype; normalise before comparing.
  assert.deepEqual(
    JSON.parse(JSON.stringify(inspectPathCandidates({ cwd: '/workspace', paths: ['/real/dir/', '/eval', 'docs/PLAN.md'] }))),
    [{ exists: true, kind: 'directory' }, { exists: false }, { exists: false }],
  );
  assert.deepEqual(calls.map(call => call.requested), ['/real/dir/', '/eval', 'docs/PLAN.md']);
  assert.throws(() => inspectPathCandidates({ paths: new Array(65).fill('/x') }), /无效的路径列表/);
  assert.throws(() => inspectPathCandidates({ paths: ['/x', 42] }), /无效的路径列表/);
  assert.throws(() => inspectPathCandidates({ paths: ['/x', ''] }), /无效的路径列表/);
  assert.throws(() => inspectPathCandidates({}), /无效的路径列表/);
});

test('Markdown resolves only unique path segments and never guesses between same-name files or directories', async t => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'weave-paths-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, 'project');
  for (const file of [
    'App.tsx', 'web/App.tsx', 'electron/preload/index.cjs', 'electron/other-preload/index.cjs',
    'web/remote-hosts/ui.ts', 'electron/remote-hosts/ipc.cjs', 'lib/auth.json',
    'node_modules/lib/dependency.ts', '.cache/cached.ts', 'src/only.ts',
  ]) {
    const target = path.join(cwd, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, '');
  }
  fs.writeFileSync(path.join(root, 'outside.ts'), '');
  if (process.platform !== 'win32') fs.symlinkSync(root, path.join(cwd, 'link'));
  const { inspectPathCandidates } = loadResolver(cwd);
  const inspect = async payload => JSON.parse(JSON.stringify(await inspectPathCandidates(payload)));
  const miss = { exists: false };
  assert.deepEqual(await inspect({ cwd, paths: ['only.ts'] }), [miss]);
  assert.deepEqual(await inspect({ cwd: root, paths: ['only.ts'], matchSuffix: true }), [miss]);
  const paths = ['App.tsx', 'preload/index.cjs', 'remote-hosts/', 'only.ts', 'electron/preload/index.cjs'];
  const found = await inspect({ cwd, paths, matchSuffix: true });
  assert.deepEqual(found, [
    { exists: true, kind: 'file' },
    { exists: true, kind: 'file', matchedPath: 'electron/preload/index.cjs' },
    miss,
    { exists: true, kind: 'file', matchedPath: 'src/only.ts' },
    { exists: true, kind: 'file' },
  ]);
  const invalid = ['index.cjs', 'load/index.cjs', './only.ts', '../only.ts', 'wrong/only.ts', 'only.ts/', 'auth.json',
    'dependency.ts', 'cached.ts', 'outside.ts', 'missing.ts', path.join(cwd, 'only.ts')];
  assert.deepEqual(await inspect({ cwd, paths: invalid, matchSuffix: true }), invalid.map(() => miss));
  fs.unlinkSync(path.join(cwd, 'src/only.ts'));
  assert.deepEqual(await inspect({ cwd, paths: ['only.ts'], matchSuffix: true }), [miss]);
});

test('installed skill directories inside Studio skill roots are allowed for read-only inspection', () => {
  const os = require('node:os');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-skill-access-'));
  const prevUserData = process.env.PI_STUDIO_USER_DATA;
  process.env.PI_STUDIO_USER_DATA = tmpRoot;
  try {
    const validSkillDir = path.join(tmpRoot, 'skills', 'arch-backend-craft');
    const nonSkillDir = path.join(tmpRoot, 'skills', 'empty-folder');
    const dataDir = path.join(tmpRoot, 'data', 'secrets');
    fs.mkdirSync(validSkillDir, { recursive: true });
    fs.mkdirSync(nonSkillDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(validSkillDir, 'SKILL.md'), '---\nname: arch-backend-craft\n---\n');

    const { resolveFileRequest } = loadResolver();
    assert.equal(resolveFileRequest({ cwd: validSkillDir, path: 'SKILL.md' }), '/resolved/workspace');
    assert.throws(() => resolveFileRequest({ cwd: nonSkillDir, path: 'README.md' }), /请选择已打开的工作区/);
    assert.throws(() => resolveFileRequest({ cwd: dataDir, path: 'db.sqlite' }), /请选择已打开的工作区/);
  } finally {
    if (prevUserData === undefined) delete process.env.PI_STUDIO_USER_DATA;
    else process.env.PI_STUDIO_USER_DATA = prevUserData;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
