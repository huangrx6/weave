import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const root = fileURLToPath(new URL('../../..', import.meta.url));

export async function launchTestDesktop(workspace, profile, width, height, {
  executablePath, extraArgs = [], development = false, environment = process.env,
} = {}) {
  const env = { ...environment, PI_WORKSPACE: workspace, PI_STUDIO_USER_DATA: profile, PI_STUDIO_DB: path.join(profile, 'studio.sqlite') };
  delete env.ELECTRON_RUN_AS_NODE;
  if (development) env.PI_STUDIO_DEV = '1';
  else delete env.PI_STUDIO_DEV;
  const args = ['--disable-background-networking', '--use-mock-keychain', ...extraArgs];
  if (!executablePath) args.unshift(root);
  const app = await _electron.launch({ executablePath, args, cwd: workspace, env });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [width, height]);
    // Vite transforms each workspace view on demand, including after a reload.
    page.setDefaultTimeout(development ? 120000 : 10000);
    if (development) page.setDefaultNavigationTimeout(240000);
    await page.waitForFunction(() => !!window.piApi?.createConversation, undefined, { polling: 100, timeout: development ? 300000 : 30000 });
    return { app, page };
  } catch (error) {
    await app.close();
    throw error;
  }
}

// A fresh profile opens personal chat. Project scenarios explicitly navigate
// through the real switcher before preparing fixtures or reloading a deep link.
// Startup timing and chat-first tests continue to use launchTestDesktop.
export async function launchProjectDesktop(...args) {
  const desktop = await launchTestDesktop(...args);
  const { app, page } = desktop;
  try {
    await page.locator('.studio-sidebar').waitFor({ timeout: page.url().startsWith('http') ? 240000 : 30000 });
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    if (!await page.locator('.studio-sidebar[data-rail=projects]').count()) {
      await page.getByRole('button', { name: /^切换空间/ }).click();
      await page.getByRole('menuitemradio', { name: '项目空间', exact: true }).click();
    }
    await page.locator('.spatial-workspace[data-page=desktop]').waitFor();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    return desktop;
  } catch (error) {
    await app.close();
    throw error;
  }
}

export async function runPaletteCommand(page, title) {
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.locator('dialog.command-palette');
  await palette.getByRole('combobox').fill(title);
  await palette.getByRole('option', { name: title, exact: true }).click();
  await palette.waitFor({ state: 'hidden' });
}

export async function openThreadFiles(page) {
  const panel = page.locator('.rw-frame:visible');
  if (!await panel.isVisible()) await page.getByRole('button', { name: '摘要', exact: true }).click();
  await panel.getByRole('button', { name: '添加工具', exact: true }).click();
  const start = panel.locator('.rw-start');
  await start.getByRole('region', { name: '打开', exact: true })
    .getByRole('button', { name: '项目文件', exact: true }).click();
  await start.waitFor({ state: 'hidden' });
}

export async function configureTestModel(page, cwd, baseUrl) {
  await page.evaluate(async ({ baseUrl, cwd }) => {
    const api = window.piApi, providerId = 'desktop-qa', ref = providerId + '/check';
    await api.addProvider({ cwd, providerId, name: '验收模型', api: 'openai-completions', baseUrl, apiKey: 'local-test-only' });
    await api.addCustomModel({ cwd, providerId, modelId: 'check', name: '验收模型', contextWindow: 64000, maxTokens: 1024 });
    await api.setEnabledModels({ cwd, models: [ref] });
    await api.setDefaultModel(ref, cwd);
  }, { baseUrl, cwd });
}

export async function selectTestSession(page, cwd, id) {
  const conversations = page.locator('[data-sidebar-section="conversations"]');
  if (await conversations.getAttribute('aria-current') !== 'page') await conversations.click();
  const tree = await page.evaluate(async target => (await window.piApi.state(target)).workspaces.find(w => w.cwd === target)?.worktree, cwd);
  if (tree) {
    const project = page.locator('[data-sidebar-key=' + JSON.stringify('project:' + tree.projectRoot) + '] > .workspace-row');
    if (await project.getAttribute('aria-expanded') === 'false') await project.click();
  }
  const group = page.locator('[data-workspace-cwd="' + cwd + '"] .workspace-row');
  if (await group.getAttribute('aria-expanded') === 'false') await group.click();
  const row = page.locator('[data-session-id="' + id + '"] .session-row');
  await row.locator('.session-title').click();
  await page.waitForFunction(id => document.querySelector('.session-row.is-active')?.closest('[data-session-id]')?.dataset.sessionId === id, id);
}

export async function assertSettingsRowLinkHover(page, link, rowSelector) {
  const appearance = () => link.evaluate(async (button, rowSelector) => {
    const row = button.closest(rowSelector);
    const animations = row.getAnimations({ subtree: true }).filter(animation => animation.effect?.getTiming().iterations !== Infinity);
    await Promise.allSettled(animations.map(animation => animation.finished));
    const title = button.querySelector('strong, code') ?? button;
    const indicator = button.querySelector('.settings-row-link-indicator');
    return {
      backgrounds: [getComputedStyle(row).backgroundColor, getComputedStyle(button).backgroundColor,
        getComputedStyle(button, '::before').backgroundColor],
      title: getComputedStyle(title).color,
      indicator: getComputedStyle(indicator).color,
    };
  }, rowSelector);
  await page.mouse.move(0, 0);
  const idle = await appearance();
  await link.hover();
  const hovered = await appearance();
  assert.deepEqual(hovered.backgrounds, idle.backgrounds, `${rowSelector} keeps its background on hover`);
  assert.notEqual(hovered.title, idle.title, `${rowSelector} gives feedback on the title`);
  assert.equal(hovered.indicator, hovered.title, `${rowSelector} highlights the title and indicator together`);
}

export function preferenceLayout(root, selectors) {
  return root.evaluate((page, { section, control, description, value }) => {
    const rect = selector => page.querySelector(selector).getBoundingClientRect();
    const type = selector => {
      const style = getComputedStyle(page.querySelector(selector));
      return [style.fontSize, style.fontWeight, style.lineHeight];
    };
    const cards = [...page.querySelectorAll('.settings-preference-card')].map(card => card.getBoundingClientRect());
    return {
      titleLeft: rect('h1').left, headerRight: rect('.settings-page-header').right,
      outerLeft: cards[0].left, outerRight: cards[0].right,
      innerLeft: rect(section).left, innerRight: rect(control).right,
      headerGap: cards[0].top - rect('.settings-page-header').bottom,
      cardGap: cards[1] ? cards[1].top - cards[0].bottom : null,
      titleType: type('h1'), sectionType: type(section), descriptionType: type(description), valueType: value ? type(value) : null,
    };
  }, selectors);
}
