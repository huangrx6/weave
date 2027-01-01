import assert from 'node:assert/strict';

// Both conversation types must share the picker layout, but keep their own staged settings.
export function modelPickerChecks({ app, page, button, escape, shot, checkWorkspace }) {
  const modelDialog = page.getByRole('dialog', {name:'切换模型'});
  const modelPanel = modelDialog.locator('.thread-picker-body');
  const searchModels = modelDialog.getByRole('textbox', {name:'搜索模型'});
  const activeEffort = modelDialog.locator('.thinking-level-tab[aria-pressed=true]');
  const quickModel = modelDialog.getByRole('menuitemradio', { name:'Quick', exact:true });
  const pro = modelDialog.getByRole('menuitemradio', {name:'Pro', exact:true});
  // Compare layout widths independently of the dialog's scale-in animation.
  const modelColumns = () => modelPanel.evaluate(el => [...el.children].map(child => child.offsetWidth));
  const directory = modelPanel.locator('.thread-picker-directory');
  const sourceQuota = modelPanel.getByRole('region', { name: 'Model Lab 来源额度' });
  const modelInspector = modelPanel.locator('.model-picker-right');
  const manager = modelPanel.locator('.catalog-model-pane footer').getByRole('button', {name:'管理常用模型'});
  const currentSource = modelPanel.getByRole('button', {name:'Model Lab', exact:true});
  const currentRows = modelPanel.getByRole('group', { name: 'Model Lab', exact: true }).getByRole('menuitemradio');
  const usageDetail = modelPanel.locator('.catalog-usage');

  async function previewSource(name) {
    const source = modelPanel.getByRole('button', { name, exact: true });
    if (await source.getAttribute('aria-expanded') === 'true') await source.click();
    assert.equal(await source.getAttribute('aria-expanded'), 'false');
    await source.click();
    assert.equal(await source.getAttribute('aria-expanded'), 'true');
    assert.equal(await source.getAttribute('aria-pressed'), 'true');
  }

  async function checkQuotaButtons(card) {
    assert.ok(await card.getByRole('button').evaluateAll(buttons => {
      const rects = buttons.map(button => button.getBoundingClientRect());
      return rects.length > 1 && rects.every((a, index) => a.width > 0 && a.height > 0 &&
        rects.slice(0, index).every(b => a.left >= b.right || b.left >= a.right || a.top >= b.bottom || b.top >= a.bottom));
    }), 'Quota buttons stay separate in horizontal and stacked layouts');
  }

  async function project() {
    const chat = page.locator('.t2-chat-shell');
    // Keep quota readings local to this disposable Electron process.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('pi:provider-quota');
      const readings = {
        orbit: [{ label: '余额', value: '42.50 元', format: 'number', summary: true }],
        relay: [
          { label: '套餐', value: '专业版', format: 'enum', summary: true },
          { label: '剩余', value: '0 次', format: 'number', summary: true },
          { label: '试用到期', value: '2027/01/10 10:57', format: 'time', summary: false },
        ],
      };
      ipcMain.handle('pi:provider-quota', (_, { providerId }) => ({ status: 'ready', updatedAt: Date.now(), metrics: readings[providerId] ?? [
        { label: '5h', value: '32%', percent: 32, summary: true },
        { label: 'weekly', value: '14%', percent: 14, summary: true },
        { label: '本月', value: '8%', percent: 8, summary: false },
        { label: '5 小时重置时间', value: '2026/12/14 06:57', summary: false },
        { label: '本周重置时间', value: '2026/12/14 08:00', summary: false },
        { label: '本月重置时间', value: '2027/01/10 10:57', summary: false },
      ] }));
    });
    await page.evaluate(async () => {
      const api = window.piApi;
      await api.addProvider({ providerId: 'fixture', name: 'Model Lab', api: 'openai-completions', baseUrl: 'https://fixture.invalid/v1',
        quota: { enabled: true, endpoint: 'https://fixture.invalid/quota', auth: 'none',
          fields: [{ label: '5h', path: 'used', format: 'percent', summary: true, unit: '', translations: '' }] } });
      await api.importProviderModels({ providerId: 'fixture', models: [
        { id: 'quick', name: 'Quick', reasoning: true, thinkingSource: 'provider', thinkingLevels: ['low','medium','high'] },
        { id: 'pro', name: 'Pro', reasoning: true, thinkingSource: 'provider', thinkingLevels: ['off','low','medium','high','xhigh'] },
        { id: 'ultra', name: 'Ultra', reasoning: true, thinkingSource: 'provider', thinkingLevels: ['off','minimal','low','medium','high','xhigh','max'] },
      ] });
      for (const name of ['Orbit', 'Relay', 'Solstice', 'Terra', 'Union', 'Vega', 'West', 'Zenith']) {
        const providerId = name.toLowerCase();
        await api.addProvider({ providerId, name, api: 'openai-completions', baseUrl: `https://${providerId}.invalid/v1`,
          ...(['orbit', 'relay'].includes(providerId) && { quota: { enabled: true, endpoint: `https://${providerId}.invalid/quota`, auth: 'none',
            fields: [{ label: '余额', path: 'balance', format: 'number', summary: true, unit: '元', translations: '' }] } }) });
        await api.importProviderModels({ providerId, models: [{ id: 'chat',
          name: name === 'Zenith' ? 'Zenith Chat · Experimental language model with an intentionally long display name' : name + ' Chat',
        }] });
      }
      await api.setDefaultModel('fixture/quick');
    });
    await page.evaluate(() => window.piApi.teamThreadUpdate('b', { model: 'fixture/quick', reasoning: 'high' }));
    await page.locator('.spatial-board-card').filter({hasText:'检查工作区磁盘'}).click();
    await chat.locator('.t2-msg-markdown').getByText('构建缓存', { exact: true }).waitFor();
    assert.equal(await chat.locator('.t2-event-card').count(), 0);
    await shot('06a-answered');
    await page.locator('.t2-chat-shell .thread-model-trigger').filter({hasText:'High'}).click();
    await quickModel.waitFor();
    assert.ok(await searchModels.isVisible());
    assert.ok(await modelDialog.evaluate(dialog => {
      const style = getComputedStyle(dialog);
      const follows = (selector, token) => getComputedStyle(selector ? dialog.querySelector(selector) : dialog)
        .borderTopLeftRadius === style.getPropertyValue('--radius-' + token).trim();
      return follows('', 'dialog') && follows('.thread-picker-search', 'field') &&
        follows('.model-option', 'button') && follows('.catalog-model-pane footer .spatial-primary-btn', 'button');
    }), 'Model controls follow the shared radius roles');
    assert.ok(await searchModels.evaluate(el => document.activeElement === el), 'opening the picker focuses search');
    const searchFrame = modelDialog.locator('.thread-picker-search.search-field');
    await searchFrame.evaluate(el => Promise.allSettled(el.getAnimations({ subtree: true }).map(a => a.finished)));
    assert.ok(await searchFrame.evaluate(el => {
      const style = getComputedStyle(el);
      const input = getComputedStyle(el.querySelector('input'));
      return el.offsetHeight === 34 && style.borderTopWidth === '1px' && style.outlineStyle === 'none'
        && /0px 0px 0px 1px$/.test(style.boxShadow)
        && input.borderTopWidth === '0px' && input.outlineStyle === 'none' && input.boxShadow === 'none';
    }), 'Only the shared search frame paints the focus border');
    assert.equal(await searchModels.inputValue(), '');
    assert.equal(await modelPanel.locator('.model-option-default').count(), 0);
    assert.match(await quickModel.getAttribute('aria-description'), /默认模型/);
    await modelPanel.getByText('默认模型', {exact:true}).waitFor();
    assert.equal(await modelPanel.getByText('跟随引擎默认设置').count(), 0);
    assert.equal(await quickModel.getAttribute('aria-checked'), 'true');
    assert.doesNotMatch(await modelDialog.locator('footer').innerText(), /当前回复不受影响/);
    await manager.waitFor();
    await sourceQuota.locator('.quota-figure').nth(2).waitFor();
    await checkQuotaButtons(sourceQuota);
    await modelInspector.getByRole('region', {name:'模型信息'}).waitFor();
    assert.equal(await directory.locator('.thread-picker-quotas, .thread-picker-manage').count(), 0,
      'Only the directory and search controls occupy the left pane');
    assert.ok(await modelInspector.evaluate(pane => {
      const info = pane.querySelector('.thread-model-info').getBoundingClientRect();
      const quota = pane.querySelector('.thread-picker-quotas').getBoundingClientRect();
      const effort = pane.querySelector('.thinking-effort').getBoundingClientRect();
      return quota.height > 0 && info.bottom <= quota.top + 1 && quota.bottom <= effort.top + 1;
    }), 'Source quota sits between model information and effort controls');
    assert.equal(await currentSource.getAttribute('aria-pressed'), 'true');
    const sources = modelPanel.locator('nav button[aria-expanded]');
    const expanded = modelPanel.locator('nav button[aria-expanded=true]');
    const count = await sources.count();
    assert.ok(count >= 9);
    assert.equal(await expanded.count(), count);
    await currentSource.click();
    assert.equal(await currentSource.getAttribute('aria-expanded'), 'false');
    assert.equal(await expanded.count(), count - 1);
    assert.equal(await currentRows.count(), 0);
    assert.ok(await modelPanel.getByRole('menuitemradio', { name: 'Orbit Chat' }).isVisible());
    assert.equal(await activeEffort.innerText(), 'High');
    await currentSource.click();
    assert.equal(await expanded.count(), count);
    assert.equal(await currentRows.count(), 3);
    assert.ok(await modelPanel.evaluate(el => {
      const title = el.querySelector('.thread-picker-tools strong').getBoundingClientRect();
      const refresh = el.querySelector('.thread-picker-refresh').getBoundingClientRect();
      const search = el.querySelector('.thread-picker-search').getBoundingClientRect();
      return Math.abs(title.top + title.height / 2 - refresh.top - refresh.height / 2) <= 1
        && title.right <= refresh.left && search.top >= Math.max(title.bottom, refresh.bottom);
    }), 'Refresh shares the title row and search has its own row');
    assert.ok(await modelPanel.evaluate(el => {
      const [directory, inspector] = el.children;
      const rows = [...directory.querySelectorAll('.model-option')];
      const effort = inspector.querySelector('.thinking-effort');
      return directory.offsetTop === inspector.offsetTop && directory.offsetLeft + directory.offsetWidth === inspector.offsetLeft
        && directory.offsetHeight === inspector.offsetHeight && effort.offsetWidth > 400
        && !effort.querySelector('.thinking-effort-foot').getClientRects().length
        && inspector.querySelector('.thread-model-info').getBoundingClientRect().bottom <= effort.getBoundingClientRect().top
        && rows.every(row => row.offsetHeight === 36);
    }), 'Compact rows and a dedicated model inspector share a two-column surface');
    assert.ok(await modelPanel.evaluate(el => {
      const nav = el.querySelector('.thread-picker-sources');
      const inspector = el.querySelector('.model-picker-right');
      const quotas = inspector.querySelector('.thread-picker-quotas');
      const top = quotas.getBoundingClientRect().top;
      const rightScroll = inspector.scrollTop;
      const start = nav.scrollTop;
      nav.scrollTop = start === 0 ? nav.scrollHeight : 0;
      const stable = nav.scrollTop !== start && inspector.scrollTop === rightScroll
        && quotas.getBoundingClientRect().top === top && nav.getBoundingClientRect().right <= quotas.getBoundingClientRect().left;
      nav.scrollTop = start;
      return stable;
    }), 'A long model list scrolls independently of the inspector and its quota');
    const projectColumns = await modelColumns();
    assert.equal(projectColumns.length, 2);
    await quickModel.click();
    assert.equal(await activeEffort.innerText(), 'High', 'selecting the current model keeps the thread effort');
    await shot('06a-conversation-models');
    const quotaCard = modelPanel.locator('.thread-picker-quotas');
    const pickerBounds = () => modelDialog.evaluate(dialog =>
      [dialog, ...dialog.querySelectorAll('.thread-picker-tools, .thread-picker-directory, .model-picker-right, .catalog-model-info dl, .catalog-quota-slot, footer button')]
        .map(el => [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight]));
    const initialBounds = await pickerBounds();
    await previewSource('Zenith');
    assert.equal(await quotaCard.count(), 0, 'unmonitored sources have no interactive readings');
    await modelInspector.getByText('此来源未启用额度监控').waitFor();
    assert.ok(await modelInspector.locator('.catalog-model-info > strong').evaluate(title =>
      title.scrollWidth > title.clientWidth && title.textContent === title.title));
    assert.deepEqual(await pickerBounds(), initialBounds, 'Unmonitored source keeps the main columns in place');
    await previewSource('Orbit');
    await quotaCard.locator('.quota-glance-item').waitFor();
    assert.equal(await quotaCard.getByRole('button').count(), 1, 'The card itself opens usage without an extra header');
    assert.equal(await quotaCard.locator('.quota-figure').textContent(), '42.50 元');
    assert.equal(await sourceQuota.count(), 0);
    assert.equal(await quotaCard.locator('.quota-figure small').count(), 0, 'a balance is not a percentage');
    assert.deepEqual(await pickerBounds(), initialBounds, 'One model and one balance keep the controls in place');
    const orbit = modelDialog.getByRole('menuitemradio', {name:'Orbit Chat'});
    await modelPanel.getByRole('region', {name:'模型预览'}).waitFor();
    assert.equal(await modelInspector.locator('.thread-model-preview').innerText(), '预览');
    assert.equal(await orbit.getAttribute('aria-checked'), 'false');
    assert.ok(await modelDialog.getByRole('button', {name:'确定'}).isDisabled());
    assert.ok(await modelPanel.evaluate(el => {
      const card = el.querySelector('.model-picker-right .thread-picker-quotas');
      const nav = el.querySelector('.thread-picker-sources');
      return card.scrollHeight <= card.clientHeight && nav.scrollHeight > nav.clientHeight
        && nav.getBoundingClientRect().right <= card.getBoundingClientRect().left
        && card.getBoundingClientRect().bottom <= el.querySelector('footer').getBoundingClientRect().top;
    }), 'Single balance remains visible in the inspector beside a long list');
    await quotaCard.locator('.quota-glance-item').click();
    await usageDetail.locator('time[datetime]').waitFor();
    assert.equal(await usageDetail.locator('.quota-card strong').textContent(), '42.50 元');
    await usageDetail.locator('.quota-caption').getByText('Orbit', { exact: true }).waitFor();
    const frame = usageDetail.locator('.quota-card');
    await frame.locator('.quota-updated').waitFor();
    assert.equal(await usageDetail.locator('.quota-matrix').count(), 0);
    assert.equal(await modelDialog.getByRole('button', {name:'确定'}).count(), 0);
    await usageDetail.getByRole('button', { name: '刷新 Orbit 额度' }).click();
    await usageDetail.getByRole('button', { name: '刷新 Orbit 额度', disabled: false }).waitFor();
    await usageDetail.getByRole('button', { name: '返回模型' }).click();
    assert.deepEqual(await pickerBounds(), initialBounds, 'Quota refresh keeps the same bounds');
    assert.equal(await orbit.evaluate(el => el.offsetHeight), 36, 'A single model keeps its compact height');
    await orbit.click();
    assert.ok(await modelDialog.getByRole('button', {name:'确定'}).isEnabled());
    await modelPanel.getByRole('region', {name:'模型信息'}).waitFor();
    await previewSource('Relay');
    await quotaCard.getByText('0 次', { exact: true }).waitFor();
    await checkQuotaButtons(quotaCard);
    await quotaCard.locator('.quota-glance button').first().click();
    await frame.getByText('专业版', { exact: true }).waitFor();
    await quotaCard.getByText('0 次', { exact: true }).click();
    await frame.locator('strong').filter({ hasText: '0 次' }).waitFor();
    await quotaCard.getByText('2027/01/10 10:57', { exact: true }).click();
    await frame.getByText('2027/01/10 10:57', { exact: true }).waitFor();
    await escape();
    await previewSource('Model Lab');
    await sourceQuota.locator('.quota-figure').nth(2).waitFor();
    assert.deepEqual(await pickerBounds(), initialBounds, 'Reset times do not expand the dialog');
    await orbit.click();
    assert.equal(await orbit.getAttribute('aria-checked'), 'true', 'A different expanded source is directly selectable');
    await quotaCard.getByText('42.50 元', { exact: true }).waitFor();
    await pro.click();
    await sourceQuota.locator('.quota-figure').nth(2).waitFor();
    assert.equal(await quickModel.getAttribute('aria-checked'), 'false');
    await quickModel.scrollIntoViewIfNeeded();
    assert.equal(await quickModel.locator('.model-option-default').innerText(), '默认');
    assert.equal(await pro.getAttribute('aria-checked'), 'true');
    await quickModel.click();
    await page.keyboard.press('Control+f');
    assert.ok(await searchModels.evaluate(el => document.activeElement === el));
    await searchModels.fill('Pro');
    assert.deepEqual(await pickerBounds(), initialBounds, 'Search leaves the footer and navigation in place');
    assert.equal(await modelPanel.locator('.model-option-default').count(), 0);
    assert.ok(await sourceQuota.isVisible(), 'Filtering out the selected model keeps the source quota visible');
    await searchModels.press('Enter');
    assert.equal(await pro.getAttribute('aria-checked'), 'true', 'Enter in search stages the first match without saving');
    await modelDialog.locator('.thinking-level-tab').nth(4).click();
    await escape();
    await quickModel.waitFor();
    assert.equal(await searchModels.inputValue(), '');
    assert.equal(await pro.getAttribute('aria-checked'), 'true');
    assert.equal(await activeEffort.innerText(), 'XHigh');
    await escape();
    assert.equal(await page.evaluate(async () => (await window.piApi.teamThreadGet('b')).thread.reasoning), 'high');
    await chat.locator('.thread-work-history > summary').click();
    await chat.locator('.narrative-group-trigger').click();
    await chat.getByRole('button', { name: '逐条查看' }).click();
    await page.locator('.narrative-step.is-thinking button').click();
    await page.locator('.narrative-thought-md').waitFor();
    await page.locator('.t2-chat-shell .thread-model-trigger').click();
    await quickModel.waitFor();
    assert.equal(await activeEffort.innerText(), 'High');
    assert.deepEqual(await modelColumns(), projectColumns);
    await searchModels.fill('demo/test');
    await modelDialog.getByRole('button', {name:/使用模型 ID/}).click();
    await button('.thread-picker', '确定').click();
    await page.locator('.t2-chat-shell .thread-model-trigger').filter({hasText:'demo/test'}).waitFor();
    return projectColumns;
  }

  async function scratch(projectColumns) {
    await button('.studio-sidebar', '新聊天').click();
    const scratchModel = page.locator('.temporary-chat .model-label');
    await scratchModel.filter({ hasText: 'Quick' }).click();
    await modelPanel.waitFor();
    await searchModels.waitFor();
    assert.deepEqual(await modelColumns(), projectColumns, 'scratch and project use the same model picker layout');
    await manager.waitFor();
    assert.equal(await modelPanel.getByRole('button', { name: '全部来源', exact: true }).count(), 0);
    assert.equal(await currentSource.getAttribute('aria-pressed'), 'true');
    assert.equal(await currentSource.getAttribute('aria-description'), (await currentRows.count()) + ' 个模型');
    assert.equal(await currentSource.getAttribute('aria-description'), '3 个模型');
    await modelDialog.locator('.thinking-level-tab').nth(2).waitFor();
    assert.equal(await modelDialog.locator('.thinking-level-tab').count(), 3);
    const sliderStyle = await page.evaluate(() => {
      const root = document.documentElement;
      const previous = root.dataset.thinkingStyle;
      root.dataset.thinkingStyle = 'drops';
      return previous;
    });
    await modelDialog.getByRole('menuitemradio', {name:'Ultra', exact:true}).click();
    await modelInspector.locator('.catalog-model-info > strong').filter({hasText:'Ultra'}).waitFor();
    assert.equal(await modelInspector.getByRole('button', {name:'复制模型 ID'}).getAttribute('aria-description'), 'fixture/ultra');
    assert.equal(await modelPanel.locator('.model-option.is-selected').getAttribute('aria-description'), 'Model Lab');
    assert.equal(await modelInspector.locator('.thread-model-info').count(), 1);
    assert.ok(await modelInspector.getByRole('button', { name:'复制模型 ID' }).isVisible());
    await modelDialog.locator('.thinking-level-tab').nth(6).click();
    await sourceQuota.locator('.quota-figure').nth(2).waitFor();
    await shot('16-scratch-models');
    assert.ok(await modelPanel.evaluate(el => {
      const pane = el.querySelector('.model-picker-right');
      const levels = [...pane.querySelectorAll('.thinking-level-tab')];
      return pane.scrollWidth <= pane.clientWidth + 1 && pane.scrollHeight <= pane.clientHeight + 1
        && levels.length === 7 && new Set(levels.map(level => level.offsetTop)).size === 1
        && levels.every(level => level.clientWidth >= 32 && level.scrollWidth <= level.clientWidth + 1);
    }), 'Seven effort levels fit without clipping');
    await sourceQuota.locator('.quota-glance button').last().click();
    await usageDetail.locator('.quota-matrix').waitFor();
    assert.equal(await directory.locator('.thread-picker-quotas, .thread-picker-manage').count(), 0);
    assert.equal(await usageDetail.locator('.quota-readings, .quota-rows').count(), 0, 'Detail reuses the source quota selector');
    await shot('16b-scratch-usage');
    const periods = usageDetail.locator('.thread-picker-quotas .quota-glance button');
    assert.equal(await periods.count(), 3);
    for (const [i, percent, reset] of [[2, '8%', '2027/01/10 10:57'], [1, '14%', '2026/12/14 08:00'], [0, '32%', '2026/12/14 06:57']]) {
      if (i !== 2) await periods.nth(i).click();
      assert.equal(await usageDetail.locator('.quota-readout strong').innerText(), percent);
      const cells = await usageDetail.locator('.quota-matrix > span > span').evaluateAll(items =>
        items.map(el => parseFloat(el.style.width) / 100));
      assert.equal(cells.length, 100);
      assert.equal(cells.reduce((a, b) => a + b, 0), parseFloat(percent));
      assert.deepEqual(await usageDetail.locator('.quota-reset time').allTextContents(), [reset]);
      assert.ok(await usageDetail.locator('.quota-reset time').evaluate(date =>
        date.scrollWidth <= date.clientWidth + 1 && date.offsetHeight < 26));
    }
    await usageDetail.locator('.quota-reset').click();
    await usageDetail.locator('.quota-readout strong').filter({hasText:'06:57'}).waitFor();
    await usageDetail.locator('.quota-reset').click();
    assert.equal(await usageDetail.locator('.quota-readout strong').innerText(), '32%');
    await escape();
    await modelInspector.waitFor();
    assert.equal(await activeEffort.innerText(), 'Max', 'viewing usage preserves the staged model and effort');
    await page.evaluate(previous => {
      if (previous) document.documentElement.dataset.thinkingStyle = previous;
      else delete document.documentElement.dataset.thinkingStyle;
    }, sliderStyle);
    assert.ok(await modelPanel.evaluate(el => el.scrollWidth <= el.clientWidth + 1
      && el.querySelector('.model-picker-right').getBoundingClientRect().right <= el.getBoundingClientRect().right + 1));
    await escape();
    await checkWorkspace('聊天空间', '.spatial-scratch');
    assert.match(await scratchModel.innerText(), /Quick/);
    await scratchModel.click();
    await page.keyboard.press('Control+f');
    await searchModels.fill('Pro');
    await pro.click();
    await modelDialog.locator('.thinking-level-tab').nth(4).click();
    await modelDialog.getByRole('button', {name:'确定', disabled:false}).waitFor();
    await page.keyboard.press('Control+Enter');
    await scratchModel.filter({hasText:'XHigh'}).waitFor();
    assert.match(await scratchModel.innerText(), /Pro/);
    assert.equal(await page.evaluate(async () => (await window.piApi.models()).current), 'fixture/quick');
  }

  return { project, scratch };
}
