// pnpm run web, then node scripts/qa/qa-chat-collaboration.mjs --live [firstBot secondBot]
// Real configured models, real development history. Leaves the room for review.
import assert from 'node:assert/strict';
import { launchDevDesktop } from './qa-dev-desktop.mjs';

if (process.argv[2] !== '--live') throw Error('真实调用会消耗额度，请显式指定 --live');
const [first = '代码审阅', second = '资料研究'] = process.argv.slice(3);
const room = '房间协作 · ' + Date.now().toString().slice(-7);
const desktop = launchDevDesktop();
try {
  const page = await desktop.connect();
  page.setDefaultTimeout(15000);
  const button = (name, root = page) => root.getByRole('button', { name, exact: true });
  await page.locator('.spatial-shell').waitFor({ timeout: 60000 });
  await page.locator('.launch-screen').waitFor({ state: 'hidden', timeout: 60000 });
  if (!await page.locator('.chat-space-owner').count()) {
    await button('切换空间，Weave').click();
    await page.locator('.studio-sidebar-space-menu').getByText('聊天空间', { exact: true }).click();
  }
  await button('新建房间', page.locator('.studio-sidebar')).click();
  const picker = page.getByRole('dialog', { name: '新建房间', exact: true });
  await picker.getByLabel('房间名称').fill(room);
  for (const name of [first, second]) {
    await picker.getByLabel('搜索 Bot').fill(name);
    await button('添加 ' + name, picker).click();
  }
  await picker.getByRole('checkbox', { name: /只读工具/ }).uncheck();
  await button('创建房间', picker).click();
  await page.locator('.chat-space-title').filter({ hasText: room }).waitFor();
  const feed = page.locator('.temporary-messages');
  const tasks = page.locator('.room-roster .room-work');
  const replies = feed.locator('.assistant-turn-name');
  async function ask(text) {
    const offset = await replies.count();
    const count = await feed.locator('[data-chat-request]').count();
    await page.getByLabel('聊天消息', { exact: true }).fill(text);
    await button('发送消息').click();
    await feed.locator('[data-chat-request]').nth(count).waitFor();
    await page.locator('.temporary-composer.is-working').waitFor({ state: 'hidden', timeout: 180000 });
    const names = (await replies.allTextContents()).slice(offset);
    console.log(room, names, 'mentions', await feed.locator('.markdown button.is-mention').count());
    assert.ok(names.length && names.length <= 8);
    return names;
  }
  const greetings = await ask('你们互相认识一下');
  assert.equal(new Set(greetings).size, 2);
  assert.equal(await tasks.count(), 0);
  assert.ok(await feed.locator('.markdown button.is-mention').count());
  await button('选择回复成员').click();
  await page.getByRole('menuitemcheckbox', { name: first, exact: true }).click();
  await page.keyboard.press('Escape');
  const work = await ask('一起复核这条规格。原文写着“正好 60 秒时显示 1 分钟”，代码却判断 seconds > 60。请先说出你的疑问，找同伴根据原文核对边界并写两条测试用例，等对方回复后你再给修改结论。每次最多两句，只用上面的内容，不用工具。');
  assert.deepEqual(work.slice(0, 3), [first, second, first]);
  await tasks.click();
  const menu = page.getByRole('menu', { name: '本轮任务' });
  await menu.getByRole('menuitem').filter({ hasText: second }).first().click();
  await menu.waitFor({ state: 'hidden' });
  console.log('房间点名、工作回复、回看入口通过');
} finally {
  await desktop.close();
}
