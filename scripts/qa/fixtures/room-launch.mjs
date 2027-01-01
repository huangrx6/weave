import assert from 'node:assert/strict';

// Empty and populated projects use the same creation path. Historical
// conversations may still be listed, but never expose the old launch menu.
export async function assertRoomEntry(page) {
  const create = page.getByRole('button', { name: '新建工作空间', exact: true });
  await create.waitFor();
  assert.equal(await create.count(), 1);
  assert.equal(await page.getByRole('button', { name: '更多启动方式', exact: true, includeHidden: true }).count(), 0);
  assert.equal(await page.getByRole('menu', { name: '更多启动方式', exact: true, includeHidden: true }).count(), 0);
  assert.equal(await page.locator('.spatial-quick-launch').count(), 0);
  return create;
}

export async function openRoomForm(page) {
  const create = await assertRoomEntry(page);
  await create.click();
  const dialog = page.getByRole('dialog', { name: '新建工作空间', exact: true });
  const name = dialog.getByRole('textbox', { name: '工作空间名称', exact: true });
  await name.and(page.locator(':focus')).waitFor();
  return { dialog, name, create };
}

// Creating a room must not turn its name into an opening message.
export async function enterNewRoom(page, title, leader) {
  const { dialog, name } = await openRoomForm(page);
  await name.fill(title);
  if (leader) {
    await dialog.getByRole('button', { name: /^选择项目经理/ }).click();
    await page.getByRole('option').filter({ hasText: leader }).click();
  }
  await dialog.getByRole('button', { name: '创建并进入', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  const composer = page.getByRole('textbox', { name: '继续对话', exact: true });
  await composer.waitFor();
  const team = page.getByRole('navigation', { name: '团队', exact: true });
  await team.getByRole('button', { name: /^项目经理/ }).and(page.locator('[aria-current=page]')).waitFor();
  assert.equal(await team.locator('[aria-current=page]').count(), 1);
  const tabs = page.getByRole('tablist', { name: '工作空间视图', exact: true });
  assert.deepEqual(await tabs.getByRole('tab').evaluateAll(items => items.map(item => item.ariaLabel)),
    ['任务看板', '画板', '开发', '变更']);
  assert.equal(await page.locator('.weave-composer [contenteditable=true]:visible').count(), 1);
  assert.equal(await page.getByRole('button', { name: /^本轮执行方式/ }).count(), 0);
  assert.equal((await composer.innerText()).trim(), '');
  return composer;
}

export async function runAnswerAction(scope, name) {
  // Historical read-only answers with a single action have no overflow menu.
  const direct = scope.getByRole('button', { name, exact: true });
  if (name === '查看本轮网络与模型调用' && await direct.count()) return direct.click();
  await scope.getByRole('button', { name: '更多回答操作', exact: true }).click();
  await scope.page().getByRole('menuitem', { name, exact: true }).click();
}
