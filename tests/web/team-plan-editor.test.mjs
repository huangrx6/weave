import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assignExecutor, assignWriteOwner, checkPlan, dependentKeys, executorValue, needsExecutor, nextPlanNode, planStatus, reviewRoleBindings, roomTaskWorkspace,
  checkParallelDraft, deliveryAssignment, expandedInputLabels, fillEmptyAssignment, planDecisions, remoteTaskIssue, reviewRoomInputs, roomInputLabels, roomManagerBusy,
} from '../../web/src/features/team/plan-editor.ts';
import { roomChoices, taskMemberChoices } from '../../web/src/features/team/room-choices.ts';
import { createParallelDraft } from '../../web/src/features/board/compare/parallel-options.ts';
import { selectTextTask } from '../../web/src/features/team/remote-text-task.ts';

const base = { key: 'copy', title: '核对术语', inputKeys: ['glossary'], isolation: 'workspace' };

test('改为普通分工逐项还原字段，未指定范围时默认只读', () => {
  const input = { goal: '核对金额\n检查舍入规则', scope: ' src/amount.ts \r\ntests/amount.ts ', acceptanceCriteria: '保留两位小数' };
  assert.deepEqual(deliveryAssignment(input, ['画板材料']), {
    title: '核对金额', description: '检查舍入规则\n\n画板材料', acceptanceCriteria: '保留两位小数',
    writePaths: ['src/amount.ts', 'tests/amount.ts'],
  });
  const blank = deliveryAssignment({ ...input, goal: '核对金额', scope: '  ' });
  assert.equal(blank.description, '');
  assert.deepEqual(blank.writePaths, []);
  assert.equal(deliveryAssignment({ ...input, scope: '.' }).writePaths, undefined);
  assert.equal(needsExecutor(blank), true);
  const long = '一'.repeat(161);
  assert.equal(deliveryAssignment({ ...input, goal: long }).description, long);
});

test('画板交接只复用全新手动草案的占位项，已编辑内容、普通新增和前置关系原样保留', () => {
  const empty = { ...nextPlanNode([], true), key: 'task-1' };
  const incoming = { ...nextPlanNode([empty], true), title: '核对术语', description: '获准选段' };
  const original = [empty];
  assert.deepEqual(fillEmptyAssignment(original, [...original, incoming]), [{ ...incoming, key: empty.key }]);
  assert.equal(empty.title, '');
  for (const next of [
    [empty, nextPlanNode([empty], true)], [{ ...empty, title: '正在编辑' }, incoming],
    [empty, { ...incoming, dependsOnKeys: [empty.key] }], [empty, incoming, base],
  ]) assert.equal(fillEmptyAssignment(original, next), next);
});

test('普通编辑器只打开本空间尚未终结的最新草案，自动交付单独处理', () => {
  const manual = { id: 'first', threadId: 'lead', kind: 'plan_proposal', payload: { manualAssignment: true } };
  const next = { ...manual, id: 'next', payload: { roomPlan: true } };
  const read = (...events) => planDecisions('lead', events);
  assert.deepEqual(read(manual), { proposal: manual, decision: true });
  assert.deepEqual(read(manual, next), { proposal: next, decision: true });
  assert.deepEqual(read({ ...manual, threadId: 'other' }, { ...next, resolved: true }),
    { proposal: undefined, decision: false });
  for (const payload of [{ cancelled: true }, { interrupted: true }, { supersededByEventId: 'next' }]) {
    assert.deepEqual(read({ ...manual, payload }), { proposal: undefined, decision: false });
  }
  for (const event of [{ ...next, payload: { automation: true } }, { ...next, payload: { autoDelivery: true } }, { ...next, kind: 'escalation' },
    { ...next, kind: 'permission_request' }]) {
    assert.deepEqual(read(event), { proposal: undefined, decision: true });
    assert.deepEqual(read({ ...event, resolved: true }), { proposal: undefined, decision: false });
  }
});

test('经理更正方案排队或提案后仍在回复时，旧分工不能提前获批', () => {
  const manager = { id: 'lead', displayState: 'needs_you', internalSubstate: 'awaiting_plan' };
  const live = { threadId: 'lead', kind: 'agent_turn', resolved: false, payload: { streaming: true } };
  const proposal = { threadId: 'lead', kind: 'plan_proposal', resolved: false, payload: {} };
  for (const internalSubstate of ['queued', 'summary_queued']) {
    assert.ok(roomManagerBusy({ ...manager, displayState: 'pending', internalSubstate }, [proposal]));
  }
  assert.ok(roomManagerBusy({ ...manager, displayState: 'running' }, [proposal]));
  assert.ok(roomManagerBusy(manager, [live, proposal]));
  assert.ok(roomManagerBusy(manager, [proposal, live]));
  assert.equal(roomManagerBusy(manager, [proposal]), false);
  assert.equal(roomManagerBusy(manager, [{ ...live, resolved: true, payload: { streaming: false } }, proposal]), false);
  assert.equal(roomManagerBusy(manager, [{ ...live, threadId: 'worker' }, proposal]), false);
});

test('编辑依赖会切换产物来源，保留其他任务的字段限制，撤回编辑后恢复原字段', () => {
  const sources = [
    { key: '账单', title: '汇总账单' }, { key: '账单.退款', title: '核算退款' }, { key: '复查', title: '复核账单' },
  ];
  const task = { key: 'receipt', title: '生成收据', dependsOnKeys: ['账单', '账单.退款'],
    inputKeys: ['账单.日期', '账单.退款.金额', 'published.currency'] };
  const edit = (dependsOnKeys, previous = task) =>
    reviewRoomInputs([{ ...previous, dependsOnKeys }], [task]);
  const { nodes: [changed], confirmAll } = edit(['账单', '复查']);
  assert.deepEqual(confirmAll, [1]);
  assert.equal(expandedInputLabels(changed, sources, [task]), '3. 复核账单');
  assert.deepEqual(changed.inputKeys, ['账单.日期', 'published.currency', '复查']);
  assert.equal(roomInputLabels(changed, sources), '汇总账单（日期）、published.currency、复核账单');
  assert.equal(roomInputLabels(task, sources), '汇总账单（日期）、核算退款（金额）、published.currency');
  assert.deepEqual(edit(['账单.退款']).nodes[0].inputKeys, ['账单.退款.金额', 'published.currency']);
  assert.deepEqual(edit(['复查']).nodes[0].inputKeys, []);
  assert.deepEqual(edit([]).nodes[0].inputKeys, []);
  assert.deepEqual(edit(task.dependsOnKeys, changed).nodes[0], task);
  assert.deepEqual(edit(task.dependsOnKeys, edit([]).nodes[0]).nodes[0], task);
});

test('移除唯一输入或新增前置产物会扩大交接范围，明确列出完整交接的来源', () => {
  const task = { ...base, dependsOnKeys: ['glossary', 'layout'], inputKeys: ['glossary.term'] };
  const waiting = { ...task, dependsOnKeys: ['layout'] };
  const edit = reviewRoomInputs([{ key: 'layout', title: '排版' }, waiting], [task]);
  assert.deepEqual(edit.confirmAll, [2]);
  assert.equal(expandedInputLabels(waiting, edit.nodes, [task]), '1. 排版');
  assert.deepEqual(edit.nodes[1].inputKeys, []);
  assert.deepEqual(reviewRoomInputs([task], [task]).confirmAll, []);
  const added = reviewRoomInputs([{ ...task, dependsOnKeys: ['layout', 'notes'] }], [task]);
  assert.deepEqual(added.nodes[0].inputKeys, ['notes']);
  assert.deepEqual(added.confirmAll, [1]);
  assert.equal(expandedInputLabels(added.nodes[0], [...edit.nodes, { key: 'notes', title: '检查笔记' }], [task]), '3. 检查笔记');
  const implicit = { ...waiting, inputKeys: [] };
  assert.deepEqual(reviewRoomInputs([implicit], [{ ...task, inputKeys: [] }]), { nodes: [implicit], confirmAll: [] });
  assert.equal(nextPlanNode([task], true, [{ key: 'step-2', title: '已删任务' }]).key, 'step-3');
});

test('隐式交接只在扩展现有范围时重新确认，手动草案首次设置前置任务保持直接编辑', () => {
  const task = { key: 'check', title: '测试', dependsOnKeys: ['code', 'docs'] };
  const edit = (dependsOnKeys, proposed = [task]) => reviewRoomInputs([{ ...task, dependsOnKeys }], proposed);
  assert.deepEqual(edit(['code', 'docs', 'more']).confirmAll, [1]);
  assert.deepEqual(edit(['docs', 'code']).confirmAll, []);
  assert.deepEqual(edit(['code']).confirmAll, []);
  assert.deepEqual(edit([]).confirmAll, []);
  assert.deepEqual(edit(['code'], []).confirmAll, []);
  assert.deepEqual(edit(['code'], [{ key: 'check', title: '' }]).confirmAll, []);
});

test('只对当前参与的角色显示缺失的方案，按姓名和角色 ID 分工均只提示一次', () => {
  const role = { id: 'arch', name: '架构师', harnessId: 'old', roomRoleIssue: { kind: 'harness', message: '提示词已失效' } };
  const denied = { id: 'qa', name: '验收', roomRoleIssue: { kind: 'permission', message: '请重新选择权限' } };
  const tasks = [{ ...base, assigneeName: role.name }, { ...base, key: 'review', botPresetId: role.id }];
  assert.deepEqual(reviewRoleBindings(tasks, [role, denied]), {
    blocked: undefined, missingPromptRoles: [role], workspaceHarnessConsents: [{ roleId: role.id, harnessId: 'old' }],
  });
  assert.deepEqual(reviewRoleBindings(tasks, [{ ...role, harnessId: 'new' }]).workspaceHarnessConsents,
    [{ roleId: role.id, harnessId: 'new' }]);
  assert.deepEqual(reviewRoleBindings([{ ...base, botPresetId: denied.id }], [role, denied]),
    { blocked: denied.roomRoleIssue.message, missingPromptRoles: [], workspaceHarnessConsents: [] });
});

test('手动分配要求明确执行者，前置选择排除直接和间接依赖自己的任务', () => {
  const start = nextPlanNode([], true);
  assert.ok(needsExecutor(start));
  assert.equal(needsExecutor(assignExecutor(start, 'engine:codex', [])), false);
  assert.equal(needsExecutor({ ...start, botPresetId: 'writer' }), false);
  const nodes = [
    { key: 'test', dependsOnKeys: ['build'] }, { key: 'build', dependsOnKeys: ['code'] },
    { key: 'code' }, { key: 'docs' },
  ];
  assert.deepEqual(dependentKeys(nodes, 'code'), new Set(['code', 'build', 'test']));
  nodes[2].dependsOnKeys = ['test'];
  assert.equal(dependentKeys(nodes, 'code').size, 3);
});
const bots = [
  { id: 'client', name: '译者', engineId: 'claude-code' },
  { id: 'second', name: '复核', engineId: 'codex' },
];

function trial() {
  const value = createParallelDraft(' 修复账单 ');
  value.criteria = [' 保持精度 ', '', '通过回归测试'];
  for (const item of value.candidates) Object.assign(item, {
    roleId: 'second', requirement: '只发给 ' + item.id, writePaths: [' src\\bill.ts ', 'src/BILL.ts', ''],
  });
  return value;
}

test('并行试做只豁免获准批次的两项独立候选，普通任务、跨组和额外任务仍拦截重叠', () => {
  const value = trial();
  const result = checkParallelDraft(value, 'batch', bots);
  assert.equal(result.error, '');
  assert.deepEqual(result.conflicts, []);
  const [a, b] = result.normalized;
  assert.deepEqual([a.candidateId, b.candidateId], ['A', 'B']);
  assert.equal(a.description, '修复账单\n\n只发给 A');
  assert.equal(b.description, '修复账单\n\n只发给 B');
  assert.equal(a.acceptanceCriteria, '保持精度\n通过回归测试');
  assert.deepEqual(result.parallelOptions.candidates.map(c => c.writePaths), [['src/bill.ts'], ['src/bill.ts']]);
  assert.equal(value.candidates[0].writePaths.length, 3);
  assert.equal(checkPlan([a, b], bots).conflicts.length, 1);
  for (const nodes of [
    [a, { ...b, parallelGroupId: 'another' }], [a, { ...b, isolation: 'workspace' }],
    [a, { ...b, candidateId: 'A' }], [a, b, { ...base, writePaths: ['src/bill.ts'] }],
  ]) assert.equal(checkPlan(nodes, bots, undefined, 'batch').conflicts.length, 1);
});

test('并行试做排除自动交付、远程角色、非独立任务和无效的写入范围', () => {
  const check = draft => checkParallelDraft(draft, 'batch', bots).error;
  for (const patch of [{ automation: true }, { autoDelivery: true }, { goal: ' ' }, { criteria: [] },
    { candidates: trial().candidates.slice(0, 1) }]) assert.ok(check({ ...trial(), ...patch }));
  for (const patch of [{ independent: false }, { requirement: ' ' }, { roleId: 'gone' }, { writePaths: [] },
    { writePaths: ['.git/config'] }, { writePaths: ['src/../bill'] }, { writePaths: ['src/*.ts'] }]) {
    const value = trial();
    Object.assign(value.candidates[0], patch);
    assert.ok(check(value));
  }
  assert.match(checkParallelDraft(trial(), 'batch', [{ ...bots[1], executionHostId: 'remote' }]).error, /本地执行者/);
});

test('角色切换默认模型后可继续分配给已加入的成员，并且只匹配同引擎与同工作区', () => {
  const roles = [{ ...bots[1], engineModel: 'new' }];
  const member = { id: 'original', botPresetId: 'second', engineId: 'codex', isolation: 'workspace', model: 'old' };
  const members = [member, { ...member, id: 'duplicate' }, { ...member, id: 'isolated', isolation: 'worktree', model: 'other' },
    { ...member, id: 'another', engineId: 'claude-code' }, { ...member, id: 'empty', model: '' }];
  const choices = roomChoices(roles, [], undefined, undefined, members);
  const options = taskMemberChoices(choices, members, 'workspace');
  assert.deepEqual(options.map(({ value, joined, model }) => [value, joined, model]), [
    ['member:original', true, 'old'], ['bot:second', false, 'new'],
  ]);
  const reused = assignExecutor(base, options[0], roles);
  assert.equal(reused.model, 'old');
  assert.equal(reused.botPresetId, 'second');
  assert.equal(executorValue(reused, roles), 'bot:second');
  assert.equal(assignExecutor(reused, options[1], roles).model, '');
  assert.equal(choices.length, 1, '邀请仍按角色呈现，保持原列表');
});

test('changing executor removes stale engine, role and model without losing the task', () => {
  const proposal = { ...base, engineId: 'codex', model: 'old-model' };
  const assigned = assignExecutor(proposal, 'bot:client', bots);
  assert.deepEqual(assigned, { ...base, botPresetId: 'client', assigneeName: '译者', engineId: '', model: '' });
  assert.equal(executorValue(assigned, bots), 'bot:client');
  const engine = assignExecutor(assigned, 'engine:other', bots);
  assert.deepEqual(engine, { ...base, botPresetId: '', assigneeName: '', engineId: 'other', model: '' });
  assert.equal(executorValue(engine, bots), 'engine:other');
  const inherit = assignExecutor(proposal, 'inherit', bots);
  assert.deepEqual(inherit, { ...base, botPresetId: '', assigneeName: '', engineId: '', model: '' });
  assert.equal(executorValue(inherit, bots), 'inherit');
  assert.equal(proposal.model, 'old-model');
});

test('unknown, ambiguous or mismatched roles require an explicit selection', () => {
  const byName = { ...base, assigneeName: '复核' };
  assert.equal(executorValue(byName, bots), 'bot:second');
  assert.equal(executorValue(byName, [...bots, { id: 'other', name: '复核' }]), 'unresolved');
  assert.equal(executorValue({ ...byName, botPresetId: 'deleted' }, bots), 'unresolved');
  assert.equal(executorValue({ ...byName, botPresetId: 'client' }, bots), 'unresolved');
  assert.equal(executorValue({ ...byName, engineId: 'claude-code' }, bots), 'unresolved');
  assert.equal(assignExecutor(byName, 'bot:deleted', bots), byName);
});

test('write ownership is independent of order and normalizes case, separator and Unicode', () => {
  const nodes = [
    { ...base, writePaths: [' src\\É.ts ', '', 'src/é.ts', 'src/a.ts'] },
    { key: 'next', title: '校对', dependsOnKeys: ['copy'], writePaths: ['src/e\u0301.ts'] },
    { key: 'third', title: '附录', writePaths: ['src/é.ts', 'src/b.ts'] },
  ];
  const result = checkPlan(nodes);
  assert.equal(result.error, '');
  assert.deepEqual(result.conflicts, [{ path: 'src/É.ts', owners: ['copy', 'next', 'third'] }]);
  assert.deepEqual(result.normalized[0].writePaths, ['src/É.ts', 'src/a.ts']);
  assert.equal(assignWriteOwner(nodes, 'src/É.ts', 'deleted'), nodes);
  const resolved = checkPlan(assignWriteOwner(nodes, 'src/É.ts', 'next'));
  assert.deepEqual(resolved.conflicts, []);
  assert.deepEqual(resolved.normalized.map(n => n.writePaths), [['src/a.ts'], ['src/é.ts'], ['src/b.ts']]);
  assert.equal(nodes[0].writePaths.length, 4);
});

test('approval blocks invalid file scopes and preserves optional legacy fields', () => {
  for (const path of ['C:\\temp', '/usr', '../a', './a', 'src//a', 'a/', '*.js', 'a?', '[ab]', 'a\tb', 'a'.repeat(513)]) {
    assert.ok(checkPlan([{ ...base, writePaths: [path] }]).error, path);
  }
  const paths = Array.from({ length: 101 }, (_, i) => 'dir/file-' + i);
  assert.ok(checkPlan([{ ...base, writePaths: paths }]).error);
  assert.equal(checkPlan([{ ...base, writePaths: paths.slice(1) }]).error, '');
  assert.deepEqual(checkPlan([base]).normalized, [base]);
});

test('appending tasks avoids key collisions, missing dependencies and cycles block dispatch', () => {
  const nodes = [base, { key: 'step-3', title: '小结', dependsOnKeys: ['copy'] }];
  const newNode = nextPlanNode(nodes);
  assert.equal(newNode.key, 'step-4');
  assert.equal(newNode.isolation, undefined, 'new tasks should use role or team isolation settings');
  assert.ok(checkPlan([...nodes, newNode]).error);
  assert.equal(checkPlan([...nodes, { ...newNode, title: '复核', dependsOnKeys: ['copy', 'step-3'] }]).error, '');
  assert.ok(checkPlan([{ ...base, dependsOnKeys: ['step-3'] }, nodes[1]]).error);
  assert.ok(checkPlan([nodes[1]]).error);
  assert.match(checkPlan([base, { ...base, key: ' copy ' }]).error, /标识/);
  assert.match(checkPlan([{ ...base, key: '  ' }]).error, /标识/);
  assert.ok(checkPlan([]).error);
  assert.ok(checkPlan(Array.from({ length: 25 }, (_, i) => ({ key: String(i), title: '任务' }))).error);
});

test('更改依赖生成的交接字段与主进程格式限制一致，失效和重名角色须显式重选', () => {
  const fields = Array.from({ length: 64 }, (_, index) => 'glossary.term-' + index);
  const task = { ...base, inputKeys: fields, dependsOnKeys: ['glossary'], botPresetId: 'second' };
  const source = { key: 'glossary', title: '术语表', botPresetId: 'client' };
  assert.equal(checkPlan([source, task], bots).error, '');
  const added = { ...source, key: 'notes' };
  const review = reviewRoomInputs([source, added, { ...task, dependsOnKeys: ['glossary', 'notes'] }], [source, task]);
  assert.match(checkPlan(review.nodes, bots).error, /64 项/);
  for (const field of ['a..b', 'a.'.padEnd(121, 'b')]) {
    assert.match(checkPlan([source, { ...task, inputKeys: [field] }], bots).error, /交接字段/);
  }
  assert.match(checkPlan([{ ...base, botPresetId: 'gone' }], bots).error, /重新选择执行者/);
  assert.match(checkPlan([{ ...base, assigneeName: '译者' }], [...bots, { ...bots[0], id: 'copy' }]).error, /重新选择执行者/);
});

test('room plans share one worktree by default and preserve explicit isolated work across edits', () => {
  const first = { key: 'first', title: '核对术语', botPresetId: 'client' };
  const second = { key: 'second', title: '用词替换', botPresetId: 'client', dependsOnKeys: ['first'], writePaths: ['copy.ts'] };
  const third = { key: 'last', title: '独立复核', botPresetId: 'second', isolation: 'worktree' };
  const checked = checkPlan([first, second, third], bots);
  assert.equal(checked.error, '');
  assert.deepEqual(checked.normalized.map(node => node.isolation), ['workspace', 'workspace', 'worktree']);
  assert.equal(first.isolation, undefined);
  assert.equal(checkPlan([first]).normalized[0].isolation, undefined);
  assert.equal(roomTaskWorkspace(first).label, '共享工作树');
  assert.equal(roomTaskWorkspace(third).label, '独立工作树');
  assert.deepEqual(nextPlanNode([first], true), { key: 'step-2', title: '', isolation: 'workspace', writePaths: [] });
});

test('room editor blocks remote workers and engines without read-only enforcement before dispatch', () => {
  const remote = { ...bots[0], executionHostId: 'host' };
  const local = { ...bots[1], engineId: 'opencode' };
  const task = { ...base, botPresetId: remote.id };
  assert.match(checkPlan([task], [remote]).error, /本地成员/);
  assert.equal(checkPlan([task]).error, '');
  assert.match(checkPlan([{ ...base, botPresetId: local.id, writePaths: [' '] }], [local]).error, /只读分析/);
  assert.match(checkPlan([{ ...base, engineId: 'opencode', writePaths: [] }], []).error, /只读分析/);
  assert.equal(checkPlan([{ ...base, botPresetId: local.id, writePaths: ['docs.md'] }], [local]).error, '');
  assert.equal(checkPlan([{ ...base, engineId: 'codex', writePaths: [] }], []).error, '');
});

test('远程文本分工校验当前空间、成员与版本，前置任务仅决定顺序，下游只收文字', () => {
  const bot = { ...bots[1], executionHostId: 'host' };
  const target = { hostId: 'host', hostName: '测试机', workdir: '/srv', version: 'v1', engineId: 'codex', model: 'test' };
  const member = { id: 'worker', roomId: 'room', parentThreadId: 'room', executionHostId: 'host', botPresetId: bot.id,
    model: 'test', engineId: 'codex', isolation: 'workspace', remote: { target } };
  const task = { key: 'remote', title: '核查', ...selectTextTask(member) };
  assert.equal(remoteTaskIssue(task, member, bot, 'room'), '');
  assert.ok(remoteTaskIssue(task, member, bot, 'other'));
  assert.ok(remoteTaskIssue(task, member, { ...bot, executionHostId: 'local' }, 'room'));
  for (const patch of [{ id: 'other' }, { parentThreadId: 'other' }, { remote: undefined }, { displayState: 'settled' },
    { remote: { target, pending: {} } }, { remote: { target, candidate: {} } }, { remote: { target, issue: '已撤销' } },
    { remote: { target: { ...target, version: 'v2' } } }, { remote: { target: { ...target, workdir: '/other' } } }]) {
    assert.ok(remoteTaskIssue(task, { ...member, ...patch }, bot, 'room'));
  }
  assert.deepEqual(reviewRoomInputs([{ ...task, dependsOnKeys: ['copy', 'check'] }],
    [{ ...task, dependsOnKeys: ['copy'] }]).confirmAll, []);
  const dependent = { ...base, botPresetId: 'client', dependsOnKeys: [task.key], inputKeys: [task.key] };
  assert.equal(checkPlan([task, dependent], [bots[0], bot]).error, '');
  assert.match(checkPlan([task, { ...dependent, inputKeys: ['remote.field'] }], [bots[0], bot]).error, /结构化字段/);
});

test('cancelled and obsolete plans never look approved', () => {
  assert.equal(planStatus({ roomPlan: true, cancelled: true, approvedAt: 123 }), '计划已取消');
  assert.equal(planStatus({ interrupted: true }), '方案已失效');
  assert.equal(planStatus({ supersededByEventId: 'new' }), '已被新方案替代');
  assert.equal(planStatus({ automation: true }), '已自动派发');
  assert.equal(planStatus({ groupReview: true }), '已批准派发');
});

test('inherited room executors must support the scope and cannot inherit a custom command', () => {
  const readOnly = { ...base, writePaths: [] };
  assert.match(checkPlan([readOnly], [], 'opencode').error, /只读分析/);
  assert.equal(checkPlan([readOnly], [], 'codex').error, '');
  assert.match(checkPlan([base], [], 'custom-cli').error, /配置命令/);
  const dev = { ...bots[0], engineId: 'custom-cli', customEngine: { binaryPath: 'worker' } };
  assert.equal(checkPlan([{ ...base, botPresetId: dev.id }], [dev], 'custom-cli').error, '');
  assert.equal(checkPlan([{ ...readOnly, botPresetId: bots[1].id }], bots, 'opencode').error, '');
});
