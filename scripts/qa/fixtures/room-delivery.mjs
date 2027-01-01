import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const first = ['amount.mjs', 'cell.mjs', 'sum.mjs', 'line.mjs'];
const second = ['discount.mjs', 'header.mjs', 'balance.mjs', 'export.mjs'];
export const deliveryFiles = {
  '.gitignore': 'audit.json\n',
  'sum.mjs': 'export function sum(cents) { return cents[0]; }\n',
  'line.mjs': 'export function line(name, cents) { return name + "," + cents; }\n',
  'ledger.test.mjs': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sum } from './sum.mjs';
import { line } from './line.mjs';
test('sum', () => {
  assert.equal(sum([]), '0.00');
  assert.equal(sum([101,-5,0]), '0.96');
  assert.equal(sum([-7,-12]), '-0.19');
});
test('line', () => {
  assert.equal(line('a,b', -305), '"a,b",-3.05');
  assert.equal(line('a"b', 123), '"a""b",1.23');
});
`,
  'discount.mjs': 'export function discount(cents, off) { return cents; }\n',
  'balance.mjs': 'export function balance(items) { return "0"; }\n',
  'header.mjs': 'export function header() { return ""; }\n',
  'export.mjs': 'export function toCsv(items) { return ""; }\n',
  'report.test.mjs': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discount } from './discount.mjs';
import { balance } from './balance.mjs';
import { header } from './header.mjs';
import { toCsv } from './export.mjs';
const items = [{ name:'文具,红', cents: 250, off: 10 }, { name:'退款', cents:-25 }];
test('discount', () => {
  assert.equal(discount(250, 10), 240);
  assert.equal(discount(10, 30), 0);
  assert.equal(discount(-25, 4), -25);
  assert.equal(discount(170), 170);
});
test('balance', () => {
  assert.equal(balance(items), '2.15');
  assert.equal(balance([]), '0.00');
});
test('header', () => assert.equal(header(), '商品,实付金额'));
test('export', () => {
  assert.equal(toCsv(items), '商品,实付金额\\r\\n"文具,红",2.40\\r\\n退款,-0.25');
  assert.equal(toCsv([]), header());
});
`,
};
const requests = [
  '财务的 CSV 金额放大了百倍，逗号、引号和换行会串列。恢复金额换算（整数分转两位小数的元，含退款）、金额合计、CSV 转义、账单行生成，分别修复 amount.mjs、sum.mjs、cell.mjs、line.mjs。按现有接口和 invoice.test.mjs、ledger.test.mjs 验收。质量工程师先独立核对外部财务样本 audit.json 中的 cents 和 expected 是否一致（直接读文件手算，不依赖实现），文件缺失时必须如实以交接包 data.status="blocked" 回报受阻，勿创建或猜测，不用提问，重试时重新读取。请把此要求写进任务说明。样本核对通过且四个修复全部完成后再做一次完整只读联调，运行这两个测试文件。',
  '继续在同一工作间支持优惠后的账单导出。沿用上一轮金额和 CSV 能力。按 report.test.mjs 分别实现 discount.mjs 的优惠（整数分、最低为零、退款保持原值）、balance.mjs 的实付合计、header.mjs 的中文表头、export.mjs 的整单 CSV 拼接。质量工程师第一项只读回归上一轮的 invoice.test.mjs 和 ledger.test.mjs，第二项待四项实现及回归都完成后再只读联调这三个测试文件。保留第一轮文件。'
];
const rule = '请由项目经理自主规划执行顺序和依赖，恰好拆成 6 项，已加入的账务开发和数据导出各负责两项开发，一个文件一张任务卡，质量工程师接两项只读任务。每张卡分别列明写入文件，全部共享当前工作间，允许独立任务并行。所有成员仅使用当前目录，不安装依赖、不联网、不操作 Git、不改测试或其他文件。无需长报告，用实测数字说清能否交付。';

function checkTests(dir, round, log) {
  const names = ['invoice.test.mjs', 'ledger.test.mjs', ...(round === 2 ? ['report.test.mjs'] : [])];
  const out = execFileSync(process.execPath, ['--permission', '--allow-fs-read=.', '--test', '--test-isolation=none', ...names],
    { cwd: dir, encoding: 'utf8', timeout: 20000, env: { PATH: process.env.PATH } });
  log(out.trim().split('\n').slice(-8).join(' '));
  assert.match(out, new RegExp('pass ' + (round === 1 ? 5 : 9) + '\\b'));
}

// In these uninterrupted batches every attempt, including a failed one, has
// its own receipt in the same group. Match the dispatch by task, not by title.
export async function dispatchReports(feed, detail, summary) {
  const planId = summary.payload.roomSummaryPlanId;
  const tasks = detail.roomBoard.tasks.filter(task => task.planId === planId);
  const receipts = detail.events.filter(event => event.kind === 'child_receipt' &&
    tasks.some(task => task.id === event.payload.roomTaskId && task.memberId === event.payload.childThreadId));
  assert.ok(tasks.length && tasks.every(task => receipts.some(event => event.payload.childAnswerId === task.answerId)),
    '本批每项任务都应有对应最终答复的成员回报');
  const group = feed.locator('.thread-reports:has(#turn-' + receipts[0].id + ')');
  await group.waitFor({ state: 'attached' });
  assert.equal(await group.evaluate(el => !!el.closest('.conversation-reply, .thread-decision')), false);
  const expected = [planId, ...receipts.map(event => event.id), summary.id].map(id => 'turn-' + id);
  const order = await feed.evaluate((el, ids) =>
    [...el.querySelectorAll('[id]')].map(node => node.id).filter(id => ids.includes(id)), expected);
  assert.deepEqual(order, expected, '派发、成员回报、经理汇总应按发生顺序展示');
  return group;
}

export async function runDelivery(ctx) {
  const { page, cwd, dir, git, files, box, detail, button, capture, log, bots, roles, room } = ctx;
  const base = git(['rev-parse', 'HEAD']);
  const tab = name => page.getByRole('tab', { name, exact: true });
  const board = page.getByRole('region', { name: '任务看板', exact: true });
  const feed = page.locator('.t2-chat-feed:visible');
  const member = page.locator('.collab-pane:visible');
  const editor = page.locator('.team-plan-editor:visible');
  const reports = [];
  const members = (await detail()).children.map(c => c.id).sort();
  assert.equal(members.length, 3);
  const worktree = () => {
    const trees = git(['worktree', 'list', '--porcelain']).split('\n').filter(s => s.startsWith('worktree '));
    assert.equal(trees.length, 2);
    const checkout = trees[1].slice(9);
    assert.ok(checkout.startsWith(dir + path.sep) && checkout !== cwd);
    return checkout;
  };
  let checkout, failedId;
  const contents = async (root, names) => Promise.all(names.map(file => readFile(path.join(root, file), 'utf8')));
  const original = Object.keys(files);
  const originalContents = Object.values(files);
  const outputs = [...first, ...second];
  const preserved = original.filter(n => !outputs.includes(n));
  let roundOne;
  const tasks = d => d.roomBoard?.tasks || [];
  const summary = (d, id) => d.events.find(e => e.kind === 'agent_turn' && e.payload.roomSummaryPlanId === id &&
    e.resolved && !e.payload.error && !e.payload.stopped);
  const pending = d => d.events.find(e => e.kind === 'plan_proposal' && !e.resolved);
  for (let round = 1; round <= 2; round++) {
    const expected = round === 1 ? first : second;
    await page.getByRole('button', { name: /^本轮执行方式/ }).waitFor({ state: 'hidden' });
    await box.fill(requests[round - 1] + '\n' + rule);
    await box.press('Enter');
    log('第', round, '轮需求已发出');
    await editor.waitFor({ timeout: 240000 });
    const proposed = await detail();
    const plan = pending(proposed);
    assert.ok(plan);
    assert.notEqual(proposed.events.findLast(e => e.kind === 'user_message').payload.launchMode, 'plan');
    const nodes = plan.payload.nodes;
    for (const n of nodes) log(n.title, bots.get(n.botPresetId)?.name, n.key, n.dependsOnKeys, n.writePaths);
    assert.equal(nodes.length, 6);
    for (const [name] of roles) {
      const assigned = nodes.filter(n => bots.get(n.botPresetId)?.name === name);
      assert.equal(assigned.length, 2);
      assert.ok(assigned.every(n => Array.isArray(n.writePaths) && n.writePaths.length === (name === '质量工程师' ? 0 : 1)));
    }
    assert.ok(nodes.every(n => n.isolation !== 'worktree'));
    assert.deepEqual(nodes.flatMap(n => n.writePaths).sort(), [...expected].sort());
    assert.ok(nodes.some(n => !n.writePaths.length && n.dependsOnKeys.length >= 2));
    if (round === 1) checkout = worktree();
    assert.equal(worktree(), checkout);
    const permission = editor.getByRole('checkbox', { name: '允许本批 Codex 在工作树内编辑' });
    await permission.waitFor();
    assert.equal(await permission.isChecked(), false);
    await permission.check();
    await capture('plan-' + round);
    await editor.getByRole('button', { name: '批准并派发' }).click();
    await editor.waitFor({ state: 'hidden' });
    await tab('任务看板').click();
    await board.locator('.thread-task-card').first().waitFor();
    let last, parallel = false, result, retried;
    const until = Date.now() + 720000;
    while (Date.now() < until) {
      const d = await detail();
      const batch = tasks(d).filter(t => t.planId === plan.id);
      const state = [d.thread.internalSubstate, ...batch.map(t => t.status)].join(' ');
      if (state !== last) { log('第', round, '轮', state); last = state; }
      const running = batch.filter(t => t.status === 'running');
      assert.equal(new Set(running.map(t => t.memberId)).size, running.length);
      for (const t of running) {
        assert.ok(t.dependsOnKeys.every(k => batch.some(b => b.key === k && b.status === 'done')));
      }
      if (!parallel && running.length >= 2) {
        await capture('parallel-' + round);
        parallel = true;
      }
      const stopped = batch.find(t => t.status === 'blocked' && t.answerId);
      if (stopped && stopped.answerId !== failedId) {
        log('受阻', stopped.title, stopped.summary?.slice(0, 180));
        assert.equal(round, 1);
        assert.ok(!retried && /audit\.json/i.test(stopped.summary));
        assert.ok(!summary(d, plan.id));
        assert.ok(batch.some(t => t.status === 'queued' && t.memberId === stopped.memberId));
        const taskCard = board.locator('.thread-task-card').filter({ has: page.getByText(stopped.title, { exact: true }) });
        await taskCard.locator('.thread-task-note[data-attention=true]').waitFor();
        await capture('blocked');
        await taskCard.click();
        await page.locator('.board-task-detail:visible').getByRole('button', { name: '打开成员对话' }).click();
        const retry = member.getByRole('button', { name: /^(继续执行|重试)$/ });
        await retry.waitFor();
        await capture('retry');
        // The only external input is a real, initially missing, ignored file.
        await writeFile(path.join(checkout, 'audit.json'), JSON.stringify({ cents: -305, expected: '-3.05' }), { flag: 'wx' });
        failedId = stopped.answerId;
        retried = stopped.id;
        await retry.click();
        await tab('任务看板').click();
        await board.waitFor();
      }
      if (summary(d, plan.id)) { result = d; break; }
      if (batch.every(t => t.status === 'done') && d.thread.internalSubstate === 'failed') throw Error(d.thread.lastError);
      await delay(850);
    }
    assert.ok(result && parallel);
    const all = tasks(result);
    assert.equal(all.length, round * 6);
    assert.ok(all.every(t => t.status === 'done' && t.answerId));
    assert.equal(new Set(all.map(t => t.answerId)).size, all.length);
    if (round === 1) {
      assert.ok(retried && all.find(t => t.id === retried).answerId !== failedId);
      roundOne = await contents(checkout, first);
    } else {
      assert.deepEqual(await contents(checkout, first), roundOne);
    }
    assert.deepEqual(result.children.map(c => c.id).sort(), members);
    assert.equal(result.thread.id, room.id);
    assert.equal(worktree(), checkout);
    assert.deepEqual(await contents(cwd, original), originalContents);
    assert.deepEqual(await contents(checkout, preserved), preserved.map(n => files[n]));
    checkTests(checkout, round, log);
    const turn = summary(result, plan.id);
    log('项目经理', round, turn.content.slice(0, 620));
    reports.push(turn.id);
    if (!await board.isVisible()) {
      log('等待期间视图已切换，重新打开任务看板');
      await tab('任务看板').click();
    }
    await button('查看本轮汇总').waitFor();
    await capture('board-' + round);
    await button('查看本轮汇总').click();
    await feed.locator('#turn-' + turn.id + '.is-jump-highlight').waitFor();
    await delay(2100);
    await capture('summary-' + round);
    const group = await dispatchReports(feed, result, turn);
    await group.locator(':scope > summary').click();
    await delay(500);
    await capture('reports-' + round);
    assert.equal(await group.locator('.thread-report-row').count(), round === 1 ? 7 : 6);
    assert.equal(await group.locator('.thread-report-row[data-history]').count(), round === 1 ? 1 : 0);
    const latest = all.filter(t => t.planId === plan.id);
    for (const card of latest) {
      if (!await group.locator('button.thread-report-row').last().isVisible()) await group.locator(':scope > summary').click();
      await group.locator('button.thread-report-row:not([data-history])').and(
        page.getByRole('button', { name: '查看成员对话 · ' + card.title, exact: true })
      ).click();
      await member.locator('#member-answer-' + card.answerId + '.is-jump-highlight').waitFor();
      if (card.id === retried || card === latest.at(-1)) await capture('member-' + round + '-' + latest.indexOf(card));
      await page.locator('.collab-leader').click();
      await feed.waitFor();
    }
  }
  assert.equal(new Set(reports).size, 2);
  await tab('任务看板').click();
  await button('查看第 1 批汇总').click();
  await feed.locator('#turn-' + reports[0] + '.is-jump-highlight').waitFor();
  await capture('previous');
  const changed = await contents(checkout, outputs);
  assert.ok(changed.every((text, i) => text !== files[outputs[i]]));
  assert.equal(git(['rev-parse', 'HEAD']), base);
  assert.equal(git(['status', '--porcelain']), '');
  await tab('变更').click();
  await page.locator('.t2-diff-files:visible').waitFor();
  await button('交付变更').waitFor();
  await capture('changes');
  await button('交付变更').click();
  const delivery = page.getByRole('menu', { name: '交付方式', exact: true });
  await delivery.waitFor();
  // Hit-test every choice with the real diff header and editor beneath it.
  for (const item of await delivery.getByRole('menuitem').all()) await item.click({ trial: true });
  await page.keyboard.press('Escape');
  await delivery.waitFor({ state: 'hidden' });
  assert.ok(await button('交付变更').evaluate(el => el === document.activeElement));
  await button('交付变更').click();
  await page.getByRole('menuitem', { name: '合并到分支', exact: true }).click();
  const merge = button('合并到分支');
  await merge.waitFor();
  await page.getByText('将 8 个文件合入 main？', { exact: true }).waitFor();
  await capture('confirm');
  await merge.click();
  for (let i = 0; i < 100; i++) {
    if (!(await detail()).thread.worktreeId) break;
    await delay(400);
  }
  const after = await detail();
  await page.locator('.t2-diff-empty h3').filter({ hasText: /^已合入 main$/ }).waitFor();
  await capture('merged');
  assert.equal(after.thread.worktreeId, '');
  assert.equal(after.thread.changedFiles, 0);
  assert.equal(after.thread.displayState, 'ready');
  assert.equal(after.thread.internalSubstate, 'answered');
  assert.ok(after.events.some(e => e.kind === 'system_notice' && e.payload.deliveryMode === 'merge' && e.payload.targetBranch === 'main'));
  assert.equal(tasks(after).length, 12);
  assert.equal(git(['branch', '--show-current']), 'main');
  assert.equal(git(['rev-list', '--count', base + '..HEAD']), '1');
  assert.deepEqual(git(['diff', '--name-only', base, 'HEAD']).split('\n').sort(), [...outputs].sort());
  assert.deepEqual(await contents(cwd, outputs), changed);
  assert.equal(git(['status', '--porcelain']), '');
  assert.equal(git(['worktree', 'list', '--porcelain']).match(/^worktree /gm).length, 1);
  checkTests(cwd, 2, log);
  await button('回到项目经理').click();
  await feed.waitFor();
  assert.equal(await page.locator('.collab-leader').getAttribute('aria-current'), 'page');
  log('PASS · 同一工作间两轮 12 项任务，受阻、重试、两次汇总、合入临时 main 和 9 项回归', git(['rev-parse', '--short', 'HEAD']));
}
