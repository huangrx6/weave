'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/team-thread-runtime.cjs');
const team = require('../../electron/main/domains/team/index.cjs');
const { getBlackboardEntry } = require('../../electron/main/domains/team/team-thread-store.cjs');
const { roomBoard } = require('../../electron/main/domains/team/team-room-board.cjs');

const wait = team.waitForTeamExecutionsForTest;
const completed = summary => ({ status: 'completed', summary });

async function room(t) {
  const { cwd, cleanup } = fixture();
  t.after(async () => {
    await team.shutdownTeamOrchestrator();
    team.setThreadExecutorForTest(null);
    await cleanup();
  });
  const engineId = 'codex';
  const lead = team.saveTeamBot({ name: '经理', engineId, roleKind: 'lead' });
  const botPresetId = team.saveTeamBot({ name: '软件架构师', engineId }).id;
  const { id } = await team.createAndStartThread(cwd, {
    title: '架构复核', botPresetId: lead.id, memberBotIds: [botPresetId], isolation: 'workspace',
  });
  const node = { key: 'runtime', title: '运行时', botPresetId, writePaths: [] };
  const propose = () => team.proposeThreadPlan(id, { summary: '运行时核查', nodes: [node] });
  return { id, cwd, node, propose };
}

test('an explicit discussion cannot open an assignment via either proposal transport', async t => {
  const { id, node, propose } = await room(t);
  const calls = [];
  let rejected;
  team.setThreadExecutorForTest(async ({ task, prompt }) => {
    calls.push({ task, prompt });
    if (calls.length <= 2) {
      try { propose(); } catch (error) { rejected = error; }
      return completed(['只讨论这个例子。', '```pi-dag', JSON.stringify({ nodes: [node] }), '```'].join('\n'));
    }
    return completed('下一轮');
  });
  team.sendThreadMessage(id, { content: '你们先讨论一下再总结，不建任务。' });
  await wait();
  assert.equal(calls[0].task.canProposeRoomPlan, undefined);
  assert.match(rejected?.message ?? '', /不分工/);
  assert.equal(team.listThreadEvents(id).filter(e => e.kind === 'plan_proposal').length, 0);
  assert.equal(team.getThread(id).displayState, 'ready');
  assert.doesNotMatch(calls[0].prompt, /先提交一份可审批/);
  rejected = undefined;
  team.sendThreadMessage(id, { content: '不用分工了，直接给我答案。' });
  await wait();
  assert.equal(calls[1].task.canProposeRoomPlan, undefined);
  assert.match(rejected?.message ?? '', /不分工/);
  assert.equal(team.listThreadEvents(id).filter(e => e.kind === 'plan_proposal').length, 0);
  team.sendThreadMessage(id, { content: '请安排核查。文档示例写着「不建任务」。' });
  await wait();
  assert.equal(calls[2].task.canProposeRoomPlan, true);
});

test('only an admitted instruction can withdraw a future proposal mid-answer', async t => {
  const { id, node, propose } = await room(t);
  const proposals = [];
  team.setThreadExecutorForTest(async ({ onSteerReady, run }) => {
    onSteerReady(async () => {});
    const sent = await team.sendThreadMessage(id, {
      content: '这次不要分工，直接回答。', steerAnswerEventId: run.id, requestId: 'cancel-plan',
    });
    proposals.push(sent.mode);
    try { propose(); } catch (error) { proposals.push(error.message); }
    return completed(['只交流观点。', '```pi-dag', JSON.stringify({ nodes: [node] }), '```'].join('\n'));
  });
  team.sendThreadMessage(id, { content: '请核实实现' });
  await wait();
  assert.equal(proposals[0], 'steered');
  assert.match(proposals[1], /不分工/);
  assert.equal(team.listThreadEvents(id).filter(e => e.kind === 'plan_proposal').length, 0);
});

test('queued revisions keep the original request, queued inputs and live amendments through approval', async t => {
  const { id, cwd, node, propose } = await room(t);
  team.saveTeamSettings({ maxConcurrentTasks: 1 });
  const other = await team.createAndStartThread(cwd, { title: '占用名额', engineId: 'codex', isolation: 'workspace' });
  const release = Promise.withResolvers();
  const ready = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let original, revised, review;
  team.setThreadExecutorForTest(async ({ thread, prompt, task, onSteerReady, run }) => {
    if (thread.id === other.id) {
      await release.promise;
      return completed('释放');
    }
    if (thread.parentThreadId) return completed('核查交付');
    if (task.roomSummary) {
      review = prompt;
      return completed('复核通过');
    }
    if (!original) original = propose();
    else {
      onSteerReady(async () => {});
      ready.resolve(run.id);
      await finish.promise;
      revised = propose();
    }
    return completed('待批准');
  });
  team.sendThreadMessage(id, { content: '请梳理项目架构' });
  await wait();
  assert.ok(original, team.getThread(id).lastError);
  team.sendThreadMessage(other.id, { content: '无关的旧消息' });
  try {
    team.sendThreadMessage(id, { content: '聚焦运行时的注册顺序' });
    team.sendThreadMessage(id, { content: '给出入口路径' });
    assert.equal(team.getThread(id).internalSubstate, 'queued');
    assert.throws(() => team.approveThreadPlan(id, original.id), /等待项目经理/);
    assert.deepEqual(roomBoard(id).tasks, []);
    release.resolve();
    const answer = await ready.promise;
    for (let i = 1; i <= 7; i++) {
      await team.sendThreadMessage(id, { content: '复核补充' + i, steerAnswerEventId: answer, requestId: 'edit-' + i });
    }
  } finally {
    release.resolve();
    finish.resolve();
    await wait();
  }
  assert.throws(() => team.approveThreadPlan(id, original.id), /被新方案替代/);
  team.approveThreadPlan(id, revised.id, { nodesOverride: [{ ...node, description: '按审批补充依赖关系', acceptanceCriteria: '列出验证证据' }] });
  await wait();
  assert.match(review, /请梳理项目架构.*聚焦运行时的注册顺序.*给出入口路径.*复核补充1.*复核补充7/s);
  assert.match(review, /按审批补充依赖关系.*列出验证证据/s);
  assert.doesNotMatch(review, /无关的旧消息/);
  assert.equal(review.match(/复核补充/g).length, 7);
});

test('review restores the original request through two clarifications and a queued amendment, not unrelated history', async t => {
  const { id, propose } = await room(t);
  const release = Promise.withResolvers();
  const prompts = ['聚焦哪个模块？', '需要展开到什么程度？'];
  let question, plan, review;
  team.setThreadExecutorForTest(async ({ thread, task, prompt }) => {
    if (thread.parentThreadId) return completed('已核查');
    if (task.roomSummary) {
      review = prompt;
      return completed('通过');
    }
    if (task.displayText === '上次的发布排期') return completed('周五发布');
    await release.promise;
    if (prompts.length) {
      question = team.postThreadEscalation(id, { question: prompts.shift() });
      return completed('等待澄清');
    }
    plan = propose();
    return completed('等待批准');
  });
  team.sendThreadMessage(id, { content: '上次的发布排期' });
  await wait();
  team.sendThreadMessage(id, { content: '请梳理项目架构，按表格列出边界' });
  try {
    assert.equal(team.sendThreadMessage(id, { content: '标注入口路径' }).mode, 'queued_steer');
  } finally {
    release.resolve();
    await wait();
  }
  for (const reply of ['聚焦运行时', '展开注册顺序']) {
    assert.equal(team.getThread(id).internalSubstate, 'awaiting_answer');
    team.replyThreadEscalation(id, question.id, { reply });
    await wait();
  }
  assert.ok(plan, team.getThread(id).lastError);
  team.approveThreadPlan(id, plan.id);
  await wait();
  assert.deepEqual(review.match(/按表格列出边界|标注入口路径|聚焦运行时|展开注册顺序/g),
    ['按表格列出边界', '标注入口路径', '聚焦运行时', '展开注册顺序']);
  assert.match(review, /经理追问：聚焦哪个模块？.*聚焦运行时.*经理追问：需要展开到什么程度？.*展开注册顺序/s);
  assert.doesNotMatch(review, /上次的发布排期|周五发布/);
});

test('a failed review replays live amendments but leaves queued questions for one subsequent turn', async t => {
  const { id, propose } = await room(t);
  const reviews = [], followUps = [];
  let plan, dispatched = 0;
  team.setThreadExecutorForTest(async ({ thread, task, prompt, onSteerReady, run }) => {
    if (thread.parentThreadId) {
      dispatched++;
      return completed('交接成功');
    }
    if (!plan) {
      plan = propose();
      return completed('待审批');
    }
    if (!task.roomSummary) {
      followUps.push(task.displayText);
      return completed('已处理后续请求');
    }
    reviews.push(prompt);
    if (reviews.length === 1) {
      onSteerReady(async () => {});
      assert.equal(team.sendThreadMessage(id, { content: '接下来解释配置' }).mode, 'queued_steer');
      assert.equal(team.sendThreadMessage(id, { content: '列出默认设置' }).mode, 'queued_steer');
      const steer = await team.sendThreadMessage(id, {
        content: '这次汇总用表格', steerAnswerEventId: run.id, requestId: 'review-steer',
      });
      assert.equal(steer.mode, 'steered');
      return completed('');
    }
    return completed('汇总完成');
  });
  team.sendThreadMessage(id, { content: '请梳理架构，只给我一句结论' });
  await wait();
  team.approveThreadPlan(id, plan.id);
  await wait();
  assert.match(team.getThread(id).lastError, /未返回最终复核结论/);
  assert.match(reviews[0], /全文只写一句话/);
  team.dispatchThread(id);
  await wait();
  assert.equal(dispatched, 1);
  assert.equal(reviews.length, 2);
  assert.match(reviews[1], /请梳理架构.*这次汇总用表格/s);
  assert.doesNotMatch(reviews[1], /全文只写一句话/);
  assert.doesNotMatch(reviews[1], /接下来解释配置|列出默认设置/);
  assert.equal(followUps.length, 1, team.getThread(id).lastError);
  assert.match(followUps[0], /接下来解释配置.*列出默认设置/s);
});

test('a manager clarification stays in the approved review through a failed retry, separate from queued questions', async t => {
  const { id, propose } = await room(t);
  const reviews = [], followUps = [];
  let plan, dispatched = 0;
  team.setThreadExecutorForTest(async ({ thread, task, prompt }) => {
    if (thread.parentThreadId) {
      dispatched++;
      return completed('核算结果为 1194 分');
    }
    if (!plan) {
      plan = propose();
      return completed('请批准');
    }
    if (!task.roomSummary) {
      followUps.push(task.displayText);
      return completed('普通答复');
    }
    reviews.push({ task, prompt });
    if (reviews.length === 1) {
      team.sendThreadMessage(id, { content: '另外解释一下日志' });
      return completed(['```pi-decision', '{"question":"保留几位？","options":["整数","两位小数"]}', '```'].join('\n'));
    }
    return completed(reviews.length === 2 ? '' : '11.94 元');
  });
  team.sendThreadMessage(id, { content: '复核退款后的净额' });
  await wait();
  team.approveThreadPlan(id, plan.id);
  await wait();
  const question = team.listThreadEvents(id).find(e => e.kind === 'escalation');
  const answer = team.getThreadEvent(question.payload.answerEventId);
  assert.match(answer.content, /pi-decision/);
  assert.equal(answer.payload.finalContent, '');
  team.replyThreadEscalation(id, question.id, { reply: '显示到分' });
  await wait();
  assert.equal(reviews.length, 2, team.getThread(id).lastError);
  assert.match(team.getThread(id).lastError, /未返回最终复核结论/);
  assert.deepEqual(followUps, []);
  team.dispatchThread(id, { trigger: 'resume' });
  await wait();
  assert.equal(reviews.length, 3);
  assert.equal(dispatched, 1);
  for (const { task, prompt } of reviews.slice(1)) {
    assert.equal(task.fileAccess, 'read-only');
    assert.equal(task.canProposeRoomPlan, undefined);
    assert.equal(task.resetSession, true);
    assert.match(prompt, /核算结果为 1194 分.*复核退款后的净额.*经理追问：保留几位？.*显示到分/s);
    assert.doesNotMatch(prompt, /解释一下日志/);
  }
  assert.deepEqual(followUps, ['另外解释一下日志']);
  assert.equal(team.listThreadEvents(id).filter(e => e.payload.roomSummaryPlanId === plan.id).length, 3);
});

test('a queued response to the reviewing manager resumes only the review when capacity is released', async t => {
  const { id, cwd, propose } = await room(t);
  team.saveTeamSettings({ maxConcurrentTasks: 1 });
  const other = await team.createAndStartThread(cwd, { title: '占用名额', engineId: 'codex', isolation: 'workspace' });
  const release = Promise.withResolvers();
  const reviews = [];
  let question, dispatched = 0;
  team.setThreadExecutorForTest(async ({ thread, task, prompt }) => {
    if (thread.id === other.id) {
      await release.promise;
      return completed('释放名额');
    }
    if (thread.parentThreadId) {
      dispatched++;
      return completed('已核查入口');
    }
    reviews.push({ task, prompt });
    if (!question) question = team.postThreadEscalation(id, { question: '采用哪份清单？' });
    return completed('经理答复');
  });
  const plan = propose();
  team.approveThreadPlan(id, plan.id);
  await wait();
  team.sendThreadMessage(other.id, { content: '临时占用' });
  try {
    team.replyThreadEscalation(id, question.id, { reply: '正式版清单' });
    assert.equal(team.getThread(id).internalSubstate, 'summary_queued');
  } finally {
    release.resolve();
    await wait();
  }
  assert.equal(dispatched, 1);
  assert.equal(reviews.length, 2);
  assert.equal(reviews[1].task.roomSummary, true);
  assert.equal(reviews[1].task.fileAccess, 'read-only');
  assert.match(reviews[1].prompt, /已核查入口.*采用哪份清单？.*正式版清单/s);
  assert.equal(team.listThreadEvents(id).at(-1).payload.roomSummaryPlanId, plan.id);
});

test('review tool questions can be answered during or after the call without an interim conclusion', async t => {
  const { id, propose } = await room(t);
  const reviews = [];
  let question;
  team.setThreadExecutorForTest(async ({ thread, task, prompt, run }) => {
    if (thread.parentThreadId) return completed('已核对');
    reviews.push({ task, prompt });
    if (reviews.length > 2) return completed('核对通过');
    question = team.postThreadEscalation(id, { question: reviews.length === 1 ? '选哪个月？' : '需要按天列出吗？' }, run.id);
    if (reviews.length === 1) team.replyThreadEscalation(id, question.id, { reply: '本月' });
    return { status: 'completed', transcript: [{ role: 'assistant', content: [{ type: 'toolCall', name: 'team_ask_human' }] }] };
  });
  const plan = propose();
  team.approveThreadPlan(id, plan.id);
  await wait();
  assert.equal(reviews.length, 2, team.getThread(id).lastError);
  assert.equal(team.getThread(id).internalSubstate, 'awaiting_answer');
  team.replyThreadEscalation(id, question.id, { reply: '按周即可' });
  await wait();
  assert.equal(reviews.length, 3);
  assert.ok(reviews.every(({ task }) => task.roomSummary && task.fileAccess === 'read-only'));
  assert.match(reviews[2].prompt, /选哪个月？.*本月.*需要按天列出吗？.*按周即可/s);
  assert.equal(team.getThread(id).internalSubstate, 'answered');
});

test('a correction queued during a proposal revises the draft without authorizing execution', async t => {
  const { id, propose } = await room(t);
  const release = Promise.withResolvers();
  const calls = [];
  team.setThreadExecutorForTest(async ({ task }) => {
    calls.push(task);
    await release.promise;
    propose();
    return completed('请批准');
  });
  team.sendThreadMessage(id, { content: '梳理项目架构' });
  try {
    const result = team.sendThreadMessage(id, { content: '只查运行时，不涉及其他模块' });
    assert.equal(result.mode, 'queued_steer');
  } finally {
    release.resolve();
    await wait();
  }
  assert.equal(calls.length, 2, team.getThread(id).lastError);
  assert.equal(calls[1].displayText, '只查运行时，不涉及其他模块');
  assert.equal(calls[1].fileAccess, 'read-only');
  const proposals = team.listThreadEvents(id).filter(e => e.kind === 'plan_proposal');
  assert.equal(proposals.length, 2);
  assert.equal(proposals[0].payload.supersededByEventId, proposals[1].id);
  assert.equal(proposals[1].resolved, false);
  assert.equal(team.getThread(id).internalSubstate, 'awaiting_plan');
  assert.deepEqual(roomBoard(id).tasks, []);
});

test('a manager review requires a conclusion and quoted examples cannot overwrite the member handoff', async t => {
  const { id, propose } = await room(t);
  const partial = { role: 'assistant', content: [{ type: 'text', text: '将核对路径' }] };
  const sample = ['复核已完成', '```pi-result', '{"key":"runtime","summary":"仅供示例"}', '```'].join('\n');
  const replies = [
    completed(''),
    { ...completed('将核对路径'), transcript: [{ ...partial, progressOnly: true }] },
    { ...completed('将核对路径'), transcript: [{ ...partial, content: [...partial.content, { type: 'toolCall', name: 'read' }] }] },
    completed(sample),
  ];
  let dispatched = 0;
  team.setThreadExecutorForTest(async ({ thread }) => {
    if (thread.id === id) return replies.shift();
    dispatched++;
    return completed('成员已验证');
  });
  const plan = propose();
  team.approveThreadPlan(id, plan.id);
  await wait();
  assert.equal(roomBoard(id).tasks[0].status, 'done', team.listChildThreads(id)[0].lastError);
  for (let i = 0; i < 3; i++) {
    assert.equal(team.getThread(id).internalSubstate, 'failed');
    assert.match(team.getThread(id).lastError, /复核结论/);
    assert.equal(team.listThreadEvents(id).at(-1).payload.hasAnswer, false);
    team.dispatchThread(id);
    await wait();
  }
  assert.equal(team.getThread(id).internalSubstate, 'answered');
  assert.equal(getBlackboardEntry(id, 'runtime').summary, '成员已验证');
  assert.equal(dispatched, 1);
  assert.equal(replies.length, 0);
});

test('a cancelled assignment cannot be retried or silently resumed in a new private message', async t => {
  const { id, propose } = await room(t);
  const calls = [];
  team.setThreadExecutorForTest(async ({ prompt, task }) => {
    calls.push({ prompt, task });
    if (calls.length === 1) return { status: 'failed', summary: '旧任务的中断原因' };
    return completed('新的回答');
  });
  const plan = propose();
  const { threads: [member] } = team.approveThreadPlan(id, plan.id);
  await wait();
  const [question, answer] = team.listThreadEvents(member.id);
  assert.equal(roomBoard(id).tasks[0].status, 'blocked');
  await team.editRoomPlan(id, { cancelPlanId: plan.id });
  assert.equal(team.getThreadEvent(answer.id).payload.cancelled, true);
  assert.throws(() => team.dispatchThread(member.id), /分工已取消/);
  assert.throws(() => team.dispatchThread(member.id, { userEventId: question.id }), /分工已取消/);
  team.sendThreadMessage(member.id, { content: '介绍下你自己' });
  await wait();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].task.resetSession, true);
  assert.doesNotMatch(calls[1].prompt, /旧任务的中断原因|运行时/);
  assert.equal(roomBoard(id).tasks[0].status, 'cancelled');
});
