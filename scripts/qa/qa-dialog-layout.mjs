// Exercise native dialog layouts in the built Electron app with isolated settings and project data.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';
import { recordSpacing } from './fixtures/spacing.mjs';
import { enterNewRoom } from './fixtures/room-launch.mjs';

const root = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(root, { recursive: true });
const profile = await mkdtemp(root + 'dialogs-');
const workspace = profile + '/Atlas';
let app, page;
try {
  await mkdir(workspace);
  ({ app, page } = await launchProjectDesktop(workspace, profile + '/data', 1280, 800));
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  const theme = process.env.WEAVE_QA_THEME;
  if (theme === 'dark' || theme === 'light') {
    // Preload can expose piApi before the renderer has navigated to the app origin.
    await page.locator('.spatial-shell').waitFor({ timeout: 30000 });
    await page.evaluate(theme => localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme })), theme);
    await page.reload();
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
  }
  await app.evaluate(({ dialog, ipcMain }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    ipcMain.removeHandler('pi:skill-hub');
    const source = { id: 'demo', name: '团队技能', type: 'directory', enabled: true, itemCount: 3 };
    const items = [
      { name: '代码审查', description: '检查改动范围与回归风险', installed: true },
      { name: '整理发布说明', description: '根据提交和合并记录生成发布说明', installed: true, updateAvailable: true },
      { name: '多端交互与复杂场景验收', description: '逐项核对桌面与移动端的交互反馈、异常分支和恢复操作' },
    ].map((item, i) => ({ ...item, id: String(i), sourceId: source.id, sourceName: source.name, version: '1.0.0', promptTokens: 120 }));
    ipcMain.handle('pi:skill-hub', () => ({ sources: [source], catalogs: [{ source, items, diagnostics: [] }] }));
    ipcMain.removeHandler('pi:desktop-control-app-mappings');
    ipcMain.handle('pi:desktop-control-app-mappings', () => ({ ok: true, mappings: [
      { id: 'notes', name: 'Notes', displayName: '备忘录', bundleId: 'demo.notes', allowed: true },
      { id: 'editor', name: 'Editor', displayName: '编辑器', bundleId: 'demo.editor' },
      { id: 'account', name: 'Account Manager', displayName: '账户管理', bundleId: 'demo.accounts', blocked: true },
    ] }));
  }, workspace);
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  const button = name => page.getByRole('button', { name, exact: true });
  const menu = async name => {
    await page.getByRole('button', { name: /^切换空间/ }).click();
    await page.locator('.studio-sidebar-space-menu').getByText(name, { exact: true }).click();
  };
  const settings = async id => {
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    const target = page.locator('[data-settings-page="' + id + '"]');
    await target.click();
    await page.locator('[data-settings-page="' + id + '"][aria-current="page"]').waitFor();
  };
  const initialViewport = await page.evaluate(() => [innerWidth, innerHeight]);
  const cdp = await page.context().newCDPSession(page);
  const sizes = new Map();
  async function measure(selector, header, { tier, variant = '' }) {
    const dialog = page.locator(selector);
    await dialog.waitFor();
    const expectedSize = { confirm: 'xs', form: 'sm', picker: 'md', editor: 'lg', work: 'xl' }[tier];
    assert.equal(await dialog.getAttribute('data-dialog-size'), expectedSize, selector);
    async function read() {
      const [w, h, top, overflow, vw, vh, clipped, frame, previewClose] = await dialog.evaluate(async (el, heading) => {
        await Promise.allSettled(el.closest('dialog')?.getAnimations({ subtree: true })
          .filter(a => a.effect.getTiming().iterations === 1).map(a => a.finished) ?? []);
        const title = el.querySelector(heading);
        // The single-directory picker puts its close button in the adjacent preview.
        const directory = title.matches('.thread-picker-tools');
        const style = getComputedStyle(el);
        const visible = selector => [...el.querySelectorAll(selector)].filter(node => node.offsetHeight);
        const footers = visible('.dialog-footer, .detail-footer, .confirm-actions, .dialog-frame-footer, .confirm-desktop-actions');
        const actions = footers.flatMap(node => [...node.querySelectorAll(':scope > button:not(.icon-button), .confirm-desktop-right > button')]);
        const rows = visible('.dialog-list-row');
        const inline = visible('.dialog-list-row .dialog-text-action, .dialog-row-actions > button, .desktop-mapping-table .dialog-text-action');
        function lineIssues(nodes, height) {
          return nodes.flatMap(node => {
            const problems = [];
            const modelRow = node.matches('.model-option, .thread-picker-custom-option');
            const actorStrip = node.closest('.thread-picker-body[data-sources] .thread-picker-sidebar')
              && el.querySelector('.thread-picker-content').clientWidth < 810;
            const expected = modelRow || actorStrip ? 36 : height;
            if (node.offsetHeight !== expected) problems.push(['height', node.offsetHeight]);
            if (node.scrollWidth > node.clientWidth + 1) problems.push(['overflow', node.scrollWidth - node.clientWidth]);
            const rect = node.getBoundingClientRect();
            for (const child of node.querySelectorAll(':scope > :is(button, .dialog-row-title, .dialog-row-meta, .dialog-row-actions, .dialog-footer-start)')) {
              const box = child.getBoundingClientRect();
              if (box.height && Math.abs(box.y + box.height / 2 - rect.y - rect.height / 2) > 1)
                problems.push(['alignment', child.className]);
            }
            return problems.length ? [[node.className, problems]] : [];
          });
        }
        const fields = [...el.querySelectorAll('.profile-identity-field input, .role-field input, .role-field .pi-select-trigger, .model-field-trigger, .settings-field > input:not([type=checkbox], [type=radio], [type=hidden]), .search-field, .log-viewer-levels, .log-viewer-filters-right .pi-select-trigger')];
        const groups = el.querySelector('.dialog-body > fieldset > :is(.settings-form-sections, .studio-form-sections)');
        const body = el.querySelector('.dialog-body');
        const innerWidthUsed = body && body.clientWidth - parseFloat(getComputedStyle(body).paddingLeft) - parseFloat(getComputedStyle(body).paddingRight);
        const identity = el.querySelector('.profile-identity-grid');
        const id = identity?.querySelector('.profile-identity-id :is(input, code)');
        const name = identity?.querySelector('input');
        const description = identity?.querySelector('.profile-identity-desc input');
        const sameRow = id && name && id.getBoundingClientRect().left > name.getBoundingClientRect().left;
        const rect = el.getBoundingClientRect();
        const picker = el.querySelector('.project-launcher-stage-body > .cover-picker:only-child');
        const grid = picker?.querySelector('.cover-picker-grid');
        const gridClipped = grid && grid.getBoundingClientRect().bottom > picker.parentElement.getBoundingClientRect().bottom + 1;
        const offCenter = Math.abs(rect.x * 2 + rect.width - innerWidth) > 2
          || Math.abs(rect.y * 2 + rect.height - innerHeight) > 2;
        return [el.offsetWidth, el.offsetHeight, title.offsetHeight,
          offCenter || !!gridClipped || el.scrollWidth > el.clientWidth + 1 || title.scrollWidth > title.clientWidth + 1
          || el.offsetWidth > innerWidth - 32 || el.offsetHeight > innerHeight - 32,
          innerWidth, innerHeight,
          [...el.querySelectorAll('header, footer, .dialog-body, .settings-form-section, .studio-form-section, .profile-identity-grid, .settings-form-grid, .log-viewer-toolbar, .log-viewer-filters-right, .cc-body, .thread-picker-body, .skill-catalog-toolbar, .project-launcher-stage-body, .cover-picker-grid')]
            .filter(n => n.scrollWidth > n.clientWidth + 1).map(n => n.className),
          {
            radius: style.borderRadius, border: style.borderTopWidth, shadow: style.boxShadow !== 'none',
            title: getComputedStyle(title.querySelector(directory ? 'strong' : 'h2')).fontSize,
            close: (directory ? el : title).querySelector('button[aria-label^="关闭"]')?.offsetHeight,
            rows: lineIssues(rows, 44), footers: lineIssues(footers, 49),
            inline: inline.filter(n => n.offsetHeight !== 28 || getComputedStyle(n).whiteSpace !== 'nowrap').map(n => n.className),
            buttons: actions.filter(n => n.offsetHeight && n.offsetHeight !== 32).map(n => [n.className, n.offsetHeight]),
            fields: fields.filter(n => n.offsetHeight && n.offsetHeight !== 34).map(n => [n.className, n.offsetHeight]),
            inset: Boolean(groups && Math.abs(groups.offsetWidth - innerWidthUsed) > 1),
            oversized: Boolean(id && identity.offsetWidth > 480 && id.offsetWidth > 280),
            misaligned: Boolean(sameRow && Math.abs(id.getBoundingClientRect().top - name.getBoundingClientRect().top) > 1)
              || Boolean(description && innerWidthUsed >= 820 && Math.abs(description.getBoundingClientRect().top - name.getBoundingClientRect().top) > 1),
          }, directory];
      }, header);
      console.log(selector, vw, vh, w, h, top, clipped);
      await recordSpacing(page, selector + variant, selector);
      if (process.env.WEAVE_QA_CAPTURE) {
        const name = selector.slice(1).replace(/\[.*\]$/, '-' + expectedSize).replace(/:has\(\.(.+)\)$/, '-$1');
        await dialog.screenshot({ path: process.env.WEAVE_QA_CAPTURE + '/' + name + variant + '-' + vw + '.png', scale: 'css', animations: 'disabled' });
      }
      assert.equal(overflow, false, selector);
      assert.deepEqual(clipped, [], selector);
      const title = header === '.confirm-head' ? '17px' : '14px';
      const close = previewClose ? 30 : 28;
      assert.deepEqual(frame, { radius: '12px', border: '1px', shadow: true, title, close, rows: [], footers: [], inline: [], buttons: [], fields: [], inset: false, oversized: false, misaligned: false }, selector);
      if (variant === '-quick') {
        const layout = await dialog.evaluate(el => {
          const grid = el.querySelector('.provider-preset-grid');
          const pane = grid.getBoundingClientRect();
          const id = el.querySelector('#provider-id').getBoundingClientRect();
          const key = el.querySelector('#provider-api-key').getBoundingClientRect();
          const footer = el.querySelector('.dialog-footer').getBoundingClientRect();
          const partial = [...grid.children].some(tile => {
            const box = tile.getBoundingClientRect();
            return box.top < pane.bottom - 1 && box.bottom > pane.bottom + 1;
          });
          grid.scrollTop = grid.scrollHeight;
          const last = grid.lastElementChild.getBoundingClientRect();
          grid.scrollTop = 0;
          return {
            wholeRows: !partial && last.top >= pane.top - 1 && last.bottom <= pane.bottom + 1,
            beside: id.left > pane.right && key.bottom < footer.top,
            below: id.top > pane.bottom && id.bottom < footer.top,
          };
        });
        assert.ok(layout.wholeRows, `clipped preset at ${vw}px`);
        assert.ok(vw >= 1200 ? layout.beside : layout.below, `provider fields at ${vw}px`);
      }
      if (selector === '.role-profile-dialog') {
        const layout = await dialog.evaluate(el => {
          const nav = el.querySelector('.role-profile-nav');
          const panel = el.querySelector('.role-editor');
          const active = nav.querySelector('[aria-selected=true]');
          const content = panel.querySelector('[data-editor-tab]:not([hidden])');
          const footer = el.querySelector('.dialog-footer').getBoundingClientRect();
          const tabs = nav.querySelector('[role=tablist]');
          const stacked = nav.getBoundingClientRect().bottom <= panel.getBoundingClientRect().top + 1;
          return {
            stacked, orientation: tabs.getAttribute('aria-orientation'),
            linked: active.id === panel.getAttribute('aria-labelledby'),
            fits: [nav, tabs, panel, content].every(node => node.scrollWidth <= node.clientWidth + 1),
            visible: content.getBoundingClientRect().bottom <= footer.top,
          };
        });
        assert.equal(layout.stacked, vw < 760);
        assert.equal(layout.orientation, layout.stacked ? 'horizontal' : 'vertical');
        assert.ok(layout.linked && layout.fits, `role editor${variant} at ${vw}px`);
        if (vw >= 1200 && vh >= 720) assert.ok(layout.visible, `role editor${variant} fits above the footer`);
      }
      if (selector === '.cc-dialog') assert.ok(await dialog.locator('.cc-more').isVisible(), 'manage plugins stays accessible');
      if (selector === '.remote-host-editor-dialog') {
        const result = await dialog.evaluate(el => {
          const body = el.querySelector('.dialog-body');
          const footer = el.querySelector('.dialog-footer');
          const group = el.querySelector('.remote-auth-methods');
          const methods = [...group.querySelectorAll('[role="radio"]')];
          const inline = methods.length === 4 && methods.every(node =>
            node.offsetTop === methods[0].offsetTop && node.scrollWidth <= node.clientWidth + 1);
          const option = footer.querySelector('input[type="checkbox"]');
          const compact = el.querySelector('.remote-editor-identity input').offsetWidth <= 400;
          const advanced = el.querySelector('.remote-host-options details:last-child');
          advanced.open = true;
          const before = footer.getBoundingClientRect().top;
          body.scrollTop = body.scrollHeight;
          const pinned = (body.scrollHeight <= body.clientHeight || body.scrollTop > 0)
            && before === footer.getBoundingClientRect().top
            && footer.getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom;
          const overflow = body.scrollWidth > body.clientWidth;
          advanced.open = false;
          body.scrollTop = 0;
          return { inline, compact, option: !!option?.offsetWidth, pinned, overflow };
        });
        assert.deepEqual(result, { inline: true, compact: true, option: true, pinned: true, overflow: false }, selector);
      }
      if (selector === '.thread-picker') {
        const toast = await dialog.evaluate(el => {
          const layer = document.createElement('div');
          layer.className = 'pi-toast-layer settings-toast-layer';
          layer.popover = 'manual';
          layer.textContent = '保存成功';
          el.append(layer);
          try {
            layer.showPopover();
            const style = getComputedStyle(layer);
            return [style.display, style.backgroundColor];
          } finally {
            layer.remove();
          }
        });
        assert.deepEqual(toast, ['grid', 'rgba(0, 0, 0, 0)'], 'Toast must not inherit the picker panel surface');
        const sidebar = dialog.locator('.thread-picker-body:not([data-sources]) > .thread-picker-sidebar');
        if (await sidebar.count()) assert.ok(await sidebar.evaluate(el => el.offsetHeight === el.parentElement.clientHeight),
          'Without tuning controls the model list should fill the available height');
      }
      if (tier === 'confirm' || tier === 'form') {
        assert.equal(w, Math.min(vw - 32, tier === 'confirm' ? 430 : 600), selector);
      } else if (selector === '.thread-picker' && vw <= 640 && await dialog.locator('.thread-picker-directory').count()) {
        // The stacked directory and preview use --dialog-tall-limit.
        assert.deepEqual([w, h], [vw - 32, Math.round(Math.min(vh - 32, Math.max(580, vh * 0.88)))], selector);
      } else {
        const key = [tier, vw, vh].join('/');
        if (sizes.has(key)) assert.deepEqual([w,h], sizes.get(key), selector);
        sizes.set(key, [w,h]);
        if (vw >= 850 && vh >= 600) assert.ok(Math.abs(w - h * 1.5) <= 2, selector);
      }
      assert.equal(top, 44, selector + ' should keep the title and actions on one line');
      return [w, h];
    }
    const normal = await read();
    try {
      for (const [width,height] of [[1920,1080], [1200,620], [720,560], [520,740]]) {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
        const resized = await read();
        if (['work', 'editor', 'picker'].includes(tier) && width === 1920) assert.ok(resized[0] > normal[0], selector);
      }
    } finally {
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, initialViewport);
    }
    assert.deepEqual(await read(), normal, selector);
  }
  const close = async selector => {
    await page.keyboard.press('Escape');
    await page.locator(selector).waitFor({ state: 'hidden' });
  };
  await page.locator('.cc-launcher').click();
  await measure('.cc-dialog', '.cc-inner > header', { tier: 'editor' });
  await close('.cc-dialog');
  await page.locator('.spatial-inbox-btn').click();
  await measure('.needs-you-dialog', 'header', { tier: 'editor' });
  await close('.needs-you-dialog');
  await page.locator('.project-nav-head [aria-label="添加项目"]').click();
  await measure('.project-launcher-dialog', '.project-launcher-header', { tier: 'editor' });
  await button('添加远程主机').click();
  const host = page.locator('.remote-host-editor-dialog');
  const loginMethods = host.getByRole('radiogroup', { name: '登录方式' });
  await loginMethods.getByRole('radio', { name: '账号密码' }).click();
  await measure('.remote-host-editor-dialog', '.dialog-header', { tier: 'form' });
  for (const [name, field] of [
    ['本机免密', 'p.remote-detail-muted'], ['密钥文件', '.remote-file-input-row'],
    ['粘贴密钥', '.remote-editor-key textarea'], ['账号密码', 'input[type="password"]'],
  ]) {
    const option = loginMethods.getByRole('radio', { name });
    if (await option.isDisabled()) {
      assert.equal(name, '本机免密');
      continue;
    }
    await option.click();
    assert.equal(await option.getAttribute('aria-checked'), 'true');
    assert.ok(await host.locator(field).isVisible(), name);
  }
  const probe = host.locator('footer input[type="checkbox"]');
  await probe.uncheck();
  assert.ok(await host.getByRole('button', { name: '保存', exact: true }).isVisible());
  await probe.check();
  assert.ok(await host.getByRole('button', { name: '保存并测试连接' }).isVisible());
  const hostName = host.getByPlaceholder('例如：我的云服务器');
  await hostName.fill('Atlas');
  await page.keyboard.press('Escape');
  await measure('.confirm-card.is-discard', '.confirm-head', { tier: 'confirm' });
  await close('.confirm-card.is-discard');
  assert.equal(await hostName.inputValue(), 'Atlas');
  await page.keyboard.press('Escape');
  await button('放弃修改').click();
  await page.locator('.remote-host-editor-dialog').waitFor({ state: 'hidden' });
  await page.locator('.project-launcher-primary-strip').click();
  await enterNewRoom(page, '检查模型选择器');
  await page.locator('.weave-composer--chat .thread-model-trigger').click();
  await measure('.thread-picker', '.dialog-frame-header, .thread-picker-tools', { tier: 'editor' });
  await close('.thread-picker');
  await menu('系统设置');
  await settings('models');
  await page.locator('.model-add-source').first().click({ timeout: 30000 });
  await measure('.settings-dialog[data-dialog-size="lg"]', '.dialog-header', { tier: 'editor', variant: '-quick' });
  const presets = page.locator('.provider-preset-grid');
  const search = page.getByRole('searchbox', { name: '搜索预设来源' });
  await search.fill('OpenAI');
  await search.press('Enter');
  assert.ok(await search.evaluate(el => el === document.activeElement));
  await presets.getByText('OpenAI', { exact: true }).click();
  await page.locator('#provider-api-key:focus').waitFor();
  const sourceId = await page.locator('#provider-id').inputValue();
  assert.match(sourceId, /^openai/);
  await button('计费、额度与高级设置').click();
  await page.locator('details[aria-label="来源计费"] > summary:focus').waitFor();
  assert.equal(await page.locator('#provider-id').inputValue(), sourceId);
  await measure('.settings-dialog[data-dialog-size="lg"]', '.dialog-header', { tier: 'editor' });
  await page.keyboard.press('Escape');
  await button('丢弃更改').click();
  await page.locator('.settings-dialog[data-dialog-size="lg"]').waitFor({ state: 'hidden' });
  await settings('agent-profiles');
  for (const [tab, action, selector] of [
    ['工具方案', '新建方案', '.tool-profile-dialog'],
    ['权限策略', '新建方案', '.permission-profile-dialog'],
    ['提示词与运行', '新建配置', '.harness-profile-dialog'],
    ['提示词与运行', '全局运行策略', '.settings-dialog:has(.harness-policy-editor)'],
  ]) {
    await page.locator('.agent-profiles-settings .settings-tabs').getByRole('tab', { name: tab, exact: true }).click();
    await button(action).click();
    await measure(selector, '.dialog-header', { tier: 'editor' });
    await close(selector);
    if (selector === '.tool-profile-dialog') {
      await page.locator('.tools-spec-card').first().click();
      await measure(selector, '.dialog-header', { tier: 'editor', variant: '-edit' });
      await close(selector);
    }
  }
  await settings('desktop-control');
  await button('应用映射').click();
  await page.locator('.desktop-mapping-modal tbody tr').first().waitFor();
  await measure('.desktop-mapping-modal', '.detail-header', { tier: 'editor' });
  await close('.desktop-mapping-modal');
  await settings('browser');
  await button('添加环境').click();
  await measure('.settings-dialog:has(.browser-settings-dialog-form)', '.dialog-header', { tier: 'confirm' });
  await close('.settings-dialog:has(.browser-settings-dialog-form)');
  await settings('agents');
  await page.getByRole('tab', { name: '多任务协作', exact: true }).click();
  await button('配置子智能体').click();
  await page.locator('.subagent-defaults-dialog .subagent-form').waitFor();
  await measure('.subagent-defaults-dialog', '.dialog-header', { tier: 'editor' });
  await close('.subagent-defaults-dialog');
  await settings('agent-roles');
  await button('新建 Bot').click();
  for (const [tab, variant] of [['Bot 资料', ''], ['Bot 头像', '-avatar'], ['性格与偏好', '-character'], ['聊天', '-chat'], ['项目执行', '-project'], ['项目权限', '-access']]) {
    await page.locator('.role-profile-dialog').getByRole('tab', { name: tab, exact: true }).click();
    await measure('.role-profile-dialog', '.dialog-header', { tier: 'editor', variant });
  }
  await close('.role-profile-dialog');
  await settings('storage');
  // Wait for disk usage to settle before clicking the button below it.
  await page.locator('.storage-breakdown, .storage-error').first().waitFor({ timeout: 30000 });
  await button('查看日志').click();
  await measure('.log-viewer-dialog', '.log-viewer-header', { tier: 'work' });
  await button('关闭日志查看器').click();
  await page.locator('.log-viewer-dialog').waitFor({ state: 'hidden' });
  await menu('能力中心');
  await page.locator('.spatial-subnav').getByRole('button', { name: '技能管理', exact: true }).click();
  await button('添加技能').click();
  await measure('.settings-dialog[data-dialog-size="sm"]', '.dialog-header', { tier: 'form' });
  await close('.settings-dialog[data-dialog-size="sm"]');
  await button('搜索技能').click();
  await page.locator('.skill-catalog-dialog .dialog-list-row').first().waitFor();
  await measure('.skill-catalog-dialog', '.detail-header', { tier: 'picker' });
  await close('.skill-catalog-dialog');
  await page.locator('.spatial-subnav').getByRole('button', { name: 'MCP工具', exact: true }).click();
  await button('添加外部工具').click();
  await measure('.settings-dialog:has(.mcp-editor-fields)', '.dialog-header', { tier: 'editor' });
  await close('.settings-dialog:has(.mcp-editor-fields)');
  assert.deepEqual(errors, []);
} catch (error) {
  console.error('Dialog layout check failed', error.message);
  if (page && process.env.WEAVE_QA_CAPTURE) {
    await page.screenshot({ path: process.env.WEAVE_QA_CAPTURE + '/failure.png', scale: 'css' }).catch(() => {});
  }
  await app?.evaluate(({ app }) => app.exit()).catch(() => {});
  throw error;
} finally {
  await app?.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
}
