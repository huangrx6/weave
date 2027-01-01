const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { verifyArchive } = require('../../scripts/release/electron-builder-after-pack.cjs');

test('packaging rejects a changed ASAR payload before signing', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-archive-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  const archive = path.join(root, 'app.asar');
  fs.mkdirSync(path.join(source, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(source, 'nested', 'sample.js'), 'console.log(1)');
  const builder = createRequire(require.resolve('electron-builder/package.json'));
  const asar = createRequire(builder.resolve('app-builder-lib/package.json'))('@electron/asar');
  await asar.createPackage(source, archive);
  verifyArchive(archive);
  const bytes = fs.readFileSync(archive);
  bytes[bytes.length - 1] ^= 1;
  fs.writeFileSync(archive, bytes);
  assert.throws(() => verifyArchive(archive), /ASAR integrity mismatch.*sample\.js/);
});
