import assert from 'node:assert/strict';

// Use the desktop service and its real preview IPC with a fixture window only.
// No native screen capture or foreground application is needed.
export async function checkDesktopStage(app, page, threadId, output) {
  const browser = page.locator('.agent-browser-preview');
  const image = await browser.locator('img').getAttribute('src');
  const run = await app.evaluateHandle(async ({ app, ipcMain }, { threadId, image }) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { createDesktopControlService } = require('./electron/main/domains/desktop-control/service/index.cjs');
    const sessionId = require('./electron/main/domains/team/index.cjs').getThread(threadId).durableConversationId;
    const target = { name: '笔记', appName: '笔记', bundleId: 'example.qa.stage', windowId: 41, sessionId };
    const window = { ...target, title: '项目需求讨论与下一轮工作安排 · 很长的窗口标题应该在同一行显示', pid: 421,
      bounds: { x: 20, y: 60, width: 944, height: 615 }, visible: true };
    const service = createDesktopControlService({
      platform: 'darwin',
      helperClient: { getPermissions: async () => ({ screenRecording: 'granted', accessibility: true }) },
      listRunningApps: async () => [target],
      listWindows: async () => [window],
      getWindowFrame: async () => window,
      captureScreenshot: async () => ({
        mimeType: 'image/jpeg', data: image.split(',')[1], bounds: window.bounds, windowId: 41, imageWidth: 944, imageHeight: 615,
      }),
    });
    service.setPreferences({ enabled: true, alwaysAllow: [target] });
    ipcMain.removeHandler('pi:desktop-control-preview-capture');
    ipcMain.handle('pi:desktop-control-preview-capture', (_event, query) => service.previewCapture(query));
    let hooks;
    await service.withRun(sessionId, observer => {
      hooks = observer;
      return { value: { run: { first: 0 } }, detach() {} };
    }, () => service.screenshot(target));
    return hooks;
  }, { threadId, image });
  try {
    const desktop = page.locator('.desktop-control-preview');
    const button = name => page.getByRole('button', { name, exact: true });
    await button('查看电脑操控').click();
    await desktop.locator('img').waitFor();
    assert.equal(await browser.count(), 0);
    const box = await desktop.boundingBox();
    assert.ok(await desktop.locator('footer span').evaluate(el => el.scrollWidth > el.clientWidth && el.scrollHeight === el.clientHeight));
    await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
    if (output) await desktop.screenshot({ path: output + 'qa-desktop-stage.png', scale: 'css' });
    await button('放大窗口预览').click();
    assert.ok((await desktop.boundingBox()).width > box.width);
    assert.equal(await page.evaluate(async () => (await window.piApi.toolWindowState()).visible), false);
    await button('还原窗口预览').click();
    await button('最小化预览').click();
    assert.equal(await desktop.locator('img').count(), 0);
    await button('显示实时画面').click();
    await desktop.locator('img').waitFor();
    await button('查看浏览器').click();
    await browser.locator('img').waitFor();
    await button('查看电脑操控').click();
  } finally {
    await run.evaluate(hooks => hooks.end());
    await run.dispose();
  }
  await browser.locator('img').waitFor();
  assert.equal(await page.locator('.desktop-control-preview').count(), 0);
  console.log('Desktop fixture passed: thread routing, shared stage, long title, resize and run cleanup.');
}
