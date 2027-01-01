import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { collectComponents } from '../../scripts/release/generate-third-party-notices.mjs';

test('release notices include later expanded pnpm subtrees and preserve each package version', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-notices-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  function dependency(name, version, license) {
    const folder = path.join(dir, `${name}-${version}`);
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ name, version, license }));
    return { path: folder, version };
  }
  const sdk = dependency('sdk', '1.0.0', 'MIT');
  fs.writeFileSync(path.join(sdk.path, 'LICENSE'), 'Copyright (c) SDK Authors  \r\n\r\n  Terms\t\r\n');
  const oldClient = dependency('client', '1.0.0', 'ISC');
  const newClient = dependency('client', '2.0.0', 'MIT');
  const components = collectComponents({
    dependencies: {
      sdk,
      client: oldClient,
      runtime: {
        ...dependency('runtime', '1.0.0', 'MIT'),
        dependencies: { sdk: { ...sdk, dependencies: { client: newClient } } },
      },
    },
    optionalDependencies: { native: dependency('native', '1.0.0', 'MIT') },
  });
  assert.equal(components.find(item => item.name === 'sdk').text, 'Copyright (c) SDK Authors\n\n  Terms');
  assert.deepEqual(components.map(({ name, version, license }) => [name, version, license]), [
    ['client', '1.0.0', 'ISC'],
    ['client', '2.0.0', 'MIT'],
    ['native', '1.0.0', 'MIT'],
    ['runtime', '1.0.0', 'MIT'],
    ['sdk', '1.0.0', 'MIT'],
  ]);
});
