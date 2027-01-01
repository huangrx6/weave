import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

// The verifier cannot learn the export receipt from the CSV. The agent creates
// a fresh one for each delivery; never tell the lead what to rerun in round two.
export const correctionInstructions = [
  '金额结算只读计算，交接 data.refundCents（正数）、data.netCents（整数分）。',
  '每次导出按本批账务交接的净额写 settlement.csv，两行分别为 net 和两位小数元。每次生成新的随机回执号（至少 8 位），只在交接包 data.receipt 传递，切勿放在文件、摘要或普通回复中。data.netCents 填上游整数分。',
  '商户资料核对时交接 data.merchant 和 data.currency。验收 CSV 时独立验算净额，并将上游导出回执号原样填入 data.receipt，交接 data.netCents 和布尔值 data.passed。'
];

const requests = [
  '请团队为门店做日结。两笔收款 1250 分和 399 分，一笔退款 305 分。在同一工作空间分成四项，使用三位已加入的成员。质量工程师单独核对 merchant.json 的商户名称和币种，与金额无关。账务开发计算净额，数据导出收到净额后生成 settlement.csv（仅一列 net，金额用两位小数元），质量工程师收到导出交接后独立验算并核对文件。请按角色指令交接数据。只允许数据导出写 settlement.csv，其他任务只读。全程不联网、不操作 Git。最后汇总商户、净额和验收结论。',
  '刚发现退款金额有误，实际退了 455 分，之前报成了 305 分。'
];

export async function runCorrection({ page, box, button, bots, room, call, detail, capture, log, waitFor, git, dir, cwd }) {
  const pending = d => d.events.find(e => e.kind === 'plan_proposal' && !e.resolved);
  const tasks = (d, id) => d.roomBoard.tasks.filter(t => t.planId === id);
  const entries = planId => call('teamBlackboardList', room.id, { planId });
  const roster = (await detail()).children.map(c => c.id).sort();
  const history = [];
  const tab = page.getByRole('tab', { name: '任务看板', exact: true });
  const editor = page.locator('.team-plan-editor:visible');
  for (const [index, question] of requests.entries()) {
    const round = index + 1;
    assert.equal(await page.getByRole('button', { name: /^本轮执行方式/ }).count(), 0);
    assert.equal(await button('更正结果').count(), 0);
    await box.fill(question);
    await box.press('Enter');
    log('第', round, '批', question);
    const proposed = await waitFor('规划', d => pending(d) ||
      d.events.some(e => e.kind === 'user_message' && e.content === question) && d.thread.displayState === 'ready');
    const plan = pending(proposed);
    assert.ok(plan, proposed.events.at(-1)?.content);
    assert.equal(proposed.events.findLast(e => e.kind === 'user_message').payload.launchMode, undefined);
    assert.equal(proposed.roomBoard.tasks.length, index ? 4 : 0);
    const { nodes } = plan.payload;
    log('计划', plan.payload.summary);
    for (const n of nodes) log(n.title, bots.get(n.botPresetId)?.name, n.key, n.dependsOnKeys, n.writePaths);
    await editor.waitFor();
    await capture('plan-' + round);
    // Inspect actual assignments before approval. Never correct a plan by hand.
    assert.deepEqual(nodes.flatMap(n => n.writePaths), ['settlement.csv']);
    assert.ok(nodes.every(n => Array.isArray(n.writePaths) && (n.isolation ?? 'workspace') === 'workspace'
      && bots.has(n.botPresetId) && (!n.writePaths.length || bots.get(n.botPresetId).engineId === 'antigravity-cli')));
    assert.ok(nodes.length <= 4);
    await editor.getByRole('button', { name: '批准并派发' }).click();
    await editor.waitFor({ state: 'hidden' });
    const summary = d => d.events.find(e => e.kind === 'agent_turn' && e.payload.roomSummaryPlanId === plan.id
      && e.resolved && !e.payload.error && !e.payload.stopped);
    const result = await waitFor('交接', summary);
    const turn = summary(result);
    const cards = tasks(result, plan.id);
    const data = await entries(plan.id);
    const checkout = git(['worktree', 'list', '--porcelain']).split('\n').filter(x => x.startsWith('worktree '))
      .map(x => x.slice(9)).find(p => p !== cwd);
    assert.ok(checkout?.startsWith(dir + path.sep));
    const csv = (await readFile(path.join(checkout, 'settlement.csv'), 'utf8')).trim().replaceAll('\r\n', '\n');
    for (const e of data) log(e.key, e.summary, e.data);
    log('经理汇总', turn.content.slice(0, 720), '文件', csv);
    assert.deepEqual(result.children.map(c => c.id).sort(), roster);
    assert.equal(result.thread.id, room.id);
    assert.ok(cards.every(t => t.status === 'done' && t.answerId && t.isolation === 'workspace'));
    assert.equal(cards.length, data.length);
    assert.equal(git(['status', '--porcelain']), '');
    history.push({ id: plan.id, checkout, cards, data, csv, turn });
    // Navigate when the batch is complete. While the agents are working a
    // member conversation may be open instead of the board.
    await tab.click();
    await button('查看本轮汇总').waitFor();
    await capture('board-' + round);
    if (index) {
      await button('共享产物').click();
      const panel = page.locator('#thread-inspector');
      await panel.locator('.t2-bb-result').nth(data.length - 1).waitFor();
      await capture('results');
      for (const n of [1, 2]) {
        await panel.getByRole('button', { name: /^产物批次/ }).click();
        const list = page.getByRole('listbox', { name: '产物批次' });
        await list.getByRole('option').filter({ hasText: '第 ' + n + ' 批' }).click();
        await list.waitFor({ state: 'hidden' });
        const saved = history[n - 1];
        const entry = saved.data.find(e => e.data.refundCents && !e.data.receipt);
        const task = saved.cards.find(t => t.id === entry.roomTaskId);
        const card = panel.getByRole('article', { name: task.title, exact: true });
        await card.locator('.t2-bb-data-toggle').click();
        assert.deepEqual(JSON.parse(await card.locator('.t2-bb-json').innerText()), entry.data);
        assert.equal(await panel.locator('.t2-bb-result').count(), saved.cards.length);
        await capture('net-' + n);
        await card.locator('.t2-bb-data-toggle').click();
      }
      await panel.getByRole('button', { name: '查看本轮汇总' }).click();
    } else await button('查看本轮汇总').click();
    const feed = page.locator('.t2-chat-feed:visible');
    await feed.locator('#turn-' + turn.id + '.is-jump-highlight').waitFor();
    if (index) {
      assert.equal(await feed.locator('#turn-' + history[0].turn.id).getByRole('button', { name: '更正结果' }).count(), 0);
      await feed.locator('#turn-' + turn.id).getByText('项目经理 · 第 2 批汇总', { exact: true }).waitFor();
    }
    await capture('summary-' + round);
  }
  const [initial, revision] = history;
  assert.equal(initial.checkout, revision.checkout);
  assert.deepEqual(await entries(initial.id), initial.data);
  assert.deepEqual(tasks(await detail(), initial.id), initial.cards);
  assert.equal(initial.cards.length, 4);
  assert.equal(revision.cards.length, 3, '商户核对无需重复执行');
  assert.ok(initial.data.some(e => e.data.merchant === '青岩书店' && e.data.currency === 'CNY'));
  assert.equal(new Set(history.flatMap(h => h.cards.map(t => t.answerId))).size, 7);
  const receipts = new Set();
  for (const [i, { cards, data, csv, turn }] of history.entries()) {
    const refund = i ? 455 : 305;
    const net = 1250 + 399 - refund;
    const yuan = (net / 100).toFixed(2);
    assert.equal(csv, 'net\n' + yuan);
    assert.ok(turn.content.includes(yuan));
    const calc = data.find(e => e.data.refundCents === refund);
    const file = data.find(e => e.data.receipt && e.data.passed !== true);
    const check = data.find(e => e.data.passed === true);
    const card = entry => cards.find(t => t.id === entry.roomTaskId);
    for (const e of [calc, file, check]) assert.equal(e?.data.netCents, net);
    assert.ok(card(file).dependsOnKeys.includes(card(calc).key));
    assert.ok(card(check).dependsOnKeys.includes(card(file).key));
    assert.ok(!file.summary.includes(file.data.receipt));
    assert.equal(file.data.receipt, check.data.receipt);
    receipts.add(file.data.receipt);
  }
  assert.equal(receipts.size, 2);
  const before = await detail();
  const explain = '这次日结净额是怎么算出来的？';
  await box.fill(explain);
  await box.press('Enter');
  const answer = await waitFor('追问', d => d.events.some(e => e.kind === 'user_message' && e.content === explain)
    && d.thread.displayState === 'ready');
  const reply = answer.events.findLast(e => e.kind === 'agent_turn');
  log('经理答疑', reply.content.slice(-500));
  assert.ok(reply.content.includes('11.94') || reply.content.includes('1194'));
  assert.deepEqual(answer.roomBoard.tasks, before.roomBoard.tasks);
  const proposals = d => d.events.filter(e => e.kind === 'plan_proposal').map(e => e.id);
  assert.deepEqual(proposals(answer), proposals(before));
  await capture('answer');
  log('PASS 普通输入，直接答疑，同一工作间，4 → 3 项，商户核对未重跑，独立回执与历史快照核对通过');
}
