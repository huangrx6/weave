/** Compare the actual surfaces of settings controls in isolated profiles. Does not click action buttons. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import './fixtures/control-styles.mjs';

const output = fileURLToPath(new URL('../../.qa/settings-states/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'workspace');
const selector = 'button, input, textarea, select, summary, [href], [role=button], [role=switch], [role=radio], [role=tab]';
const themes = ['light', 'dark'];
const report = [];
let app, page;

function read(el) {
  if (!el.isConnected || !el.getClientRects().length || el.closest('[inert]')) return;
  const closed = el.closest('details:not([open])');
  if (closed && !closed.querySelector(':scope > summary')?.contains(el)) return;
  const css = getComputedStyle(el);
  if (css.visibility === 'hidden') return;
  const box = el.getBoundingClientRect();
  const label = el.closest('label');
  const target = el.closest('.search-field') ?? (css.opacity === '0' && label ? label : el);
  const s = getComputedStyle(target);
  const icon = target.querySelector('svg');
  const rect = icon?.getBoundingClientRect();
  return {
    id: [target.parentElement.className, target.localName, target.className, el.getAttribute('role') || el.type].join('/'),
    width: Math.round(box.width), height: Math.round(target.getBoundingClientRect().height),
    field: el.matches('.pi-select-trigger') || target.classList.contains('search-field'),
    disabled: el.matches(':disabled,[aria-disabled=true]'),
    selected: el.matches(':checked,[aria-pressed=true],[aria-checked=true],[aria-selected=true]'),
    hover: target.matches(':hover'), keyboard: el.matches(':focus-visible'),
    text: s.color, bg: s.backgroundColor, border: s.borderColor, radius: s.borderTopLeftRadius,
    shadow: s.boxShadow, outline: s.outlineStyle, offset: s.outlineOffset,
    icon: rect && [rect.width, rect.height, getComputedStyle(icon).color],
  };
}

async function inspect(id, theme) {
  const content = page.locator('.settings-content');
  await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  await content.locator('h1').first().waitFor();
  await page.mouse.move(2, 2);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const states = [];
  const name = id + '-' + theme;
  await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css', animations: 'disabled' });
  // Expand sections after the first-screen capture. Leave destructive actions untouched.
  const opened = [];
  for (const summary of await content.locator('details:not([open]) > summary').elementHandles()) {
    if (!await summary.isVisible() || await summary.evaluate(el => el.parentElement.open)) continue;
    await summary.click();
    opened.push(summary);
  }
  await page.mouse.move(2, 2);
  const controls = await content.locator(selector).elementHandles();
  await page.keyboard.press('Tab');
  for (const el of controls) {
    const rest = await el.evaluate(read);
    if (!rest) continue;
    const record = { rest };
    states.push(record);
    const point = await el.evaluate(el => {
      const node = (getComputedStyle(el).opacity === '0' && el.closest('label')) || el;
      node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const { x, y, width, height } = node.getBoundingClientRect();
      const a = x + width / 2, b = y + height / 2;
      if (node.contains(document.elementFromPoint(a, b))) return [a, b];
    });
    if (point) {
      await page.mouse.move(...point);
      record.over = await el.evaluate(read);
      await page.mouse.move(2, 2);
    }
    if (rest.disabled) continue;
    if (await page.evaluate(() => document.documentElement.dataset.focusModality !== 'keyboard')) {
      await page.keyboard.press('Tab');
    }
    await el.evaluate(node => node.focus({ preventScroll: true }));
    record.focus = await el.evaluate(read);
    await el.evaluate(node => node.blur());
  }
  for (const el of controls) await el.dispose();
  for (const summary of opened.reverse()) {
    if (await summary.isVisible() && await summary.evaluate(el => el.parentElement.open)) await summary.click();
    await summary.dispose();
  }
  await content.evaluate(n => n.scrollTo({ top: 0, behavior: 'instant' }));
  await writeFile(path.join(output, name + '.json'), JSON.stringify(states));
  report.push({ id, theme, states });
  console.log(name, states.length);
}

try {
  await mkdir(workspace);
  ({ app, page } = await launchTestDesktop(workspace, profile, 1396, 872));
  const requested = process.argv.slice(2);
  for (const theme of themes) {
    await page.evaluate(theme => localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme })), theme);
    await page.reload();
    await page.locator('.spatial-shell').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '切换空间' }).click();
    await page.getByRole('menuitemradio', { name: '系统设置' }).click();
    await page.addStyleTag({ content: '.settings-content *, .settings-content *::before, .settings-content *::after { transition-duration: 0s !important; transition-delay: 0s !important; }' });
    const nav = page.locator('[data-settings-page]');
    await nav.first().waitFor();
    const ids = await nav.evaluateAll(nodes => nodes.map(el => el.dataset.settingsPage));
    assert.ok(ids.length && requested.every(id => ids.includes(id)));
    for (const id of requested.length ? requested : ids) {
      const button = page.locator('[data-settings-page="' + id + '"]');
      await button.click();
      const body = page.locator('.settings-content');
      await body.getByRole('heading', { name: await button.innerText(), level: 1, exact: true }).waitFor();
      await inspect(id, theme);
      const tabs = body.locator('[role=tablist]').first().getByRole('tab');
      const count = await tabs.count();
      const selected = await tabs.evaluateAll(nodes => nodes.findIndex(n => n.getAttribute('aria-selected') === 'true'));
      let variant = 0;
      for (let i = 0; i < count; i++) {
        if (i === selected) continue;
        if (!await tabs.nth(i).isVisible() || !await tabs.nth(i).isEnabled()) continue;
        await tabs.nth(i).click();
        await inspect(id + '-' + ++variant, theme);
      }
    }
  }
  assert.deepEqual(...themes.map(t => report.filter(r => r.theme === t).map(r => r.id)));
  for (const theme of themes) {
    const views = report.filter(r => r.theme === theme);
    const reference = views.flatMap(v => v.states).find(({ rest }) => rest.field && !rest.disabled)?.rest;
    for (const { id, states } of views) {
      // A fresh profile has no archived sessions or archive actions.
      assert.ok(id === 'archives' || states.length, id + ' has no controls');
      for (const { rest, focus } of states) {
        const label = [theme, id, rest.id].join(' ');
        if (rest.disabled) continue;
        if (rest.id.includes('is-danger-hover') && focus?.keyboard) {
          assert.notEqual(rest.text, focus.text, label + ' destructive keyboard feedback');
        }
        if (rest.field && reference) {
          for (const prop of ['bg', 'border', 'height', 'radius']) {
            assert.equal(rest[prop], reference[prop], label + ' ' + prop);
          }
          if (focus?.keyboard) assert.notEqual(focus.border, rest.border, label + ' focus indicator');
        }
        if (rest.id.startsWith('settings-page-header-actions/button/') && reference) {
          assert.equal(rest.height, reference.height, label + ' height');
        }
      }
    }
  }
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
