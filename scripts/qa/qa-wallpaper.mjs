/** Run after pnpm run build. Import a generated test pattern into an isolated profile. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';
import { seedSpatialPages } from './fixtures/spatial-pages.mjs';
import { catalog } from './fixtures/plugin-catalog.mjs';
import { textContrast } from './fixtures/text-contrast.mjs';

await mkdir('.qa', { recursive: true });
const profile = await mkdtemp(path.resolve('.qa/wallpaper-'));
const workspace = path.join(profile, 'pi-studio-demo');
const other = path.join(profile, 'other');
const capture = process.argv.includes('--capture');
const output = path.resolve('.qa/wallpaper-review');
let app;
try {
  await Promise.all([mkdir(workspace), mkdir(other)]);
  if (capture) await mkdir(output, { recursive: true });
  const desktop = await launchProjectDesktop(workspace, profile, 1396, 872, {
    extraArgs: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
  });
  app = desktop.app;
  const { page } = desktop;
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const viewport = await page.context().newCDPSession(page);
  const resize = (width, height) => viewport.send('Emulation.setDeviceMetricsOverride',
    { width, height, deviceScaleFactor: 1, mobile: false });
  const frame = async () => {
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  };
  const shot = async (name, target = page) => {
    await page.locator('.spatial-workspace .page-mask[data-loading=true]').first().waitFor({ state: 'hidden' });
    await frame();
    if (capture) await target.screenshot({ path: path.join(output, name + '.png'), scale: 'css', animations: 'disabled' });
  };
  const fillAlpha = target => target.evaluate(el => {
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.fillStyle = getComputedStyle(el).backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
    return ctx.getImageData(0, 0, 1, 1).data[3] / 255;
  });
  const checkFloat = async (target, name, solid = false) => {
    await target.waitFor();
    await target.evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)));
    const alpha = await fillAlpha(target);
    const style = await target.evaluate(el => {
      const css = getComputedStyle(el);
      return { opacity: css.opacity, filter: css.backdropFilter };
    });
    assert.equal(style.opacity, '1', name + ' foreground');
    if (solid) {
      assert.equal(alpha, 1, name);
      assert.equal(style.filter, 'none', name);
    } else {
      assert.ok(alpha >= .5 && alpha < 1, name + ' backing ' + alpha);
      assert.match(style.filter, /blur\(/, name);
      await shot(name, target);
    }
    await page.keyboard.press('Escape');
    await target.waitFor({ state: 'hidden' });
    return alpha;
  };
  const checkSpaceMenu = async (name, solid) => {
    await page.locator('.studio-sidebar-brand-btn').click();
    return checkFloat(page.getByRole('menu', { name: '切换空间' }), name, solid);
  };
  const space = async name => {
    const expand = page.getByRole('button', { name: '展开侧边栏', exact: true });
    if (await expand.isVisible()) await expand.click();
    await page.locator('.studio-sidebar-brand-btn').click();
    await page.getByRole('menuitemradio', { name, exact: true }).click();
    await frame();
  };
  const appearance = async () => {
    await space('系统设置');
    await page.locator('[data-settings-page="appearance"]').click();
    await page.locator('.theme-choice').first().waitFor();
  };
  const group = page.locator('section.settings-preference-card').filter({ has: page.getByText('自定义壁纸', { exact: true }) });
  const slider = name => group.getByRole('slider', { name, exact: true });
  const button = name => group.getByRole('button', { name, exact: true });
  const sidebar = slider('侧栏可见度');
  const inside = slider('内容区可见度');
  const opacity = slider('背景浓度');
  const blur = slider('背景柔化');
  const saved = (key, value) => page.waitForFunction(([k, v]) =>
    JSON.parse(localStorage.getItem('pi-studio:preferences'))?.[k] === v, [key, value]);
  const reload = async () => {
    await page.reload();
    await page.locator('.spatial-shell').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  };
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await seedSpatialPages(page, path.join(profile, 'studio.sqlite'), workspace, other);
  // Open a populated draft and real detail views without contacting a model or installing plugins.
  const base = await page.evaluate(cwd => window.piApi.settings(cwd), workspace);
  await app.evaluate(({ ipcMain }, { base, catalog }) => {
    const fixture = (channel, result) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => result);
    };
    const source = { id: 'official', name: '官方精选', enabled: true };
    fixture('pi:plugin-market', {
      sources: [source], catalogs: [{ source, count: catalog.length, plugins: catalog }],
      plugins: catalog, errors: [], expiresAt: Date.now() + 3600000,
    });
    const now = Date.now();
    fixture('pi:temporary-read', { id: 'panel-test', title: '梳理迭代计划', modelRef: 'fixture/quick', thinkingLevel: 'low', messages: [
      { role: 'user', timestamp: now - 30000, content: [{ type: 'text', text: '本周先检查哪些界面？' }] },
      { role: 'assistant', timestamp: now - 10000, content: [{ type: 'text', text: '先检查聊天空间，再核对技能与扩展的详情分栏。' }] },
    ] });
    const samples = [
      ['task-board', '任务看板', '按项目整理本周进度，列出未完成的任务。'],
      ['notes-library', '知识库', '整理工作区笔记与引用，生成主题目录。'],
      ['diagram-authoring', '图表工具', '从文字绘制流程图、架构图与时序图。'],
      ['slide-library', '演示文稿', '生成演示大纲与逐页讲稿。'],
    ];
    const skills = samples.map(([name, , description]) => ({ name, description, ownerPluginId: 'demo.' + name,
      available: true, trusted: true, managed: true, scope: 'user', origin: 'plugin', path: '/demo/' + name + '/SKILL.md' }));
    const extensions = samples.map(([key, name, description]) => ({
      id: 'user:demo.' + key, name, version: '1.0.0', scope: 'user', tier: 'user', source: '/demo/' + key,
      origin: 'plugin', ownerPluginId: 'demo.' + key, managed: true, available: true, enabled: true, trusted: true,
      manifest: { id: 'demo.' + key, name, description, publisher: 'Weave', permissions: ['ui.panels'],
        contributes: { panels: [{ id: 'main', slot: 'tool.view', title: name, icon: 'layers' }] } },
    }));
    const mcp = [
      ['chrome-devtools', '查看浏览器控制台、网络请求与页面性能。', 38],
      ['context7', '查询开源库文档与代码示例。', 2],
      ['feishu', '在工作区中查找文档、表格和消息。', 19],
      ['firecrawl', '提取网页内容并转换为 Markdown。', 41],
      ['tavily', '搜索网页并提取内容摘要。', 5],
    ].map(([name, description, toolCount], i) => ({
      name, description, toolCount, transport: i < 3 ? 'stdio' : 'http', target: name,
      enabled: true, connected: true, error: '', exposure: 'deferred', stderr: '',
      tools: Array.from({ length: toolCount }, (_, j) => ({
        name: name + j, originalName: 'method_' + j, enabled: true, exposure: 'deferred',
      })),
    }));
    fixture('pi:settings', { ...base, mcp, skills, extensions: [...extensions, ...base.extensions] });
    fixture('pi:skill-hub', { sources: [], catalogs: [], errors: [] });
    const text = '# 项目周报\n\n记录本周进度和下一步计划。\n\n## 操作步骤\n\n1. 汇总本周完成的任务。\n2. 标出仍需跟进的事项。';
    fixture('pi:files', { path: '', entries: [{ type: 'file', path: 'SKILL.md', name: 'SKILL.md', size: text.length }] });
    fixture('pi:file-preview', { kind: 'text', text, name: 'SKILL.md', path: 'SKILL.md', mimeType: 'text/markdown', size: text.length });
  }, { base, catalog });
  // A gradient with sharp edges makes it easy to spot misaligned or doubled washes.
  const pattern = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1440;
    canvas.height = 900;
    const ctx = canvas.getContext('2d');
    const gradient = ctx.createLinearGradient(0, 0, 1400, 700);
    gradient.addColorStop(0, '#37679a');
    gradient.addColorStop(0.55, '#f9b688');
    gradient.addColorStop(1, '#b34f49');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 1440, 900);
    ctx.fillStyle = '#ffe1a8';
    ctx.beginPath();
    ctx.arc(945, 354, 150, 0, Math.PI * 2);
    ctx.fill();
    for (const [offset, fill] of [[470, '#826585'], [610, '#3b5585'], [710, '#183858']]) {
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.moveTo(0, 900);
      for (let x = 0; x <= 1440; x += 8) ctx.lineTo(x, offset + Math.sin(x / 185 + offset) * 93);
      ctx.lineTo(1440, 900);
      ctx.fill();
    }
    return canvas.toDataURL().split(',')[1];
  });
  const file = path.join(profile, '山间日落.png');
  await writeFile(file, Buffer.from(pattern, 'base64'));
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  }, file);
  await reload();
  await appearance();
  await group.locator('summary').click();
  await button('选择媒体').click();
  await page.locator('.background-layer-media').waitFor();
  await group.locator('.background-media-preview-content').waitFor();
  assert.equal(await group.getByRole('slider').count(), 4);
  assert.equal(await sidebar.inputValue(), '24');
  assert.equal(await inside.inputValue(), '8');
  assert.ok(await button('恢复默认').isDisabled());

  async function checkLayout(name, narrow) {
    await group.scrollIntoViewIfNeeded();
    await inside.hover();
    const result = await group.evaluate(section => {
      const rect = el => el.getBoundingClientRect();
      const preview = rect(section.querySelector('.background-media-preview'));
      const tracks = [...section.querySelectorAll('input[type=range]')];
      const first = rect(tracks[0]);
      return {
        stacked: first.top >= preview.bottom,
        overflow: section.scrollWidth > section.clientWidth,
        aligned: tracks.every(el => {
          const row = el.closest('label');
          const track = rect(el);
          const text = rect(row.querySelector('strong'));
          const value = rect(row.querySelector('output'));
          return track.width >= 80 && track.height >= 24 && Math.abs(track.x - first.x) < 1
            && Math.abs(track.width - first.width) < 1
            && Math.abs(track.y + track.height / 2 - (text.y + text.height / 2)) <= 1
            && text.right < track.left && value.left > track.right
            && getComputedStyle(row).backgroundColor === 'rgba(0, 0, 0, 0)';
        }),
      };
    });
    await shot(name, group);
    assert.deepEqual(result, { stacked: narrow, overflow: false, aligned: true }, name + ' ' + JSON.stringify(result));
  }

  // Sample actual composited pixels in the empty rail and canvas gutters.
  const pixels = async () => {
    await page.mouse.move(5, 20);
    await frame();
    const png = await page.screenshot({ scale: 'css', animations: 'disabled' });
    const { x, height: header } = await page.locator('.spatial-stage > .spatial-header').boundingBox();
    return app.evaluate(({ nativeImage }, { data, x, header }) => {
      const image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'));
      const { width, height } = image.getSize();
      const sample = (x, y = height - 72) => [...image.crop({ x: Math.round(x), y: Math.round(y), width: 1, height: 1 }).toBitmap()];
      return {
        rail: sample(6), stage: sample(width - 34),
        above: sample(width - 34, header - 2), below: sample(width - 34, header + 2),
        top: sample(x - 1, 1), topRail: sample(x - 4, 1),
        bottom: sample(x - 1, height - 2), bottomRail: sample(x - 4, height - 2),
      };
    }, { data: png.toString('base64'), x, header });
  };
  const assertFrame = async (label, scroller = '.spatial-settings-page .settings-content', radius = '12px') => {
    const bounds = await page.locator('.spatial-stage').evaluate((el, scroller) => {
      const header = el.querySelector('.spatial-header');
      const scroll = el.querySelector(scroller);
      return {
        top: getComputedStyle(el).borderTopLeftRadius,
        bottom: getComputedStyle(el).borderBottomLeftRadius,
        overlap: header.getBoundingClientRect().bottom - scroll.getBoundingClientRect().top,
      };
    }, scroller);
    assert.deepEqual(bounds, { top: radius, bottom: radius, overlap: 0 }, label + ' ' + JSON.stringify(bounds));
    const result = await pixels();
    assert.ok(result.above.every((v, i) => Math.abs(v - result.below[i]) < 3), label + ' titlebar ' + JSON.stringify(result));
    for (const edge of ['top', 'bottom']) {
      assert.ok(result[edge].every((v, i) => Math.abs(v - result[edge + 'Rail'][i]) < 3),
        label + ' ' + edge + ' corner ' + JSON.stringify(result));
    }
  };
  for (const theme of ['light', 'dark']) {
    await page.locator('.theme-choice').filter({ hasText: theme === 'dark' ? '深色' : '浅色' }).click();
    await page.waitForFunction(t => document.documentElement.dataset.theme === t, theme);
    await opacity.press('End');
    await sidebar.fill('54');
    await inside.fill('60');
    await saved('backgroundSurfaceOpacity', 46);
    await saved('backgroundInsideVisibility', 60);
    await page.locator('.settings-toast').first().waitFor({ state: 'hidden' });
    await checkLayout(theme + '-wide', false);
    await resize(810, 750);
    await checkLayout(theme + '-narrow', true);
    await resize(1396, 872);
    await button('原图').click();
    await group.locator('.background-media-original').waitFor();
    await shot(theme + '-original', group);
    await blur.press('End');
    await group.locator('.wallpaper-window').waitFor();
    await saved('backgroundBlur', 100);
    assert.equal(await page.locator('.background-layer-media').evaluate(el => getComputedStyle(el).filter), 'blur(40px)');
    await blur.press('Home');
    await inside.press('Home');
    await sidebar.press('Home');
    await saved('backgroundInsideVisibility', 0);
    await saved('backgroundSurfaceOpacity', 100);
    const solid = await pixels();
    await page.locator('.studio-sidebar-brand-btn').click();
    assert.equal(await fillAlpha(page.getByRole('menu', { name: '切换空间' })), 1);
    await page.keyboard.press('Escape');
    await inside.press('End');
    await saved('backgroundInsideVisibility', 100);
    const content = await pixels();
    const contentMenu = await checkSpaceMenu(theme + '-content-menu');
    await assertFrame(theme + ' appearance');
    for (const [name, radius] of [['紧凑', '8px'], ['柔和', '16px'], ['圆润', '20px'], ['标准', '12px']]) {
      await page.locator('.general-radius-options').getByText(name, { exact: true }).click();
      await frame();
      await assertFrame(theme + ' ' + name, undefined, radius);
    }
    await page.locator('[data-settings-page="desktop-control"]').click();
    await page.getByRole('heading', { name: '电脑操控', exact: true, level: 1 }).waitFor();
    await shot(theme + '-controls');
    await assertFrame(theme + ' desktop control');
    await page.getByRole('button', { name: '收起侧边栏', exact: true }).click();
    await page.locator('.spatial-shell[data-sidebar-closed]').waitFor();
    assert.equal(await page.locator('.spatial-stage').evaluate(el => getComputedStyle(el).borderTopLeftRadius), '0px');
    await page.getByRole('button', { name: '展开侧边栏', exact: true }).click();
    await page.locator('.spatial-shell:not([data-sidebar-closed])').waitFor();
    await assertFrame(theme + ' reopened');
    await page.locator('[data-settings-page="appearance"]').click();
    await inside.waitFor();
    await group.scrollIntoViewIfNeeded();
    await page.locator('.settings-toast').first().waitFor({ state: 'hidden' });
    await sidebar.press('End');
    await saved('backgroundSurfaceOpacity', 0);
    const both = await pixels();
    assert.equal(await page.locator('.settings-toast').count(), 0);
    assert.deepEqual(solid.rail, content.rail);
    assert.notDeepEqual(content.stage, solid.stage);
    assert.deepEqual(content.stage, both.stage);
    assert.notDeepEqual(content.rail, both.rail);
    const menu = await checkSpaceMenu(theme + '-space-menu');
    assert.ok(menu < contentMenu, 'Both visibility controls affect a portaled menu');
    await opacity.fill('50');
    await saved('backgroundOpacity', 50);
    for (const media of ['.background-layer-media', '.background-media-preview-content']) {
      assert.equal(await page.locator(media).evaluate(el => getComputedStyle(el).opacity), '0.5');
    }
    assert.ok(await checkSpaceMenu(theme + '-half-strength') > menu);
    await opacity.press('End');
    await saved('backgroundOpacity', 100);
    await page.getByRole('button', { name: /^界面字体，/ }).click();
    const dropdown = page.getByRole('listbox', { name: '界面字体' });
    assert.equal(await checkFloat(dropdown, theme + '-dropdown'), menu);
    await page.locator('.cc-launcher').click();
    assert.ok(await checkFloat(page.locator('.cc-dialog'), theme + '-control-center') > menu);
    await reload();
    await space('项目空间');
    await page.locator('.spatial-folder-open').first().waitFor();
    await page.locator('.background-layer-media').waitFor();
    await shot(theme + '-desktop');
    const desktopPixels = await pixels();
    assert.deepEqual(desktopPixels.stage, both.stage);
    await assertFrame(theme + ' projects', '.spatial-desk-canvas');
    const labels = page.locator('.spatial-folder-footer time, .project-filter-count, .project-nav button[aria-current]');
    const contrast = await labels.evaluateAll(textContrast, theme === 'dark' ? 'white' : 'black');
    assert.ok(contrast.length && Math.min(...contrast) >= 4.5, 'Wallpaper text contrast ' + JSON.stringify(contrast));
    console.log(theme, 'min secondary contrast', Math.min(...contrast).toFixed(2));
    await page.locator('.spatial-folder-open').filter({ hasText: 'pi-studio-demo' }).click();
    await page.locator('.spatial-board-card').first().waitFor();
    await shot(theme + '-project');
    await page.locator('.spatial-board-card').filter({ hasText: '了解应用架构' }).click();
    await page.locator('.t2-chat-feed').waitFor();
    const composer = page.locator('.weave-composer--chat');
    await composer.locator('.composer-editor').blur();
    await shot(theme + '-chat');
    const resting = await fillAlpha(composer);
    await composer.locator('.composer-editor').focus();
    const writing = await fillAlpha(composer);
    assert.ok(resting > 0 && resting < writing && writing < 1, 'Chat surface on focus ' + [resting, writing]);
    await page.keyboard.insertText('@');
    const suggestions = composer.locator('.composer-picker');
    await suggestions.getByText('没有匹配的文件或目录', { exact: true }).waitFor();
    // A computed blur still lets sharp transcript glyphs through if an ancestor
    // isolates the backdrop. Hide only the foreground and sample the interior.
    const background = await suggestions.screenshot({ scale: 'css', animations: 'disabled',
      style: '.composer-picker > * { visibility: hidden !important; }' });
    const sharpestEdge = await app.evaluate(({ nativeImage }, data) => {
      const image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'));
      const { width, height } = image.getSize();
      const pixels = image.toBitmap();
      let max = 0;
      for (let y = 16; y < height - 16; y++) {
        for (let x = 16; x < width - 16; x++) {
          const green = 4 * (y * width + x) + 1;
          max = Math.max(max, Math.abs(pixels[green] - pixels[green - 4]));
        }
      }
      return max;
    }, background.toString('base64'));
    assert.ok(sharpestEdge < 10, theme + ' transcript visible through suggestions: ' + sharpestEdge);
    assert.equal(await checkFloat(suggestions, theme + '-suggestions'), menu);
    await page.keyboard.press('Backspace');
    await composer.locator('.thread-model-trigger').click();
    const picker = page.locator('dialog.thread-picker');
    assert.equal(await fillAlpha(picker.locator('.thread-picker-content')), 0);
    assert.ok(await checkFloat(picker, theme + '-models') > menu);
    await space('聊天空间');
    await page.locator('.spatial-scratch .temporary-chat').waitFor();
    await shot(theme + '-temporary');
    assert.deepEqual((await pixels()).stage, both.stage, 'Temporary chat shares the canvas');
    const draft = page.locator('.studio-sidebar').getByText('梳理迭代计划', { exact: true });
    await draft.click({ button: 'right' });
    assert.equal(await checkFloat(page.locator('.action-menu'), theme + '-context-menu'), menu);
    await draft.click();
    await page.getByText('本周先检查哪些界面？', { exact: true }).waitFor();
    await shot(theme + '-draft');
    assert.ok(await fillAlpha(page.locator('.temporary-composer')) < 1);
    assert.deepEqual((await pixels()).stage, both.stage, 'Draft composer margins share the canvas');
    await space('能力中心');
    const nav = page.locator('.spatial-subnav');
    await nav.getByRole('button', { name: '插件目录', exact: true }).click();
    await page.locator('.plugin-package-card').first().waitFor();
    await page.locator('.catalog-feature-art img').evaluateAll(images => Promise.all(images.map(img => img.decode())));
    await shot(theme + '-capabilities');
    const rows = page.locator('.plugin-package-card');
    assert.equal(await rows.count(), catalog.length);
    assert.equal(await fillAlpha(rows.first()), 0);
    assert.equal(await rows.evaluateAll(cards => new Set(cards.map(card => card.offsetLeft)).size), 1);
    const catalogContrast = await page.locator('.plugin-card-description, .plugin-card-meta, .catalog-feature-copy p')
      .evaluateAll(textContrast, theme === 'dark' ? 'white' : 'black');
    assert.ok(Math.min(...catalogContrast) >= 4.5, 'Catalog contrast ' + JSON.stringify(catalogContrast));
    console.log(theme, 'min catalog contrast', Math.min(...catalogContrast).toFixed(2));
    // A five-row catalogue is shorter than a normal window. Leave less room
    // than the height of those rows so the toolbar actually reaches the top.
    await resize(1110, 390);
    await frame();
    const scroll = page.locator('.plg-scroll:visible');
    await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await frame();
    const filters = page.locator('.plugin-catalog-filters');
    await shot(theme + '-pinned');
    const bar = await filters.evaluate(el => ({
      offset: el.getBoundingClientRect().top - el.closest('.plg-scroll').getBoundingClientRect().top,
      filter: getComputedStyle(el, '::before').backdropFilter,
    }));
    assert.ok(Math.abs(bar.offset) <= 1 && bar.filter !== 'none', 'Sticky filter bar ' + JSON.stringify(bar));
    await resize(1396, 872);
    await page.getByRole('button', { name: '查看插件 任务看板', exact: true }).click();
    await page.locator('.plugin-detail-drawer').waitFor();
    await shot(theme + '-plugin-detail');
    assert.ok(await rows.evaluateAll(cards => cards.every(card => card.scrollWidth <= card.clientWidth + 1)));
    assert.ok(await fillAlpha(page.locator('.plugin-detail-drawer .plugin-version-card')) < 1);
    await page.getByRole('button', { name: '关闭详情', exact: true }).click();
    await page.locator('.plugin-detail-drawer').waitFor({ state: 'hidden' });
    await viewport.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
    await page.locator('.background-layer').waitFor({ state: 'hidden' });
    assert.equal(await fillAlpha(rows.first()), 1, 'Reduced transparency restores solid cards');
    await viewport.send('Emulation.setEmulatedMedia', { features: [] });
    await nav.getByRole('button', { name: '技能管理', exact: true }).click();
    const skill = page.getByRole('button', { name: '查看技能 task-board', exact: true });
    await skill.waitFor();
    await shot(theme + '-skills');
    await skill.click();
    await page.locator('.skill-file-preview').getByText('项目周报').waitFor();
    await shot(theme + '-skill-detail');
    const skillLabels = page.locator('.installed-skill-copy p, .skill-detail-desc, .skill-detail-path-line code');
    const skillContrast = await skillLabels.evaluateAll(textContrast, theme === 'dark' ? 'white' : 'black');
    assert.ok(skillContrast.length >= 4 && Math.min(...skillContrast) >= 4.5, 'Skill text contrast ' + JSON.stringify(skillContrast));
    await nav.getByRole('button', { name: '扩展管理', exact: true }).click();
    await page.getByRole('button', { name: '打开 任务看板 设置', exact: true }).click();
    await page.locator('.extension-detail-hero').waitFor();
    await shot(theme + '-extension-detail');
    const panel = page.locator('.rw-frame[data-mode="split"]');
    for (const selector of ['.rw-tabbar', '.rw-body > .pi-side-drawer:visible', '.extension-detail-footer']) {
      assert.equal(await panel.locator(selector).evaluate(el => getComputedStyle(el).backgroundColor),
        'rgba(0, 0, 0, 0)', selector + ' shares the inspector backing');
    }
    await panel.getByRole('button', { name: '关闭详情', exact: true }).click();
    await panel.waitFor({ state: 'hidden' });
    await nav.getByRole('button', { name: 'MCP工具', exact: true }).click();
    const servers = page.locator('.mcp-server-list');
    await servers.waitFor();
    await shot(theme + '-mcp');
    assert.equal(await servers.locator('.mcp-server-row').count(), 5);
    assert.equal(await fillAlpha(servers), 0);
    assert.ok(await fillAlpha(page.locator('.plg-status-pill')) < 1);
    const mcpContrast = await servers.locator('.resource-description, .resource-state')
      .evaluateAll(textContrast, theme === 'dark' ? 'white' : 'black');
    assert.ok(mcpContrast.length === 10 && Math.min(...mcpContrast) >= 4.5, 'MCP contrast ' + JSON.stringify(mcpContrast));
    await servers.getByRole('button', { name: '查看 MCP context7 详情' }).click();
    await panel.locator('.mcp-detail-tools').waitFor();
    await shot(theme + '-mcp-detail');
    assert.equal(await fillAlpha(servers), 0);
    await panel.getByRole('button', { name: '关闭详情', exact: true }).click();
    await panel.waitFor({ state: 'hidden' });
    await viewport.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
    assert.equal(await fillAlpha(servers), 1);
    await viewport.send('Emulation.setEmulatedMedia', { features: [] });
    for (const [name, scroller, file] of [
      ['全部计划', '.plans-scroll', 'plans'],
      ['主机管理', '.rh-canvas-scroll', 'hosts'],
      ['设备管理', '.mobile-canvas-scroll', 'devices'],
    ]) {
      await nav.getByRole('button', { name, exact: true }).click();
      const area = page.locator(scroller + ':visible').first();
      await area.waitFor();
      await shot(theme + '-' + file);
      assert.equal(await area.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)', name);
    }
    await appearance();
    assert.equal(await inside.inputValue(), '100');
    await button('恢复默认').click();
    await saved('backgroundInsideVisibility', 8);
    await saved('backgroundSurfaceOpacity', 76);
    await saved('backgroundOpacity', 68);
    await saved('backgroundBlur', 0);
    assert.ok(await button('恢复默认').isDisabled());
  }
  for (const [name, value] of [['prefers-reduced-transparency', 'reduce'], ['forced-colors', 'active']]) {
    await viewport.send('Emulation.setEmulatedMedia', { features: [{ name, value }] });
    await page.locator('.background-layer').waitFor({ state: 'hidden' });
    await checkSpaceMenu(name, true);
    await viewport.send('Emulation.setEmulatedMedia', { features: [] });
    await page.locator('.background-layer').waitFor({ state: 'visible' });
  }
  await button('移除').click();
  await saved('backgroundMedia', null);
  assert.equal(await group.getByRole('slider').count(), 0);
  assert.equal(await page.locator('.has-custom-background, .background-layer').count(), 0);
  await checkSpaceMenu('Wallpaper removed', true);

  // With native material the title bar only needs to blur scrolled content.
  // Exercise both resize directions, even when the fixture fits in one row.
  await space('项目空间');
  const desk = page.locator('.spatial-desk-canvas');
  await desk.locator('.spatial-folder-open').first().waitFor();
  const titleFilter = () => page.locator('.spatial-stage > .spatial-header').evaluate(el => getComputedStyle(el).backdropFilter);
  for (const width of [1396, 1651, 1396]) {
    await resize(width, 750);
    await frame();
    const offset = await desk.evaluate(el => {
      const box = el.getBoundingClientRect();
      const column = el.querySelector('.project-desk').getBoundingClientRect();
      return (column.left + column.right - box.left - box.right) / 2;
    });
    assert.ok(Math.abs(offset) < 1, 'Project cards stay centered at width ' + width);
    assert.equal(await titleFilter(), 'none');
  }
  await desk.locator('.project-desk').evaluate(el => { el.style.minHeight = '150vh'; });
  await desk.evaluate(el => { el.scrollTop = 100; });
  await page.locator('.spatial-desk-canvas[data-scrolled]').waitFor();
  if (!await page.evaluate(() => matchMedia('(prefers-reduced-transparency: reduce)').matches)) {
    assert.match(await titleFilter(), /^blur\(/);
  }
  await desk.evaluate(el => { el.scrollTop = 0; });
  await page.locator('.spatial-desk-canvas[data-scrolled]').waitFor({ state: 'detached' });
  assert.equal(await titleFilter(), 'none');
  assert.deepEqual(errors, []);
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
