import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import path from 'node:path';

/** The tool renderer belongs to a child WebContentsView attached to the main window. */
export async function getToolPanel(app, mainPage) {
  // Resolve the actual window once. Other windows can load the same shell URL.
  const host = await app.browserWindow(mainPage);
  const deadline = Date.now() + 15000;
  let attached = false;
  try {
    do {
      const url = await host.evaluate(window => window.contentView.children
        .map(child => child.webContents?.getURL())
        .find(url => url?.endsWith('/tools.html')));
      if (url) {
        attached = true;
        const panel = mainPage.context().pages().find(page => page.url() === url);
        if (panel) {
          await panel.waitForFunction(() => typeof window.toolWindowApi?.state === 'function');
          return panel;
        }
      }
      await delay(25);
    } while (Date.now() < deadline);
    const state = await mainPage.evaluate(async () => ({
      visible: await window.piApi.toolWindowVisible(),
      picker: !!document.querySelector('.rw-start'),
      tabs: document.querySelectorAll('.rw-tab-hit').length,
    }));
    throw new Error(`Tool panel unavailable: ${JSON.stringify({ attached, ...state })}`);
  } finally {
    await host.dispose();
  }
}

export async function enterToolScope(mainPage) {
  await mainPage.locator('.spatial-shell').waitFor();
  await mainPage.locator('.launch-screen').waitFor({ state: 'hidden' });
  if (await mainPage.locator('.spatial-header [aria-label$="右侧面板"]').count()) return;
  await mainPage.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
  await mainPage.getByRole('menuitemradio', { name: '聊天空间', exact: true }).click();
  await mainPage.getByRole('button', {name:/^(展开|收起)右侧面板$/}).first().waitFor();
}

export async function openToolPanel(app, mainPage, open) {
  // A thread has its own summary trigger. Keep explicit tool actions in that thread.
  if (!open || !await mainPage.locator('.t2-summary-trigger').isVisible()) await enterToolScope(mainPage);
  if (open) await open();
  else if (!await mainPage.evaluate(() => window.piApi.toolWindowVisible())) {
    await mainPage.getByRole('button', { name: '展开右侧面板', exact: true }).click();
    // Wait for React to render either the picker or a restored tool before
    // deciding whether to click. The opening animation can hide the picker.
    const content = mainPage.locator('.rw-start, .rw-tool-anchor');
    await content.waitFor({ state: 'visible' });
    if (await content.evaluate(node => node.matches('.rw-start'))) {
      await content.getByRole('button', { name: '浏览器', exact: true }).click();
    }
  }
  return getToolPanel(app, mainPage);
}

/** Closing the last tab should collapse the panel. Only an explicit reopen shows the picker. */
export async function reopenEmptyToolPanel(page) {
  await page.locator('.rw-frame').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '展开右侧面板', exact: true }).click();
  await page.locator('.rw-start').waitFor();
}

export async function hideToolPanel(mainPage) {
  await mainPage.locator('.rw-actions [aria-label="收起右侧面板"]').click();
  const deadline = Date.now() + 10000;
  while (await mainPage.evaluate(() => window.piApi.toolWindowVisible())) {
    if (Date.now() >= deadline) throw new Error('The tool panel did not collapse');
    await delay(25);
  }
}

export async function resizeToolHost(app, mainPage, width, height) {
  const host = await app.browserWindow(mainPage);
  try {
    await host.evaluate((window, [w, h]) => window.setContentSize(w, h), [width, height]);
  } finally {
    await host.dispose();
  }
}

export async function openPluginCatalog(page) {
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
  await page.locator('.studio-sidebar-space-menu').getByRole('menuitemradio', { name: '能力中心', exact: true }).click();
  await page.locator('.spatial-subnav').getByRole('button', { name: '插件目录', exact: true }).click();
}

// A global app keeps its renderer when its WebContentsView changes parents.
export async function openPluginTool(_app, page, title) {
  await page.locator('[data-control-toggle]').click();
  await page.locator('.cc-list button').filter({hasText: title}).click();
  await page.locator('.cc-open').click();
  return waitForPluginView(page, title);
}

export async function waitForPluginView(page, title) {
  const deadline = Date.now() + 12000;
  do {
    for (const host of page.context().pages()) {
      if (!host.url().endsWith('/application.html') || await host.title() !== title) continue;
      const frame = host.frameLocator('iframe.is-ready');
      await frame.locator('body').waitFor({ timeout: 10000 });
      return { page: host, frame };
    }
    await delay(30);
  } while (Date.now() < deadline);
  throw new Error('No application renderer for ' + title);
}

/** Compare rendered plugin surfaces with the same window's resolved theme, without reopening the view. */
export async function checkPluginTheme(page, frame, surfaces, output) {
  const previous = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    palette: document.documentElement.dataset.palette,
  }));
  try {
    for (const [theme, palette] of [['light', 'ocean'], ['dark', 'ocean'], ['dark', 'berry']]) {
      const expected = await page.evaluate(({ theme, palette, surfaces }) => {
        const root = document.documentElement;
        Object.assign(root.dataset, { theme, palette });
        const probe = document.createElement('span');
        root.append(probe);
        const backgrounds = surfaces.map(([, role]) => {
          probe.style.backgroundColor = 'var(' + role + ')';
          return getComputedStyle(probe).backgroundColor;
        });
        probe.remove();
        return { theme, accent: getComputedStyle(root).getPropertyValue('--accent').trim(), backgrounds };
      }, { theme, palette, surfaces });
      const deadline = Date.now() + 5000;
      let actual;
      do {
        actual = await frame.locator('html').evaluate((root, surfaces) => ({
          theme: root.dataset.theme, accent: getComputedStyle(root).getPropertyValue('--accent').trim(),
          backgrounds: surfaces.map(([selector]) => {
            const node = root.querySelector(selector);
            return node && getComputedStyle(node).backgroundColor;
          }),
        }), surfaces);
        if (JSON.stringify(expected) === JSON.stringify(actual)) break;
        await delay(40);
      } while (Date.now() < deadline);
      assert.deepEqual(actual, expected, 'plugin surfaces: ' + surfaces.map(([selector]) => selector).join(', '));
      if (palette === 'ocean') await page.screenshot({ path: path.join(output, 'studio-' + theme + '.png'), scale: 'css' });
    }
  } finally {
    await page.evaluate(previous => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete document.documentElement.dataset[key];
        else document.documentElement.dataset[key] = value;
      }
    }, previous);
  }
}

// A cold Vite server may have to compile the entire tools renderer. In dev
// QA only, wait for that renderer to register its guest before starting the
// normal command deadline. Production startup is tested without this helper.
export async function waitForDevGuestRegistration(app) {
  await app.evaluate(({ app }) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const host = require('./electron/main/services/tool-window/index.cjs');
    const { getBrowserTab, subscribeBrowserTabs } = require('./electron/main/domains/browser/service/tabs.cjs');
    const dispatch = host.dispatchBrowserCommand;
    host.dispatchBrowserCommand = async command => {
      const result = await dispatch(command);
      if (command.type !== 'open' || getBrowserTab(result)) return result;
      await new Promise((resolve, reject) => {
        const off = subscribeBrowserTabs(event => {
          if (event.type !== 'tab' || event.tab?.id !== result) return;
          off();
          clearTimeout(timer);
          resolve();
        });
        const timer = setTimeout(() => {
          off();
          reject(new Error('The dev tools guest did not register'));
        }, 180000);
      });
      return result;
    };
  });
}
