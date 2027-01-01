/** Source-level shared UI harness. No application, IPC, saved profile, or production build. */
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createServer } from 'vite';
import { materialFileTheme } from '../icons/material-file-theme.ts';
import { chromium } from 'playwright-core';
const root = fileURLToPath(new URL('../..', import.meta.url));
const output = process.env.WEAVE_QA_CAPTURE || path.join(root, '.qa/shared-interactions'); await mkdir(output, { recursive: true });
const result = { scope: 'Isolated source-level Chromium component harness; synthetic component keys plus CDP IME composition and trusted Escape', checks: [], errors: [] };
const server = await createServer({ configFile: false, root, esbuild: { jsx: 'automatic' }, server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/.qa/**'] } }, plugins: [materialFileTheme(), { name: 'qa-fixture', configureServer(server) { server.middlewares.use((req, res, next) => { if (req.url !== '/') return next(); res.setHeader('Content-Type', 'text/html'); res.end('<html data-theme="light" data-palette="jade"><div id="root"></div><script type="module" src="/scripts/qa/fixtures/shared-interactions.tsx"></script></html>'); }); } }] });
await server.listen(); let browser; let page;
const focusIs = async (locator) => { const node = await locator.elementHandle(); await page.waitForFunction(node => node === document.activeElement, node); };
const ime = async (locator, key) => locator.dispatchEvent('keydown', { key, isComposing: true, bubbles: true, cancelable: true });
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  page = await browser.newPage({ viewport: { width: 980, height: 720 }, reducedMotion: 'reduce' });
  page.on('pageerror', error => result.errors.push(error.message)); page.setDefaultTimeout(8000);
  await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
  const openConfirm = page.getByRole('button', { name: '打开确认', exact: true });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  for (const [label, surface] of [['打开确认', '.confirm-card'], ['打开表单', 'dialog.settings-dialog']]) {
    const opener = page.getByRole('button', { name: label, exact: true });
    // Pin the entrance before the next Playwright round trip can miss a short transition.
    await page.evaluate(selector => {
      const observer = new MutationObserver(() => {
        const node = document.querySelector(selector);
        if (!node?.closest('dialog[open]')) return;
        observer.disconnect();
        for (const animation of node.getAnimations()) animation.pause();
      });
      observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ['open'] });
    }, surface);
    await opener.click();
    const sample = await page.locator(surface).evaluate(node => {
      const dialog = node.closest('dialog');
      // Interrupt the first few frames deterministically, even under load.
      for (const animation of dialog.getAnimations({ subtree: true })) {
        const target = animation.effect.target;
        if (target === node || target === dialog) animation.currentTime = 16;
      }
      const opacity = () => Number(getComputedStyle(node).opacity);
      const before = opacity();
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
      return { before, after: opacity() };
    });
    assert.ok(sample.before > 0 && sample.before < 0.9 && sample.after <= sample.before + 0.01,
      label + ' reverses from the current frame ' + JSON.stringify(sample));
    await page.locator(surface).waitFor({ state: 'detached' });
    await focusIs(opener);
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openConfirm.click(); let modal = page.getByRole('dialog', { name: '丢弃修改？', exact: true });
  await modal.waitFor();
  await focusIs(modal.getByRole('button', { name: '取消', exact: true }));
  await page.screenshot({ path: path.join(output, 'confirmation.png') });
  await page.keyboard.press('Shift+Tab'); await focusIs(modal.getByRole('button', { name: '关闭确认', exact: true }));
  await page.keyboard.press('Shift+Tab'); await focusIs(modal.getByRole('button', { name: '丢弃', exact: true }));
  await page.keyboard.press('Tab'); await focusIs(modal.getByRole('button', { name: '关闭确认', exact: true }));
  await ime(modal, 'Escape'); assert.equal(await modal.count(), 1);
  await page.keyboard.press('Escape'); await modal.waitFor({ state: 'detached' }); await focusIs(openConfirm);
  const outline = locator => locator.evaluate(node => getComputedStyle(node).outlineStyle);
  assert.equal(await outline(openConfirm), 'none', 'Escape returns to a pointer opener without a ring, even after Tab inside the dialog');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab'); await focusIs(openConfirm);
  assert.equal(await outline(openConfirm), 'solid');
  await page.keyboard.press('Enter'); await modal.waitFor();
  await page.keyboard.press('Escape'); await modal.waitFor({ state: 'detached' }); await focusIs(openConfirm);
  assert.equal(await outline(openConfirm), 'solid', 'a keyboard opener keeps its focus ring on return');
  result.checks.push('confirmation traps Tab, respects IME and restores the original pointer or keyboard focus indication on Escape');
  await page.getByRole('button', { name: '打开表单', exact: true }).click();
  const outer = page.getByRole('dialog', { name: '测试表单', exact: true });
  const imeInput = outer.getByRole('textbox', { name: '编辑名称', exact: true });
  await focusIs(imeInput);
  const { dimensions, fieldHeight, actionHeight, settingsHeight, rowHeight } = await outer.evaluate(dialog => {
    const height = selector => dialog.querySelector(selector).getBoundingClientRect().height;
    const styles = getComputedStyle(dialog);
    return {
      dimensions: {
        text: height('input[aria-label="编辑名称"]'),
        select: height('.pi-select-trigger'),
        date: height('.pi-date-trigger'),
        stepper: height('.settings-stepper'),
        action: height('.dialog-footer > button[type="submit"]'),
        disclosure: height('.pi-accordion-trigger'),
      },
      fieldHeight: parseFloat(styles.getPropertyValue('--control')),
      actionHeight: parseFloat(styles.getPropertyValue('--dialog-action-height')),
      settingsHeight: parseFloat(styles.getPropertyValue('--settings-control-height')),
      rowHeight: parseFloat(styles.getPropertyValue('--settings-row-height')),
    };
  });
  assert.deepEqual(dimensions, {
    text: fieldHeight, select: fieldHeight, date: fieldHeight,
    stepper: settingsHeight, action: actionHeight, disclosure: rowHeight,
  });
  result.checks.push('dialog fields, picker and stepper, footer action and disclosure each use their shared control height');
  await page.evaluate(() => {
    window.__nativeImeLog = [];
    for (const type of ['compositionstart', 'compositionend', 'keydown', 'cancel']) document.addEventListener(type, event => {
      window.__nativeImeLog.push(event);
    }, true);
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: '拼音', selectionStart: 2, selectionEnd: 2 });
  await page.keyboard.press('Escape');
  result.nativeImeEvents = await page.evaluate(() => window.__nativeImeLog.map(event => ({ type: event.type, key: event.key, composing: event.isComposing, trusted: event.isTrusted, prevented: event.defaultPrevented })));
  assert.equal(await outer.count(), 1, 'native IME Escape must not close the dialog');
  assert.ok(result.nativeImeEvents.some(event => event.type === 'keydown' && event.key === 'Escape' && event.composing && event.trusted), 'verify trusted composing Escape, not dispatchEvent');
  assert.ok(result.nativeImeEvents.some(event => event.type === 'cancel' && event.prevented), 'only the dialog cancel default is blocked');
  assert.ok(result.nativeImeEvents.some(event => event.type === 'keydown' && event.composing && !event.prevented), 'IME key itself retains its normal default');
  await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
  await cdp.detach();
  result.checks.push('CDP composition + trusted Escape does not cancel native dialog');
  const select = outer.getByRole('button', { name: '测试选择，已停用', exact: true });
  await select.click(); const list = page.getByRole('listbox', { name: '测试选择', exact: true });
  await focusIs(list.getByRole('option', { name: '选项 A', exact: true }));
  await page.keyboard.press('End'); await focusIs(list.getByRole('option', { name: '选项 C', exact: true }));
  await page.keyboard.press('Home'); await focusIs(list.getByRole('option', { name: '选项 A', exact: true }));
  await ime(list.getByRole('option', { name: '选项 A', exact: true }), 'ArrowDown'); await focusIs(list.getByRole('option', { name: '选项 A', exact: true }));
  await ime(list, 'Escape'); assert.equal(await list.count(), 1);
  await page.keyboard.press('Tab'); await list.waitFor({ state: 'detached' }); await focusIs(outer.getByRole('button', { name: '打开嵌套确认', exact: true }));
  await select.click(); await page.keyboard.press('Shift+Tab'); await focusIs(outer.getByRole('textbox', { name: '编辑名称', exact: true }));
  await select.click(); await page.keyboard.press('Escape'); await list.waitFor({ state: 'detached' }); await focusIs(select); assert.equal(await outer.count(), 1);
  result.checks.push('Select disabled-selected fallback, Home/End, IME arrows/Escape, Tab and reverse Tab follow owning form order, Escape does not close parent');
  const nestedOpener = outer.getByRole('button', { name: '打开嵌套确认', exact: true }); await nestedOpener.click();
  modal = page.getByRole('dialog', { name: '嵌套确认', exact: true }); await modal.waitFor();
  await focusIs(modal.getByRole('button', { name: '继续', exact: true }));
  await page.keyboard.press('Tab'); await focusIs(modal.getByRole('button', { name: '关闭确认', exact: true }));
  await page.keyboard.press('Shift+Tab'); await focusIs(modal.getByRole('button', { name: '继续', exact: true }));
  await page.keyboard.press('Escape'); await modal.waitFor({ state: 'detached' }); await focusIs(nestedOpener); assert.equal(await outer.count(), 1);
  const dateTrigger = outer.getByRole('button', { name: /^测试日期/ });
  const dateBorder = () => dateTrigger.evaluate(async node => {
    await Promise.allSettled(node.getAnimations().map(animation => animation.finished));
    return getComputedStyle(node).borderColor;
  });
  const idleDateBorder = await dateBorder();
  await dateTrigger.click(); const calendar = page.getByRole('dialog', { name: '选择测试日期', exact: true }); await calendar.waitFor();
  await page.mouse.move(0, 0);
  await ime(calendar, 'Escape'); assert.equal(await calendar.count(), 1); await page.keyboard.press('Escape'); await calendar.waitFor({ state: 'detached' }); await focusIs(dateTrigger);
  assert.equal(await dateBorder(), idleDateBorder, 'pointer return also suppresses a focus indicator drawn with a border');
  const summary = outer.locator('summary').filter({ hasText: '展开高级选项' });
  await page.keyboard.press('Tab'); await focusIs(summary);
  await page.keyboard.press('Tab'); await focusIs(outer.getByRole('button', { name: '表单末字段', exact: true }));
  await page.keyboard.press('Shift+Tab'); await focusIs(summary);
  await page.keyboard.press('Enter'); await page.keyboard.press('Tab'); await focusIs(outer.getByRole('button', { name: '折叠内操作', exact: true }));
  await page.keyboard.press('Shift+Tab'); await focusIs(summary);
  await page.keyboard.press('Shift+Tab'); await focusIs(dateTrigger);
  assert.notEqual(await dateBorder(), idleDateBorder, 'Shift+Tab restores the keyboard border on the date picker');
  result.checks.push('native summary participates in forward and reverse modal Tab order; collapsed content is skipped and expanded controls remain reachable');
  const stepValue = outer.getByRole('button', { name: /^行高：/ });
  await outer.getByRole('button', { name: '增加行高', exact: true }).click();
  assert.equal(await stepValue.innerText(), '1.3');
  await stepValue.click();
  const stepInput = outer.getByRole('textbox', { name: '行高数值' });
  await stepInput.fill('1.7'); await stepInput.press('Escape'); await focusIs(stepValue);
  assert.equal(await stepValue.innerText(), '1.3');
  await stepValue.click(); await stepInput.fill(''); await stepInput.press('Enter'); await focusIs(stepValue);
  assert.equal(await stepValue.innerText(), '1.3');
  result.checks.push('form skips collapsed fields on entry; fractional steppers preserve values, cancel on Escape and return focus after keyboard editing');
  await page.keyboard.press('Escape');
  const discard = page.getByRole('alertdialog', { name: '放弃对「测试表单」的修改？', exact: true });
  await discard.getByRole('button', { name: '放弃修改', exact: true }).click();
  await outer.waitFor({ state: 'detached' });
  result.checks.push('nested native confirmation is reachable above parent and restores its opener; DatePicker IME and ordinary Escape keep outer form');
  const menuOpener = page.getByRole('button', { name: '打开操作', exact: true }); await menuOpener.click();
  let menu = page.getByRole('menu'); await menu.waitFor(); await page.keyboard.press('End');
  await page.getByRole('button', { name: '刷新父组件', exact: true }).evaluate(node => node.click());
  await focusIs(menu.getByRole('menuitem', { name: '最后一项', exact: true }));
  await ime(menu, 'Escape'); assert.equal(await menu.count(), 1);
  await page.keyboard.press('Enter'); await menu.waitFor({ state: 'detached' }); await focusIs(page.getByRole('button', { name: '下一控件', exact: true }));
  await menuOpener.click(); await page.keyboard.press('Tab'); await menu.waitFor({ state: 'detached' }); await focusIs(page.getByRole('button', { name: '下一控件', exact: true }));
  await menuOpener.click(); await page.keyboard.press('Shift+Tab'); await menu.waitFor({ state: 'detached' }); await focusIs(openConfirm);
  result.checks.push('ActionMenu activation retains deliberate destination focus; Tab exits in either direction; IME Escape ignored');
  await page.getByRole('button', { name: '工具确认', exact: true }).click();
  const toolDialog = page.getByRole('dialog', { name: '修改工作区文件', exact: true });
  await toolDialog.waitFor();
  const centerOffsets = await toolDialog.evaluate(dialog => ['.confirm-target', '.confirm-risk'].map(selector => {
    const [leading, text] = dialog.querySelector(selector).children;
    const center = node => {
      const { top, height } = node.getBoundingClientRect();
      return top + height / 2;
    };
    return Math.abs(center(leading) - center(text));
  }));
  assert.ok(centerOffsets.every(offset => offset <= 0.5), `confirmation row center offsets: ${centerOffsets}`);
  await toolDialog.locator('.confirm-card').screenshot({ path: path.join(output, 'tool-confirmation-alignment.png') });
  result.checks.push('tool name and target share a center line, as do the warning icon and risk label');
  await toolDialog.getByRole('button', { name: '记住选择范围，仅本次', exact: true }).click();
  const remember = page.getByRole('listbox', { name: '记住选择范围', exact: true }); await remember.waitFor();
  assert.equal(await remember.evaluate(node => node.closest('dialog')?.getAttribute('aria-label')), '修改工作区文件');
  await page.keyboard.press('Escape'); await remember.waitFor({ state: 'detached' }); assert.equal(await toolDialog.count(), 1);
  await toolDialog.getByRole('button', { name: '取消', exact: true }).click(); await toolDialog.waitFor({ state: 'detached' });
  result.checks.push('permission confirmation Select portals into its native modal; first Escape dismisses only the Select');
  await page.setViewportSize({ width: 980, height: 640 });
  await page.getByRole('button', { name: '新对话工作区，项目 0', exact: true }).click();
  const workspaces = page.getByRole('listbox', { name: '新对话工作区' });
  const browse = workspaces.getByRole('option', { name: /打开其他文件夹/ });
  await focusIs(workspaces.getByRole('option').first());
  await page.keyboard.press('End');
  await focusIs(browse);
  const canvas = await page.locator('main.main').boundingBox();
  const popup = await workspaces.boundingBox();
  const last = await browse.boundingBox();
  assert.ok(popup.y >= canvas.y && popup.y + popup.height <= canvas.y + canvas.height, 'workspace menu fits inside the conversation');
  assert.ok(await workspaces.evaluate(node => node.scrollTop > 0), 'long workspace list scrolls internally');
  assert.ok(last.y >= popup.y && last.y + last.height <= popup.y + popup.height, 'last action is fully visible');
  await browse.click();
  assert.equal(await page.locator('output').innerText(), 'browse');
  result.checks.push('short-window workspace menu stays within the conversation and can scroll to the final folder action');
  await page.setViewportSize({ width: 520, height: 540 });
  await page.getByRole('button', { name: '快捷命令', exact: true }).click();
  const command = page.getByRole('combobox', { name: '搜索快捷命令' });
  await focusIs(command);
  const searchBar = page.locator('.conversation-action-search');
  const searchPosition = await searchBar.boundingBox();
  await ime(command, 'Enter');
  await focusIs(command);
  await command.fill('no-match');
  await page.locator('.conversation-action-empty').waitFor();
  assert.deepEqual(await searchBar.boundingBox(), searchPosition);
  await command.fill('浏览');
  await command.press('Enter');
  await command.waitFor({ state: 'hidden' });
  result.checks.push('command search stays fixed as results disappear and ignores Enter while composing');
  await page.getByRole('button', { name: '合并冲突', exact: true }).click();
  const merge = page.locator('dialog.tmc-modal');
  await merge.waitFor();
  for (const width of [520, 1280]) {
    await page.setViewportSize({ width, height: 540 });
    const layout = await merge.evaluate(el => {
      const columns = selector => [...el.querySelectorAll(selector)].map(n => n.getBoundingClientRect().left);
      const top = [...el.querySelectorAll('.tmc-row.is-conflict .tmc-cell > :last-child')].map(n => n.getBoundingClientRect().top);
      return {
        header: columns('.tmc-pane-head'), body: columns('.tmc-row.is-conflict .tmc-cell'),
        offset: Math.max(...top) - Math.min(...top),
        clipped: [...el.querySelectorAll('header, footer, .tmc-pane-head, .tmc-hunk-bar')].some(n => n.scrollWidth > n.clientWidth + 1),
      };
    });
    assert.equal(layout.body.length, 3);
    assert.deepEqual(layout.header, layout.body);
    assert.equal(layout.clipped, false);
    assert.ok(layout.offset <= 1);
  }
  await merge.getByText('手工编辑全文', { exact: true }).click();
  await merge.locator('.tmc-manual-editor').waitFor();
  result.checks.push('merge headers and code stay aligned when narrow and the full file editor opens');
  await merge.locator('.tmc-manual-editor').fill('const width = 680;');
  await merge.getByRole('tab', { name: /旧记录/ }).click();
  assert.ok(await merge.locator('footer .primary-button').isDisabled());
  await merge.getByRole('button', { name: '删除文件', exact: true }).click();
  await merge.locator('footer .primary-button').click();
  await merge.getByRole('alert').filter({ hasText: '变更已更新' }).waitFor();
  await merge.getByRole('button', { name: '保留空文件', exact: true }).click();
  await merge.locator('footer .primary-button').click();
  await merge.getByRole('alert').filter({ hasText: '保留了空文件' }).waitFor();
  await merge.getByRole('tab', { name: /layout.ts/ }).click();
  assert.equal(await merge.locator('.tmc-manual-editor').inputValue(), 'const width = 680;');
  result.checks.push('deletion and empty files have distinct results and an in-dialog failure preserves manual edits');
  await page.reload();
  await openConfirm.waitFor();
  assert.equal(await page.getByLabel('测试减动效').evaluate(node => getComputedStyle(node).animationName), 'none');
  result.checks.push('reduced-motion disables shared spinner animation');
  const tabs = page.getByRole('tablist', { name: '详情分区' });
  const summaryTab = tabs.getByRole('tab', { name: '概览' });
  const events = tabs.getByRole('tab', { name: /事件/ });
  await summaryTab.focus();
  await ime(summaryTab, 'ArrowRight');
  assert.equal(await summaryTab.getAttribute('aria-selected'), 'true');
  await page.keyboard.press('ArrowRight');
  await focusIs(events);
  const panel = page.getByRole('tabpanel', { name: /事件/ });
  assert.equal(await events.getAttribute('aria-controls'), await panel.getAttribute('id'));
  await page.keyboard.press('Home');
  await focusIs(summaryTab);
  assert.equal(await summaryTab.getAttribute('aria-selected'), 'true');
  await page.keyboard.press('Tab');
  await focusIs(page.getByRole('tabpanel', { name: '概览' }));
  await page.keyboard.press('Tab');
  const filter = page.getByRole('radiogroup', { name: '状态筛选' });
  await focusIs(filter.getByRole('radio', { name: '全部' }));
  await page.keyboard.press('ArrowRight');
  const lastOption = filter.getByRole('radio', { name: '已完成' });
  await focusIs(lastOption);
  assert.ok(await lastOption.isChecked());
  result.checks.push('detail tabs preserve IME, label the active panel and skip disabled options in filters');
  assert.deepEqual(result.errors, []); result.passed = true;
  await page.screenshot({ path: path.join(output, 'shared-controls.png') });
  await rm(path.join(output, 'failure.png'), { force: true });
} catch (error) { result.failure = String(error.stack || error); if (page) await page.screenshot({ path: path.join(output, 'failure.png') }); throw error; }
finally { await writeFile(path.join(output, 'results.json'), JSON.stringify(result, null, 2)); await browser?.close(); await server.close(); }
console.log(JSON.stringify(result, null, 2));
