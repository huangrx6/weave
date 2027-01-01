import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deliveryBoardLanes, deliveryGoalTitle,
  hasTaskBoard, matchesTaskTarget, projectThreadTasks, remainingRoomPlan, resolveTaskTarget, roomHandoffBatch,
  roomMergeTargets, roomSummaryTarget, roomTaskWait, taskCardActions, unfinishedRoomTasks,
} from '../../web/src/features/team/thread-task-board.ts';
import { taskInspection } from '../../web/src/features/team/task-inspection.ts';

const thread = { id: 'lead', engineId: 'pi-studio', groupReview: true };
const bots = { dev: { id: 'dev', name: '页面开发', engineId: 'claude-code' } };
const base = { thread, members: [], bots };

test('自动交付每批一张卡，历史交付、转人工与取消归入记录，未确认合入仍可查验', () => {
  const batch = stage => ({ stage, tasks: [{ threadId: 'a' }, { threadId: 'b' }] });
  const delivered = batch('delivered');
  const executing = batch('executing');
  const uncertain = { ...batch('manual'), pendingCommit: 'sha' };
  const history = [batch('manual'), batch('cancelled'), batch('delivered')];
  assert.deepEqual(deliveryBoardLanes([delivered, ...history]), { todo: [], active: [], review: [], done: [delivered] });
  assert.deepEqual(deliveryBoardLanes([executing, uncertain, ...history]), {
    todo: [], active: [executing], review: [uncertain], done: [],
  });
  assert.deepEqual(deliveryBoardLanes(history), { todo: [], active: [], review: [], done: [] });
  assert.equal(deliveryGoalTitle('自动交付 · 修改 duration.cjs。第二步做检查'), '修改 duration.cjs');
  assert.equal(deliveryGoalTitle('时长格式\n执行要求'), '时长格式');
  assert.equal(Array.from(deliveryGoalTitle('🧑'.repeat(80))).length, 36);
});

test('任务详情按已批准任务匹配成员问答，隔离后续直聊、重试和其他工作空间', () => {
  const lead = { id: 'leader', workspace: 'w', roomId: 'leader' };
  const member = { id: 'dev', parentThreadId: lead.id, roomId: lead.id, workspace: 'w', displayState: 'ready' };
  const task = { id: 'task', planId: 'plan', memberId: member.id, title: '复核', key: 'review', dependsOnKeys: [], status: 'done', answerId: 'answer' };
  const roomBoard = { tasks: [task] };
  const root = { thread: lead, children: [member], roomBoard, events: [
    { id: 'plan', threadId: lead.id, kind: 'plan_proposal', resolved: true, payload: {
      taskIds: [task.id], createdThreadIds: [member.id], nodes: [{ key: task.key, description: '计划说明', acceptanceCriteria: '计划要求' }],
    } },
  ] };
  const prompt = { kind: 'user_message', threadId: member.id, payload: {
    roomTaskId: task.id, roomAssignment: { acceptanceCriteria: '具体要求' },
  }, content: '实际提问' };
  const answer = { kind: 'agent_turn', threadId: member.id, id: task.answerId, resolved: true, content: '对应回复', payload: { roomTaskId: task.id } };
  const detail = { thread: member, roomBoard, events: [
    prompt, answer, { ...prompt, payload: {}, content: '无关追问' }, { ...answer, id: 'direct', payload: {}, content: '其他回复' },
  ] };
  const inspect = (input = detail) => taskInspection(root, input, member.id, task.id);
  assert.equal(inspect().prompt, prompt.content);
  assert.equal(inspect().criteria, '具体要求');
  assert.equal(inspect().answer, answer.content);
  task.summary = '正式结论';
  const packet = { ...answer, content: '```pi-result\n{"summary":"正式结论"}\n```' };
  const record = inspect({ ...detail, events: [prompt, packet] });
  assert.equal(record.conclusion, '正式结论');
  assert.equal(record.answer, packet.content);
  assert.equal(inspect().conclusion, undefined);
  assert.equal(inspect({ ...detail, thread: { ...member, workspace: 'elsewhere' } }), undefined);
  assert.equal(inspect({ ...detail, roomBoard: { tasks: [{ ...task, answerId: 'later' }] } }), undefined);
  task.status = 'running';
  assert.equal(inspect().answer, '');
  task.status = 'queued';
  assert.equal(inspect({ ...detail, events: [] }).prompt, '计划说明');
  assert.equal(inspect({ ...detail, events: [] }).criteria, '计划要求');
  root.events[0].payload.createdThreadIds[0] = 'another-member';
  assert.equal(inspect({ ...detail, events: [] }).prompt, '复核');
});

test('看板汇总入口只定位当前批次的最后一次汇总，排除普通追问和旧批次', () => {
  const board = { tasks: [{ planId: 'a' }, { planId: 'b' }] };
  const summary = { id: 'first', kind: 'agent_turn', payload: { roomSummaryPlanId: 'b' }, content: '完成', resolved: true };
  assert.equal(roomSummaryTarget(board, [{ ...summary, payload: { roomSummaryPlanId: 'a' } }]), undefined);
  assert.equal(roomSummaryTarget(undefined, [summary]), undefined);
  const question = { id: 'ask', kind: 'escalation', resolved: false, payload: { answerEventId: summary.id } };
  assert.deepEqual(roomSummaryTarget(board, [summary, question]), { id: 'ask', label: '回复项目经理' });
  for (const other of [{ ...question, resolved: true }, { ...question, payload: { answerEventId: 'chat' } }]) {
    assert.deepEqual(roomSummaryTarget(board, [summary, other]), { id: 'first', label: '查看本轮汇总' });
  }
  const failed = { ...summary, payload: { ...summary.payload, error: true } };
  assert.equal(roomSummaryTarget(board, [failed]).label, '查看未完成的汇总');
  const retry = { ...summary, id: 'retry' };
  const previous = { ...summary, id: 'old', payload: { roomSummaryPlanId: 'a' } };
  assert.deepEqual(roomSummaryTarget(board, [previous, retry], 'a'), { id: 'old', label: '查看第 1 批汇总' });
  assert.equal(roomSummaryTarget({ tasks: [{ planId: 'b' }] }, [previous], 'a'), undefined);
  assert.equal(roomSummaryTarget(board, [failed, { ...retry, resolved: false }]).label, '项目经理汇总中');
  assert.deepEqual(roomSummaryTarget(board, [failed, retry, { ...summary, id: 'chat', payload: {} }]),
    { id: 'retry', label: '查看本轮汇总' });
});

test('工作空间始终有任务看板，首次加人不会更换导航，成员与普通记录不单设看板', () => {
  const room = { id: 'a', roomId: 'a', kind: 'standalone' };
  const planned = [{ kind: 'user_message', payload: { launchMode: 'plan' } }];
  assert.equal(hasTaskBoard(room, []), true);
  assert.equal(hasTaskBoard({ ...room, kind: 'orchestrator' }, []), true);
  assert.equal(hasTaskBoard({ ...room, id: 'b', kind: 'worker', parentThreadId: 'a' }, planned), false);
  assert.equal(hasTaskBoard({ kind: 'standalone' }, []), false);
  assert.equal(hasTaskBoard({ kind: 'orchestrator' }, []), false);
  assert.equal(hasTaskBoard({ kind: 'orchestrator' }, planned), true);
});

test('排队、受阻与执行中的任务占用当前批次，已完成、已取消与待合回的历史结果不阻止直接提问', () => {
  const statuses = ['queued', 'assigned', 'running', 'blocked'];
  const history = [{ status: 'cancelled' }, { status: 'done' }, { status: 'done', awaitingMerge: true }];
  const current = statuses.map(status => ({ status }));
  assert.deepEqual(unfinishedRoomTasks(), []);
  assert.deepEqual(unfinishedRoomTasks({ tasks: [...history, ...current] }), current);
  assert.deepEqual(unfinishedRoomTasks({ tasks: history }), []);
});

test('手动草案未选成员时，任务看板不将其标为项目经理引擎执行', () => {
  const proposal = [{ key: 'new', title: '' }];
  const { lanes } = projectThreadTasks({ ...base, proposal, manualAssignment: true, roomBoard: { tasks: [] } });
  assert.equal(lanes.todo[0].assignee, '待指定执行者');
  assert.equal(lanes.todo[0].engineId, '');
  assert.ok(lanes.todo[0].attention);
});
const worker = { id: 'ui', title: '添加按钮', engineId: 'codex', displayState: 'ready', internalSubstate: 'answered' };

test('共享产物跳过整批取消的空记录，保留进行中、部分交付与手动选择的批次', () => {
  const card = { key: 'net', memberId: worker.id, planId: 'first', status: 'done' };
  const tasks = [card, { ...card, key: 'export', status: 'cancelled' },
    { ...card, planId: 'second', status: 'cancelled' }, { ...card, planId: 'third', status: 'cancelled' }];
  const results = roomHandoffBatch(tasks, undefined, true);
  assert.equal(results.planId, 'first');
  assert.deepEqual(results.done, [card]);
  assert.deepEqual(results.options.map(o => o.label), ['第 3 批', '第 2 批', '第 1 批', '其他共享']);
  assert.equal(roomHandoffBatch(tasks, '', true).planId, '');
  const cancelled = roomHandoffBatch(tasks, 'second', false);
  assert.equal(cancelled.planId, 'second');
  assert.match(cancelled.empty, /已全部取消/);
  assert.deepEqual(cancelled.done, []);
  assert.equal(roomHandoffBatch(tasks.slice(2), undefined, false).planId, 'third');
  assert.equal(roomHandoffBatch(tasks.slice(2), undefined, true).planId, '');
  tasks.at(-1).status = 'running';
  assert.equal(roomHandoffBatch(tasks, undefined, true).planId, 'third');
  assert.equal(roomHandoffBatch(tasks, 'first', true).planId, 'first');
});

test('独立成员等待合回自己的改动时，排队卡与成员对话指向同一个解决步骤', () => {
  const done = { key: 'api', title: '接口', planId: 'new', id: 'a', memberId: 'api', status: 'done', dependsOnKeys: [] };
  const task = { key: 'page', title: '页面', planId: 'new', id: 'b', memberId: worker.id, status: 'queued',
    isolation: 'worktree', dependsOnKeys: ['api'], awaitingOwnMerge: true };
  const tasks = [done, task];
  const project = () => projectThreadTasks({ ...base, members: [worker], roomBoard: { tasks } });
  const { lanes, currentCount } = project();
  assert.equal(currentCount('todo'), 1);
  assert.equal(currentCount('review'), 0);
  const [card] = lanes.todo;
  assert.equal(card.note, '先合回该成员的改动，再同步前置任务');
  assert.equal(roomTaskWait(task, tasks), card.note);
  assert.equal(card.integrate, true);
  assert.equal(card.attention, true);
  assert.equal(card.memberId, worker.id);
  delete task.awaitingOwnMerge;
  assert.equal(project().lanes.todo[0].note, '排队中');
  assert.ok(!project().lanes.todo[0].integrate);
});

test('项目经理只在全队等待时提示合回，定位实际阻挡这批任务的成员', () => {
  const members = [{ id: 'writer' }, { id: 'qa' }, { id: 'old' }];
  const source = { key: 'edit', memberId: 'writer', status: 'done', planId: 'new', awaitingMerge: true };
  const queued = { key: 'test', memberId: 'qa', status: 'queued', planId: 'new', dependsOnKeys: ['edit', 'docs'] };
  const tasks = [{ ...source, memberId: 'old', planId: 'old' }, source, { ...source, key: 'docs' }, queued];
  const targets = () => roomMergeTargets({ members, tasks }).map(member => member.id);
  assert.deepEqual(targets(), ['writer']);
  tasks.push({ ...queued, key: 'verify', memberId: 'writer', status: 'running' });
  assert.deepEqual(targets(), []);
  tasks.pop();
  tasks.splice(1, 2);
  assert.deepEqual(targets(), []);
  queued.awaitingOwnMerge = true;
  assert.deepEqual(targets(), ['qa']);
});

test('旧批次全在待验收列也能查看汇总，跨列时同一批只提供一个入口', () => {
  const task = { key: 'edit', memberId: worker.id, status: 'done', title: '修改', dependsOnKeys: [], awaitingMerge: true };
  const tasks = [
    { ...task, planId: 'first', id: '1' },
    { ...task, planId: 'first', id: '2', key: 'again' },
    { ...task, planId: 'second', id: '3' },
    { ...task, planId: 'second', id: '4', key: 'again', awaitingMerge: false },
    { ...task, planId: 'latest', id: '5' },
  ];
  const project = () => projectThreadTasks({ ...base, roomBoard: { tasks } }).lanes;
  const links = cards => cards.filter(card => card.historySummary).map(card => card.taskId);
  assert.deepEqual(links(project().review), ['1']);
  assert.deepEqual(links(project().done), ['4']);
  tasks[0].awaitingMerge = false;
  assert.deepEqual(links(project().review), []);
  assert.deepEqual(links(project().done), ['4', '1']);
});

test('room cards have their own history and resolve dependencies inside a single batch', () => {
  const current = { planId: 'new', key: 'edit', memberId: worker.id, dependsOnKeys: [] };
  const tasks = [
    { ...current, id: '1', planId: 'old', status: 'done', title: '第一版', summary: '已处理', answerId: 'old-answer' },
    { ...current, id: '2', status: 'done', title: '第二版', awaitingMerge: true, answerId: 'new-answer' },
    { ...current, id: '3', status: 'queued', key: 'check', dependsOnKeys: ['edit'], memberId: 'qa' },
    { ...current, id: '4', status: 'cancelled', key: 'cancel' },
  ];
  const { lanes } = projectThreadTasks({ ...base, members: [worker], roomBoard: { tasks } });
  assert.deepEqual(lanes.done.map(t => t.note), ['已取消', '已处理']);
  assert.equal(lanes.review[0].taskId, '2');
  assert.equal(lanes.review[0].integrate, true);
  assert.equal(lanes.todo[0].note, '等待「第二版」');
  assert.equal(lanes.done[1].memberId, lanes.review[0].memberId);
  assert.equal(lanes.done[1].answerId, 'old-answer');
  assert.equal(lanes.review[0].answerId, 'new-answer');
  assert.equal(lanes.done[0].answerId, undefined);
});

test('纠错只计本批任务，历史取消和待合回卡片保留定位，不改变本批列名和数量', () => {
  const item = { planId: 'first', key: 'net', memberId: worker.id, status: 'done', title: '计算净额', dependsOnKeys: [] };
  const tasks = [
    { ...item, id: 'old-net', answerId: 'before' },
    { ...item, id: 'old-csv', key: 'csv', status: 'cancelled' },
    { ...item, id: 'old-check', key: 'check', awaitingMerge: true },
    { ...item, id: 'new-net', planId: 'correction', answerId: 'after' },
    { ...item, id: 'new-csv', planId: 'correction', key: 'csv', status: 'running' },
  ];
  const source = { ...base, roomBoard: { tasks } };
  const current = projectThreadTasks(source);
  assert.equal(current.cancelled, false);
  assert.equal(current.currentCount('done'), 1);
  assert.equal(current.currentCount('active'), 1);
  assert.equal(current.currentCount('review'), 0);
  assert.deepEqual(current.lanes.done.map(t => t.answerId), ['after', 'before', undefined]);
  assert.equal(current.lanes.review[0].taskId, 'old-check');

  tasks.at(-1).status = 'cancelled';
  const cancelled = projectThreadTasks(source);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.currentCount('done'), 2);
  const draft = projectThreadTasks({ ...source, proposal: [{ key: 'check', title: '核对金额' }] });
  assert.equal(draft.cancelled, false);
  assert.equal(draft.currentCount('todo'), 1);
  assert.equal(draft.currentCount('done'), 0);
  assert.deepEqual(draft.lanes.done.map(t => t.previousBatch), [2, 2, 1, 1]);
});

test('跨引擎并行执行时，区分同人排队与前置依赖，进度只统计本批，保留历史回复', () => {
  const members = [worker, { ...worker, id: 'api', engineId: 'claude-code' }, { ...worker, id: 'qa', engineId: 'opencode' }];
  const task = { planId: 'release', memberId: 'ui', status: 'running', dependsOnKeys: [] };
  const tasks = [
    { ...task, id: '10', planId: 'prototype', key: 'page', title: '旧界面', status: 'done', answerId: 'first' },
    { ...task, id: '11', planId: 'prototype', key: 'tests', title: '旧验收', status: 'cancelled' },
    { ...task, id: '20', key: 'page', title: '登录页' },
    { ...task, id: '21', key: 'auth', title: '鉴权接口', memberId: 'api' },
    { ...task, id: '22', key: 'menu', title: '个人菜单', status: 'queued' },
    { ...task, id: '23', key: 'tests', title: '联调', status: 'queued', memberId: 'qa', dependsOnKeys: ['page', 'auth'] },
  ];
  const source = { ...base, members, roomBoard: { tasks } };
  const { lanes, progress } = projectThreadTasks(source);
  assert.equal(progress, '第 2 批 · 0 / 4 项完成 · 2 项执行中');
  assert.deepEqual(lanes.active.map(t => [t.taskId, t.engineId]), [['20', 'codex'], ['21', 'claude-code']]);
  assert.deepEqual(lanes.todo.map(t => [t.taskId, t.note]), [
    ['22', '等待本成员完成「登录页」'], ['23', '等待「登录页」和「鉴权接口」完成'],
  ]);
  assert.deepEqual(lanes.done.map(t => [t.previousBatch, t.answerId]), [[1, 'first'], [1, undefined]]);
  Object.assign(tasks[2], { status: 'done', answerId: 'new-page' });
  tasks[4].status = 'assigned';
  const next = projectThreadTasks(source);
  assert.deepEqual(next.lanes.todo.map(t => t.note), ['已分配，排队中', '等待「鉴权接口」完成']);
  assert.deepEqual(next.lanes.done.map(t => t.answerId), ['new-page', 'first', undefined]);
  assert.equal(next.lanes.done[0].previousBatch, undefined);
  for (const row of tasks.slice(2)) row.status = 'done';
  const draft = projectThreadTasks({ ...source, proposal: [] });
  assert.equal(draft.progress, '');
  assert.deepEqual(draft.lanes.done.map(t => t.previousBatch), [2, 2, 2, 2, 1, 1]);
});

test('阻塞和授权优先显示，重试进入当前任务，不跳到上次失败记录', () => {
  const busy = { id: 'ui-1', planId: 'p', key: 'page', title: '登录页', status: 'blocked', memberId: 'ui',
    summary: '执行超时', answerId: 'failure', dependsOnKeys: [] };
  const waiting = { ...busy, id: 'qa-1', key: 'test', memberId: 'qa', status: 'queued', dependsOnKeys: ['page'] };
  const source = { ...base, members: [worker], roomBoard: { tasks: [waiting, busy] } };
  const blocked = projectThreadTasks(source);
  assert.equal(blocked.progress, '0 / 2 项完成 · 1 项受阻');
  assert.deepEqual(blocked.lanes.todo.map(t => t.note), ['受阻 · 执行超时', '前置任务「登录页」受阻']);
  assert.equal(blocked.lanes.todo[0].attention, true);
  assert.equal(blocked.lanes.todo[0].answerId, 'failure');
  const approval = projectThreadTasks({ ...source, members: [{ ...worker, internalSubstate: 'awaiting_permission' }] });
  assert.equal(approval.lanes.todo[0].note, '待授权');
  assert.equal(approval.lanes.todo[0].answerId, undefined);
  busy.status = 'running';
  const retry = projectThreadTasks(source).lanes.active[0];
  assert.equal(retry.note, '重试中');
  assert.equal(retry.taskId, 'ui-1');
  assert.equal(retry.answerId, undefined);
  assert.equal(roomTaskWait(waiting, []), '前置任务已移除');
  assert.equal(roomTaskWait(waiting, [{ ...busy, status: 'cancelled' }]), '前置任务「登录页」已取消');
});

test('联调卡先概括未完成依赖并提供完整清单，受阻时直接显示原因', () => {
  const deps = ['样本核对', '合计', '转义', '金额', '表头'].map((title, i) => ({
    title, key: String(i), planId: 'p', status: 'running', dependsOnKeys: [], memberId: 'dev' + i,
  }));
  const check = { title: '联调', planId: 'p', memberId: 'qa', dependsOnKeys: deps.map(t => t.key), status: 'queued' };
  const card = () => projectThreadTasks({ ...base, roomBoard: { tasks: [...deps, check] } }).lanes.todo.at(-1);
  assert.equal(card().note, '等待 5 项完成');
  assert.equal(card().waitDetails.split('\n').length, 5);
  Object.assign(deps[1], { status: 'done', awaitingMerge: true });
  deps[2].status = 'done';
  assert.equal(card().note, '等待 3 项完成、1 项合回');
  deps[0].status = 'blocked';
  assert.match(card().note, /「样本核对」受阻/);
  assert.equal(card().waitDetails, '受阻 · 样本核对\n待完成 · 金额\n待完成 · 表头\n待合回 · 合计');
});

test('仅跨成员传递工作树变更需要等待合回，未完成与待合回的前置任务分开说明', () => {
  const page = { planId: 'p', memberId: 'ui', key: 'page', id: '1', title: '登录页', status: 'done',
    awaitingMerge: true, dependsOnKeys: [] };
  const auth = { ...page, memberId: 'api', key: 'auth', id: '2', title: '鉴权接口', status: 'running', awaitingMerge: false };
  const test = { ...auth, id: '3', key: 'test', title: '联调', memberId: 'qa', status: 'queued', dependsOnKeys: ['page'] };
  assert.equal(roomTaskWait(test, [page]), '等待「登录页」合回');
  assert.equal(roomTaskWait({ ...test, memberId: 'ui' }, [page]), '排队中');
  assert.equal(roomTaskWait({ ...test, dependsOnKeys: ['page', 'auth'] }, [page, auth]), '等待「鉴权接口」完成、「登录页」合回');
  const { lanes, progress } = projectThreadTasks({ ...base, roomBoard: { tasks: [page, test] } });
  assert.equal(lanes.todo[0].waitForMerge, true);
  assert.equal(progress, '0 项已完成 · 1 项待合回');
  assert.deepEqual(lanes.todo[0].mergeSources, [{ id: '1', title: '登录页' }]);
  assert.equal(lanes.todo[0].action, '定位待合回任务');
  assert.equal(lanes.review[0].action, '查看独立变更');
});

test('同批汇总可先于合回，完成、合回和未结束三种数量互斥', () => {
  const tasks = ['账单', '退款', '折扣', '汇率'].map((title, i) => ({
    planId: 'amount', id: 't' + i, title, key: String(i), status: 'done', awaitingMerge: i === 0,
  }));
  const board = { tasks };
  const { progress, currentCount } = projectThreadTasks({ ...base, roomBoard: board });
  assert.equal(progress, '3 项已完成 · 1 项待合回');
  assert.equal(currentCount('done'), 3);
  assert.equal(currentCount('review'), 1);
  assert.deepEqual(unfinishedRoomTasks(board), []);
  const summary = { kind: 'agent_turn', id: 'answer', resolved: true, payload: { roomSummaryPlanId: 'amount' }, content: '报告' };
  assert.equal(roomSummaryTarget(board, [summary]).id, 'answer');
});

test('取消提示按批和受影响任务绑定，执行、排队、受阻分开计数，排队转执行后须重新确认', () => {
  const tasks = ['running', 'queued', 'assigned', 'blocked', 'done', 'cancelled'].map((status, i) =>
    ({ id: String(i), planId: 'second', status }));
  const board = { tasks: [{ id: 'old', planId: 'first', status: 'blocked' }, ...tasks] };
  const { revision, ...remaining } = remainingRoomPlan(board);
  assert.deepEqual(remaining, { planId: 'second', running: 1, queued: 2, blocked: 1, total: 4 });
  tasks[1].status = 'running';
  assert.notEqual(remainingRoomPlan(board).revision, revision);
  board.tasks.push({ planId: 'latest', status: 'done' });
  assert.deepEqual(unfinishedRoomTasks(board), []);
});

test('排队原因只引用已批准且任务和执行者都匹配的共享写入范围', () => {
  const tasks = ['running', 'queued'].map((status, i) => ({
    id: 't' + i, planId: 'p', memberId: 'm' + i, title: i ? '测试' : '账单', status,
    key: 'k' + i, dependsOnKeys: [], isolation: 'workspace',
  }));
  const nodes = tasks.map(({ key, isolation }) => ({ key, isolation }));
  const plan = { id: 'p', threadId: 'lead', kind: 'plan_proposal', resolved: true,
    payload: { taskIds: ['t0', 't1'], createdThreadIds: ['m0', 'm1'], nodes } };
  const reason = () => projectThreadTasks({ ...base, roomBoard: { tasks } }, [plan]).lanes.todo[0].note;
  nodes[1].writePaths = ['test.js'];
  assert.match(reason(), /共享工作树.*「账单」/);
  nodes[0].writePaths = ['bill.js'];
  assert.equal(reason(), '排队中');
  delete nodes[1].writePaths;
  assert.match(reason(), /共享工作树/);
  nodes[0].writePaths = [];
  assert.equal(reason(), '排队中');
  delete nodes[0].writePaths;
  nodes[0].remoteText = { memberId: 'm0' };
  assert.equal(reason(), '排队中');
  delete nodes[0].remoteText;
  plan.payload.createdThreadIds.reverse();
  assert.equal(reason(), '排队中');
  plan.payload.createdThreadIds.reverse();
  plan.threadId = 'other';
  assert.equal(reason(), '排队中');
});

test('整张任务卡负责打开回复，只有独立操作占用页脚，试做详情与当前入口不重复', () => {
  const task = { id: 'one', planId: 'batch', memberId: worker.id, key: 'edit', status: 'done', answerId: 'reply' };
  const [card] = projectThreadTasks({ ...base, members: [worker], roomBoard: { tasks: [task] } }).lanes.done;
  const controls = (input, options) => taskCardActions(input, { readOnly: false, canPlace: true, trialReady: true, ...options });
  assert.equal(controls(card).target, '查看任务回复');
  assert.equal(controls(card).alternative, undefined);
  assert.equal(controls(card).canPlace, true);
  assert.equal(controls(card, { canPlace: false }).canPlace, false);
  assert.equal(controls({ ...card, answerId: undefined }).canPlace, false);
  assert.equal(controls(card, { readOnly: true }).canPlace, false);
  assert.equal(controls(card, { readOnly: true }).target, '查看任务记录');

  const trial = { ...card, trialNumber: 1, action: '查看试做详情' };
  assert.equal(controls(trial).review, true);
  assert.equal(controls(trial).alternative, undefined);
  assert.equal(controls(trial, { trialReady: false }).alternative, '查看任务记录');
  const running = controls({ ...trial, action: '查看执行', target: { ...trial.target, status: 'running' } });
  assert.equal(running.review, false);
  assert.equal(running.alternative, '试做详情');
  assert.equal(running.canPlace, false);
});

test('处理入口绑定具体任务与轮次，旧回复不借用当前任务，受阻重试不复用旧失败回答', () => {
  const member = { ...worker, workspace: '/project', roomId: 'lead', parentThreadId: 'lead' };
  const task = { id: 'card', planId: 'old', memberId: worker.id, key: 'edit', status: 'done', answerId: 'reply' };
  const next = { ...task, id: 'next', planId: 'now', status: 'running', answerId: 'failure' };
  const roomBoard = { tasks: [task, next] };
  const source = { ...base, members: [member], roomBoard };
  const { done, active } = projectThreadTasks(source).lanes;
  const answer = { id: 'reply', threadId: member.id, kind: 'agent_turn', resolved: true, payload: { roomTaskId: task.id } };
  const detail = { thread: member, roomBoard, events: [answer] };
  const resolve = target => resolveTaskTarget(target, detail, '/project');
  assert.equal(active[0].action, '查看执行');
  assert.equal(active[0].target.answerId, undefined);
  assert.equal(resolve(active[0].target).preview, false);
  const { target } = done[0];
  assert.equal(resolve(target).answer, answer);
  assert.equal(resolve(target).preview, true);
  for (const mismatch of [{ roomId: 'other' }, { taskId: 'next' }, { planId: 'now' }, { memberId: 'other' },
    { answerId: 'other' }, { status: 'running' }, { awaitingMerge: true }]) {
    assert.equal(resolve({ ...target, ...mismatch }), undefined);
  }
  assert.equal(resolveTaskTarget(target, detail, '/other'), undefined);
  answer.resolved = false;
  assert.equal(resolve(target), undefined);
  answer.resolved = true;
  answer.payload.roomTaskId = 'next';
  assert.equal(resolve(target), undefined);
  next.status = 'blocked';
  assert.equal(matchesTaskTarget(active[0].target, roomBoard), false);
  for (const [state, action] of [['failed', '查看失败原因'], ['awaiting_permission', '处理授权'], ['awaiting_human_reply', '回答问题']]) {
    member.internalSubstate = state;
    const [card] = projectThreadTasks(source).lanes.todo;
    assert.equal(card.action, action);
    assert.equal(card.target.answerId, state === 'failed' ? 'failure' : undefined);
    if (state === 'awaiting_permission') {
      assert.equal(resolve(card.target).preview, false);
      member.internalSubstate = 'awaiting_human_reply';
      assert.equal(resolve(card.target), undefined);
    }
  }
});

test('并行试做按同批两个独立任务展示，角色可以相同，错配或失效时不开放普通合回', () => {
  const candidates = ['A', 'B'].map(id => ({ id, roleId: 'dev', taskId: 'task-' + id, independent: true }));
  const roomId = thread.id;
  const batchId = 'trial';
  const group = { roomId, batchId, phase: 'finished', criteria: ['复核变更'], candidates: candidates.map(c => ({
    ...c, status: 'manual', revision: 'r1', files: ['src/index.ts'], canVerify: true,
  })) };
  const createdThreadIds = ['first', 'second'];
  const plan = { threadId: roomId, kind: 'plan_proposal', id: batchId, resolved: true, payload: {
    approvedAt: 123, parallelOptions: { candidates }, taskIds: candidates.map(c => c.taskId), createdThreadIds,
    nodes: candidates.map(c => ({ key: 'option-' + c.id, isolation: 'worktree', botPresetId: c.roleId })),
  } };
  const tasks = candidates.map(({ id, taskId }, i) => ({
    id: taskId, memberId: createdThreadIds[i], key: 'option-' + id, title: '方案 ' + id, planId: batchId,
    status: 'done', isolation: 'worktree', awaitingMerge: true, dependsOnKeys: [],
  }));
  const source = { ...base, thread: { ...thread, roomId }, roomBoard: { tasks: [...tasks].reverse() } };
  const project = candidate => projectThreadTasks(source, [plan], [candidate]);
  const result = project(group);
  assert.equal(result.trials.get(batchId).group, group);
  assert.equal(result.currentCount('review'), 2);
  assert.deepEqual(result.lanes.review.map(task => task.taskId), ['task-B', 'task-A']);
  assert.ok(result.lanes.review.every(task => task.action === '逐项人工验收' && !task.integrate));
  const selected = project({ ...group, winner: 'A', phase: 'applied' });
  assert.equal(selected.currentCount('review'), 0);
  assert.deepEqual(selected.lanes.done.map(task => task.note), ['未采纳，保留副本', '已合回工作空间']);
  const declined = project({ ...group, declined: true });
  assert.equal(declined.currentCount('done'), 2);
  tasks[0].status = 'running';
  tasks[1].status = 'queued';
  const active = project(group);
  assert.deepEqual([active.lanes.active[0].taskId, active.lanes.todo[0].taskId], ['task-A', 'task-B']);
  tasks[0].status = 'blocked';
  tasks[1].status = 'cancelled';
  const stopped = project(group);
  assert.equal(stopped.lanes.todo[0].marker, '受阻');
  assert.equal(stopped.lanes.done[0].marker, '已取消');
  tasks[0].status = tasks[1].status = 'done';
  function unavailable(input) {
    const { lanes, trials } = project(input);
    assert.equal(trials.get(batchId).group, undefined);
    assert.equal(lanes.review.length, 2);
    assert.ok(lanes.review.every(task => !task.integrate && task.action === '核对试做记录'));
  }
  unavailable({ ...group, roomId: 'other' });
  unavailable({ ...group, batchId: 'previous' });
  for (const change of [{ taskId: 'task-A' }, { id: 'A' }, { roleId: 'other' }]) {
    unavailable({ ...group, candidates: [candidates[0], { ...candidates[1], ...change }] });
  }
  plan.payload.automation = true;
  unavailable(group);
  delete plan.payload.automation;
  tasks[1].isolation = 'workspace';
  unavailable(group);
  tasks[1].isolation = 'worktree';
  createdThreadIds[1] = tasks[1].memberId = 'first';
  unavailable(group);
});

test('远程文本草案与已邀请成员和执行位置绑定，直发能力及同名本地角色不可替代', () => {
  const target = { version: '1', hostId: 'remote', hostName: '测试机', workdir: '/src', engineId: 'codex', model: 'm' };
  const member = { ...worker, roomId: thread.id, parentThreadId: thread.id, botPresetId: 'dev',
    model: 'm', isolation: 'workspace', executionHostId: 'remote', remote: { target } };
  const bot = { ...bots.dev, engineId: 'codex', executionHostId: 'remote' };
  const remoteText = { memberId: member.id, version: '1', hostName: '测试机', workdir: '/src' };
  const proposal = [{ key: 'check', title: '核对', botPresetId: 'dev', remoteText }];
  const card = () => projectThreadTasks({ ...base, thread: { ...thread, roomId: thread.id },
    members: [member], bots: { dev: bot }, proposal }).lanes.todo[0];
  assert.equal(card().note, '远程文本交接 · 测试机');
  member.remote.issue = '仅支持直接对话';
  assert.ok(card().attention);
  delete member.remote.issue;
  target.version = '2';
  assert.ok(card().attention);
  bot.executionHostId = 'local';
  assert.equal(card().assignee, '待指定执行者');
});

test('proposed work routes to the lead, uses edited executors and stays undispatched', () => {
  assert.equal(projectThreadTasks(base).draft, false);
  assert.equal(projectThreadTasks({ ...base, proposal: [] }).draft, true);
  const proposal = [
    { key: 'ui', title: '添加按钮', assigneeName: '页面开发' },
    { key: 'api', title: '编写接口', engineId: 'codex' },
    { key: 'check', title: '验证', dependsOnKeys: ['ui', 'api'] },
    { key: 'docs', title: '', botPresetId: 'missing' },
  ];
  const { draft, lanes } = projectThreadTasks({ ...base, proposal });
  assert.equal(draft, true);
  assert.equal(lanes.todo.length, 4);
  assert.ok(lanes.todo.every(task => !task.memberId));
  assert.deepEqual(lanes.todo.map(task => task.engineId), ['claude-code', 'codex', 'pi-studio', '']);
  assert.equal(lanes.todo[0].assignee, '页面开发');
  assert.equal(lanes.todo[2].note, '依赖「添加按钮」「编写接口」');
  assert.equal(lanes.todo[3].attention, true);
  assert.equal(lanes.todo[3].title, '未命名任务');
  assert.equal(proposal[3].title, '');
});

test('live threads replace the draft and distinguish a usable result from a received or merged one', () => {
  const members = [
    { ...worker, botPresetId: 'dev', engineId: 'claude-code', changedFiles: 2 },
    { ...worker, id: 'test', verifyStatus: 'running' },
    { ...worker, id: 'docs', displayState: 'settled', internalSubstate: 'accepted' },
    { ...worker, id: 'api', displayState: 'settled', internalSubstate: 'merged' },
    { ...worker, id: 'css', displayState: 'running', internalSubstate: 'working' },
  ];
  const { draft, lanes } = projectThreadTasks({ ...base, members, proposal: [{ key: 'ui', title: '旧标题' }] });
  assert.equal(draft, false);
  assert.equal(lanes.todo.length, 0);
  assert.deepEqual(lanes.active.map(task => task.memberId), ['test', 'css']);
  assert.deepEqual(lanes.done.map(task => task.memberId), ['docs', 'api']);
  assert.deepEqual(lanes.review.map(task => task.memberId), ['ui']);
  assert.equal(lanes.review[0].assignee, '页面开发');
  assert.equal(lanes.review[0].note, '2 个文件有变更');
});

test('a waiting card names outstanding prerequisites only and flags removed dependencies', () => {
  const pending = { ...worker, id: 'test', displayState: 'pending', internalSubstate: 'waiting_deps' };
  const members = [
    worker,
    { ...worker, id: 'api', title: '导出接口', verifyStatus: 'running' },
    { ...pending, dependsOnIds: ['ui', 'api'] },
    { ...pending, id: 'review', dependsOnIds: ['missing'] },
  ];
  const { lanes } = projectThreadTasks({ ...base, members });
  assert.equal(lanes.todo[0].note, '等待「导出接口」');
  assert.equal(lanes.todo[1].note, '前置任务已移除');
  assert.equal(lanes.todo[1].attention, true);
});

test('failed checks, decisions and abandoned work do not count as completed', () => {
  const members = [
    { ...worker, verifyStatus: 'failed' },
    { ...worker, id: 'review', reviewVerdict: 'changes_requested' },
    { ...worker, id: 'script', displayState: 'needs_you', internalSubstate: 'awaiting_permission' },
    { ...worker, id: 'api', displayState: 'needs_you', internalSubstate: 'failed' },
    { ...worker, id: 'css', displayState: 'settled', internalSubstate: 'discarded' },
  ];
  const { lanes } = projectThreadTasks({ ...base, members });
  assert.deepEqual(lanes.todo.map(task => task.note), ['验证未通过', '审查要求修改', '待授权', '执行失败', '已放弃']);
  assert.ok(lanes.todo.every(task => task.attention));
  assert.deepEqual([lanes.active, lanes.review, lanes.done], [[], [], []]);
});

test('a roster alone is not a task list, even before its board has loaded', () => {
  const source = { ...base, thread: { ...thread, roomId: 'lead' }, members: [
    { ...worker, internalSubstate: 'waiting_task' }, { ...worker, id: 'chat-only' },
  ] };
  for (const roomBoard of [undefined, { tasks: [] }]) {
    const { lanes } = projectThreadTasks({ ...source, roomBoard });
    assert.deepEqual(Object.values(lanes).flat(), []);
    const proposal = [{ key: 'ui', title: '设计', engineId: 'codex' }];
    const draft = projectThreadTasks({ ...source, roomBoard, proposal });
    assert.equal(draft.draft, true);
    assert.deepEqual(Object.values(draft.lanes).flat().map(t => t.title), ['设计']);
  }
});

test('工作空间的旧计划只能复用配置匹配的已有 CLI 成员，缺少角色时要求重选', () => {
  const room = { ...thread, roomId: 'room', model: 'fast', botPresetId: 'lead' };
  const members = [{ ...worker, botPresetId: '', model: 'fast', engineId: thread.engineId, isolation: 'workspace' }];
  const proposal = [{}, { engineId: 'other' }, { engineId: thread.engineId, isolation: 'worktree' },
    { engineId: thread.engineId, model: 'large' }, { engineId: thread.engineId }, { botPresetId: 'dev' }];
  const { lanes } = projectThreadTasks({ thread: room, members, bots, proposal: proposal.map((node, index) =>
    ({ ...node, key: String(index), title: '任务' + index })) });
  assert.deepEqual(lanes.todo.map(t => t.attention), [true, true, true, true, false, false]);
});
