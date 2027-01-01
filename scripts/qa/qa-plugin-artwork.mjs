import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { openPluginCatalog } from './fixtures/tool-panel.mjs';

// Pass a locally built marketplace directory. Only this isolated process uses it.
assert.ok(process.argv[2], 'Pass a local registry directory');
const market = path.resolve(process.argv[2]);
const { plugins } = JSON.parse(await readFile(path.join(market, 'registry.json'), 'utf8'));
assert.ok(plugins.length);
process.env.PI_STUDIO_OFFICIAL_PLUGINS = market;
const output = fileURLToPath(new URL('../../.qa/plugin-artwork/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'desktop-'));
const workspace = path.join(profile, 'workspace');

async function checkMedia(locator, file) {
  const expected = 'data:image/webp;base64,' + (await readFile(path.join(market, file))).toString('base64');
  await locator.waitFor();
  const matches = await locator.evaluate(async (img, src) => {
    await img.decode();
    return img.src === src && img.naturalWidth === 1280 && img.naturalHeight === 720;
  }, expected);
  assert.ok(matches, file);
}

let app, page;
try {
  await mkdir(workspace);
  ({ app, page } = await launchTestDesktop(workspace, profile, 1396, 872));
  await openPluginCatalog(page);
  const heading = page.locator('.catalog-spotlight h2');
  await heading.waitFor();
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    const names = new Set();
    // The catalog rotates at most five covers. Check every plugin in detail below.
    const featuredCount = Math.min(5, plugins.length);
    for (let i = 0; i < featuredCount; i++) {
      const name = await heading.innerText();
      const item = plugins.find(plugin => plugin.name === name);
      assert.ok(item, name);
      names.add(name);
      await checkMedia(page.locator('.catalog-feature-art img'), item.media.cover[theme]);
      if (featuredCount > 1) await page.getByRole('button', { name: '下一个插件' }).click();
    }
    assert.equal(names.size, featuredCount);
    for (const item of plugins) {
      await page.getByRole('button', { name: '查看插件 ' + item.name, exact: true }).click();
      const detail = page.locator('.plugin-detail-page');
      await detail.locator('.plugin-drawer-identity .plugin-detail-icon svg').waitFor();
      const img = detail.locator('.plugin-preview img');
      await checkMedia(img, item.media.preview[theme]);
      assert.equal(await img.getAttribute('alt'), item.media.alt);
      const file = path.basename(item.media.preview[theme], '.webp') + '.png';
      await detail.screenshot({ path: path.join(output, file), scale: 'css', animations: 'disabled' });
      await page.keyboard.press('Escape');
      await detail.waitFor({ state: 'hidden' });
      console.log(theme, item.name);
    }
  }
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'error.png') });
  throw error;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
