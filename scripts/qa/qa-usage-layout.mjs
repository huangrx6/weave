/** Exercise the built desktop through the real usage ledger, IPC and settings UI. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const qa = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(qa, { recursive: true });
const output = await mkdtemp(path.join(qa, 'usage-layout-'));
console.log('Usage dashboard screenshots:', output);
const profile = path.join(output, 'profile');
const workspace = path.join(profile, 'demo');
const docs = path.join(profile, 'docs');
const now = Date.now();

// Ingest local test events only. No provider credentials, API calls or IPC overrides.
function seed({ app }, { workspace, docs, now, multiple, removed }) {
  const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
  const database = require('./electron/main/core/studio-db.cjs').getStudioDatabase();
  const { handleCompletedModelRequest, recordExternalEngineUsage } = require('./electron/main/domains/usage/index.cjs');
  const atDay = offset => {
    const date = new Date(now);
    date.setDate(date.getDate() + offset);
    return date.getTime();
  };
  const record = (id, offset, fields) => {
    const at = atDay(offset);
    handleCompletedModelRequest({
      requestId: 'usage-demo-' + id, at, finishedAt: at + 1500, durationMs: 1500, status: 'done', stopReason: 'stop',
      conversationId: '7001', providerId: 'qa-deepseek', modelId: 'deepseek-flash',
      input: 2000, output: 1000, cacheRead: 9000, cacheWrite: 1000, cost: 0.013, costFromProvider: true, ...fields,
    }, { database, allCatalogs: [], broadcast: false });
  };
  if (removed) {
    // The wide-screen regression has no other providers or priced traffic.
    const providerId = 'qa-opencode';
    database.upsertWorkspace({ name: 'Weave', cwd: workspace });
    database.upsertProvider({ id: providerId, name: 'OpenCode', billingMode: 'plan', enabled: false });
    database.upsertModel({ providerId, modelId: 'deepseek-flash', name: 'DeepSeek V4.1 Flash', enabled: false });
    database.upsertModel({ providerId, modelId: 'hy4-flash', name: 'Hy4 Flash', enabled: false });
    const projects = ['Weave Docs', 'Studio Web', 'Design System', 'Mobile', 'Extensions', 'Samples'].map(name => {
      const cwd = workspace + '-' + name.toLowerCase().replaceAll(' ', '-');
      database.upsertWorkspace({ name, cwd });
      return cwd;
    });
    // Team bindings keep their IDs, while display names live in the role library.
    const roles = ['软件架构师', '前端开发', '后端开发', '资料分析员'].map((name, i) => ({ id: 'demo-' + i, name }));
    database.setSetting('studio.subagentProfiles.v1', roles);
    roles.forEach(({ id, name }, i) => {
      database.insertConversation({ id: String(8000 + i), publicId: id, workspace, kind: 'durable', title: name });
      database.db.prepare("INSERT INTO weave_team_bots(id, name) VALUES (?, '')").run(id);
      database.db.prepare(`INSERT INTO weave_team_threads
        (id, seq_no, workspace, title, bot_preset_id, durable_conversation_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, i + 1, workspace, name, id, id, now, now);
    });
    // Offset from today, request count, input including cache, cache hit rate in tenths of a percent.
    const days = [
      [-16, 12, 44000, 810], [-14, 31, 92000, 936], [-11, 15, 59000, 882], [-8, 38, 84000, 918],
      [-6, 26, 69000, 860], [-4, 46, 110000, 952], [-1, 39, 78000, 907], [0, 83, 116000, 941],
    ];
    for (const [offset, count, prompt, rate] of days) {
      const cacheRead = prompt * rate / 1000;
      for (let i = 0; i < count; i++) {
        const cwd = offset === -16 ? removed : i % 3 ? workspace : projects[(i / 3) % projects.length];
        record('overview-' + offset + '-' + i, offset, {
          providerId, modelId: i % 7 < 2 ? 'hy4-flash' : 'deepseek-flash',
          conversationId: cwd === workspace ? String(8000 + (i % roles.length)) : undefined, workspace: cwd,
          input: prompt - cacheRead - 500, cacheRead, cacheWrite: 500, output: 750 + 10 * i,
          cost: 0, costFromProvider: false,
        });
      }
    }
    return;
  }
  if (!multiple) {
    database.upsertWorkspace({ name: 'Weave', cwd: workspace });
    database.insertConversation({ id: '7001', publicId: 'usage-qa-main', workspace, kind: 'durable', title: '项目架构梳理' });
    database.upsertProvider({ id: 'qa-deepseek', name: 'DeepSeek', enabled: false });
    database.upsertModel({ providerId: 'qa-deepseek', modelId: 'deepseek-flash', name: 'DeepSeek V4.1 Flash', enabled: false });
    // Only the last request contributes to the seven-day model chart.
    record('old', -45);
    record('earlier', -9);
    record('recent', -1);
    return;
  }
  database.upsertWorkspace({ name: 'Weave Docs', cwd: docs });
  database.insertConversation({ id: '7002', publicId: 'usage-qa-docs', workspace: docs, kind: 'durable', title: '检查文档' });
  database.upsertModel({ providerId: 'qa-deepseek', modelId: 'deepseek-pro', name: 'DeepSeek V4 Pro', enabled: false });
  database.upsertProvider({ id: 'qa-studio', name: 'Studio', billingMode: 'plan', enabled: false });
  database.upsertModel({ providerId: 'qa-studio', modelId: 'studio-code', name: 'Studio Code Long Context Preview', enabled: false });
  database.upsertModel({ providerId: 'qa-studio', modelId: 'studio-mini', name: 'Studio Code Mini', enabled: false });
  const hits = [3, 6, 11, 4, 7, 8, 6, 12, 3, 7, 10, 8, 18, 5, 4, 13, 18, 22, 14, 6, 12, 17, 5, 7, 13, 20, 16];
  hits.forEach((hit, i) => {
    record('pro-' + i, i + 1 - hits.length, {
      modelId: 'deepseek-pro', input: 5000, cacheRead: hit * 1000, output: 350 * hit, cost: hit * 0.004,
    });
    if (i % 3 === 0) record('plan-' + i, i + 1 - hits.length, {
      providerId: 'qa-studio', modelId: 'studio-code', conversationId: '7002', sourceKind: 'subagent',
      cost: 0, costFromProvider: false, cacheRead: 500, cacheWrite: 0,
    });
  });
  // A single provider with several models covered by one subscription.
  for (const offset of [-327, -268, -172, -104, -55, -18, -3]) {
    record('mini' + offset, offset, {
      providerId: 'qa-studio', modelId: 'studio-mini', conversationId: '7002', sourceKind: 'subagent',
      cost: 0, costFromProvider: false, cacheRead: 2000, cacheWrite: 0,
    });
  }
  recordExternalEngineUsage({
    requestId: 'external:demo:1', workspace, engine: 'codex', engineName: 'Codex CLI', protocol: 'acp',
    modelId: 'GPT-6.3 Astra', agent: 'qa', agentName: '前端开发', at: atDay(-2), totalTokens: 64500,
  }, { database });
}

let app, page;
try {
  await mkdir(workspace, { recursive: true });
  await mkdir(docs);
  const errors = [];
  const openSettings = async (cwd, dataDir, width, height) => {
    ({ app, page } = await launchTestDesktop(cwd, dataDir, width, height));
    page.on('pageerror', error => errors.push(error.message));
    await page.locator('.spatial-shell').waitFor({ timeout: 25000 });
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '切换空间' }).click();
    await page.getByRole('menuitemradio', { name: '系统设置' }).click();
  };
  await openSettings(workspace, profile, 1396, 900);
  // Keep the entire settings column inside its scroll container for screenshots.
  await page.setViewportSize({ width: 1396, height: 1320 });
  const usage = page.locator('.usage-settings');
  const footer = usage.locator('.usage-footer');
  const refresh = footer.getByRole('button', { name: '刷新用量' });
  const currency = footer.getByRole('button', { name: /^显示币种/ });
  const dimension = key => usage.locator('.usage-dimension[data-dimension="' + key + '"]');
  const card = dimension('model');
  const rows = card.locator('button.usage-model-row');
  const detail = card.locator('.usage-row-detail');
  const trend = usage.locator('.usage-summary-section .usage-trend');
  const dates = trend.locator('.usage-trend-dates button[data-date]');
  const main = rows.filter({ hasText: 'DeepSeek V4.1 Flash' });
  const metric = key => usage.locator('button.usage-metric[data-metric="' + key + '"]');
  const select = async (label, name) => {
    await usage.getByRole('button', { name: label }).click();
    await page.getByRole('option', { name, exact: true }).click();
  };
  const settle = target => target.evaluate(async el => {
    await new Promise(resolve => requestAnimationFrame(resolve));
    const animations = el.getAnimations({ subtree: true }).filter(a => a.effect?.getTiming().iterations !== Infinity);
    await Promise.allSettled(animations.map(a => a.finished));
  });
  const capture = async (target, file) => {
    await page.mouse.move(5, 5);
    await settle(target);
    const viewport = page.viewportSize();
    const requiredHeight = Math.ceil((await target.boundingBox()).height) + 160;
    if (viewport.height < requiredHeight) {
      await page.setViewportSize({ ...viewport, height: requiredHeight });
      await settle(target);
    }
    await target.scrollIntoViewIfNeeded();
    const clip = await target.evaluate(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      const inset = Math.max(0, Math.min(12, x, y, innerWidth - x - width, innerHeight - y - height));
      return { x: x - inset, y: y - inset, width: width + 2 * inset, height: height + 2 * inset };
    });
    await page.screenshot({ path: path.join(output, file + '.png'), clip, scale: 'css', animations: 'disabled' });
  };
  const checkExpanded = async (section, index = 0) => {
    const trigger = section.locator('button.usage-model-row').nth(index);
    const triggerBox = () => trigger.evaluate(el => {
      const box = el.getBoundingClientRect();
      const parent = el.closest('.usage-row').getBoundingClientRect();
      return [box.left - parent.left, box.top - parent.top, box.width, box.height];
    });
    const before = await triggerBox();
    await trigger.click();
    const panel = section.locator('.usage-row-detail');
    await panel.waitFor();
    await settle(section);
    assert.deepEqual(await triggerBox(), before, 'expanding a row preserves the trigger position and size');
    const spacing = await panel.evaluate(el => {
      const container = el.closest('.usage-row');
      const bounds = container.getBoundingClientRect();
      const row = container.querySelector('.usage-model-row').getBoundingClientRect();
      const previous = container.previousElementSibling;
      const start = previous.matches('.usage-column-labels') ? previous.getBoundingClientRect().bottom
        : bounds.top + parseFloat(getComputedStyle(container).borderTopWidth);
      const detail = el.getBoundingClientRect();
      const contents = [...el.children].map(child => child.getBoundingClientRect());
      return {
        edges: [detail.left - row.left, detail.right - row.right],
        gaps: [row.top - start, detail.top - row.bottom, bounds.bottom - detail.bottom],
        padding: [Math.min(...contents.map(c => c.top)) - detail.top, detail.bottom - Math.max(...contents.map(c => c.bottom))],
      };
    });
    assert.deepEqual(spacing.edges, [0, 0], 'expanded detail and trigger share left and right edges');
    assert.deepEqual(spacing.gaps, [8, 8, 8], 'equal space above the trigger, between trigger and detail, and below detail');
    assert.deepEqual(spacing.padding, [8, 8], 'detail content has equal vertical insets');
  };
  const checkLayout = async (root = usage) => {
    await settle(root);
    const overflow = await root.evaluate(el => [el, ...el.querySelectorAll(
      '.settings-page-header, .usage-project-filter, .usage-dimension, .usage-dimension-heading, .usage-column-labels, .usage-model-row, .usage-row-detail, .usage-stat, .usage-trend, .usage-models-card, .usage-insights, .usage-composition, .usage-active-days, .usage-day-row, .usage-footer')]
      .filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className));
    assert.deepEqual(overflow, [], 'dashboard and rows fit the available width');
    const sections = root.locator('.usage-dimension:visible');
    assert.deepEqual(await sections.evaluateAll(nodes => nodes.map(el => el.dataset.dimension)),
      ['model', 'project', 'agent', 'provider', 'engine'], 'show the primary comparisons first, without switching tabs');
    const cards = await sections.evaluateAll(nodes => nodes.map(el => {
      const { left, right, top, bottom } = el.getBoundingClientRect();
      return { left, right, top, bottom, card: el.classList.contains('settings-preference-card'),
        headingBottom: el.querySelector('h2').getBoundingClientRect().bottom,
        bodyTop: el.querySelector('.usage-column-labels, .usage-source-row').getBoundingClientRect().top };
    }));
    for (const [i, card] of cards.entries()) {
      assert.ok(card.card && card.headingBottom < card.bodyTop, 'each card has a dedicated title row');
      if (i) {
        const previous = cards[i - 1];
        assert.ok(card.top - previous.bottom >= 12 || card.left - previous.right >= 12, 'separate adjacent cards');
      }
    }
    assert.equal(await root.locator('.usage-dimensions, button.usage-day-row').count(), 0);
    assert.equal(await root.getByRole('button', { name: /调用记录|查看趋势|收起趋势/ }).count(), 0);
    const columns = await root.locator('.usage-models-card').evaluate(el => {
      const rows = [...el.querySelectorAll('.usage-row-grid')];
      // The hover target extends into the card padding on both sides.
      for (const row of el.querySelectorAll('.usage-column-labels, .usage-model-row')) {
        const card = row.closest('.usage-dimension').getBoundingClientRect();
        const bounds = row.getBoundingClientRect();
        if (bounds.left < card.left || bounds.right > card.right) throw new Error('Row outside card: ' + row.innerText);
      }
      return ['totalTokens', 'requests', 'cacheHitRatio', 'cost'].map(name => {
        const cells = rows.map(row => row.querySelector('.usage-col-' + name)).filter(cell => cell?.getClientRects().length);
        return { name, rows: rows.length, edges: cells.map(cell => cell.getBoundingClientRect().right) };
      });
    });
    for (const { name, rows, edges } of columns) {
      if (!edges.length && name !== 'totalTokens') continue;
      assert.equal(edges.length, rows, name + ' present across all visible rows and headings');
      assert.ok(Math.max(...edges) - Math.min(...edges) < 1, name + ' right edges must align across all tables');
    }
    for (const chart of ['bar', 'dot']) {
      const widths = await root.locator('.usage-chart[data-chart="' + chart + '"] .usage-track')
        .evaluateAll(tracks => tracks.map(track => track.getBoundingClientRect().width));
      if (widths.length > 1) assert.ok(Math.max(...widths) - Math.min(...widths) < 1, chart + ' has consistent track widths');
    }
    const toolbar = root.locator('.settings-page-header');
    assert.equal(await toolbar.locator('button, input, [role="checkbox"]').count(), 2, 'header contains only the two filters');
    assert.equal(await toolbar.locator('.pi-select-trigger').count(), 2);
    const shape = button => button.evaluate(el => [el.getBoundingClientRect().height, getComputedStyle(el).borderRadius]);
    const expected = await shape(toolbar.getByRole('button', { name: /^用量时间范围/ }));
    assert.deepEqual(await shape(toolbar.getByRole('button', { name: /^按项目筛选使用量/ })), expected);
    for (const name of ['模型价格', '刷新用量']) {
      assert.ok(await root.locator('.usage-footer').getByRole('button', { name }).isVisible(), name);
    }
    const [models, insights, actions] = await Promise.all(['.usage-models-card', '.usage-insights', '.usage-footer']
      .map(selector => root.locator(selector).boundingBox()));
    assert.ok(models.y >= insights.y + insights.height - 1 && actions.y >= models.y + models.height - 1,
      'insights precede the breakdowns, followed by the secondary actions');
  };
  const checkDays = async (root, daily) => {
    const dayRows = root.locator('.usage-insights .usage-active-days .usage-day-row');
    const dates = await dayRows.evaluateAll(rows => rows.map(row => row.dataset.date));
    assert.deepEqual(dates, daily.slice(-7).reverse().map(row => row.day), 'latest active days, newest first');
  };
  const dashboard = workspace => page.evaluate(workspace => window.piApi.usageSummary({ view: 'dashboard', days: 365, workspace }), workspace);
  for (const multiple of [false, true]) {
    await app.evaluate(seed, { workspace, docs, now, multiple });
    const { groups, range, daily } = await dashboard();
    assert.equal(groups.model.length, multiple ? 5 : 1);
    if (multiple) {
      assert.equal(groups.provider.length, 3);
      assert.equal(groups.project.length, 2);
      assert.equal(groups.engine.length, 2);
      const external = groups.model.find(row => row.label === 'GPT-6.3 Astra');
      assert.equal(external.totalTokens, 64500);
      assert.equal(external.cacheHitRatio, null);
      assert.equal(external.pricedRequests, 0);
      await refresh.click();
    } else {
      assert.equal(range.requests, 3);
      assert.equal(range.totalTokens, 39000);
      assert.equal(range.cacheHitRatio, 0.75);
      await page.locator('[data-settings-page="usage"]').click();
    }
    await rows.nth(groups.model.length - 1).waitFor();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    assert.equal(await rows.count(), groups.model.length);
    assert.equal(await usage.locator('button.usage-model-row[aria-expanded="true"]').count(), 0);
    assert.equal(await usage.locator('.usage-row-detail').count(), 0);
    assert.equal(await usage.getByRole('checkbox', { name: '包括已移除项目' }).count(), 0);
    await usage.getByRole('button', { name: /^按项目筛选使用量/ }).click();
    await page.getByRole('option', { name: '全部项目', exact: true }).waitFor();
    assert.equal(await page.getByRole('option', { name: '未移除项目', exact: true }).count(), 0);
    await page.keyboard.press('Escape');
    assert.match(await currency.innerText(), /USD/);
    assert.equal(await card.locator('.usage-column-labels > button').count(), multiple ? 4 : 0);
    assert.equal(await usage.locator('.usage-stat button.usage-metric[aria-pressed]').count(), 4);
    assert.equal(await metric('requests').locator('.usage-stat-value').innerText(), String(range.requests));
    assert.match(await usage.getByRole('button', { name: /^用量时间范围/ }).innerText(), /近 1 年/);
    assert.equal(await dates.count(), 365);
    assert.equal(await trend.locator('.usage-trend-calendar').count(), 1);
    assert.equal(await trend.getAttribute('data-layout'), 'weeks');
    assert.equal(await trend.getAttribute('data-metric'), 'tokens');
    assert.equal(await metric('tokens').getAttribute('aria-pressed'), 'true');
    if (!multiple) {
      assert.match(await metric('cache').locator('.usage-stat-value').innerText(), /75(?:\.0+)?%/);
      assert.match(await metric('cache').locator('.usage-stat-detail').innerText(), /27K.*36K/);
      assert.match(await metric('requests').locator('.usage-stat-detail').innerText(), /活跃 3 天/);
    }
    await checkLayout();
    await checkDays(usage, daily);
    const composition = usage.locator('.usage-insights .usage-composition');
    assert.match(await composition.innerText(), /缓存读取/);
    if (multiple) assert.match(await composition.innerText(), /未分类/);
    const state = multiple ? 'many' : 'single';
    for (const theme of ['dark', 'light']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await capture(usage, state + '-' + theme);
    }
    for (const width of [520, 340]) {
      await usage.evaluate((el, width) => { el.style.width = width + 'px'; }, width);
      await capture(usage, state + '-' + width);
      assert.ok((await usage.boundingBox()).width <= width + 1);
      await checkLayout();
      if (width === 340) {
        await checkExpanded(card);
        await checkLayout();
        await rows.first().click();
        await detail.waitFor({ state: 'hidden' });
      }
    }
    await usage.evaluate(el => el.style.removeProperty('width'));
  }

  for (const [name, symbol] of [[/CNY/, '¥'], [/USD/, '$']]) {
    await currency.click();
    await page.getByRole('option', { name }).click();
    await metric('cost').locator('.usage-stat-value').filter({ hasText: symbol }).waitFor();
    assert.match(await currency.innerText(), name);
  }
  await metric('cost').click();
  await select(/^按项目筛选使用量/, 'Weave Docs');
  await main.waitFor({ state: 'hidden' });
  await rows.filter({ hasText: 'Studio Code Mini' }).waitFor();
  const plan = await dashboard(docs);
  assert.equal(plan.groups.provider.length, 1);
  assert.equal(plan.range.plans, plan.range.requests);
  assert.equal(await rows.count(), 2);
  assert.equal(await trend.getAttribute('data-metric'), 'tokens');
  assert.equal(await metric('cost').count(), 0);
  assert.equal(await currency.count(), 0);
  assert.equal(await usage.locator('.usage-stat-value').filter({ hasText: '套餐内' }).count(), 1);
  assert.match(await card.locator('.usage-dimension-label').innerText(), /Studio/);
  assert.equal(await rows.locator('.usage-name small').count(), 0);
  assert.doesNotMatch((await rows.allInnerTexts()).join(' '), /套餐内/, 'shared billing should not repeat in every row');
  await capture(usage, 'subscription');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await capture(usage, 'subscription-dark');
  const engine = dimension('engine');
  const engineRow = engine.locator('button.usage-model-row');
  const engineDetail = engine.locator('.usage-row-detail');
  assert.equal(await engineRow.count(), 1);
  assert.equal(await usage.locator('.usage-source-row').count(), 2);
  await checkExpanded(engine);
  assert.match(await engineDetail.innerText(), /Token 总量[\s\S]*调用次数[\s\S]*缓存命中率/);
  assert.match(await engineDetail.innerText(), /缓存读取/);
  assert.equal(await engineDetail.locator('.usage-trend, .usage-detail-trend').count(), 0);
  await checkLayout();
  await capture(usage, 'subscription-engine');
  await rows.first().click();
  await detail.waitFor();
  assert.equal(await engineRow.getAttribute('aria-expanded'), 'true', 'each section expands independently');
  await rows.first().click();
  await detail.waitFor({ state: 'hidden' });
  await engineRow.click();
  await engineDetail.waitFor({ state: 'hidden' });
  await metric('cache').click();
  await capture(usage, 'subscription-cache');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await select(/^按项目筛选使用量/, '全部项目');
  await main.waitFor();
  const { groups } = await dashboard();
  for (const [key, chart] of Object.entries({ model: 'trend', provider: 'ring', project: 'bar', engine: 'stack', agent: 'dot' })) {
    const section = dimension(key);
    const sectionRows = section.locator('button.usage-model-row');
    assert.equal(await sectionRows.count(), groups[key].length, key);
    const labels = await sectionRows.allTextContents();
    for (const row of groups[key]) assert.ok(labels.some(text => text.includes(row.label)), row.label);
    assert.ok(await section.locator('.usage-chart[data-chart="' + chart + '"]:visible').count(), key + ' chart');
    if (key === 'provider' || key === 'engine') await capture(section, key);
    for (const index of key === 'model' ? [0, 2] : [0]) {
      await checkExpanded(section, index);
      await sectionRows.nth(index).click();
      await section.locator('.usage-row-detail').waitFor({ state: 'hidden' });
    }
  }
  for (const key of ['requests', 'cost', 'tokens', 'cache']) {
    const button = metric(key);
    await button.click();
    assert.equal(await button.getAttribute('aria-pressed'), 'true');
    assert.equal(await trend.getAttribute('data-metric'), key);
    assert.equal(await dates.count(), 365);
    if (key === 'cache') await capture(usage, 'cache');
  }
  const external = rows.filter({ hasText: 'GPT-6.3 Astra' });
  const sort = card.getByRole('button', { name: /^缓存命中率，/ });
  await sort.click();
  assert.match(await rows.first().innerText(), /DeepSeek V4\.1 Flash/);
  assert.match(await rows.last().innerText(), /GPT-6\.3 Astra/);
  await sort.click();
  assert.match(await rows.first().innerText(), /Studio Code/);
  assert.match(await rows.last().innerText(), /GPT-6\.3 Astra/);
  await card.getByRole('button', { name: /^Token，/ }).click();
  await external.click();
  await detail.waitFor();
  assert.match(await detail.innerText(), /未分类/);
  assert.doesNotMatch(await detail.locator('dl').innerText(), /未提供/);
  assert.equal(await detail.getByRole('button', { name: /调用记录|查看趋势|收起趋势/ }).count(), 0);
  await external.click();
  await detail.waitFor({ state: 'hidden' });
  await select(/^用量时间范围/, '今天');
  await trend.waitFor({ state: 'hidden' });
  await rows.first().waitFor();
  assert.equal(await usage.locator('button.usage-metric').count(), 0);
  assert.equal(await usage.locator('.usage-active-days').count(), 0);
  assert.equal(await usage.getByRole('button', { name: /调用记录/ }).count(), 0);
  for (const days of [90, 7]) {
    await select(/^用量时间范围/, '近 ' + days + ' 天');
    await page.waitForFunction(n => document.querySelectorAll('.usage-trend-dates button[data-date]').length === n, days);
    assert.equal(await trend.getAttribute('data-layout'), days === 90 ? 'weeks' : 'strip');
    if (days === 90) {
      await capture(trend, 'calendar');
      const height = (await trend.boundingBox()).height;
      await dates.first().hover();
      await trend.getByText('无调用', { exact: true }).waitFor();
      assert.equal((await trend.boundingBox()).height, height, 'empty days should not shift the rows below');
      await page.mouse.move(5, 5);
    }
  }
  await metric('cache').click();
  await main.click();
  await detail.waitFor();
  await detail.locator('.usage-detail-trend[data-metric="cache"]').waitFor();
  assert.equal(await usage.locator('.usage-trend-calendar').count(), 1, 'only the overview has a calendar');
  const chart = detail.getByRole('slider');
  await chart.press('Home');
  assert.equal(await chart.getAttribute('aria-valuenow'), '1');
  await chart.press('ArrowRight');
  assert.equal(await chart.getAttribute('aria-valuenow'), '2');
  await chart.press('End');
  assert.equal(await chart.getAttribute('aria-valuenow'), await chart.getAttribute('aria-valuemax'));
  await chart.press('ArrowLeft');
  await checkLayout();
  await capture(card, 'model-detail');

  // Match the reported window at CSS scale, without mixing in the prior ledger.
  await app.close();
  app = page = undefined;
  const overviewProfile = path.join(profile, 'overview');
  const active = path.join(overviewProfile, 'demo');
  const removed = path.join(overviewProfile, '原型验证');
  const viewport = { width: 1875, height: 1056 };
  await mkdir(active, { recursive: true });
  await openSettings(active, overviewProfile, viewport.width, viewport.height);
  await page.setViewportSize(viewport);
  await app.evaluate(seed, { workspace: active, removed, now: Date.now() });
  const summary = await dashboard();
  assert.equal(summary.groups.model.length, 2);
  assert.equal(summary.range.requests, 290);
  assert.equal(summary.range.plans, summary.range.requests);
  assert.equal(summary.daily.length, 8);
  assert.ok(summary.projects.some(p => p.removed && p.workspace === removed));
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.locator('[data-settings-page="usage"]').click();
  const overview = page.locator('.usage-settings');
  await overview.locator('.usage-day-row').nth(6).waitFor();
  await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  await page.mouse.move(5, 5);
  await checkLayout(overview);
  await checkDays(overview, summary.daily);
  assert.equal(await overview.locator('[data-dimension="model"] button.usage-model-row').count(), 2);
  assert.equal(await overview.locator('.usage-trend-dates button[data-date]').count(), 365);
  assert.match(await overview.getByRole('button', { name: /^用量时间范围/ }).innerText(), /近 1 年/);
  const projects = overview.getByRole('button', { name: /^按项目筛选使用量/ });
  assert.match(await projects.innerText(), /全部项目/);
  assert.equal(await overview.locator('.usage-stat-value').filter({ hasText: '套餐内' }).count(), 1);
  assert.equal(await overview.getByRole('button', { name: /^显示币种/ }).count(), 0);
  assert.equal(await overview.locator('[data-metric="cache"] .usage-stat-value').innerText(),
    (summary.range.cacheHitRatio * 100).toFixed(1) + '%');
  const visible = await overview.locator('.usage-insights').evaluate(el => {
    const { top, bottom } = el.getBoundingClientRect();
    return Math.min(innerHeight, bottom) - Math.max(0, top);
  });
  assert.ok(visible >= 180, 'insights should visibly occupy the first screen, got ' + visible + 'px');
  await page.screenshot({ path: path.join(output, 'overview-window.png'), scale: 'css', animations: 'disabled' });
  await capture(overview, 'overview-dark');
  const breakdown = overview.locator('.usage-models-card');
  const projectCard = breakdown.locator('[data-dimension="project"]');
  const agentCard = breakdown.locator('[data-dimension="agent"]');
  assert.equal(await projectCard.locator('.usage-model-row').count(), 5);
  assert.match(await agentCard.innerText(), /软件架构师/);
  assert.equal(await agentCard.getByText('未归属智能体', { exact: true }).count(), 1);
  assert.doesNotMatch((await breakdown.locator('.usage-dimension-heading').allTextContents()).join(' '), /%/);
  await capture(breakdown, 'breakdown-dark');
  const modelCard = breakdown.locator('[data-dimension="model"]');
  for (const section of [modelCard, projectCard]) await checkExpanded(section);
  await capture(breakdown, 'expanded-dark');
  for (const section of [modelCard, projectCard]) {
    await section.locator('.usage-model-row').first().click();
    await section.locator('.usage-row-detail').waitFor({ state: 'hidden' });
  }
  await checkExpanded(modelCard, 1);
  await capture(modelCard, 'model-last-dark');
  await modelCard.locator('.usage-model-row').last().click();
  await modelCard.locator('.usage-row-detail').waitFor({ state: 'hidden' });
  await projectCard.getByRole('button', { name: /查看全部/ }).click();
  assert.equal(await projectCard.locator('.usage-model-row').count(), summary.groups.project.length);
  await projectCard.getByRole('button', { name: '收起', exact: true }).click();
  const requests = overview.locator('[data-metric="requests"] .usage-stat-value');
  assert.equal(await requests.innerText(), '290');
  await projects.click();
  const removedOption = page.getByRole('option', { name: /原型验证/ });
  await removedOption.waitFor();
  await page.getByRole('option', { name: '未移除项目', exact: true }).click();
  await requests.filter({ hasText: /^278$/ }).waitFor();
  assert.match(await projects.innerText(), /未移除项目/);
  await projects.click();
  await page.getByRole('listbox').waitFor();
  assert.equal(await removedOption.count(), 0);
  await page.getByRole('option', { name: '全部项目', exact: true }).click();
  await requests.filter({ hasText: /^290$/ }).waitFor();
  await projects.click();
  await removedOption.waitFor();
  await page.keyboard.press('Escape');
  const targetDay = summary.daily.at(-2);
  const day = overview.locator('.usage-day-row[data-date="' + targetDay.day + '"]');
  assert.ok((await day.innerText()).includes((targetDay.cacheHitRatio * 100).toFixed(1) + '%'));
  await overview.locator('.usage-heat-cell[data-date="' + targetDay.day + '"]').click();
  await page.mouse.move(5, 5);
  assert.equal(await overview.locator('.usage-trend-readout time').innerText(), targetDay.day,
    'select a date for inspection without leaving the dashboard');
  assert.deepEqual(errors, []);
  console.log('Usage dashboard checks passed.');
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  try { await app?.close(); }
  finally { await rm(profile, { force: true, recursive: true }); }
}
