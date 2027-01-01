// Live QA. Only the first two specialists are invited at creation. The
// manager sees the others through the same catalog as a normal user.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

export const staffedRoles = [
  ['数据导出', 'antigravity-cli', '负责 CSV 表格数据导出与金额格式化。'],
  ['质量工程师', 'codex', '独立只读验收门店数据与对客材料。逐项核对原始文件和用户要求，说明实测结果。'],
  ['日语本地化', 'antigravity-cli', '专业日语翻译，负责撰写面向日本顾客的自然、礼貌的门店公告及通知。'],
  ['界面设计', 'codex', '负责网页视觉风格与色彩搭配。'],
];

export async function runStaffedRoom({ page, box, button, bots, room, call, detail, capture, log, waitFor, git, roomCheckout }) {
  const tab = page.getByRole('tab', { name: '任务看板', exact: true });
  const editor = page.locator('.team-plan-editor:visible');
  const roster = d => d.children.map(c => c.id).sort();
  const pending = d => d.events.find(e => e.kind === 'plan_proposal' && !e.resolved);
  const receipts = id => call('teamBlackboardList', room.id, { planId: id });
  const get = name => readFile(path.join(roomCheckout(), name), 'utf8');
  const files = () => readdir(roomCheckout());
  const original = await detail();
  assert.equal(original.children.length, 2);
  assert.equal(original.roomBoard.tasks.length, 0);
  await capture('team');
  async function send(content) {
    assert.equal(await page.getByRole('button', { name: /^本轮执行方式/ }).count(), 0);
    log('需求', content);
    await box.fill(content);
    await box.press('Enter');
    const reply = await waitFor('经理', d => d.events.some(e => e.kind === 'user_message' && e.content === content)
      && (pending(d) || d.thread.displayState === 'ready'));
    assert.equal(reply.thread.id, room.id);
    assert.equal(reply.events.findLast(e => e.kind === 'user_message').payload.launchMode, undefined);
    log('回复', (pending(reply) || reply.events.findLast(e => e.kind === 'agent_turn')).content.slice(0, 380));
    return reply;
  }

  async function collaborate(content, name, author, recruit) {
    const before = await detail();
    const proposed = await send(content);
    const plan = pending(proposed);
    assert.ok(plan, '未提出分工');
    assert.deepEqual(roster(proposed), roster(before));
    assert.deepEqual(proposed.roomBoard.tasks, before.roomBoard.tasks);
    assert.ok(!(await files()).includes(name));
    const { nodes } = plan.payload;
    const assignments = nodes.map(n => bots.get(n.botPresetId)?.name);
    log('分工', nodes.map((n, i) => [assignments[i], n.key, n.dependsOnKeys, n.writePaths]));
    assert.deepEqual(assignments.sort(), [author, '质量工程师'].sort());
    assert.deepEqual(nodes.flatMap(n => n.writePaths), [name]);
    const writer = nodes.find(n => n.writePaths.includes(name));
    const audit = nodes.find(n => !n.writePaths.length);
    assert.equal(bots.get(writer.botPresetId).name, author);
    assert.deepEqual(audit.dependsOnKeys, [writer.key]);
    await editor.waitFor();
    const preview = editor.getByRole('group', { name: '批准后加入' });
    if (recruit) {
      await preview.scrollIntoViewIfNeeded();
      const text = await preview.innerText();
      assert.ok(text.includes(author) && !/界面设计|质量工程师|数据导出/.test(text), text);
    } else assert.equal(await preview.count(), 0);
    assert.equal(await page.locator('.collab-nav-row[data-draft]').count(), Number(recruit));
    await capture(recruit ? 'recommend' : 'reuse');
    await editor.getByRole('button', { name: '批准并派发' }).click();
    await editor.waitFor({ state: 'hidden' });
    const summary = d => d.events.find(e => e.kind === 'agent_turn' && e.payload.roomSummaryPlanId === plan.id
      && e.resolved && !e.payload.error && !e.payload.stopped);
    const after = await waitFor('执行', summary);
    assert.equal(after.children.length, before.children.length + Number(recruit));
    for (const id of roster(before)) assert.ok(roster(after).includes(id));
    const cards = after.roomBoard.tasks.filter(t => t.planId === plan.id);
    assert.equal(cards.length, nodes.length);
    const data = await receipts(plan.id);
    for (const card of cards) {
      assert.equal(card.status, 'done');
      assert.equal(data.find(e => e.roomTaskId === card.id)?.producerThreadId, card.memberId);
      assert.equal(after.children.find(c => c.id === card.memberId)?.botPresetId, nodes.find(n => n.key === card.key).botPresetId);
    }
    assert.equal(cards.find(c => c.key === audit.key).memberId, original.children.find(c => c.engineId === 'codex').id);
    log('汇总', summary(after).content.slice(0, 500));
    // Open the board after approval and roster updates have settled.
    await tab.click();
    await page.getByRole('region', { name: '任务看板', exact: true }).waitFor();
    await button('查看本轮汇总').click();
    await page.locator('.t2-chat-feed:visible [id="turn-' + summary(after).id + '"]').waitFor();
    await capture(recruit ? 'summary-new' : 'summary-first');
    return { after, data, plan, summary: summary(after) };
  }

  const limit = '不联网、不安装依赖、不操作 Git。';
  const first = await collaborate('门店需要一份收款导出。两笔收款分别是 1250 分和 399 分，另有退款 305 分。请交付 settlement.csv，第一行是 currency,net，第二行是币种和两位小数的净额（元）。币种读 merchant.json。上线前请独立只读复核文件和金额，给我验收结论。只新增这一个文件。' + limit, 'settlement.csv', '数据导出', false);
  const checkout = roomCheckout();
  const csv = await get('settlement.csv');
  assert.equal(csv.trim().replaceAll('\r\n', '\n'), 'currency,net\nCNY,13.44');

  const rename = await send('把 merchant.json 中的店名从青岩书店改为青岩书店南门店，保留其余字段，保存后检查一下。只修改这个文件。' + limit);
  assert.ok(!pending(rename));
  assert.deepEqual(roster(rename), roster(original));
  assert.deepEqual(rename.roomBoard.tasks, first.after.roomBoard.tasks);
  assert.deepEqual(JSON.parse(await get('merchant.json')), { merchant: '青岩书店南门店', currency: 'CNY' });
  assert.equal(await get('settlement.csv'), csv);
  await capture('self');

  const next = await collaborate('日本顾客需要一份日语本地化的取书通知，请专业翻译撰写 pickup-ja.txt。要自然礼貌，第一行原样保留 merchant.json 中的最新中文店名，正文用日语告知周六 10:00–18:00 凭订单号取书。交付前还要独立只读核对店名、日期、时间和取书凭证。只新增该文件。' + limit, 'pickup-ja.txt', '日语本地化', true);
  const notice = (await get('pickup-ja.txt')).trim();
  log('通知', notice);
  assert.equal(notice.split(/\r?\n/)[0], '青岩书店南门店');
  assert.match(notice, /土曜/);
  assert.match(notice, /注文番号/);
  assert.match(notice, /10[:：]00/);
  assert.match(notice, /18[:：]00/);
  const answer = await send('刚才两份交付里，净收款是多少元，取书要出示什么？请简短回答。');
  assert.ok(!pending(answer));
  assert.deepEqual(roster(answer), roster(next.after));
  assert.deepEqual(answer.roomBoard.tasks, next.after.roomBoard.tasks);
  const text = answer.events.findLast(e => e.kind === 'agent_turn').content;
  assert.match(text, /13\.44/);
  assert.match(text, /订单号|订单编号|注文番号/);
  assert.equal(roomCheckout(), checkout);
  assert.equal(await get('settlement.csv'), csv);
  assert.equal((await get('pickup-ja.txt')).trim(), notice);
  assert.deepEqual(await receipts(first.plan.id), first.data);
  assert.equal(git(['status', '--porcelain']), '');
  await capture('answer');
  log('PASS 4 轮需求，2 批分工，4 项任务，复用原成员并新增 1 位翻译');
}
