'use strict';

const { approvedIntent, inputOwner } = require('./team-collaboration.cjs');
const review = require('./team-room-review.cjs');
const { isToolOnly, INVALID_TOOL_MESSAGE, invalidToolError } = require('./team-output.cjs');
const { randomUUID } = require('node:crypto');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { roleBindingIssue } = require('../subagents/index.cjs');
const { getTeamBot, getTeamSettings } = require('./team-store.cjs');
const { assertActiveMember } = require('./team-group-state.cjs');
const remote = require('./team-remote-members.cjs');
const { ENGINE_REASONING_LEVELS, getEngineSpec, isValidEngineId, validateCliOptions } = require('./engines/catalog.cjs');
const {
  appendThreadEvent, createThread, getThread, getThreadEvent, latestTurnEvent, listChildThreads,
  getBlackboardEntry, listBlackboardEntries, pickDotPath, prepareBlackboardEntry, projectBlackboardForThread,
  readThreadArtifact, updateThread, updateThreadEvent, upsertBlackboardEntry, writeThreadArtifact,
} = require('./team-thread-store.cjs');

// Each row owns a result. The immutable approved proposal owns its definition.
// A member may have many cards, but only one outstanding assignment at a time.
function tasks(roomId, planId, { recent = false, compact = false, assignedTo } = {}) {
  const db = getStudioDatabase().db;
  // A board refresh doesn't need to transfer or parse every structured
  // result (up to 128 KB each) back into the main process.
  const result = compact ? "json_object('summary', json_extract(result_json, '$.summary'), 'checkout', json_extract(result_json, '$.checkout'))"
    : 'result_json';
  const rows = db.prepare(`SELECT id, plan_event_id AS planId, position, member_thread_id AS memberId,
      status, answer_event_id AS answerId, ${result} AS result FROM weave_team_room_tasks
      WHERE root_thread_id = ? ${planId ? 'AND plan_event_id = ?' : ''}
        ${assignedTo ? "AND member_thread_id = ? AND status IN ('assigned','blocked')" : ''}
      ORDER BY ${recent ? 'created_at DESC, rowid DESC LIMIT 32' : 'created_at, rowid'}`)
    .all(roomId, ...(planId ? [planId] : []), ...(assignedTo ? [assignedTo] : []));
  const plans = new Map();
  return (recent ? rows.reverse() : rows).map(row => {
    if (!plans.has(row.planId)) plans.set(row.planId, getThreadEvent(row.planId));
    const plan = plans.get(row.planId);
    const result = JSON.parse(row.result || 'null');
    const invalid = isToolOnly(result?.summary);
    if (invalid) result.summary = INVALID_TOOL_MESSAGE;
    return { ...row, node: plan.payload.nodes[row.position], result,
      ...(assignedTo && plan.payload.roomReworkSources?.[row.id] && { revisionSourceId: plan.payload.roomReworkSources[row.id] }),
      ...(plan.payload.delivery && { delivery: plan.payload.delivery }), ...(invalid && { invalidToolOutput: true }) };
  });
}

function assignedPlanId(memberId) {
  return getStudioDatabase().db.prepare(`SELECT plan_event_id FROM weave_team_room_tasks
    WHERE member_thread_id = ? AND status IN ('assigned','blocked')`).get(memberId)?.plan_event_id;
}

function latestPlanId(roomId) {
  return getStudioDatabase().db.prepare(
    'SELECT plan_event_id FROM weave_team_room_tasks WHERE root_thread_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1'
  ).get(roomId)?.plan_event_id;
}

function currentTask(thread) {
  if (!thread.roomId || !thread.parentThreadId) return null;
  // Tool calls can be frequent. Do not decode every other card's 128 KB
  // delivery just to identify the member's current assignment.
  return tasks(thread.roomId, null, { assignedTo: thread.id })[0];
}

function codexWriter(member, node) {
  return member.engineId === 'codex' && member.executionHostId === 'local' && node.writePaths?.length > 0
    && member.isolation === node.isolation && (!node.botPresetId || node.botPresetId === member.botPresetId);
}

function approvedTaskPlan(member, task) {
  if (!task || task.status !== 'assigned' || task.memberId !== member.id) return;
  const plan = getThreadEvent(task.planId);
  if (!plan?.resolved || plan.threadId !== member.parentThreadId || plan.payload.cancelled) return;
  const { taskIds, createdThreadIds } = plan.payload;
  if (taskIds?.[task.position] === task.id && createdThreadIds?.[task.position] === member.id) return plan.payload;
}

function hasWorkspaceEditGrant(member, task) {
  if (!task || !codexWriter(member, task.node)) return false;
  const plan = approvedTaskPlan(member, task);
  return plan?.allowWorkspaceEdits === true && Array.isArray(plan.workspaceEditTaskIds) && plan.workspaceEditTaskIds.includes(task.id);
}

function roomRoleIssue(bot, cwd) {
  return bot?.engineId === 'pi-studio' ? roleBindingIssue(bot, cwd) : null;
}

// The approval belongs to a specific card and missing prompt, including
// retries of that card. It never becomes a role, room or conversation default.
function approvedMissingHarnessId(member, task) {
  if (member.engineId !== 'pi-studio') return;
  const grants = approvedTaskPlan(member, task)?.workspaceHarnessGrants;
  if (!Array.isArray(grants)) return;
  return grants.find(grant =>
    grant.taskId === task.id && grant.roleId === member.botPresetId)?.harnessId;
}

function hasOpenTasks(roomId, memberId) {
  return !!getStudioDatabase().db.prepare(`SELECT 1 FROM weave_team_room_tasks
    WHERE root_thread_id = ? AND status NOT IN ('done','cancelled') ${memberId ? 'AND member_thread_id = ?' : ''} LIMIT 1`)
    .get(roomId, ...(memberId ? [memberId] : []));
}

// A trial owns its two conversations for the whole lifetime of the receipt.
// They must never become interchangeable seats in another assignment.
function parallelPlanId(memberId) {
  return getStudioDatabase().db.prepare(`SELECT t.plan_event_id FROM weave_team_room_tasks t
    JOIN weave_team_thread_events e ON e.id = t.plan_event_id
    WHERE t.member_thread_id = ? AND json_type(e.payload_json, '$.parallelOptions') = 'object' LIMIT 1`)
    .get(memberId)?.plan_event_id;
}

function awaitingMerge(task, member) {
  return task.status === 'done' && !!task.result?.checkout && task.result.checkout === member?.worktreeId;
}

// Use the producing card's checkout, not the member's latest branch. After
// delivery that member may already have started another, unrelated change.
function dependencyState(task, plan, members) {
  const { memberId, node, planId } = task;
  const inputs = node.dependsOnKeys.map(key => plan.find(t => t.planId === planId && t.node.key === key));
  if (inputs.some(t => t?.status !== 'done' ||
    (t.memberId !== memberId && awaitingMerge(t, members.get(t.memberId))))) return {};

  // An independent checkout is a snapshot. Keep it for repeated work on
  // the same inputs, but don't run against it when a new writer feeds us.
  const member = members.get(memberId);
  if (node.isolation === 'worktree' && member?.worktreeId && inputs.some(source =>
    source.memberId !== memberId && !source.node.remoteText && source.node.writePaths?.length !== 0 &&
    !plan.some(t => t.planId === planId && t.memberId === memberId && awaitingMerge(t, member)
      && t.node.dependsOnKeys.includes(source.node.key)))) return { awaitingOwnMerge: true };
  return { inputs };
}

function roomBoard(roomId, recent = false, scopePlanId) {
  const root = getThread(roomId);
  if (!root || root.roomId !== root.id) return null;
  const members = [root, ...listChildThreads(roomId)];
  const byId = new Map(members.map(t => [t.id, t]));
  const rows = tasks(roomId, scopePlanId, { recent, compact: true });
  const latest = !recent && !scopePlanId && rows.at(-1)?.planId;
  const current = latest && review.current(getThreadEvent(latest), rows.filter(t => t.planId === latest));
  const busy = new Set(rows.filter(t => t.status === 'assigned' || t.status === 'blocked').map(t => t.memberId));
  return {
    ...(current && { review: current }),
    members: members.map(t => ({
      id: t.id, name: t === root ? '项目经理' : t.title, engineId: t.engineId, state: t.displayState,
    })),
    tasks: rows.map(task => {
      const { id, planId, memberId, node, result, answerId } = task;
      let status = task.status;
      const member = byId.get(memberId);
      if (status === 'assigned' || status === 'blocked') {
        if (member?.displayState === 'needs_you') status = 'blocked';
        else if (member?.displayState === 'running') status = 'running';
      }
      return {
        id, planId, memberId, status, answerId, title: node.title, key: node.key,
        dependsOnKeys: node.dependsOnKeys, isolation: node.isolation,
        ...(task.delivery?.mode && { collaborationMode: task.delivery.mode }),
        ...(node.remoteText && { remoteText: node.remoteText }),
        ...(awaitingMerge(task, member) && { awaitingMerge: true }),
        ...(status === 'queued' && member?.worktreeId && !busy.has(memberId)
          && dependencyState(task, rows, byId).awaitingOwnMerge && { awaitingOwnMerge: true }),
        ...(task.invalidToolOutput && { invalidToolOutput: true }),
        summary: result?.summary || '',
      };
    }),
  };
}

// The live board retains only the latest entry per key. Inspect the same
// sealed results used by turnInputs, without exposing internal checkout ids.
function roomPlanResults(roomId, planId) {
  if (!roomId || typeof planId !== 'string' || !planId.trim()) return [];
  const rows = getStudioDatabase().db.prepare(`SELECT id, member_thread_id, result_json
    FROM weave_team_room_tasks WHERE root_thread_id=? AND plan_event_id=?
      AND status='done' AND result_json IS NOT NULL ORDER BY position`).all(roomId, planId.trim());
  return rows.map(row => {
    const { key, summary, data, artifacts, codeRef, updatedAt, remoteSource } = JSON.parse(row.result_json);
    if (isToolOnly(summary)) return null;
    return {
      roomTaskId: row.id, rootThreadId: roomId, producerThreadId: row.member_thread_id,
      key, summary, data, artifacts, codeRef, updatedAt,
      ...(remoteSource && { remoteSource }),
    };
  }).filter(Boolean);
}

function activePlanId(thread, answerEventId) {
  if (!thread.roomId) return null;
  if (thread.parentThreadId) return assignedPlanId(thread.id);
  const turn = answerEventId ? getThreadEvent(answerEventId) : latestTurnEvent(thread.id, 'agent_turn');
  return turn?.threadId === thread.id && turn.payload.streaming ? turn.payload.roomSummaryPlanId : null;
}

function agentBoard(thread, planId = activePlanId(thread)) {
  if (!thread.roomId) return;
  // The prompt and team_read_context must agree. A reused key is ambiguous
  // across batches, but a normal chat can still ask about earlier results.
  const board = roomBoard(thread.roomId, true, planId);
  return { members: board.members, tasks: board.tasks.map(t => ({
    // Workers receive the approved summaries through turnInputs. The roster
    // must not leak the text of unrelated deliveries through team_read_context.
    ...t, summary: planId && thread.parentThreadId ? '' : t.summary.slice(0, 240),
  })) };
}

// A plan accepts human-readable keys. Blackboard input paths reserve dots
// for object fields and otherwise accept only letters, digits, '_' and '-'.
function handoffKey(task) {
  return /^[a-zA-Z0-9_-]{1,80}$/.test(task.node.key) ? task.node.key : task.id;
}

// Resolve plan keys before interpreting a dot as a field separator. Both
// "net" and "net.tax" can be direct dependencies of a single card.
function roomInputKeys(node, inputs) {
  if (!node.inputKeys.length) return inputs.map(handoffKey);
  const keys = new Map(inputs.map(t => [t.node.key, handoffKey(t)]));
  return node.inputKeys.slice(0, 64).map(path => {
    const owner = inputOwner(path, keys.keys());
    return owner ? keys.get(owner) + path.slice(owner.length) : path;
  });
}

// Tell the producer exactly what consumers need. A selector naming a whole
// result does not require structured data. Only apply field requirements
// when the approved dependency identifies the producer unambiguously.
function requiredOutputFields(task) {
  const fields = new Set();
  const plan = getThreadEvent(task.planId);
  for (const node of plan.payload.nodes) {
    if (!node.dependsOnKeys.includes(task.node.key)) continue;
    for (const path of node.inputKeys) {
      const owner = inputOwner(path, node.dependsOnKeys);
      if (owner === task.node.key && path !== owner) fields.add(path.slice(owner.length + 1));
    }
  }
  return [...fields];
}

function verifyOutputFields(task, data) {
  const missing = requiredOutputFields(task).filter(field => pickDotPath(data, field) === undefined);
  if (missing.length) throw new Error('下游任务需要的交接字段缺失：' + missing.join('、') + '。请补齐后重试本项。');
}

// The prompt and both tool transports use the same immutable results.
// The approved task key disambiguates two CLIs that both publish "output".
function turnInputs(thread, summaryPlanId) {
  if (!thread.roomId) return projectBlackboardForThread(thread);
  const task = currentTask(thread);
  if (thread.parentThreadId && !task?.node.dependsOnKeys.length) return projectBlackboardForThread(thread, []);
  const planId = task?.planId || summaryPlanId || latestPlanId(thread.id);
  if (!planId) return projectBlackboardForThread(thread, []);
  const dependencies = task && new Set(task.node.dependsOnKeys);
  const done = tasks(thread.roomId, planId).filter(t => t.status === 'done' && !t.invalidToolOutput
    && (!dependencies || dependencies.has(t.node.key)));
  const entries = done.map(t => ({ ...t.result, key: handoffKey(t) }));
  if (task?.node.inputKeys.length) {
    for (const { result } of done) {
      if (!entries.some(e => e.key === result.key) && done.filter(t => t.result.key === result.key).length === 1) entries.push(result);
    }
    return projectBlackboardForThread({ ...thread, inputKeys: roomInputKeys(task.node, done) }, entries);
  }
  return projectBlackboardForThread(thread, entries);
}

// Both team_read_context implementations expose the same roster. A member's
// mutable resultEnvelope can belong to a previous batch or just its last card.
function readAgentContext(thread, answerEventId) {
  const planId = toolPlanId(thread, answerEventId);
  const board = agentBoard(thread, planId);
  const children = thread.kind === 'orchestrator' ? listChildThreads(thread.id).map(child => ({
    id: child.id,
    seqNo: child.seqNo,
    title: child.title,
    displayState: child.displayState,
    branchName: child.branchName,
    summary: planId ? board.tasks.filter(t => t.memberId === child.id && t.status === 'done')
      .map(t => '[' + t.key + '] ' + t.summary).join('\n') : child.resultEnvelope?.summary || '',
  })) : [];
  return { board, children, blackboard: turnInputs(thread, planId) };
}

// A delayed tool call must not inherit the next assignment of a reused member.
function toolPlanId(thread, answerEventId) {
  if (!thread.roomId) return null;
  assertActiveMember(thread.id);
  if (!answerEventId) return activePlanId(thread) || null;
  const turn = getThreadEvent(answerEventId);
  const task = currentTask(thread);
  if (turn?.threadId !== thread.id || turn.kind !== 'agent_turn' || !turn.payload.streaming
      || (turn.payload.roomTaskId || null) !== (task?.id || null)) {
    throw new Error('本次执行已结束，无法继续访问交接数据。');
  }
  return task?.planId || turn.payload.roomSummaryPlanId || null;
}

function readAgentBlackboard(thread, answerEventId, { key, artifactRef }) {
  const rootId = thread.parentThreadId || thread.id;
  const planId = toolPlanId(thread, answerEventId);
  // Only ordinary conversations and legacy threads can query the mutable board.
  const scope = planId ? turnInputs(thread, planId) : null;
  if (artifactRef) {
    if (scope && !scope.artifactIndex.some(item => item.ref === artifactRef)) {
      throw new Error('当前任务不可读取未交接的产物，请使用交接包中的文件引用。');
    }
    const file = readThreadArtifact(thread.workspace, rootId, artifactRef);
    return { text: file.content, details: file };
  }
  if (key) {
    const entry = scope ? scope.entries.find(item => item.key === key) : getBlackboardEntry(rootId, key);
    return entry ? { text: JSON.stringify(entry, null, 2), details: entry }
      : { text: '未找到黑板条目：' + key, details: { found: false } };
  }
  const entries = (scope?.entries ?? listBlackboardEntries(rootId)).map(({ key, summary, artifacts, codeRef, updatedAt }) =>
    ({ key, summary, artifacts, codeRef, ...(updatedAt && { updatedAt }) }));
  return { text: JSON.stringify(entries, null, 2), details: { entries } };
}

// The tool can return before the engine stops, fails or asks for a decision.
// Publish a room delivery only in the same transaction as the completed card.
function recordResult(thread, input, run) {
  const rootId = thread.parentThreadId || thread.id;
  const result = { ...input, producerThreadId: thread.id };
  if (!run) return upsertBlackboardEntry(rootId, result);
  // Never expose a draft as the reusable member's last delivered result.
  // An interrupted turn, pending decision or steer drops this attempt.
  run.roomResult = prepareBlackboardEntry(rootId, result);
  return run.roomResult;
}

function publishAgentResult(thread, answerEventId, args, run) {
  const planId = toolPlanId(thread, answerEventId);
  if (planId && !thread.parentThreadId) throw new Error('汇总期间仅可读取本批交接结果。');
  if (planId && (!run || run.controller.signal.aborted)) throw new Error('本次执行已结束，无法继续交接。');
  if (planId && (typeof args.key !== 'string' || !args.key.trim() || typeof args.summary !== 'string'
      || !args.summary.trim() || (args.data !== undefined && (!args.data || typeof args.data !== 'object' || Array.isArray(args.data))))) {
    throw new Error('请提供有效的交接键、摘要和对象格式的数据。');
  }
  if (isToolOnly(args.summary)) throw invalidToolError();
  const artifacts = Array.isArray(args.artifacts) ? [...args.artifacts] : [];
  if (args.artifactFilename && args.artifactContent !== undefined) {
    const written = writeThreadArtifact(thread.workspace, thread.parentThreadId || thread.id, args.artifactFilename, args.artifactContent);
    artifacts.push({
      ref: written.ref,
      kind: String(args.artifactFilename).endsWith('.json') ? 'json' : 'file',
      desc: args.artifactDesc || args.artifactFilename,
    });
  }
  const entry = recordResult(thread, {
    key: args.key, summary: args.summary, data: args.data, artifacts,
    codeRef: args.codeRef || (thread.branchName ? { branch: thread.branchName, contractFiles: [] } : {}),
  }, planId ? run : null);
  const text = planId ? '已记录本次交接包，任务完成后共享。' : '已向共享黑板写入交接包。';
  return { entry, text: text + '键名 ' + entry.key + '，' + entry.artifacts.length + ' 个产物引用。', staged: !!planId };
}

// A choice names an existing role or a local engine. Executable paths,
// permissions, host and workspace are never taken from the picker.
function resolveRoomChoice(choice, settings, leader, cwd) {
  const fields = leader ? ['botPresetId', 'engineId', 'model', 'reasoning'] : ['botPresetId', 'engineId'];
  if (!choice || typeof choice !== 'object' || Array.isArray(choice)
      || Object.keys(choice).some(key => !fields.includes(key) || (choice[key] !== undefined && typeof choice[key] !== 'string'))) {
    throw new Error('工作空间的 Bot 配置无效。');
  }
  const roleId = choice.botPresetId || '';
  const bot = roleId && getTeamBot(roleId, cwd);
  if (roleId && (!bot || bot.id !== roleId)) throw new Error('Bot 已不存在，请重新选择。');
  if (bot && choice.engineId && bot.engineId !== choice.engineId) throw new Error('Bot 的执行引擎已变化，请重新选择。');
  const engineId = bot?.engineId || choice.engineId;
  validateRoomAgent(engineId, bot, settings, !leader);
  if (choice.reasoning && !ENGINE_REASONING_LEVELS.includes(choice.reasoning)) throw new Error('推理强度无效。');
  return { engineId, bot };
}

// A plan may name the lead's engine implicitly. A custom command still
// belongs to a specific role and must never be inherited by an unnamed worker.
function validateRoomAgent(engineId, bot, settings, allowRemote = false) {
  if (!isValidEngineId(engineId)) throw new Error('执行引擎不可用，请重新选择。');
  if (!allowRemote && bot && bot.executionHostId !== 'local') throw new Error('项目经理与本地分工只支持本地 Bot。');
  if (engineId !== 'pi-studio' && settings.engines?.[engineId]?.enabled === false) throw new Error('该执行引擎已停用。');
  if (engineId === 'custom-cli' && !bot?.customEngine?.binaryPath) throw new Error('请先选择已配置命令的自定义 Bot。');
  validateCliOptions(getEngineSpec(engineId), bot?.customEngine, { room: true });
}

// Invitations and approvals resolve the same identity. The root is never
// reused as a worker, even when both use the same CLI.
function ensureMember(parent, members, bot, node, forTask = false) {
  if (node.remoteText) {
    const member = members.find(t => t.id === node.remoteText.memberId && t.botPresetId === bot?.id);
    remote.checkBinding(member, node.remoteText.version);
    if (remote.pendingAttempt(member.id) || member.displayState === 'running') throw new Error('请先核实该成员的远程派发。');
    return member;
  }
  const engineId = bot?.engineId || node.engineId || parent.engineId;
  const inherit = !bot && engineId === parent.engineId;
  const model = node.model || bot?.engineModel || (inherit ? parent.model : '') || '';
  const botPresetId = bot?.id || '';
  const matchesRole = t => t.botPresetId === botPresetId && t.engineId === engineId &&
    t.executionHostId === (bot?.executionHostId || 'local') && t.isolation === node.isolation && !parallelPlanId(t.id);
  const existing = members.find(t => t.model === model && matchesRole(t));
  // Legacy plans may reuse a matching CLI seat. Approval must never create an
  // anonymous seat, including when a node leaves its executor unspecified.
  if (forTask && !bot && (!node.engineId || !existing)) {
    throw new Error('请为任务「' + node.title + '」重新选择 Bot。');
  }
  // A first approval may follow a change to the Bot's default model. Keep
  // the invitation identity, but never retarget a conversation or a card
  // (including a card inserted earlier in this approval transaction).
  if (forTask && bot && bot.executionHostId === 'local' && model === bot.engineModel &&
      (!existing || existing.reasoning !== bot.engineReasoning)) {
    const invited = existing || members.find(t => t.unusedInvitation && matchesRole(t));
    if (invited?.unusedInvitation && getThread(invited.id)?.unusedInvitation) {
      const updated = updateThread(invited.id, { model, reasoning: bot.engineReasoning });
      members[members.indexOf(invited)] = updated;
      return updated;
    }
  }
  if (existing) return existing;
  let member = createThread(parent.workspace, {
    parentThreadId: parent.id, kind: 'worker', title: bot?.name || engineId,
    engineId, botPresetId, model, isolation: node.isolation,
    reasoning: inherit ? parent.reasoning : undefined,
    permissionMode: inherit ? parent.permissionMode : undefined,
    displayState: forTask ? 'pending' : 'ready', internalSubstate: 'waiting_task',
  });
  if (remote.isRemoteMember(member)) member = remote.saveBinding(member);
  members.push(member);
  return member;
}

// This path creates only idle seats. Resolve every role from the same database
// snapshot so a stale selection cannot leave a partial room behind.
function createIdleRoom(workspace, title, leader, memberBotIds, isolation) {
  return getStudioDatabase().transaction(() => {
    const settings = getTeamSettings();
    const { engineId, bot } = resolveRoomChoice(leader, settings, true, workspace);
    const parent = createThread(workspace, {
      room: true, kind: memberBotIds.length ? 'orchestrator' : 'standalone', title,
      botPresetId: bot?.id, engineId, isolation, displayState: 'ready', internalSubstate: 'draft',
    });
    const members = [];
    for (const botPresetId of memberBotIds) {
      const role = resolveRoomChoice({ botPresetId }, settings, false, workspace);
      ensureMember(parent, members, role.bot, { isolation: 'workspace' });
    }
    return parent;
  });
}

function addMembers(parent, choices) {
  if (!Array.isArray(choices) || !choices.length) throw new Error('请至少选择一位成员。');
  const settings = getTeamSettings();
  const studio = getStudioDatabase();
  return studio.transaction(() => {
    const members = listChildThreads(parent.id);
    const previousCount = members.length;
    const selected = new Set();
    for (const choice of choices) {
      const { engineId, bot } = resolveRoomChoice(choice, settings, false, parent.workspace);
      if (bot && bot.id === parent.botPresetId) throw new Error('项目经理已在工作空间中，不能重复添加。');
      // Invitations reuse the role even if its model has since been changed.
      // Approved tasks still match their exact execution binding in ensureMember.
      const joined = bot && members.find(member => member.botPresetId === bot.id && !parallelPlanId(member.id));
      selected.add(joined || ensureMember(parent, members, bot, { engineId, isolation: 'workspace' }));
    }
    if (previousCount !== members.length || parent.kind !== 'orchestrator') {
      studio.db.prepare("UPDATE weave_team_threads SET kind = 'orchestrator', updated_at = ? WHERE id = ?")
        .run(Date.now(), parent.id);
    }
    return [...selected];
  });
}

// Keep the cancellation receipt for stale clients, but an unsent draft is
// neither a conversation nor a reason to freeze the first leader selection.
const roomHistory = `SELECT 1 FROM weave_team_thread_events e
  WHERE e.thread_id = t.id AND NOT (e.kind = 'plan_proposal' AND e.resolved = 1
    AND json_extract(e.payload_json, '$.discardedDraft') IS 1)`;

function setLeader(parent, choice) {
  const studio = getStudioDatabase();
  const settings = getTeamSettings();
  return studio.transaction(() => {
    // Also check members. A person can start with a private question before
    // ever speaking to the lead, or be working from another window.
    if (parent.internalSubstate !== 'draft' || studio.db.prepare(`SELECT 1 FROM weave_team_threads t
      WHERE (t.id = ? OR t.parent_thread_id = ?) AND (
        (t.internal_substate <> 'removed' AND
          (t.internal_substate NOT IN ('draft','waiting_task') OR t.display_state NOT IN ('ready','pending')))
        OR EXISTS (${roomHistory})
      ) LIMIT 1`).get(parent.id, parent.id)) {
      throw new Error('工作空间已开始对话，无法更换项目经理。');
    }
    const { bot, engineId } = resolveRoomChoice(choice, settings, true, parent.workspace);
    if (bot && listChildThreads(parent.id).some(member => member.botPresetId === bot.id)) {
      throw new Error('该 Bot 已是工作空间成员，无法同时设为项目经理。');
    }
    return updateThread(parent.id, {
      botPresetId: bot?.id || '', engineId, model: choice.model, reasoning: choice.reasoning,
      executionHostId: 'local', isolation: parent.isolation,
    });
  });
}

// This runs inside the approval transaction. Plan keys are local to one
// proposal, so "test" in a later plan cannot satisfy an earlier dependency.
function approveRoomPlan(parent, event, nodes, assignments, autoAdvance, allowWorkspaceEdits = false, workspaceHarnessConsents = [],
  { parallelOptions, handoffId } = {}) {
  if (hasOpenTasks(parent.id)) throw new Error('请先完成或取消看板上未结束的任务。');
  const members = listChildThreads(parent.id);
  if (members.some(t => !remote.isRemoteMember(t) && (t.displayState === 'running' || t.displayState === 'pending' || t.internalSubstate === 'awaiting_permission'))) {
    throw new Error('成员仍在执行，请稍后再派发。');
  }
  // A role can change while the approval card is open. Match the exact
  // missing profile shown for each role, including repeated assignments.
  const consents = Array.isArray(workspaceHarnessConsents) ? workspaceHarnessConsents : [];
  const inherited = new Map();
  for (const bot of new Set(assignments)) {
    const issue = roomRoleIssue(bot, parent.workspace);
    if (!issue) continue;
    if (issue.kind !== 'harness' || !consents.some(c => c?.roleId === bot.id)) throw new Error(issue.message);
    inherited.set(bot.id, bot.harnessId);
  }
  if (consents.length !== inherited.size || consents.some(c => !c?.harnessId || inherited.get(c.roleId) !== c.harnessId)) {
    throw new Error('Bot 的提示词方案已变更，请重新确认本批分工。');
  }
  const now = Date.now();
  const insert = getStudioDatabase().db.prepare(`INSERT INTO weave_team_room_tasks
    (id, root_thread_id, plan_event_id, member_thread_id, position, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)`);
  const ids = [];
  const taskIds = [];
  const workspaceEditTaskIds = [];
  const workspaceHarnessGrants = [];
  for (const [index, node] of nodes.entries()) {
    if (assignments[index] && assignments[index].id === parent.botPresetId) {
      throw new Error('项目经理不能同时担任成员，请为任务「' + node.title + '」重新选择 Bot。');
    }
    const member = parallelOptions ? require('./team-parallel-options.cjs').createParallelMember(parent, node)
      : ensureMember(parent, members, assignments[index], node, true);
    if (member.displayState === 'needs_you') {
      throw new Error('请先处理「' + member.title + '」的待办。');
    }
    ids.push(member.id);
    const id = randomUUID();
    taskIds.push(id);
    if (inherited.has(member.botPresetId)) {
      workspaceHarnessGrants.push({ taskId: id, roleId: member.botPresetId, harnessId: inherited.get(member.botPresetId) });
    }
    // Bind consent to newly issued card ids, never to model-provided keys,
    // role defaults or the member's future assignments.
    if (allowWorkspaceEdits === true && parent.isolation === 'worktree' && codexWriter(member, node)) {
      workspaceEditTaskIds.push(id);
    }
    insert.run(id, parent.id, event.id, member.id, index, now, now);
  }
  const approved = updateThreadEvent(event.id, { resolved: true, payload: {
    approvedAt: now, nodes, autoAdvance, createdThreadIds: ids, taskIds,
    ...(event.payload.delivery && { delivery: parallelOptions || handoffId ? null : approvedIntent(event.payload.delivery, nodes) }),
    ...(parallelOptions && { parallelOptions }), ...(handoffId && { handoffId }),
    allowWorkspaceEdits: workspaceEditTaskIds.length > 0, workspaceEditTaskIds,
    ...(workspaceHarnessGrants.length && { workspaceHarnessGrants }),
  } });
  updateThread(parent.id, { displayState: 'running', internalSubstate: 'orchestrating',
    autoAdvance, autoRelayCount: 0, lastError: '' });
  if (!parallelOptions) schedule(parent.id, event.id);
  return { event: approved, threads: [...new Set(ids)].map(getThread) };
}

function assignmentMessage(node) {
  return [node.title, node.description !== node.title && node.description].filter(Boolean).join('\n\n');
}

// Old dispatches stored the task id and answer anchor only. Recover the
// original criteria from the approved plan, never from the member's latest job.
function projectRoomAssignments(thread, events, roomBoard) {
  if (!thread.parentThreadId || !roomBoard) return events;
  let cards;
  const plans = new Map();
  const seen = new Set();
  return events.map(event => {
    const { roomTaskId, roomAssignment } = event.payload;
    if (!roomTaskId || event.threadId !== thread.id || seen.has(roomTaskId)) return event;
    seen.add(roomTaskId);
    const detached = Array.isArray(event.payload.contextAnswerIds) && !event.payload.contextAnswerIds.length;
    if (event.kind !== 'user_message' || roomAssignment || !('parentAnswerEventId' in event.payload)
      || Object.keys(event.payload).length !== (detached ? 3 : 2)) return event;
    cards ??= new Map(roomBoard.tasks.map(t => [t.id, t]));
    const card = cards.get(roomTaskId);
    if (card?.memberId !== thread.id) return event;
    if (!plans.has(card.planId)) plans.set(card.planId, getThreadEvent(card.planId)?.payload);
    const plan = plans.get(card.planId);
    const node = plan?.nodes?.[plan.taskIds?.indexOf(card.id)];
    if (!node || assignmentMessage(node) !== event.content) return event;
    return { ...event, payload: { ...event.payload, roomAssignment: { acceptanceCriteria: node.acceptanceCriteria || '' } } };
  });
}

function schedule(roomId, planId, releasePair = false) {
  // Only releaseParallelPlan may materialize the pair. Resume, settlement
  // and crash recovery carry no authorization to bypass Git preparation.
  const approved = getThreadEvent(planId)?.payload;
  if (!releasePair && approved?.parallelOptions) return;
  const plan = tasks(roomId, planId, { compact: true });
  const members = new Map(listChildThreads(roomId).map(t => [t.id, t]));
  const active = plan.filter(t => t.status === 'assigned' || t.status === 'blocked');
  for (const task of plan) {
    const { memberId, node } = task;
    if (task.status !== 'queued') continue;
    if (active.some(t => t.memberId === memberId)) continue;
    const { inputs } = dependencyState(task, plan, members);
    if (!inputs) continue;
    // An unknown write set cannot be scheduled safely alongside another
    // room writer. Explicit disjoint sets were checked before approval.
    if (!node.remoteText && node.isolation === 'workspace' && node.writePaths?.length !== 0 && active.some(t =>
      !t.node.remoteText && t.node.isolation === 'workspace' && t.node.writePaths?.length !== 0
      && (!t.node.writePaths || !node.writePaths))) continue;
    // Keep the member and checkout, not the previous card's transport.
    // A resumed CLI or Durable conversation would bypass inputKeys even
    // with a filtered prompt. Follow-ups inside this card still have history.
    const reason = approved?.roomRework?.[task.id];
    appendThreadEvent(memberId, { kind: 'user_message', resolved: true,
      content: node.remoteText ? remote.assignmentText(node) : [assignmentMessage(node),
        reason && '退回修改（沿用原任务范围和权限）\n' + reason].filter(Boolean).join('\n\n'),
      payload: { roomTaskId: task.id, parentAnswerEventId: null, contextAnswerIds: [],
        roomAssignment: { acceptanceCriteria: node.acceptanceCriteria || '' } },
    });
    updateThread(memberId, {
      description: '', acceptanceCriteria: node.acceptanceCriteria,
      inputKeys: roomInputKeys(node, inputs),
      displayState: 'pending', internalSubstate: 'queued', lastError: '', resultEnvelope: null,
    });
    getStudioDatabase().db.prepare("UPDATE weave_team_room_tasks SET status='assigned', updated_at=? WHERE id=?")
      .run(Date.now(), task.id);
    active.push(task);
  }
}

function recordRoomReview(roomId, planId, eventId, answer) {
  if (latestPlanId(roomId) !== planId) return;
  const plan = getThreadEvent(planId);
  review.record(plan, tasks(roomId, planId, { compact: plan.payload.delivery?.mode !== 'review' }), eventId, answer);
}

function decideRoomReview(parent, eventId, input) {
  const studio = getStudioDatabase();
  studio.transaction(() => {
    const planId = latestPlanId(parent.id);
    const plan = planId && getThreadEvent(planId);
    if (!plan || plan.threadId !== parent.id) throw new Error('未找到当前分工。');
    const affected = review.decide(plan, tasks(parent.id, planId), eventId, input);
    if (!affected.length) return;
    const members = new Map(listChildThreads(parent.id).map(m => [m.id, m]));
    const withdraw = studio.db.prepare("UPDATE weave_team_room_tasks SET status='queued', answer_event_id=NULL, result_json=NULL, updated_at=? WHERE id=? AND status='done'");
    const unpublish = studio.db.prepare('DELETE FROM weave_team_thread_blackboard WHERE root_thread_id=? AND producer_thread_id=? AND entry_key=? AND updated_at=?');
    for (const task of affected) {
      const member = members.get(task.memberId);
      const { node, result, position } = task;
      if (!member || member.roomId !== parent.id || plan.payload.taskIds?.[position] !== task.id ||
          plan.payload.createdThreadIds?.[position] !== member.id || node.remoteText || member.executionHostId !== 'local' ||
          (node.botPresetId && member.botPresetId !== node.botPresetId) || member.isolation !== node.isolation ||
          member.engineId !== (getTeamBot(node.botPresetId, parent.workspace)?.engineId || node.engineId || parent.engineId) ||
          member.displayState !== 'ready' || member.verifyStatus === 'running' ||
          (result?.checkout || '') !== (member.worktreeId || '')) {
        throw new Error('「' + node.title + '」原成员或工作树已变更、非本地或正忙，请检查后重新分工。');
      }
      if (!withdraw.run(Date.now(), task.id).changes) throw new Error('任务状态已变化，请刷新。');
      if (result?.key) unpublish.run(parent.id, member.id, result.key, result.updatedAt);
      updateThread(member.id, { resultEnvelope: null });
    }
    updateThread(parent.id, { displayState: 'running', internalSubstate: 'orchestrating', autoAdvance: true, lastError: '' });
    schedule(parent.id, planId);
    if (!tasks(parent.id, planId, { compact: true }).some(t => t.status === 'assigned')) {
      throw new Error('请先在变更中处理待合回的上游结果。');
    }
  });
}

function releaseParallelPlan(roomId, planId) {
  const event = getThreadEvent(planId);
  const plan = tasks(roomId, planId, { compact: true });
  if (event?.threadId !== roomId || !event.payload.parallelOptions || event.payload.cancelled ||
      event.payload.parallelTrial?.phase !== 'ready' || plan.length !== 2 ||
      plan.some(t => t.status !== 'queued' || getThread(t.memberId)?.internalSubstate !== 'waiting_task')) {
    throw new Error('本批试做已变化，无法派发。');
  }
  schedule(roomId, planId, true);
  if (tasks(roomId, planId, { compact: true }).some(t => t.status !== 'assigned')) {
    throw new Error('两个方案必须同时派发。');
  }
}

// A manager may be replying to a separate question when the last receipt
// arrives. Keep that answer in charge until it settles, then recompute from
// the original plan's cards instead of replaying the last conversation.
function resumeAfterChat(roomId, planId) {
  const parent = getThread(roomId);
  const plan = getThreadEvent(planId);
  if (!parent || parent.displayState === 'pending' || latestPlanId(roomId) !== planId
      || !plan || plan.payload.cancelled) return;
  if (plan.payload.reviewEventId && getThreadEvent(plan.payload.reviewEventId)?.payload.roomReview?.state !== 'returned') return;
  refreshBatchState(roomId, planId, true);
}

function refreshBatchState(roomId, planId, afterChat = false) {
  const parent = getThread(roomId);
  if (!afterChat && !['orchestrating', 'failed', 'interrupted'].includes(parent.internalSubstate)) return false;
  const batch = tasks(roomId, planId, { compact: true });
  const blocked = batch.find(t => t.status === 'blocked');
  const complete = batch.length > 0 && batch.every(t => t.status === 'done');
  // On an approved DAG, schedule() assigns every runnable card, even
  // when execution slots are full. A queued-only batch needs a handoff.
  const waitingForMerge = batch.some(t => t.status === 'queued') && !batch.some(t => t.status === 'assigned');
  updateThread(roomId, blocked
    ? { displayState: 'needs_you', internalSubstate: 'failed', lastError: '「' + blocked.node.title + '」受阻，请在看板查看。' }
    : complete && parent.autoAdvance ? { displayState: 'pending', internalSubstate: 'summary_queued', lastError: '' }
    : { displayState: complete ? 'ready' : waitingForMerge ? 'needs_you' : 'running',
      internalSubstate: complete ? 'answered' : 'orchestrating', lastError: '' });
  return complete && parent.autoAdvance;
}

// Crash recovery cannot schedule work or publish an unsealed worker answer.
// Keep the matching answer navigable even if it was saved just before exit.
function interruptAssignment(child, reason) {
  const task = currentTask(child);
  if (task?.status !== 'assigned') return;
  if (child.resultEnvelope) updateThread(child.id, { resultEnvelope: null });
  const answer = latestTurnEvent(child.id, 'agent_turn');
  getStudioDatabase().db.prepare(`UPDATE weave_team_room_tasks
    SET status='blocked', answer_event_id=?, result_json=?, updated_at=?
    WHERE id=? AND member_thread_id=? AND status='assigned'`).run(
    answer?.payload.roomTaskId === task.id ? answer.id : null,
    JSON.stringify({ summary: reason }), Date.now(), task.id, child.id);
  refreshBatchState(child.roomId, task.planId);
}

function retryRoomTask(child, task) {
  const studio = getStudioDatabase();
  const write = () => {
    // Preserve the prior answer for navigation. Its failure is no longer the
    // current result, even if another member finishes while the retry runs.
    const changed = studio.db.prepare(`UPDATE weave_team_room_tasks SET status='assigned', result_json=NULL, updated_at=?
      WHERE id=? AND member_thread_id=? AND status='blocked'`).run(Date.now(), task.id, child.id);
    if (changed.changes) refreshBatchState(child.roomId, task.planId);
  };
  return studio.db.isTransaction ? write() : studio.transaction(write);
}

function settleRoomTask(child, task, summary, { failed, delivery, awaitingChecks }) {
  const studio = getStudioDatabase();
  const write = () => {
    const answer = latestTurnEvent(child.id, 'agent_turn');
    if (!answer || answer.payload.roomTaskId !== task.id || currentTask(child)?.id !== task.id) return false;
    const plan = getThreadEvent(task.planId);
    // A valid delivery awaiting code checks belongs only to this card and
    // answer. Keep it out of the live board until re-verification succeeds.
    const output = delivery?.summary || summary;
    if (!failed && (!output?.trim() || isToolOnly(output) || answer.payload.invalidToolOutput)) {
      failed = true;
      summary = output?.trim() ? INVALID_TOOL_MESSAGE : '成员未交付有效回答。';
      updateThread(child.id, { displayState: 'needs_you', internalSubstate: 'failed', lastError: summary });
    }
    const result = failed ? {
      summary: child.lastError || (awaitingChecks ? '验证或审查未通过，请检查后重试。' : summary || '执行中断'),
      ...(awaitingChecks && { awaitingChecks: true, delivery }),
    } : upsertBlackboardEntry(child.roomId, delivery || {
        producerThreadId: child.id, key: handoffKey(task),
        summary,
      });
    if (task.node.remoteText && !failed) {
      const { hostName, workdir, attempt } = answer.payload.remote;
      result.remoteSource = { planId: task.planId, answerEventId: answer.id, hostName, workdir, attempt };
    }
    studio.db.prepare(`UPDATE weave_team_room_tasks SET status=?, answer_event_id=?, result_json=?, updated_at=?
      WHERE id=?`).run(failed ? 'blocked' : 'done', answer?.id || null,
        JSON.stringify({ ...result, checkout: child.worktreeId }), Date.now(), task.id);
    // These are projections of the active assignment, not member defaults.
    // A blocked card still needs them on retry. A finished card has its
    // immutable definition in the approved plan.
    if (!failed) updateThread(child.id, { acceptanceCriteria: '', inputKeys: [] });
    else if (child.resultEnvelope) updateThread(child.id, { resultEnvelope: null });
    appendThreadEvent(child.roomId, {
      kind: 'child_receipt', turnNo: plan.turnNo, resolved: true,
      content: task.node.title + (failed ? '受阻' : '已完成') + ' · ' + result.summary,
      payload: {
        answerEventId: plan.payload.answerEventId, roomTaskId: task.id,
        ...(task.delivery?.mode && { collaborationMode: task.delivery.mode }),
        childThreadId: child.id, childSeqNo: child.seqNo, childTitle: task.node.title,
        childAnswerId: answer?.id, failed, blackboardKey: result.key || '',
      },
    });
    schedule(child.roomId, task.planId);
    return refreshBatchState(child.roomId, task.planId);
  };
  return studio.db.isTransaction ? write() : studio.transaction(write);
}

function resume(roomId) {
  const studio = getStudioDatabase();
  const queued = studio.db.prepare("SELECT DISTINCT plan_event_id AS planId FROM weave_team_room_tasks WHERE root_thread_id=? AND status='queued'").all(roomId);
  studio.transaction(() => {
    for (const { planId } of queued) {
      schedule(roomId, planId);
      refreshBatchState(roomId, planId);
    }
  });
}

function cancelPlan(roomId, planId) {
  const studio = getStudioDatabase();
  studio.transaction(() => {
    const plan = getThreadEvent(planId);
    if (plan?.threadId !== roomId || plan.kind !== 'plan_proposal' || !plan.payload.roomPlan
        || (plan.resolved && !plan.payload.taskIds)) throw new Error('分工已发生变化，请刷新看板。');
    const pending = tasks(roomId, planId).filter(t => !['done', 'cancelled'].includes(t.status));
    if (plan.resolved && !pending.length) throw new Error('这批任务已结束。');
    // schedule() materializes the question when a card becomes eligible,
    // even when no execution slot is free. Keep its id and a visible record
    // of the withdrawal without leaving an unanswered user instruction for
    // executionTurn to attach to the member's next real conversation.
    const withdraw = studio.db.prepare(`UPDATE weave_team_thread_events
      SET kind='system_notice', content=?, payload_json=json_set(payload_json, '$.cancelled', json('true'))
      WHERE thread_id=? AND kind='user_message' AND json_extract(payload_json,'$.roomTaskId')=?
        AND NOT EXISTS (SELECT 1 FROM weave_team_thread_events e WHERE e.thread_id=? AND e.kind='agent_turn'
          AND json_extract(e.payload_json,'$.roomTaskId')=?)`);
    // A turn may ask multiple questions before settling. Match their exact
    // owning answers, not just the member, and never answer an approval here.
    const cancelQuestions = studio.db.prepare(`UPDATE weave_team_thread_events
      SET resolved=1, payload_json=json_set(payload_json, '$.cancelled', json('true'), '$.roomTaskId', ?)
      WHERE thread_id=? AND kind='escalation' AND resolved=0
        AND json_extract(payload_json,'$.answerEventId') IN (
          SELECT id FROM weave_team_thread_events WHERE thread_id=? AND kind='agent_turn'
            AND json_extract(payload_json,'$.roomTaskId')=?)`);
    const retireTurns = studio.db.prepare(`UPDATE weave_team_thread_events
      SET payload_json=json_set(payload_json, '$.cancelled', json('true'))
      WHERE thread_id=? AND kind IN ('agent_turn', 'user_message')
        AND json_extract(payload_json,'$.roomTaskId')=?`);
    for (const task of pending) {
      if (task.status === 'queued') continue;
      cancelQuestions.run(task.id, task.memberId, task.memberId, task.id);
      retireTurns.run(task.memberId, task.id);
      if (task.status === 'assigned') {
        withdraw.run('任务「' + task.node.title + '」已取消，未开始执行。', task.memberId, task.id, task.memberId, task.id);
      }
    }
    for (const id of new Set(pending.map(t => t.memberId))) {
      const member = getThread(id);
      if (remote.isRemoteMember(member) && remote.pendingAttempt(id)) throw new Error('远程任务仍待确认，请先检查原派发状态。');
      if (member.displayState === 'running') throw new Error('请先停止正在执行的成员。');
      if (member.displayState === 'pending' || member.displayState === 'needs_you') {
        if (studio.db.prepare(`SELECT 1 FROM weave_team_thread_events WHERE thread_id=? AND resolved=0
          AND kind IN ('escalation','permission_request','plan_proposal') LIMIT 1`).get(id)) continue;
        updateThread(id, { displayState: 'ready', internalSubstate: latestTurnEvent(id, 'agent_turn') ? 'answered' : 'waiting_task',
          acceptanceCriteria: '', inputKeys: [], lastError: '' });
      }
    }
    studio.db.prepare(`UPDATE weave_team_room_tasks SET status='cancelled', updated_at=?,
      result_json=json_remove(result_json, '$.awaitingChecks', '$.delivery') WHERE plan_event_id=? AND status<>'done'`)
      .run(Date.now(), planId);
    const discardedDraft = !plan.resolved && plan.payload.manualAssignment === true && !plan.payload.taskIds;
    updateThreadEvent(plan.id, { resolved: true, payload: { cancelled: true, ...(discardedDraft && { discardedDraft }) } });
    const empty = discardedDraft && studio.db.prepare(`SELECT 1 FROM weave_team_threads t
      WHERE t.id = ? AND NOT EXISTS (${roomHistory})`).get(roomId);
    const state = getThread(roomId).internalSubstate;
    if (['working', 'queued'].includes(state) &&
        latestTurnEvent(roomId, state === 'queued' ? 'user_message' : 'agent_turn')?.payload.roomChatPlanId === planId) return;
    updateThread(roomId, { displayState: 'ready', internalSubstate: empty ? 'draft' : 'answered', lastError: '' });
  });
}

function openPlanId(roomId) {
  return getStudioDatabase().db.prepare(`SELECT plan_event_id FROM weave_team_room_tasks
    WHERE root_thread_id=? AND status IN ('assigned','queued','blocked') LIMIT 1`).get(roomId)?.plan_event_id;
}

module.exports = {
  createIdleRoom, addMembers, setLeader, validateRoomAgent, roomRoleIssue, approvedMissingHarnessId,
  roomBoard, roomPlanResults, projectRoomAssignments, recordRoomReview, decideRoomReview, agentBoard, turnInputs, readAgentContext,
  readAgentBlackboard, publishAgentResult, recordResult, requiredOutputFields, verifyOutputFields,
  currentTask, hasOpenTasks, hasWorkspaceEditGrant, approveRoomPlan, parallelPlanId, releaseParallelPlan,
  interruptAssignment, retryRoomTask, settleRoomTask, resume, resumeAfterChat, cancelPlan, openPlanId, latestPlanId,
};
