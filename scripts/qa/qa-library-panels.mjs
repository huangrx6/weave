/** Pass the asset-library and notes-library package directories. Set WEAVE_QA_CAPTURES
 * to a subdirectory name under .qa to retain local comparison screenshots. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { openPluginCatalog, waitForPluginView } from './fixtures/tool-panel.mjs';

const assetsPackage = await realpath(process.argv[2]);
const notesPackage = await realpath(process.argv[3]);
const root = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(root, { recursive: true });
const dir = await mkdtemp(root + 'review-libraries-');
let app, page;
try {
  ({ app, page } = await launchTestDesktop(dir, dir + '/profile', 1360, 850));
  await page.evaluate(() => window.piApi.floatingWorkspaceSetSettings({ quitPolicy: 'clear' }));
  await openPluginCatalog(page);
  async function install(folder) {
    const { id, version } = JSON.parse(await readFile(folder + '/pi-studio.plugin.json', 'utf8'));
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, folder);
    const windowReady = app.waitForEvent('window', {timeout:12000});
    await page.getByRole('button', {name:'添加插件',exact:true}).click();
    await page.getByRole('menuitem', {name:'选择插件目录…',exact:true}).click();
    const review = await windowReady;
    await review.getByRole('button', { name: '安装并信任', exact: true }).click({ timeout: 9000 });
    if (!review.isClosed()) await review.waitForEvent('close', { timeout: 5000 });
    let installed;
    for (let i = 0; i < 100 && !installed; i++) {
      installed = await page.evaluate(async ({ id, version }) =>
        (await window.piApi.listPlugins()).find(item => item.id === id && item.version === version), { id, version });
      if (!installed) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(installed, 'Install failed ' + id + ' ' + (await page.locator('body').innerText()).slice(-340));
    console.log(id, version, 'installed');
  }
  await install(assetsPackage);
  await install(notesPackage);
  await page.locator('.studio-sidebar-brand-btn').click();
  await page.getByRole('menuitemradio', {name:'系统设置', exact:true}).click();
  await page.locator('[data-settings-page="appearance"]').click();
  const appearance = async (theme, radius) => {
    await page.locator('.theme-choice').filter({hasText:theme}).click();
    await page.locator('.general-radius-options').getByText(radius, {exact:true}).click();
  };
  await appearance('浅色', '标准');
  const views = await page.evaluate(async () => (await window.piApi.extensionsUi()).items
    .filter(item => item.slot === 'tool.view').map(item => item.id));
  const launch = async (name, title) => {
    const id = views.find(id => id.includes(name));
    assert.ok(id, 'Missing ' + name);
    await page.evaluate(id => window.piApi.applicationCommand('window', id), id);
    const target = await waitForPluginView(page, title);
    target.page.setDefaultTimeout(10000);
    return target.frame;
  };
  const assets = await launch('asset-library', '素材库');
  await assets.locator('.tile').first().waitFor();
  await app.evaluate(({BaseWindow}) => {
    const win = BaseWindow.getAllWindows().find(w => w.contentView.children.some(c => c.webContents?.getURL().includes('application.html?bar=')));
    win.setSize(1180, 760);
  });
  const notesDir = dir + '/手记';
  await mkdir(notesDir);
  for (const folder of ['00 收件箱','01 创作计划','02 旅行笔记','03 阅读摘录','04 影像档案','05 灵感收藏']) {
    await mkdir(notesDir + '/' + folder);
    await writeFile(notesDir + '/' + folder + '/索引.md', '# 索引');
  }
  for (const name of ['清晨的花市', '湖边的光', '近郊路线']) {
    await writeFile(notesDir + '/' + name + '.md', '# ' + name);
  }
  await writeFile(notesDir + '/春日漫游手记.md', [
    '# 春日漫游手记', '清晨沿着河道往东，先经过一座旧石桥。昨晚下过雨，桥下的水面像一张刚刚铺开的浅灰色纸。',
    '> 回来的路上，记得在桥头停一下。傍晚的光会从另一侧照进来。', '## 沿河的小路',
    '过桥后右转，顺着青石板路走十分钟。靠水的一侧种着柳树，另一侧是零零散散的花店和面包房。',
    '## 随身清单', '- 一本空白速写本和铅笔\n- 一台装好胶卷的相机\n- 一小瓶水',
  ].join('\n\n'));
  await app.evaluate(({dialog}, folder) => { dialog.showOpenDialog = async () => ({canceled:false, filePaths:[folder]}); }, notesDir);
  const notes = await launch('notes-library', '知识库');
  await notes.locator('.library-setup button').click();
  await notes.locator('[data-path="春日漫游手记.md"]').click();
  await notes.locator('.typora-prosemirror h1').waitFor();
  const bar = page.context().pages().find(p => p.url().includes('application.html?bar='));
  await bar.locator('.app-strip nav [aria-current=true]').filter({ hasText: '知识库' }).waitFor();
  assert.deepEqual(await bar.locator('.app-strip > button').evaluateAll(nodes => nodes.map(n => n.ariaLabel)), ['新建标签页', '窗口置顶']);
  const capture = async (frame, name) => {
    const dark = name.endsWith('-dark');
    await frame.locator('html[data-theme="' + (dark ? 'dark' : 'light') + '"]').waitFor({state:'attached'});
    const surfaces = frame.locator('.library > main, .library > .sidebar, .notes-shell > .notes-sidebar, .notes-shell > .notes-content');
    assert.ok(await surfaces.evaluateAll(els => els.length > 0 && els.every(el => {
      const rect = el.getBoundingClientRect();
      const css = getComputedStyle(el);
      return rect.top === 0 && rect.bottom === innerHeight && css.borderRadius === '0px' && css.boxShadow === 'none';
    })), name + ' should fill the window without floating frames');
    const panels = await frame.locator('.pane-toggle').evaluate(el => {
      const {top, height, left, width} = el.getBoundingClientRect();
      const panel = el.nextElementSibling.getBoundingClientRect();
      const side = el.previousElementSibling?.getBoundingClientRect();
      const expanded = el.ariaExpanded === 'true';
      return [Math.abs(top + height/2 - (panel.top + panel.bottom)/2) < 1,
        expanded ? Math.abs(left + width/2 - (side.right + panel.left)/2) < 1 : left === 0,
        !expanded || (panel.height === side.height && side.left === 0 && side.right === panel.left && panel.right === innerWidth)];
    });
    assert.deepEqual(panels, [true,true,true], name);
    console.log(name, 'layout OK');
    const output = process.env.WEAVE_QA_CAPTURES;
    if (!output) return;
    assert.match(output, /^[a-zA-Z0-9_-]+$/);
    await mkdir(root + output, {recursive:true});
    const body = frame.locator('body');
    await body.page().mouse.move(400, 15);
    await body.evaluate(async el => {
      await document.fonts.ready;
      await Promise.allSettled([...el.querySelectorAll('img')].map(img => img.decode()));
      await Promise.allSettled(el.getAnimations({subtree:true})
        .filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished));
    });
    // The tab strip and the active app render into separate WebContentsViews.
    const data = await app.evaluate(async ({BaseWindow, nativeImage}) => {
      const win = BaseWindow.getAllWindows().find(w => w.contentView.children.some(c => c.webContents?.getURL().includes('application.html?bar=')));
      const parts = win.contentView.children.filter(v => v.webContents).sort((a,b) => a.getBounds().y - b.getBounds().y);
      const {width, height} = win.getContentBounds();
      const buffers = [];
      for (const view of parts) {
        const bounds = view.getBounds();
        const image = await view.webContents.capturePage();
        buffers.push(image.resize({width:bounds.width, height:bounds.height}).toBitmap({scaleFactor:1}));
      }
      const bitmap = Buffer.concat(buffers);
      if (bitmap.length !== width * height * 4) throw Error('Unexpected screenshot geometry: ' + JSON.stringify(parts.map(v => v.getBounds())));
      return nativeImage.createFromBitmap(bitmap, {width,height}).toPNG().toString('base64');
    });
    await writeFile(root + output + '/' + name + '.png', Buffer.from(data, 'base64'));
  };
  const click = (frame, name) => frame.getByRole('button', {name, exact: true}).click();
  await capture(notes, 'notes');
  await click(notes, '收起目录');
  await notes.locator('.notes-sidebar').waitFor({state:'detached'});
  await capture(notes, 'notes-collapsed');
  await click(notes, '展开目录');
  await click(bar, '素材库');
  await bar.locator('nav [aria-current=true]').filter({hasText:'素材库'}).waitFor();
  await assets.locator('.tile img').first().waitFor();
  await capture(assets, 'assets');
  await click(assets, '收起侧栏');
  await assets.locator('.toolbar input').waitFor();
  await capture(assets, 'assets-collapsed');
  await click(assets, '展开侧栏');
  await click(assets, '筛选');
  await assets.locator('.popover.filters').waitFor();
  await click(assets, '关闭筛选');
  await appearance('深色', '柔和');
  await bar.locator('html[data-theme=dark]').waitFor({state:'attached'});
  await click(bar, '知识库');
  await capture(notes, 'notes-dark');
  await click(notes, '收起目录');
  await notes.locator('.notes-sidebar').waitFor({state:'detached'});
  await capture(notes, 'notes-collapsed-dark');
  await click(bar, '素材库');
  await capture(assets, 'assets-dark');
  await click(assets, '收起侧栏');
  await assets.locator('.toolbar input').waitFor();
  await capture(assets, 'assets-collapsed-dark');
} finally {
  await app?.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); }).catch(() => {});
  await app?.close().catch(() => {});
  await rm(dir, {recursive:true,force:true});
}
