// Real development profile. All writes go through the visible application.
// Read only the newly created room through the production preload.
import assert from 'node:assert/strict';

const message = '请提交正式的两人独立分工计划，必须等我批准再派发。只用下面的虚构规则核对，不读写文件，不执行命令，不联网，不用外部工具。规则是优惠前商品小计满 120 元（含）减 12 元，运费不计入门槛；旧实现按商品小计加运费大于 120 元判断。DevCheck 只负责给一个误减反例，SpecCheck 只负责给一个漏减反例。每人独立做一项只读分析，互不依赖，分别用一行写出商品金额、运费、规则应付、旧实现实付。两人回报后由项目经理仅用一句话给出上线判断。';
const feedback = '请用商品小计比门槛低 0.01 元、运费 0.02 元的边界数据重算误减反例，四项金额一律保留两位小数，仍只写一行，禁止使用外部工具。';

// Capture intermediate renders too, including the interval before the manager
// finishes streaming. No DOM edits or replacement IPC.
function watchBatch(root) {
  const samples = [];
  const observe = () => {
    const all = selector => [...root.querySelectorAll(selector)];
    const sample = {
      cards: all('.thread-batch-card, .thread-decision[data-decision="plan_proposal"]').map(el => el.id),
      status: all('.thread-batch-task .thread-batch-state').map(el => el.textContent),
      reports: all('.thread-report-row').length,
      separate: all('.thread-task-record').length,
      pending: all('.thread-review[data-review-state=pending]').map(el => el.dataset.reviewEvent),
      summaries: all('.t2-chat-feed-inner > .t2-msg-agent .t2-msg-agent-head strong').filter(el => el.textContent.includes('汇总')).length,
    };
    if (JSON.stringify(sample) !== JSON.stringify(samples.at(-1))) samples.push(sample);
  };
  const observer = new MutationObserver(observe);
  observe();
  observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'data-review-state'] });
  return { samples, observer };
}

export async function checkBatchReview({ page, room, participants }) {
  const feed = page.locator('.t2-chat-feed:visible');
  const id = await feed.getAttribute('data-thread-feed');
  const detail = () => page.evaluate(id => window.piApi.teamThreadGet(id), id);
  const original = await detail();
  assert.equal(original.thread.title, room);
  assert.deepEqual(original.children.map(child => child.title).sort(), participants);
  assert.ok([original.thread, ...original.children].every(t => !t.remote && t.model.endsWith('deepseek-v4.1-flash')));
  assert.equal(original.roomBoard.tasks.length, 0);
  assert.equal(await feed.locator('.t2-msg-user').count(), 0);
  const input = page.getByLabel('继续对话', { exact: true });
  await input.fill(message);
  await input.press('Enter');
  const editor = feed.locator('.team-plan-editor:visible');
  await editor.waitFor({ timeout: 150000 });
  const plan = (await detail()).events.find(e => e.kind === 'plan_proposal' && !e.resolved);
  assert.ok(plan?.payload.roomPlan && !plan.payload.parallelOptions && !plan.payload.autoDelivery);
  const nodes = plan.payload.nodes;
  console.log('审批前', plan.id, nodes.map(node => node.title));
  assert.equal(nodes.length, 2);
  assert.ok(nodes.every(n => n.writePaths?.length === 0 && !n.dependsOnKeys?.length && !n.remoteText));
  for (const name of participants) {
    const member = original.children.find(child => child.title === name);
    assert.equal(nodes.filter(n => n.botPresetId === member.botPresetId).length, 1);
    assert.equal(await editor.locator('.plan-task-line .pi-select-value').filter({ hasText: name }).count(), 1);
  }
  if (!process.argv.includes('--dispatch')) return;
  const card = feed.locator('.thread-batch-card');
  const review = card.locator('.thread-review[data-review-state=pending]');
  const button = name => review.getByRole('button', { name, exact: true });
  const monitor = await feed.evaluateHandle(watchBatch);
  const snapshot = async stage => {
    const d = await detail();
    const { tasks, review: verdict } = d.roomBoard;
    assert.equal(verdict.state, stage);
    assert.equal(verdict.planId, plan.id);
    assert.equal(tasks.length, 2);
    assert.ok(tasks.every(t => t.planId === plan.id && t.status === 'done' && t.answerId));
    assert.equal(await card.getAttribute('id'), 'turn-' + plan.id);
    assert.equal(await card.locator('.thread-batch-task').count(), 2);
    assert.equal(await review.count(), stage === 'pending' ? 1 : 0);
    if (stage === 'pending') assert.equal(await review.getAttribute('data-review-event'), verdict.eventId);
    const summaries = feed.locator('.t2-chat-feed-inner > .t2-msg-agent .t2-msg-agent-head strong').filter({ hasText: '汇总' });
    assert.equal(await summaries.count(), 1);
    assert.equal(await feed.locator('#turn-' + verdict.eventId + ':visible').count(), 1);
    console.log(stage, verdict.eventId, tasks.map(t => [t.answerId, t.summary.slice(0, 100)]));
    return d;
  };
  await editor.getByRole('button', { name: '开始 · 批准并派发' }).click();
  await review.waitFor({ timeout: 180000 });
  const first = await snapshot('pending');
  const dev = first.roomBoard.tasks.find(t => t.memberId === original.children.find(c => c.title === 'DevCheck').id);
  const spec = first.roomBoard.tasks.find(t => t.id !== dev.id);
  assert.equal(await card.locator('.thread-report-row').count(), 2);
  await button('退回修改').click();
  await review.getByRole('checkbox', { name: /DevCheck/ }).check();
  await review.getByRole('checkbox', { name: /SpecCheck/ }).uncheck();
  assert.equal(await review.locator('input:checked').count(), 1);
  await review.getByRole('textbox', { name: '修改要求' }).fill(feedback);
  await button('确认退回').click();

  const previous = first.roomBoard.review.eventId;
  await card.locator('.thread-review[data-review-state=pending]:not([data-review-event="' + previous + '"])').waitFor({ timeout: 180000 });
  const second = await snapshot('pending');
  const current = second.roomBoard.review.eventId;
  const revised = second.roomBoard.tasks.find(t => t.id === dev.id);
  assert.notEqual(revised.answerId, dev.answerId);
  assert.equal(second.roomBoard.tasks.find(t => t.id === spec.id).answerId, spec.answerId);
  assert.ok(['119.99', '0.02', '120.01', '108.01'].every(amount => revised.summary.includes(amount)));
  assert.equal(second.roomBoard.review.verdict, 'pass');
  const receipts = second.events.filter(e => e.kind === 'child_receipt');
  assert.deepEqual(receipts.map(e => e.payload.childAnswerId).sort(), [dev.answerId, revised.answerId, spec.answerId].sort());
  const old = second.events.find(e => e.id === previous).payload.roomReview;
  assert.equal(old.state, 'returned');
  assert.deepEqual(old.items.map(i => i.taskId), [dev.id]);
  assert.equal(old.feedback, feedback);
  await button('验收通过').click();
  await card.locator('.reply-card-meta').filter({ hasText: '已验收通过' }).waitFor();
  await snapshot('accepted');
  const history = await monitor.evaluate(({ samples, observer }) => { observer.disconnect(); return samples; });
  console.log('全过程', history);
  assert.ok(history.every(s => s.cards.length === 1 && s.cards[0] === 'turn-' + plan.id &&
    s.pending.length <= 1 && s.separate === 0 && s.summaries <= 1));
  assert.deepEqual([...new Set(history.flatMap(s => s.pending))], [previous, current]);

  await page.locator('.spatial-boards-switch').click();
  await page.getByRole('button', { name: '返回项目', exact: true }).click();
  await feed.waitFor({ state: 'hidden' });
  await page.locator('.spatial-board-card').filter({ has: page.getByText(room, { exact: true }) }).locator('.spatial-board-open').click();
  await card.waitFor();
  assert.equal(await feed.getAttribute('data-thread-feed'), id);
  const reopened = await snapshot('accepted');
  assert.equal(reopened.roomBoard.review.eventId, current);
  const toggle = card.locator('.thread-reports > summary');
  for (const receipt of receipts) {
    if (!await card.locator('.thread-reports[open]').count()) await toggle.click();
    for (const closed of await card.locator('details:not([open]):is(.thread-batch-review-log, .thread-batch-proposal) > summary').all()) {
      await closed.click();
    }
    const row = card.locator('#turn-' + receipt.id + ' .thread-report-row');
    const answer = receipt.payload.childAnswerId;
    assert.equal(await row.getAttribute('data-history'), answer === dev.answerId ? 'true' : null);
    assert.equal(await card.locator('.thread-batch-review-log #turn-' + previous + ':visible').count(), 1);
    assert.equal((await card.innerText()).split(feedback).length, 2);
    const names = await card.locator('.t2-plan-nodes').innerText();
    assert.ok(participants.every(name => names.includes(name)));
    await row.click();
    await page.locator('.collab-pane:visible #member-answer-' + answer + '.is-jump-highlight').waitFor();
    await page.locator('.collab-leader').click();
    await card.waitFor();
  }
  console.log('PASS', room, '同一分工、两项任务、三次回报、两次验收与历史原文定位',
    [reopened.thread, ...reopened.children].map(t => [t.title, t.model, t.totalTokens]));
}
