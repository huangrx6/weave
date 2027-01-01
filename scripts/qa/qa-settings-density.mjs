/** Scan all settings routes or the page IDs passed on the command line, on an isolated desktop. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configureTestModel, launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const output = fileURLToPath(new URL('../../.qa/settings-density/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'demo');
let app, page;
try {
  await mkdir(workspace);
  ({ app, page } = await launchTestDesktop(workspace, profile, 1396, 872));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true));
  await page.locator('.spatial-shell').waitFor({ timeout: 25000 });
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  if (process.env.WEAVE_QA_MODEL) await configureTestModel(page, workspace, 'http://127.0.0.1:1/v1');
  await page.getByRole('button', { name: '切换空间' }).click();
  await page.getByRole('menuitemradio', { name: '系统设置' }).click();
  const nav = page.locator('[data-settings-page]');
  const content = page.locator('.settings-content');
  await nav.first().waitFor();
  // Arrow keys move the focus before Enter commits the page selection.
  await nav.first().focus();
  await page.keyboard.press('ArrowDown');
  assert.ok(await nav.nth(1).evaluate(el => el.matches(':focus-visible') && el.tabIndex === -1 &&
    (getComputedStyle(el).outlineStyle !== 'none' || getComputedStyle(el).boxShadow !== 'none')));
  const available = await nav.evaluateAll(nodes => nodes.map(n => n.dataset.settingsPage));
  const requested = process.argv.slice(2);
  const ids = requested.length ? requested : available;
  assert(ids.length > 0 && ids.every(id => available.includes(id)));
  const report = {};
  const sections = {
    agents: ['多任务协作'],
    'agent-profiles': ['权限策略', '提示词与运行'],
  };
  for (const id of ids) {
    await page.locator('[data-settings-page="' + id + '"]').click();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    const heading = content.getByRole('heading', { level: 1 });
    await heading.waitFor();
    assert.equal(await heading.innerText(), await page.locator('[data-settings-page][aria-current="page"]').innerText(), id);
    if (id === 'models' && process.env.WEAVE_QA_MODEL) await content.locator('.settings-page-header .model-add-source').waitFor();
    const tabs = id === 'agent-roles' ? ['Bot', 'Bot 模板'] : ['', ...(sections[id] || [])];
    for (const [index, tab] of tabs.entries()) {
      if (tab) await content.getByRole('tab', { name: tab, exact: true }).click({ timeout: 5000 });
      await page.mouse.move(4, 4);
      await page.waitForTimeout(300);
      await check(index ? id + '-' + index : id);
    }
  }
  for (const [id, layout] of Object.entries(report)) {
    assert.equal(layout.decoration, false, id);
    assert.equal(layout.border, '0px', id);
    assert.deepEqual(layout.type, ['16px', '600'], id);
    assert.equal(layout.width, 860, id);
    assert.equal(layout.headerHeight, 36, id);
    assert.ok(Math.abs(layout.actionInset) < 1, id);
    if (layout.groupOffset != null) assert.equal(layout.groupOffset, 16, id);
    assert.equal(layout.inset, '16px', id);
    if (layout.gap) assert.equal(layout.gap, '16px', id);
    assert.ok(Math.abs(layout.left) < 1 && Math.abs(layout.top - report[ids[0]].top) < 1, id);
    assert.ok(layout.cardOffsets.every(offset => Math.abs(offset) < 1), id);
    assert.ok(layout.overflow <= 1 && layout.narrowOverflow <= 1, id);
    assert.deepEqual(layout.stacked, [], id);
    assert.deepEqual(layout.misaligned, [], id);
  }

  async function check(id) {
    report[id] = await content.evaluate(el => {
      // Compare the icon centre to the label baseline area, including elements below the fold.
      const stacked = [];
      const misaligned = [];
      // Short and wrapped descriptions in one row must not stagger the
      // comparison fields below them.
      for (const [card, fields] of [
        ['.tools-spec-card', '.tools-channel-grid, .tools-spec-foot'],
        ['.perm-col', '.perm-spec-list'],
      ]) {
        const rows = new Map();
        for (const node of el.querySelectorAll(card)) {
          const row = node.getBoundingClientRect().top;
          const positions = [...node.querySelectorAll(fields)].map(field => field.getBoundingClientRect().top);
          const first = rows.get(row);
          if (!first) rows.set(row, positions);
          else if (positions.some((y, i) => Math.abs(y - first[i]) > 1)) misaligned.push([card, first, positions]);
        }
      }
      for (const [row, mark, label] of [
        ['.agents-deck-row', '.agents-row-badge', 'h3'],
        ['.perm-col-emblem', '.perm-glyph-tile', 'strong'],
        ['.network-mode', '.network-mode-icon', 'strong'],
        ['.secret-vault-guide', 'svg', 'strong'],
        ['.desktop-permission-head', '.desktop-permission-mark', 'h3'],
      ]) {
        for (const node of el.querySelectorAll(row)) {
          const icon = node.querySelector(mark)?.getBoundingClientRect();
          const title = node.querySelector(label)?.getBoundingClientRect();
          if (!icon?.height || !title?.height) continue;
          if (Math.abs(icon.top + icon.height / 2 - title.top - title.height / 2) > 4) stacked.push(row);
        }
      }
      const title = el.querySelector('h1');
      const frame = el.querySelector('.settings-page-frame');
      const rect = frame.getBoundingClientRect();
      const heading = title.getBoundingClientRect();
      const style = getComputedStyle(title);
      const header = title.closest('.settings-page-header');
      const groups = el.querySelector('.settings-preference-groups');
      const head = header.getBoundingClientRect();
      const actions = header.querySelector('.settings-page-header-actions')?.getBoundingClientRect();
      const first = el.querySelector('.settings-preference-card');
      const card = first?.getBoundingClientRect();
      const bounds = el.getBoundingClientRect();
      return {
        headerHeight: head.height,
        actionInset: actions ? head.right - actions.right : 0,
        groupOffset: groups && groups.parentElement === header.parentElement ? groups.getBoundingClientRect().top - head.bottom : null,
        header: title.innerText, stacked, misaligned, overflow: el.scrollWidth - el.clientWidth,
        left: heading.left - rect.left, top: heading.top - bounds.top,
        width: rect.width, type: [style.fontSize, style.fontWeight],
        decoration: !!document.querySelector('.settings-page-header-icon, .spatial-header .spatial-location'),
        border: getComputedStyle(header).borderBottomWidth,
        inset: getComputedStyle(frame).getPropertyValue('--settings-group-inset').trim(),
        gap: groups ? getComputedStyle(groups).rowGap : null,
        cardOffsets: card ? [card.left - rect.left, rect.right - card.right] : [],
      };
    });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      const file = id + (theme === 'light' ? '' : '-dark') + '.png';
      await content.screenshot({ path: path.join(output, file), scale: 'css', animations: 'disabled' });
    }
    if (id === 'notifications') {
      const frame = content.locator('.settings-page-frame');
      await frame.evaluate(el => { el.style.width = '480px'; });
      const title = await frame.locator('h1').boundingBox();
      const actions = await frame.locator('.settings-page-header-actions').boundingBox();
      assert.ok(actions.y >= title.y + title.height && Math.abs(actions.x - title.x) < 1);
      await frame.locator('.settings-page-header').screenshot({ path: path.join(output, 'notifications-narrow.png'), scale: 'css', animations: 'disabled' });
      await frame.evaluate(el => { el.style.removeProperty('width'); });
    }
    if (id === 'agent-roles' || id.startsWith('agent-roles-')) {
      const toolbar = content.locator('.agents-roles-toolbar');
      const tabHeight = (await toolbar.locator('.settings-tabs').boundingBox()).height;
      const heights = await toolbar.locator('.agents-roles-toolbar-actions > :is(.search-field, .primary-button, .secondary-button)')
        .evaluateAll(nodes => nodes.map(el => el.getBoundingClientRect().height));
      assert.ok(heights.length && heights.every(height => height === tabHeight), id + ' toolbar heights ' + heights);
    }
    if (id === 'agent-roles-1' || id === 'agent-roles-2') {
      const title = content.locator('.settings-page-header h1');
      const original = await title.boundingBox();
      await content.locator('.role-directory-main, .tm-char-card').first().click();
      const barTitle = page.locator('.spatial-header .studio-panel-source-title');
      await barTitle.waitFor();
      assert.equal(await barTitle.innerText(), 'Bot');
      assert.ok(await title.isHidden());
      assert.ok(await content.locator('.agents-roles-toolbar-actions').isVisible());
      await page.keyboard.press('Escape');
      await title.waitFor();
      assert.ok(await barTitle.isHidden());
      assert.deepEqual(await title.boundingBox(), original);
    }
    if (id === 'general') {
      const group = content.getByRole('group', { name: '工作步骤展示' });
      const original = await group.locator('[aria-pressed=true]').innerText();
      const other = group.locator('[aria-pressed=false]').first();
      const thumb = group.locator('.settings-segments-thumb');
      const transitions = () => thumb.evaluate(el => el.getAnimations().map(animation => animation.transitionProperty));
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await other.click();
      assert.ok((await transitions()).includes('transform'));
      const frame = content.locator('.settings-page-frame');
      const fits = await thumb.evaluate(async el => {
        el.closest('.settings-page-frame').style.width = '480px';
        // Let ResizeObserver run without waiting for a slide to finish.
        for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
        const rect = el.getBoundingClientRect();
        const selected = el.parentElement.querySelector('[aria-pressed=true]').getBoundingClientRect();
        return ['x', 'y', 'width', 'height'].every(key => Math.abs(rect[key] - selected[key]) < 1);
      });
      assert.ok(fits, 'a resized control should immediately fit the selected label');
      assert.deepEqual(await transitions(), [], 'a resized control should immediately fit the selected label');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await group.getByRole('button', { name: original, exact: true }).click();
      assert.deepEqual(await transitions(), []);
      await frame.evaluate(el => { el.style.removeProperty('width'); });
      await page.emulateMedia({ reducedMotion: null });
      const toggle = page.locator('.studio-sidebar-toggle');
      const header = page.locator('.spatial-stage > .spatial-header');
      const inbox = header.locator('.spatial-inbox-btn');
      const drawer = page.locator('.needs-you-dialog');
      const checkTitlebar = async () => {
        // Playwright clicks bypass Electron's native drag hit testing.
        // Check the overlapping header's drag bounds separately.
        const drag = header.locator('.spatial-header-left');
        const rect = await drag.boundingBox();
        const forward = await page.locator('.studio-sidebar-nav-btn').last().boundingBox();
        assert.equal(await header.evaluate(el => getComputedStyle(el).webkitAppRegion), 'no-drag');
        assert.ok(rect.x >= forward.x + forward.width);
        assert.ok(rect.x + rect.width <= (await inbox.boundingBox()).x);
        const feedback = async button => {
          const sample = () => button.evaluate(el => {
            const style = getComputedStyle(el);
            return [el.offsetWidth, el.offsetHeight, el.querySelector('svg').getBoundingClientRect().width,
              style.webkitAppRegion, style.backgroundColor, style.color, style.opacity];
          });
          await button.hover();
          await page.waitForTimeout(180);
          const hover = await sample();
          await page.mouse.down();
          await page.waitForTimeout(180);
          const pressed = await sample();
          await page.mouse.up();
          return { hover, pressed };
        };
        const right = await feedback(inbox);
        await drawer.waitFor();
        assert.equal(await inbox.getAttribute('aria-expanded'), 'true');
        await drawer.getByRole('button', { name: '关闭收件箱' }).click();
        await drawer.waitFor({ state: 'detached' });
        assert.equal(await inbox.getAttribute('aria-expanded'), 'false');
        const left = await feedback(toggle);
        assert.deepEqual(right, left);
        assert.deepEqual(left.hover.slice(0, 2), [28, 28]);
        assert.equal(left.hover[3], 'no-drag');
        assert.ok(Number(left.pressed.at(-1)) < Number(left.hover.at(-1)));
        await page.waitForTimeout(350);
      };
      const geometry = () => page.evaluate(() => {
        const center = selector => {
          const rect = document.querySelector(selector).getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        };
        return {
          toggle: center('.studio-sidebar-toggle svg'),
          back: center('.studio-sidebar-nav-btn:first-child svg'),
          forward: center('.studio-sidebar-nav-btn:last-child svg'),
          inbox: center('.spatial-inbox-btn svg'),
          edge: document.querySelector('.studio-sidebar').getBoundingClientRect().right,
          rail: document.querySelector('.studio-sidebar-inner').getBoundingClientRect().width,
        };
      });
      const open = await geometry();
      assert.equal(open.edge - open.forward.x, 26);
      await page.screenshot({ path: path.join(output, 'titlebar-expanded.png'), scale: 'css' });
      await checkTitlebar();
      const closed = await geometry();
      assert.deepEqual(closed.toggle, open.toggle);
      assert.equal(closed.rail, open.rail);
      assert.equal(closed.back.x - closed.toggle.x, 36);
      assert.equal(closed.forward.x - closed.back.x, 36);
      for (const state of [open, closed]) {
        assert.equal(state.back.y, state.toggle.y);
        assert.equal(state.forward.y, state.toggle.y);
        if (process.platform === 'darwin') {
          assert.equal(state.inbox.y, state.toggle.y);
          assert.equal(state.toggle.y, 24);
          assert.ok(state.toggle.x >= 100);
        }
      }
      const bounds = await header.boundingBox();
      assert.equal((await content.boundingBox()).y, bounds.y);
      await page.mouse.move(0, 0);
      await page.screenshot({ path: path.join(output, 'titlebar.png'), scale: 'css' });
      await content.evaluate(el => el.scrollTo({ top: 180, behavior: 'instant' }));
      assert.ok(await content.evaluate(el => el.scrollTop > 40));
      assert.deepEqual(await header.boundingBox(), bounds);
      await page.screenshot({ path: path.join(output, 'titlebar-scroll.png'), scale: 'css' });
      await content.evaluate(el => el.scrollTo({ top: 0, behavior: 'instant' }));
      await checkTitlebar();
      assert.deepEqual(await geometry(), open);
    }
    report[id].narrowOverflow = await content.evaluate(el => {
      const main = el.querySelector('.settings-page-frame');
      const width = main.style.width;
      const header = main.querySelector('.settings-page-header');
      let overflow = 0;
      for (const size of [480, 360]) {
        main.style.width = size + 'px';
        overflow = Math.max(overflow, header.scrollWidth - header.clientWidth);
        if (size === 480) overflow = Math.max(overflow, main.scrollWidth - main.clientWidth);
      }
      main.style.width = width;
      return overflow;
    });
    const filename = requested.length ? 'report-selected.json' : 'report.json';
    await writeFile(path.join(output, filename), JSON.stringify(report, null, 2));
    console.log(id, report[id].header, report[id].stacked, report[id].overflow, report[id].narrowOverflow);
  }
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(profile, { force: true, recursive: true });
}
