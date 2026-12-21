import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkBoardFiles(page, output) {
  const files = page.locator('.answer-files');
  const grid = files.locator('.answer-file-grid');
  const show = async (payload, preview = true) => {
    await page.evaluate(([payload, preview]) => window.execution(payload, false, preview, '已检查相关文件。'), [payload, preview]);
    await files.waitFor();
    await page.evaluate(() => document.fonts.ready);
  };
  const capture = async name => {
    await page.mouse.move(0, 0);
    await files.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
    // Only the inner text may overflow, where the filename component elides it.
    assert.ok(await files.evaluate(el => [el, ...el.querySelectorAll('.answer-file-grid, .answer-file-grid > *, .studio-filename')]
      .every(node => node.scrollWidth <= node.clientWidth + 1)), name);
    assert.ok(await grid.evaluate(el => [...el.children].every(item => {
      const label = item.querySelector('.studio-filename');
      return label && label.clientHeight <= Math.ceil(parseFloat(getComputedStyle(label).lineHeight))
        && item.offsetHeight === el.firstElementChild.offsetHeight;
    })), name);
    assert.ok(await grid.locator('.studio-filename > span + span').evaluateAll(tails =>
      tails.every(tail => tail.scrollWidth <= tail.clientWidth + 1)), name + ' keeps suffixes visible');
  };

  await page.setViewportSize({ width: 820, height: 760 });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
    document.getElementById('root').classList.add('board-graph');
  });
  const names = ['workspace_routes.py', 'routes.py', 'types.ts', 'spaces.ts', 'SpacesPage.tsx', 'TodosPage.tsx',
    'schema.json', 'model.py', 'api.py', 'README.md', 'types.test.ts'];
  await show({ steps: names.map((name, i) => ({
    kind: 'tool', name: 'read', id: String(i), status: 'completed', arguments: { path: '/project/' + name },
  })) });
  const toggle = files.locator('header button[aria-expanded]');
  await toggle.waitFor();
  assert.equal(await grid.locator(':scope > *').count(), 6);
  assert.equal(await toggle.getAttribute('aria-controls'), await grid.getAttribute('id'));
  assert.match(await toggle.innerText(), /5/);
  await capture('files-compact');
  await toggle.click();
  assert.equal(await grid.locator(':scope > *').count(), names.length);
  await grid.getByRole('button', { name: '查看文件 types.test.ts' }).click();
  assert.equal(await page.evaluate(() => window.actions.pop()), 'types.test.ts');
  await toggle.press('Enter');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await grid.locator(':scope > *').count(), 6);

  const docs = ['00-项目主页.md', '18-文件整理与同步策略（阶段2）.md',
    '19-统一全文检索范围与多目录工作流（阶段3）.md', '06-消息与通知调整方案及实施说明.md'];
  await show({ activity: docs.toReversed().map(file => ({ name: 'read', status: 'completed', file })) });
  await grid.getByText(docs[0], { exact: true }).waitFor();
  assert.equal(await grid.locator('button').count(), 0);
  assert.equal(await toggle.count(), 0);
  assert.deepEqual(await grid.locator('.studio-filename').allTextContents(), docs);
  assert.equal(await grid.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length), 2);
  await capture('files-documents');
  await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
  await capture('files-dark');
  await page.setViewportSize({ width: 360, height: 760 });
  await capture('files-narrow');
  const longName = 'test_stage4_shares_assignments_download_ban.py';
  const mixed = {
    steps: [...names, longName].map((name, i) => ({
      kind: 'tool', name: 'read', id: String(i), status: 'completed', arguments: { path: '/project/tests/' + name },
    })),
    activity: ['06-身份与权限调整方案及实施提示词.md', '20-共享、多人指派与授权撤销（阶段4）.md', '00-项目主页.md']
      .map(file => ({ name: 'read', status: 'completed', file })),
  };
  await show(mixed, false);
  assert.equal(await grid.locator(':scope > *').count(), 15);
  await capture('files-detail-narrow');
  await page.setViewportSize({ width: 1200, height: 760 });
  await page.evaluate(() => document.documentElement.dataset.theme = 'light');
  await capture('files-detail');
  const longFile = grid.getByRole('button', { name: '查看文件 tests/' + longName });
  assert.equal(await longFile.getAttribute('title'), 'tests/' + longName);
  await longFile.click();
  assert.equal(await page.evaluate(() => window.actions.pop()), 'tests/' + longName);
  await page.evaluate(() => document.getElementById('root').classList.remove('board-graph'));
}
