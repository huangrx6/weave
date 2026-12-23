// Offline end-to-end check against a pre-built catalog, using a throwaway
// publisher and an isolated profile. Only pass --install-local-builds for
// trusted development builds. This option runs the selected plugin code.
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

if (!process.argv[2]) throw Error('Pass the directory of a built registry and one or more plugin IDs');
const site = resolve(process.argv[2]);
const install = process.argv[3] === '--install-local-builds';
const ids = process.argv.slice(install ? 4 : 3);
assert.ok(ids.length);
const out = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(out, { recursive: true });
const root = await mkdtemp(join(out, 'registry-'));
let app;
try {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const file = join(root, 'registry.json');
  const registry = JSON.parse(await readFile(join(site, 'registry.json'), 'utf8'));
  registry.plugins = registry.plugins.filter(item => ids.includes(item.id));
  assert.equal(registry.plugins.length, ids.length);
  await mkdir(join(root, 'dist'));
  for (const item of registry.plugins) {
    for (const version of item.versions) {
      assert.match(version.download, /^dist\/[\w.+-]+\.zip$/);
      await writeFile(join(root, version.download), await readFile(join(site, version.download)));
    }
  }
  const bytes = Buffer.from(JSON.stringify(registry, null, 2) + '\n');
  await writeFile(file, bytes);
  await writeFile(file + '.sig', sign(null, bytes, privateKey));
  process.env.PI_STUDIO_OFFICIAL_PLUGINS = file;
  process.env.PI_STUDIO_OFFICIAL_PLUGINS_PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'pem' });
  const desktop = await launchTestDesktop(root, join(root, 'profile'), 1280, 800);
  app = desktop.app;
  const main = desktop.page;
  const read = () => main.evaluate(() => window.piApi.pluginMarket({ sourceId: 'official', refresh: true }));
  const snapshot = await read();
  assert.deepEqual(snapshot.errors, []);
  for (const id of ids) {
    const preview = await main.evaluate(id => window.piApi.prepareMarketPlugin({ id, sourceId: 'official' }), id);
    assert.equal(preview.registryVerified, true);
    assert.ok(preview.access.files && preview.access.network && preview.access.system);
    assert.ok(preview.access.host.length);
    const review = app.waitForEvent('window', { timeout: 12000 });
    const result = main.evaluate(token => window.piApi.installPlugin({ token }), preview.token);
    const page = await review;
    page.setDefaultTimeout(10000);
    const dialog = page.getByRole('dialog', { name: '安装预览' });
    await dialog.getByText('官方目录签名和安装包已验证').waitFor();
    const access = dialog.getByRole('region', { name: '访问声明' });
    for (const text of [preview.access.files, preview.access.network, preview.access.system, preview.access.host.join(' · ')]) {
      await access.getByText(text, { exact: true }).waitFor();
    }
    assert.equal(await access.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    await dialog.getByRole('button', { name: install ? '安装并信任' : '取消', exact: true }).click();
    const response = await result;
    if (install) {
      assert.equal(response.plugin.id, id);
      assert.equal(response.plugin.version, preview.version);
      const loaded = response.settings.extensions.find(item => item.id === 'user:' + id);
      assert.ok(loaded?.enabled && loaded.trusted && loaded.available, loaded?.blockedReason || id);
      assert.deepEqual(response.settings.extensionErrors, []);
    } else {
      assert.equal(response.cancelled, true);
    }
    console.log(id, preview.version, install ? 'verified and installed' : 'verified and reviewed');
  }
  await writeFile(file, Buffer.concat([bytes, Buffer.from(' ')]));
  assert.match((await read()).errors[0].message, /签名验证失败/);
  await assert.rejects(main.evaluate(id => window.piApi.prepareMarketPlugin({ id, sourceId: 'official' }), ids[0]));
  console.log('Modified catalog rejected');
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
