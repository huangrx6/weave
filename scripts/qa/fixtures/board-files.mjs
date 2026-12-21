import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkBoardFiles(page, output) {
  const files = page.locator('.answer-files');
  const grid = files.locator('.answer-file-grid');
  const show = async payload => {
    await page.evaluate(payload => window.execution(payload, false, true, '已检查相关文件。'), payload);
    await files.waitFor();
    await page.evaluate(() => document.fonts.ready);
  };
  const capture = async name => {
    await page.mouse.move(0, 0);
    await files.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
    assert.ok(await files.evaluate(el => [el, ...el.querySelectorAll('.answer-file-grid, .answer-file-grid > *, .answer-file-grid span')]
      .every(node => node.scrollWidth <= node.clientWidth + 1)));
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
  assert.deepEqual(await grid.locator('span').allTextContents(), docs);
  assert.equal(await grid.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length), 2);
  await capture('files-documents');
  await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
  await capture('files-dark');
  await page.setViewportSize({ width: 360, height: 760 });
  await capture('files-narrow');
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
    document.getElementById('root').classList.remove('board-graph');
  });
}
