'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { nativeThread } = require('./helpers/team-thread-runtime.cjs');

const missingPromptError = /提示词方案已不存在。请在「设置 → Bot」/;
const approveMissingPrompt = role => ({ workspaceHarnessConsents: [{ roleId: role.id, harnessId: role.harnessId }] });

test('a read-only room manager can propose a specialist investigation, but only approval starts it', async t => {
  const durable = await import('@earendil-works/pi-durable');
  const { createStudioTeamExtension } = require('../../electron/main/domains/team/extension.cjs');
  const { createPermissionsExtension } = require('../../electron/main/domains/permissions/extension.cjs');
  const { roomBoard } = require('../../electron/main/domains/team/team-room-board.cjs');
  const { TEAM_BRIDGE_TOOLS } = require('../../electron/main/domains/team/engines/team-mcp-bridge.cjs');
  const fileTools = (name, names) => durable.defineExtension({
    name, tools: names.map(tool => durable.defineTool({
      name: tool, description: tool, parameters: { type: 'object', properties: {} },
      replay: 'safe', execute: async () => assert.fail('Unexpected file access'),
    })),
  });
  const { cwd, models, team, providerId, modelId } = await nativeThread(t, {
    selectTools: true,
    extensions: [
      createPermissionsExtension(durable),
      createStudioTeamExtension(durable),
      fileTools('coding-tools', ['read', 'write', 'edit', 'bash']),
      fileTools('studio-filesystem-tools', ['ls', 'find', 'grep']),
    ],
  });
  const model = providerId + '/' + modelId;
  const lead = team.saveTeamBot({ name: 'Leader', engineId: 'pi-studio', model, roleKind: 'lead' });
  const role = team.saveTeamBot({
    name: '软件架构师', title: '系统设计', description: '梳理模块边界和依赖关系',
    instructions: '仅架构师可见的工作方式', engineId: 'pi-studio', model, harnessId: 'missing-template',
  });
  team.saveTeamBot({ name: '未加入的角色', engineId: 'pi-studio', model, description: '其他领域', instructions: '候选私有指令' });
  const { id } = await team.createAndStartThread(cwd, {
    title: '架构梳理', botPresetId: lead.id, memberBotIds: [role.id], isolation: 'workspace',
  });
  const [member] = team.listChildThreads(id);
  const plan = { summary: '请架构师核实调用链', nodes: [{
    key: 'architecture', title: '核实能力注册', description: '定位注册入口及调用链',
    acceptanceCriteria: '给出源码依据', assigneeName: role.name, model, isolation: member.isolation, writePaths: [],
  }] };
  // A failed correction must not open an approval gate or multiply the work.
  const [node] = plan.nodes;
  const drafts = [
    [{ ...node, assigneeName: undefined }],
    [{ ...node, description: ' ', acceptanceCriteria: undefined }],
    [node, { ...node, key: 'architecture-full', assigneeName: undefined, botPresetId: role.id }],
    [node],
  ];
  const requests = [];
  const stream = models.streamSimple.bind(models);
  t.mock.method(models, 'streamSimple', (selected, input, options) => stream(selected, input, {
    ...options, apiKey: 'test-key',
    fetch: async (url, init) => {
      requests.push(await new Request(url, init).json());
      const draft = { ...plan, nodes: drafts[requests.length - 1] };
      const reply = draft.nodes ? {
        delta: { tool_calls: [{ index: 0, id: 'plan-call-' + requests.length, type: 'function',
          function: { name: 'team_propose_plan', arguments: JSON.stringify(draft) } }] },
        finish_reason: 'tool_calls',
      } : { delta: { content: ['等待批准', '已核实调用链', '建议验收', '可以继续分工'][requests.length - drafts.length - 1] || '完成' }, finish_reason: 'stop' };
      return new Response('data: ' + JSON.stringify({ choices: [{ index: 0, ...reply }] }) + '\n\ndata: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } });
    },
  }));
  const send = async content => {
    await team.sendThreadMessage(id, { content });
    await team.waitForTeamExecutionsForTest();
  };
  await send('细致的分析一下运行时与能力注册');
  const proposals = team.listThreadEvents(id).filter(e => e.kind === 'plan_proposal');
  assert.equal(proposals.length, 1, team.getThread(id).lastError || JSON.stringify(requests[0]?.tools?.map(t => t.function.name)));
  assert.equal(team.getThread(id).internalSubstate, 'awaiting_plan');
  assert.equal(requests.length, drafts.length + 1);
  assert.match(JSON.stringify(requests[1].messages), /缺少负责人.*botPresetId.*不要新增/);
  assert.match(JSON.stringify(requests[2].messages), /缺少.*description.*acceptanceCriteria/);
  assert.match(JSON.stringify(requests[3].messages), /任务重复.*architecture-full/);
  for (const request of requests.slice(0, drafts.length)) {
    const tool = request.tools.find(t => t.function.name === 'team_propose_plan');
    assert.deepEqual(tool.function.parameters.properties.nodes.items.required,
      ['key', 'title', 'botPresetId', 'description', 'acceptanceCriteria']);
  }
  assert.equal(requests.at(-1).tools?.length ?? 0, 0);
  assert.match(JSON.stringify(requests.at(-1).messages), /分工已提交/);
  const prompt = JSON.stringify(requests[0].messages);
  assert.match(prompt, /系统设计/);
  assert.match(prompt, /梳理模块边界和依赖关系/);
  assert.match(prompt, /只需一人.*先提分工/);
  assert.match(prompt, /一份交付默认只建一项任务.*优先沿用原负责人/);
  assert.doesNotMatch(prompt, /梳理项目架构或深入分析运行时应交给/);
  assert.match(prompt, /可邀请角色.*未加入的角色.*其他领域/);
  assert.doesNotMatch(prompt, /候选私有指令|仅架构师可见/);
  const names = request => request.tools.map(t => t.function.name).sort();
  const reads = ['find', 'grep', 'ls', 'read'];
  assert.deepEqual(names(requests[0]), [...reads, 'team_propose_plan']);
  const native = requests[0].tools.find(t => t.function.name === 'team_propose_plan').function.parameters;
  const cli = TEAM_BRIDGE_TOOLS.find(t => t.name === 'team_propose_plan').inputSchema;
  for (const schema of [native, cli]) assert.equal(schema.properties.nodes.items.properties.model.type, 'string');
  assert.equal(proposals[0].payload.nodes[0].model, model);
  assert.equal(proposals[0].payload.nodes[0].botPresetId, role.id);
  assert.deepEqual(team.listThreadEvents(member.id), []);
  assert.deepEqual(roomBoard(id).tasks, []);
  for (const workspaceHarnessConsents of [undefined, true, [role.id], [{ roleId: lead.id, harnessId: role.harnessId }]]) {
    assert.throws(() => team.approveThreadPlan(id, proposals[0].id, { workspaceHarnessConsents }), missingPromptError);
  }
  assert.deepEqual(roomBoard(id).tasks, []);
  assert.deepEqual(team.listThreadEvents(member.id), []);
  const { event } = team.approveThreadPlan(id, proposals[0].id, {
    ...approveMissingPrompt(role),
    nodesOverride: [{ ...proposals[0].payload.nodes[0], acceptanceCriteria: '指明最终注册顺序' }],
  });
  assert.deepEqual(event.payload.workspaceHarnessGrants,
    [{ roleId: role.id, harnessId: 'missing-template', taskId: event.payload.taskIds[0] }]);
  await team.waitForTeamExecutionsForTest();
  assert.deepEqual(team.listChildThreads(id).map(t => t.id), [member.id]);
  assert.equal(roomBoard(id).tasks[0].status, 'done', team.getThread(member.id).lastError);
  assert.equal(team.getTeamBot(role.id).harnessId, 'missing-template');
  assert.throws(() => require('../../electron/main/domains/subagents/index.cjs').executionRole(role.id, cwd), missingPromptError);
  const [worker, review] = requests.slice(drafts.length + 1);
  assert.deepEqual(names(worker), reads);
  assert.deepEqual(names(review), reads);
  assert.match(JSON.stringify(review.messages), /审查本批成果/);
  assert.match(JSON.stringify(review.messages.at(-1)), /获批验收要求：指明最终注册顺序/);
  await send('请 #[agent:' + role.id + '|weave-09|旧名称] 再查一项');
  assert.equal(requests.length, drafts.length + 4, team.getThread(id).lastError);
  assert.match(JSON.stringify(requests.at(-1).messages), /本轮点名的角色/);
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /旧名称|仅架构师可见/);
  assert.equal(roomBoard(id).tasks.length, 1);
});

test('room preflight never replaces missing permission or tool profiles with workspace defaults', async t => {
  const { fixture } = require('./helpers/team-thread-runtime.cjs');
  const { cwd, cleanup } = fixture();
  const team = require('../../electron/main/domains/team/index.cjs');
  const board = require('../../electron/main/domains/team/team-room-board.cjs');
  t.after(async () => { await team.shutdownTeamOrchestrator(); await cleanup(); });
  const lead = team.saveTeamBot({ name: '项目经理', engineId: 'pi-studio', roleKind: 'lead' });
  const { id } = await team.createAndStartThread(cwd, { botPresetId: lead.id, memberBotIds: [], isolation: 'workspace' });
  const plan = team.editRoomPlan(id);
  const good = team.saveTeamBot({ name: '可派发角色' });
  assert.equal(board.roomRoleIssue(good, cwd), null);
  for (const [key, kind, pattern] of [['permissionProfileId', 'permission', /权限方案/], ['toolProfileId', 'tool', /工具方案/]]) {
    const bad = team.saveTeamBot({ name: kind, engineId: 'pi-studio', [key]: 'not-found', harnessId: 'not-found' });
    assert.equal(board.roomRoleIssue(bad, cwd).kind, kind);
    assert.equal(board.roomRoleIssue({ ...bad, engineId: 'codex' }, cwd), null);
    const nodesOverride = [good, bad].map(role => ({ key: role.id, title: role.name, botPresetId: role.id, writePaths: [] }));
    assert.throws(() => team.approveThreadPlan(id, plan.id, { nodesOverride, ...approveMissingPrompt(bad) }), pattern);
    assert.deepEqual(team.listChildThreads(id), []);
    assert.deepEqual(board.roomBoard(id).tasks, []);
  }
});

test('consent to inherit a missing prompt survives retry of that task only', async t => {
  const { fixture } = require('./helpers/team-thread-runtime.cjs');
  const { cwd, cleanup } = fixture();
  const team = require('../../electron/main/domains/team/index.cjs');
  const { roomBoard } = require('../../electron/main/domains/team/team-room-board.cjs');
  const { executionRole } = require('../../electron/main/domains/subagents/index.cjs');
  t.after(async () => {
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    await cleanup();
  });
  const lead = team.saveTeamBot({ name: '项目经理', roleKind: 'lead' });
  const role = team.saveTeamBot({ name: '软件架构师', harnessId: 'deleted' });
  const { id } = await team.createAndStartThread(cwd, { botPresetId: lead.id, memberBotIds: [role.id], isolation: 'workspace' });
  const attempts = [];
  team.setThreadExecutorForTest(async ({ thread, task }) => {
    attempts.push([thread.botPresetId, task.approvedMissingHarnessId]);
    if (attempts.length === 1) throw new Error('暂时不可用');
    return { status: 'completed', summary: '已完成' };
  });
  const nodesOverride = [{ key: 'inspect', title: '复核', botPresetId: role.id, writePaths: [],
    approvedMissingHarnessId: role.harnessId, ...approveMissingPrompt(role) }];
  const plan = team.editRoomPlan(id);
  assert.throws(() => team.approveThreadPlan(id, plan.id, { nodesOverride }), missingPromptError);
  assert.throws(() => team.approveThreadPlan(id, plan.id, { nodesOverride, ...approveMissingPrompt(role) }, {}),
    missingPromptError);
  const { threads } = team.approveThreadPlan(id, plan.id, { nodesOverride, ...approveMissingPrompt(role) });
  await team.waitForTeamExecutionsForTest();
  assert.equal(roomBoard(id).tasks[0].status, 'blocked');
  team.dispatchThread(threads[0].id);
  await team.waitForTeamExecutionsForTest();
  assert.equal(roomBoard(id).tasks[0].status, 'done');
  assert.deepEqual(attempts, [[role.id, 'deleted'], [role.id, 'deleted'], [lead.id, undefined]]);
  const next = team.editRoomPlan(id);
  assert.throws(() => team.approveThreadPlan(id, next.id, { nodesOverride }), missingPromptError);
  assert.throws(() => executionRole(role.id, cwd, 'read-only', false, 'other'), missingPromptError);
  const preview = approveMissingPrompt(role);
  const restored = team.saveTeamBot({ ...role, harnessId: '' });
  assert.throws(() => team.approveThreadPlan(id, next.id, { nodesOverride, ...preview }), /提示词方案已变更/);
  const updated = team.saveTeamBot({ ...restored, harnessId: 'another-deleted' });
  assert.throws(() => team.approveThreadPlan(id, next.id, { nodesOverride, ...preview }), /提示词方案已变更/);
  assert.equal(team.getThreadEvent(next.id).resolved, false);
  assert.equal(roomBoard(id).tasks.length, 1);
  team.approveThreadPlan(id, next.id, { nodesOverride, ...approveMissingPrompt(updated) });
  await team.waitForTeamExecutionsForTest();
  assert.deepEqual(attempts.slice(3), [[role.id, updated.harnessId], [lead.id, undefined]]);
});

test('the plan capability does not expand a member, custom profile or explicit role allowlist', t => {
  const { fixture } = require('./helpers/team-thread-runtime.cjs');
  const { cwd, cleanup } = fixture();
  t.after(cleanup);
  const { executionRole, fileAccessFilter } = require('../../electron/main/domains/subagents/index.cjs');
  const { saveTeamBot } = require('../../electron/main/domains/team/index.cjs');
  const { runtimeToolFilter } = require('../../electron/main/domains/tools/tool-selection.cjs');
  const owner = { id: 'builtin:studio-team', name: 'studio-team' };
  const proposal = { extension: owner, tool: { name: 'team_propose_plan' } };
  const extensionSnapshot = { extensions: [{ id: 'studio-team', scope: 'builtin' }] };
  const policy = (id, canProposeRoomPlan) => runtimeToolFilter(
    { enabled: [] }, { tools: [] }, { id, enabled: ['read'] }, { extensionSnapshot, canProposeRoomPlan },
  );
  assert.equal(policy('main-default', false)(proposal), false);
  assert.equal(policy('custom', true)(proposal), false);
  assert.equal(fileAccessFilter('read-only')(proposal), false);
  const planning = fileAccessFilter('read-only', true);
  const defaults = policy('main-default', true);
  for (const check of [defaults, planning]) {
    assert.equal(check(proposal), true);
    assert.equal(check({ ...proposal, extension: { ...owner, id: 'third-party' } }), false);
    for (const name of ['team_publish_result', 'team_ask_peer', 'subagent', 'bash', 'edit', 'write']) {
      assert.equal(check({ extension: owner, tool: { name } }), false);
    }
  }
  const restricted = saveTeamBot({ name: '仅查看文件', runtimeOverrides: { allowedTools: ['read'] } });
  assert.equal(executionRole(restricted.id, cwd, 'read-only', true).filterTool(proposal), false);
});
