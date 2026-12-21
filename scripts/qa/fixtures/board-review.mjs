import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkBoardReview(page, output) {
  const dialog = page.locator('.board-detail-modal');
  const review = page.getByRole('button', { name: '审阅计划' });
  const approve = dialog.getByRole('button', { name: /批准执行/ });
  const steps = dialog.locator('.decision-step-row');
  const strike = step => step.getByTitle('划掉或恢复步骤').click();
  for (const [theme, withAnswer] of [['dark', false], ['light', true]]) {
    await page.setViewportSize({ width: 1220, height: 800 });
    await page.evaluate(async ([theme, withAnswer]) => {
      document.documentElement.dataset.theme = theme;
      await window.reviewPlan(withAnswer);
    }, [theme, withAnswer]);
    await review.waitFor();
    assert.equal(await page.locator('.reading-review li').count(), 2);
    assert.doesNotMatch(await page.locator('.turn-content').innerText(), /正在准备|准备执行/);
    await page.locator('.turn-surface').screenshot({ path: path.join(output, 'review-preview-' + theme + '.png') });
    await review.click();
    await approve.waitFor();
    assert.equal(await steps.count(), 2);
    assert.doesNotMatch(await dialog.innerText(), /正在准备|准备执行/);
    assert.ok(await approve.isEnabled());
    assert.ok(await approve.evaluate(el => el.offsetHeight >= 30 && getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)'));
    await dialog.locator('.board-detail-reading').screenshot({ path: path.join(output, 'review-detail-' + theme + '.png') });
    await dialog.getByRole('tab', { name: '图解' }).click();
    await dialog.getByRole('button', { name: '审阅计划' }).click();
    await strike(steps.first());
    await dialog.getByRole('alert').filter({ hasText: '依赖步骤' }).waitFor();
    assert.ok(await approve.isDisabled());
    await strike(steps.first());
    await strike(steps.last());
    await steps.first().getByTitle('添加或修改便签').click();
    assert.ok(await approve.isDisabled());
    await dialog.getByLabel('步骤便签').fill('保留离线读取能力');
    await dialog.getByLabel('保存便签').click();
    assert.ok(await approve.isEnabled());
    assert.match(await approve.innerText(), /1 步/);
    await page.setViewportSize({ width: 420, height: 770 });
    assert.ok(await dialog.locator('.decision-gate-card').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await dialog.screenshot({ path: path.join(output, 'review-narrow-' + theme + '.png') });
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
  }
}

export async function checkBoardCodeReview(page, output) {
  const dialog = page.locator('.board-detail-modal');
  for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width: 1150, height: 780 });
    await page.evaluate(async theme => {
      document.documentElement.dataset.theme = theme;
      delete document.body.dataset.reviewFile;
      await window.codeReview();
    }, theme);
    const banner = page.locator('.t2-diff-review-banner');
    await banner.waitFor();
    await banner.screenshot({ path: path.join(output, 'review-banner-' + theme + '.png') });
    await banner.click();
    const node = page.locator('[data-node-id="review:run-2"]');
    await node.locator('.review-activity').waitFor();
    const centered = () => node.evaluate(el => {
      const a = el.getBoundingClientRect(), b = el.closest('.board-viewport').getBoundingClientRect();
      return Math.abs(a.top + a.height / 2 - b.top - b.height / 2) < 2 && Math.abs(a.left + a.width / 2 - b.left - b.width / 2) < 2;
    });
    await page.waitForFunction(() => document.querySelector('[data-node-id="review:run-2"][data-selected=true]'));
    await node.screenshot({ path: path.join(output, 'review-progress-' + theme + '.png'), animations: 'disabled' });
    assert.ok(await centered());
    assert.ok(await node.locator('.review-node-content').evaluate(el => el.clientHeight >= el.parentElement.clientHeight * 0.75 && !el.scrollTop));
    assert.equal(await page.locator('[data-kind="review"]').count(), 2);
    const original = await node.elementHandle();
    await page.evaluate(() => window.codeReview('done'));
    await node.locator('.code-review').waitFor();
    assert.ok(await original.evaluate(el => el.isConnected));
    assert.ok(await centered());
    assert.ok(await node.locator('.review-node-content').evaluate(el => el.clientHeight >= el.parentElement.clientHeight * 0.75 && !el.scrollTop));
    assert.equal(await page.locator('[data-kind="review"]').count(), 2);
    assert.equal(await node.locator('.code-review article').count(), 3);
    assert.match(await node.locator('.code-review article').first().innerText(), /L38–44/);
    await node.screenshot({ path: path.join(output, 'code-review-' + theme + '.png') });
    await node.getByRole('button', { name: /建议 1/ }).click();
    assert.equal(await node.locator('.code-review article').count(), 1);
    assert.equal(await node.locator('button.code-review-file').count(), 0);
    await node.getByRole('button', { name: /回到第 1 轮/ }).click();
    await page.locator('[data-node-id="q"][data-selected=true]').waitFor();
    await page.locator('.turn-code-review').click();
    await node.getByRole('button', { name: /必改 1/ }).click();
    await node.locator('button.code-review-file').first().click();
    assert.equal(await page.evaluate(() => document.body.dataset.reviewFile), 'src/recordings/cache.ts');
    await node.getByRole('button', { name: /回到第 1 轮/ }).click();
    await page.locator('[data-node-id="q"] .turn-heading').click();
    await dialog.getByRole('tab', { name: '代码审查' }).click();
    await dialog.locator('.code-review .pi-select-trigger').click();
    await page.getByText('第 1 次审查', { exact: true }).click();
    await dialog.getByText('需覆盖过期边界。').waitFor();
    await page.setViewportSize({ width: 410, height: 730 });
    assert.ok(await dialog.locator('.code-review').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
  }
  await page.setViewportSize({ width: 820, height: 560 });
  await page.evaluate(() => window.longFile());
  const grid = page.locator('.answer-file-grid');
  for (const folder of ['tests', 'unit', 'access']) await grid.getByRole('button', { name: new RegExp(folder) }).click();
  const file = grid.locator('button');
  const full = 'tests/unit/access/test_stage4_shares_assignments_download_ban.py';
  assert.equal(await file.getAttribute('title'), full);
  for (const width of [820, 360]) {
    await page.setViewportSize({ width, height: 560 });
    await page.locator('.answer-files').screenshot({ path: path.join(output, 'long-file-' + width + '.png') });
    assert.ok(await file.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.offsetHeight < 43));
    assert.match(await file.innerText(), /ban.py/);
  }
  await file.click();
  assert.equal(await page.evaluate(() => window.actions.pop()), full);
}
