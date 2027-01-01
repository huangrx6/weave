import { hideToolPanel, reopenEmptyToolPanel } from './tool-panel.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

// Synthetic page preferences in the disposable QA profile, no login or Internet.
export async function checkBrowserEnvironments({ app, page, url, tab, tool, server }) {
  let crossSiteHits = 0;
  const other = createServer((_req, res) => { crossSiteHits++; res.end('other origin'); });
  try {
    await new Promise(resolve => other.listen(0, '127.0.0.1', resolve));
    server.foreignPort = other.address().port;
    const foreign = 'http://127.0.0.1:' + other.address().port;
    const stage = page.context().pages().find(item => item.url().includes('mode=browser-stage'));
    assert.ok(stage);
    stage.setDefaultTimeout(5000);
    const environment = stage.locator('.browser-environment-trigger');
    const select = stage.getByRole('button', { name: '工作环境', exact: true });
    const confirm = stage.getByRole('button', { name: '仅授权当前网站' });
    const currentId = async previous => {
      for (let i = 0; i < 100; ++i) {
        const current = (await tool('browser_tabs', {action:'list'})).tabs.find(item => item.id === tab.id);
        if (current?.webContentsId && current.webContentsId !== previous && current.url.startsWith(url)) return current.webContentsId;
        await delay(50);
      }
      throw new Error('Guest did not switch: ' + (await stage.locator('body').innerText()).slice(0, 260));
    };
    const content = (id, script) => app.evaluate(({webContents}, {id, script}) =>
      webContents.fromId(id).executeJavaScript(script), {id, script});
    await page.evaluate(() => window.piApi.browserProfileCreate({name:'工作环境'}));
    const existing = new Set(page.context().pages());
    await page.evaluate(() => window.piApi.applicationCommand('window', 'browser'));
    let personal;
    for (let i = 0; i < 100 && !personal; ++i) {
      personal = page.context().pages().find(item => !existing.has(item) && item.url().endsWith('/tools.html'));
      if (!personal) await delay(50);
    }
    assert.ok(personal, 'Control Center browser should be mounted');
    personal.setDefaultTimeout(process.env.WEAVE_QA_DEV ? 90000 : 5000);
    await personal.locator('.browser-environment-trigger').filter({hasText:'工作环境'}).waitFor();
    await personal.locator('[aria-label="刷新"]:enabled').waitFor();
    const address = personal.getByRole('textbox', { name:'浏览器地址' });
    await address.fill(url);
    await address.press('Enter');
    await personal.waitForFunction(url => {
      const guest = document.querySelector('webview');
      return guest.getURL().startsWith(url) && !guest.isLoading();
    }, url);
    const standaloneId = await personal.locator('webview').evaluate(view => view.getWebContentsId());
    await content(standaloneId, "localStorage.setItem('theme','green')");
    await page.bringToFront();
    assert.equal(await content(tab.webContentsId, 'localStorage.theme'), undefined);
    await content(tab.webContentsId, "localStorage.setItem('theme','blue')");
    const grant = async previous => {
      await environment.click();
      await select.click();
      assert.equal(await stage.locator('.browser-environment-site').innerText(), url);
      if (process.env.WEAVE_QA_MENU) await stage.locator('.browser-popover').screenshot({path: process.env.WEAVE_QA_MENU});
      await confirm.click();
      const granted = await currentId(previous);
      assert.equal(await content(granted, 'localStorage.theme'), 'green');
      return granted;
    };
    await stage.getByRole('button', {name:'接管此标签（暂停 AI 操作）', exact:true}).click();
    const activeGrant = () => page.evaluate(async id => (await window.piApi.toolWindowState()).agentPages.find(tab => tab.id === id)?.browserGrant, tab.id);
    const granted = await grant(tab.webContentsId);
    assert.deepEqual(await activeGrant(), {name:'工作环境', origin:url});
    assert.equal(await stage.evaluate(async id => (await window.piApi.browserControlState()).pausedTabs.includes(id), tab.id), true);
    await hideToolPanel(page);
    await page.locator('.agent-browser-preview .activity-stage-caption').filter({hasText:'工作环境'}).waitFor();
    await page.getByRole('button', {name:'在右侧面板查看网页', exact:true}).click();
    await stage.getByRole('button', {name:'继续此标签的 AI 操作', exact:true}).click();
    assert.equal(await content(granted, "fetch('/other').then(r=>r.ok)"), true);
    assert.equal(await content(granted, "fetch('" + foreign + "',{mode:'no-cors'}).then(()=>true,()=>false)"), false);
    await assert.rejects(tool('browser_navigate', {tabId:tab.id, url:foreign}), /已授权|独立环境/);
    await content(granted, "location.href='" + foreign + "';void 0");
    await stage.locator('.browser-failure').filter({hasText:'跨站'}).waitFor();
    await environment.click();
    await environment.click();
    await content(granted, "location.href='/redirect';void 0");
    await stage.locator('.browser-failure').filter({hasText:'跨站'}).waitFor();
    assert.equal(crossSiteHits, 0);
    await environment.click();
    await stage.getByRole('button', {name:'切回独立环境'}).click();
    const isolated = await currentId(granted);
    assert.equal(await activeGrant(), undefined);
    assert.equal(await content(isolated, 'localStorage.theme'), 'blue');
    const grantedAgain = await grant(isolated);
    await page.locator('.rw-tab.is-active .rw-tab-close').click();
    await reopenEmptyToolPanel(page);
    await page.locator('.rw-start-card').filter({hasText:'AI 网页'}).click();
    assert.equal(await content(await currentId(grantedAgain), 'localStorage.theme'), 'blue');
    console.log('Site-only environment, cross-origin block, revoke and reopen verified.');
  } finally {
    other.close();
    other.closeAllConnections();
  }
}
