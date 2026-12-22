/** Drive production React components against in-memory desktop responses. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { textContrast } from './fixtures/text-contrast.mjs';
import { chromium } from 'playwright-core';

const { build } = createRequire(import.meta.resolve('vite'))('esbuild');
const errors = [];
const browser = await chromium.launch({ channel: 'chrome' });

async function mount(entry, hash = '') {
  const remote = entry.startsWith('remote/');
  const bundle = await build({
    entryPoints: [entry], bundle: true, write: false, outdir: 'unused', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.PROD': 'false' },
    loader: { '.svg': 'dataurl', '.png': 'dataurl', '.webp': 'dataurl', '.woff2': 'dataurl' },
    plugins: remote ? [{
      name: 'isolated-desktop', setup(builder) {
        builder.onResolve({ filter: /\/(noise-client|storage)\.ts$/ }, () =>
          ({ path: path.resolve('scripts/qa/fixtures/remote-interactions.ts') }));
      },
    }] : [{
      name: 'no-file-assets', setup(builder) {
        builder.onResolve({ filter: /^virtual:studio-file-icons$/ }, args => ({ path: args.path, namespace: 'icons' }));
        builder.onLoad({ filter: /.*/, namespace: 'icons' }, () => ({
          contents: 'export const fileNames=new Map(), fileExtensions=new Map(), folderNames=new Map(), folderNamesExpanded=new Map(), lightIcons={}, urls={};',
        }));
      },
    }],
  });
  const page = await browser.newPage({ reducedMotion: 'reduce', viewport: remote
    ? { width: 390, height: 780 } : { width: 1100, height: 800 } });
  page.setDefaultTimeout(4000);
  page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><html data-theme="light"><div id="root"></div></html>' }));
  await page.goto('http://localhost/' + hash);
  for (const file of bundle.outputFiles) {
    if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text });
    if (file.path.endsWith('.js')) await page.addScriptTag({ content: file.text });
  }
  return page;
}

try {
  const page = await mount('remote/web/src/main.tsx');
  await page.locator('.rc-conv-item').click();
  const input = page.locator('textarea');
  await input.fill('原消息');
  const button = name => page.getByRole('button', { name, exact: true });
  const resolve = () => page.evaluate(() => window.desktop.pending.resolve());
  const reject = () => page.evaluate(() => window.desktop.pending.reject(new Error('请求超时')));
  const calls = () => page.evaluate(() => window.desktop.calls);

  await page.evaluate(() => { window.desktop.request('甲'); window.desktop.request('乙'); });
  const sheet = page.getByRole('dialog', { name: '权限审批' });
  await sheet.waitFor();
  assert.ok(await button('收起').evaluate(el => el.matches(':focus')));
  for (const key of ['Shift+Tab', 'Tab', 'Tab']) {
    await page.keyboard.press(key);
    assert.ok(await sheet.evaluate(el => el.contains(document.activeElement)));
  }
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'detached' });
  assert.ok(await input.evaluate(el => el.matches(':focus')));
  assert.deepEqual(await calls(), []);
  await page.locator('.rc-approval-banner').click();
  await button('拒绝').first().click();
  assert.equal(await sheet.locator('article button:disabled').count(), 4);
  await page.keyboard.press('Escape');
  await page.locator('.rc-approval-banner').click();
  assert.equal(await sheet.locator('article button:disabled').count(), 4);
  await reject();
  await sheet.getByRole('alert').waitFor();
  await button('拒绝').first().click();
  await resolve();
  await page.waitForFunction(() => document.querySelectorAll('.rc-approval-card').length === 1);
  await button('允许一次').click();
  await resolve();
  await sheet.waitFor({ state: 'detached' });
  assert.deepEqual((await calls()).map(c => c.params.requestId), ['乙', '乙', '甲']);

  await button('查看任务与变更').click();
  const work = page.getByRole('dialog', { name: '任务与代码变更' });
  await work.waitFor();
  await page.evaluate(() => window.desktop.request('丙'));
  await sheet.waitFor();
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'detached' });
  assert.ok(await work.evaluate(el => el.contains(document.activeElement)));
  await page.keyboard.press('Escape');
  await work.waitFor({ state: 'detached' });
  await input.focus();
  await page.evaluate(() => window.desktop.request('丁'));
  await sheet.waitFor();
  await page.keyboard.press('Enter');
  await sheet.waitFor({ state: 'detached' });
  assert.equal((await calls()).length, 3);
  await page.locator('.rc-approval-banner').click();
  await button('拒绝').first().click();
  await reject();
  await sheet.getByRole('alert').waitFor();
  await page.evaluate(() => window.desktop.resolved('丁'));
  await sheet.getByRole('alert').waitFor({ state: 'detached' });
  await page.evaluate(() => window.desktop.resolved('丙'));
  await sheet.waitFor({ state: 'detached' });
  await button('发送').click();
  await input.fill('保留新草稿');
  await reject();
  await button('重试发送').waitFor();
  assert.equal(await page.locator('.rc-user-bubble').count(), 0);
  assert.equal(await input.inputValue(), '保留新草稿');
  await button('重试发送').click();
  const attempts = (await calls()).filter(c => c.method === 'conversation.submit');
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0].params.text, '原消息');
  assert.deepEqual(attempts[0].params, attempts[1].params);
  await resolve();
  await page.locator('.rc-user-bubble').waitFor();
  assert.equal(await input.inputValue(), '保留新草稿');
  await button('发送').click();
  await button('返回列表').click();
  await reject();
  await page.evaluate(() => window.desktop.reconnect());
  await page.locator('.rc-conv-item').click();
  await button('重试发送').waitFor();
  assert.equal((await calls()).filter(c => c.method === 'conversation.submit').length, 3);
  await page.waitForFunction(() => document.querySelector('textarea').value === '保留新草稿');
  console.log('PWA approval serialization, focus restoration, retry identity and draft recovery passed.');

  const history = await mount('remote/web/src/main.tsx');
  await history.getByRole('textbox', { name: '搜索会话或工作区' }).waitFor();
  await history.locator('.rc-host-pill').click();
  await history.getByRole('switch', { name: '保持桌面防休眠', checked: true }).waitFor();
  await history.keyboard.press('Escape');
  await history.evaluate(() => {
    window.desktop.messages = Array.from({ length: 50 }, (_, i) => ({ role: 'user', content: '历史消息 ' + i }));
  });
  await history.locator('.rc-conv-item').click();
  const body = history.locator('.rc-chat-body');
  const latest = history.getByRole('button', { name: '回到最新消息' });
  await history.locator('.rc-user-bubble').last().waitFor();
  await body.evaluate(el => { el.scrollTop = 0; });
  await latest.waitFor();
  for (let i = 1; i <= 20; i++) {
    await history.evaluate(i => window.desktop.stream('流式内容'.repeat(i)), i);
    await history.waitForFunction(i => document.querySelector('.rc-assistant-body')?.textContent.includes('流式内容'.repeat(i)), i);
    assert.equal(await body.evaluate(el => el.scrollTop), 0);
  }
  await latest.click();
  await history.evaluate(() => window.desktop.stream('新消息'.repeat(180)));
  await history.waitForFunction(() => {
    const el = document.querySelector('.rc-chat-body');
    return document.querySelector('.rc-assistant-body')?.textContent.includes('新消息') &&
      el.scrollHeight - el.clientHeight - el.scrollTop < 2;
  });
  await history.getByRole('combobox', { name: '切换模型' }).focus();
  for (const label of ['切换模型', '切换思考强度', '消息内容']) {
    if (label !== '切换模型') await history.keyboard.press('Tab');
    const focused = history.locator(':focus');
    assert.equal(await focused.getAttribute('aria-label'), label);
    assert.notEqual(await focused.evaluate(el => getComputedStyle(el).outlineStyle), 'none');
  }
  const dot = history.locator('.rc-streaming-indicator .rc-running-dot');
  for (const preference of ['reduce', 'no-preference', 'reduce']) {
    await history.emulateMedia({ reducedMotion: preference });
    assert.equal(await dot.evaluate(el => getComputedStyle(el).animationName === 'none'), preference === 'reduce');
  }
  for (const theme of ['light', 'dark']) {
    await history.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    const labels = await history.locator('.rc-topbar-sub, .rc-assistant-label, .rc-streaming-indicator').evaluateAll(textContrast);
    assert.ok(labels.length >= 3 && Math.min(...labels) >= 4.5, theme + ' ' + labels);
    await history.evaluate(() => window.desktop.request('测试'));
    const allow = history.getByRole('button', { name: '允许一次' });
    await allow.hover();
    const normal = await allow.evaluateAll(textContrast);
    await history.mouse.down();
    const pressed = await allow.evaluateAll(textContrast);
    await history.mouse.move(0, 0);
    await history.mouse.up();
    assert.ok(pressed[0] >= 4.5 && normal[0] >= 4.5, theme + ' ' + pressed + ' ' + normal);
    console.log(theme, 'PWA minimum contrast', Math.min(...labels, ...pressed, ...normal).toFixed(2));
    if (await allow.isVisible()) await history.keyboard.press('Escape');
  }
  console.log('Stream reading position, live motion, keyboard focus and switch passed.');

  const choices = await mount('scripts/qa/fixtures/team-deletions.tsx', '#choices');
  const press = key => choices.keyboard.press(key);
  await choices.getByRole('textbox', { name: '批注正文' }).focus();
  await press('Shift+Tab');
  for (const [key, label] of [['ArrowRight', '建议'], ['ArrowDown', '疑问'], ['ArrowLeft', '建议'], ['ArrowUp', '必改']]) {
    await press(key);
    const active = choices.getByRole('radio', { checked: true, name: label });
    assert.ok(await active.evaluate(el => el.matches(':focus')));
  }
  await press('Tab');
  assert.ok(await choices.getByRole('textbox').evaluate(el => el.matches(':focus')));
  await choices.getByRole('tab').first().focus();
  for (const [key, index] of [['ArrowDown', 2], ['End', 3], ['Home', 0], ['ArrowUp', 3]]) {
    await press(key);
    assert.ok(await choices.getByRole('tab', { selected: true, name: String(index) }).evaluate(el => el.matches(':focus')));
  }
  await press('Tab');
  assert.ok(await choices.getByRole('button', { name: '结束' }).evaluate(el => el.matches(':focus')));

  for (const [hash, label, confirm, target, id] of [
    ['#todo', '删除此条历史任务', '删除记录', /示例任务/, 42],
    ['#diff', '删除批注', '删除批注', /demo.ts.*附件/, 'comment'],
  ]) {
    const team = await mount('scripts/qa/fixtures/team-deletions.tsx', hash);
    const trigger = team.getByRole('button', { name: label, exact: true }).first();
    const dialog = team.getByRole('alertdialog');
    if (hash === '#todo') {
      const tabs = team.getByRole('tab');
      await tabs.last().focus();
      await team.keyboard.press('ArrowLeft');
      assert.equal(await tabs.first().getAttribute('aria-selected'), 'true');
      await team.keyboard.press('ArrowRight');
      assert.equal(await tabs.last().getAttribute('aria-selected'), 'true');
    }
    await trigger.click();
    assert.match(await dialog.innerText(), target);
    await team.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await trigger.press('Enter');
    await dialog.getByRole('button', { name: '取消' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(await team.evaluate(() => window.calls), []);
    await trigger.click();
    await dialog.getByRole('button', { name: confirm, exact: true }).click();
    await team.waitForFunction(() => window.calls.length > 0);
    assert.deepEqual(await team.evaluate(() => window.calls), [id]);
    await team.getByRole('alert').filter({ hasText: '刷新后重试' }).waitFor();
    await trigger.click();
    await dialog.getByRole('button', { name: confirm, exact: true }).click();
    await trigger.waitFor({ state: 'detached' });
    assert.deepEqual(await team.evaluate(() => window.calls), [id, id]);
    console.log(label, 'Escape, cancel, failure retention and confirmed retry passed.');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
