'use strict';

require('./helpers/isolated-studio-data.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const team = require('../../electron/main/domains/team/index.cjs');
const hosts = require('../../electron/main/domains/remote-hosts/index.cjs');
const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { memberDetail, pendingAttempt } = require('../../electron/main/domains/team/team-remote-members.cjs');
const board = require('../../electron/main/domains/team/team-room-board.cjs');
const wait = team.waitForTeamExecutionsForTest;

test('v65 standalone SSH history survives the upgrade without creating a member or a dispatch', t => {
  const { DatabaseSync } = require('node:sqlite');
  const { createStudioDatabase, SCHEMA_VERSION } = require('../../electron/main/core/studio-db.cjs');
  const root = fs.mkdtempSync(path.join(process.env.PI_STUDIO_USER_DATA, 'remote-upgrade-'));
  const filename = path.join(root, 'legacy.sqlite');
  const studio = getStudioDatabase();
  t.after(closeStudioDatabase);
  studio.upsertWorkspace({ cwd: root });
  const thread = team.createThread(root, { title: '历史直发', executionHostId: 'previous-ssh',
    engineId: 'codex', isolation: 'workspace' });
  const answer = team.appendThreadEvent(thread.id, { kind: 'agent_turn', content: '原始回答', resolved: true });
  studio.db.prepare('VACUUM INTO ?').run(filename);
  const legacy = new DatabaseSync(filename);
  legacy.exec('DROP TABLE weave_team_remote_attempts; DROP TABLE weave_team_remote_members; PRAGMA user_version=65');
  legacy.close();
  const upgraded = createStudioDatabase(filename);
  t.after(() => upgraded.close());
  assert.ok(fs.existsSync(upgraded.migrationBackupPath));
  assert.equal(upgraded.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.deepEqual(upgraded.db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(upgraded.db.prepare('SELECT content FROM weave_team_thread_events WHERE id=?').get(answer.id).content, '原始回答');
  assert.equal(upgraded.db.prepare('SELECT execution_host_id FROM weave_team_threads WHERE id=?').get(thread.id).execution_host_id, 'previous-ssh');
  assert.equal(upgraded.db.prepare('SELECT COUNT(*) AS n FROM weave_team_remote_members').get().n, 0);
  assert.equal(upgraded.db.prepare('SELECT COUNT(*) AS n FROM weave_team_remote_attempts').get().n, 0);
});

async function setup(t) {
  const root = fs.mkdtempSync(path.join(process.env.PI_STUDIO_USER_DATA, 'remote-room-'));
  getStudioDatabase().upsertWorkspace({ cwd: root });
  const host = { id: 'fake-ssh', name: '模拟主机', defaultWorkdir: '/srv/remote', hostRevision: 1,
    hostKeyFingerprint: 'trusted', lastStatus: 'reachable' };
  const attempts = new Map();
  const calls = [];
  const state = { host, result: 'exited', text: '远端结论', truncated: false, stop: 'stopped' };
  const mock = (name, fn) => t.mock.method(hosts, name, fn);
  mock('getHost', id => state.host?.id === id ? state.host : null);
  mock('listWorkspaces', () => []);
  mock('getPlacement', key => attempts.get(key));
  mock('launchPlacement', (input, opts) => {
    const row = getStudioDatabase().db.prepare('SELECT * FROM weave_team_remote_attempts WHERE request_key=?').get(opts.requestKey);
    assert.ok(row && !row.finished_at);
    assert.equal(team.getThreadEvent(row.answer_event_id).payload.userEventId, row.user_event_id);
    opts.beforeDispatch();
    calls.push(input);
    if (state.result === 'not_sent') return { ok: false, code: 'WORKDIR_UNAVAILABLE' };
    const placement = { requestKey: opts.requestKey, hostId: input.hostId, hostRevision: opts.expectedHostRevision,
      workdir: input.workdir, state: 'accepted' };
    attempts.set(opts.requestKey, placement);
    return { ok: true, placement };
  });
  mock('reconcilePlacement', key => {
    const placement = attempts.get(key);
    placement.state = state.result;
    return { ok: true, placement };
  });
  mock('stopPlacement', key => {
    state.stopped = key;
    const placement = attempts.get(key);
    placement.state = state.stop;
    return { ok: true, placement };
  });
  mock('readPlacementOutput', key => ({ ok: true, truncated: state.truncated, stdout: [
    JSON.stringify({ type: 'thread.started', thread_id: 'session-' + key }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: state.text } }),
    JSON.stringify({ type: 'turn.completed' }),
  ].join('\n') }));
  t.after(async () => {
    await team.shutdownTeamOrchestrator();
    team.setThreadExecutorForTest(null);
    closeStudioDatabase();
  });
  const lead = team.saveTeamBot({ name: '经理' + path.basename(root) });
  const bot = team.saveTeamBot({ name: '调查员' + path.basename(root), engineId: 'codex', engineModel: 'sample',
    executionHostId: host.id, defaultIsolation: 'workspace', instructions: '只发送此指令',
    memory: 'PRIVATE_MEMORY', personality: 'PRIVATE_PERSONALITY' });
  const create = () => team.createAndStartThread(root, { botPresetId: lead.id, memberBotIds: [bot.id] });
  const room = await create();
  const [member] = team.listChildThreads(room.id);
  const detail = () => memberDetail(team.getThread(member.id));
  const message = (requestId = 'request', content = '请调查') => ({ content, requestId, remoteVersion: detail().target.version });
  const send = input => team.sendThreadMessage(member.id, input || message());
  return { root, room, member, lead, bot, calls, host, state, create, send, message, detail };
}

test('remote room members use their role name and keep their execution settings locked', async t => {
  const { member, bot, calls } = await setup(t);
  const { handleTeamThreadUpdate } = require('../../electron/main/domains/team/ipc.cjs');
  assert.throws(() => handleTeamThreadUpdate(member.id, { title: '新名字' }), /使用 Bot 名称/);
  await assert.rejects(team.regenerateThreadTitle(member.id), /使用 Bot 名称/);
  assert.throws(() => handleTeamThreadUpdate(member.id, { model: 'other' }), /远程执行配置/);
  assert.equal(team.getThread(member.id).title, bot.name);
  assert.equal(calls.length, 0);
});

test('idle invitation, scoped consent, explicit excerpts and separate CLI sessions across rooms', async t => {
  const { room, root, member, bot, calls, create, send, message, detail } = await setup(t);
  const second = await create();
  const [other] = team.listChildThreads(second.id);
  assert.equal(calls.length, 0);
  assert.equal(detail().target.workdir, '/srv/remote');
  assert.throws(() => team.setRoomLeader(room.id, { botPresetId: bot.id }), /本地/);
  assert.throws(() => team.sendThreadMessage(other.id, message()), /变化/);
  const source = team.appendThreadEvent(room.id, { kind: 'agent_turn', content: '隐私 开放片段 内部', resolved: true });
  const foreign = team.appendThreadEvent(second.id, { kind: 'agent_turn', content: '开放片段', resolved: true });
  for (const patch of [
    { images: [{}] }, { referencedFiles: [{ path: 'file' }] }, { readOnly: true }, { fileAccess: 'read-only' },
    { cliMemory: {} }, { from: { answerEventId: source.id } }, { contextAnswerIds: [foreign.id] },
    { remoteExcerpts: [{ answerEventId: foreign.id, text: '开放片段' }] },
    { remoteExcerpts: [{ answerEventId: source.id, text: '篡改' }] },
  ]) assert.throws(() => send({ ...message(), ...patch }));
  assert.equal(calls.length, 0);
  const first = { ...message(), remoteExcerpts: [{ answerEventId: source.id, text: '开放片段' }] };
  const result = send(first);
  assert.equal(result.event.id, send(first).event.id);
  await wait();
  assert.equal(detail().confirmed, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].command, /只发送此指令/);
  assert.match(calls[0].command, /开放片段/);
  assert.doesNotMatch(calls[0].command, /PRIVATE_|隐私|内部|resume/);
  assert.ok(!calls[0].command.includes(root));
  const session = team.getThread(member.id).engineSessionId;
  assert.ok(session);
  assert.deepEqual(team.listThreadEvents(other.id), []);
  team.sendThreadMessage(other.id, { ...message(), remoteVersion: memberDetail(other).target.version, content: '另一间' });
  await wait();
  assert.ok(!calls[1].command.includes(session));
  send(message('again', '继续'));
  await wait();
  assert.ok(calls[2].command.includes(session));
  assert.equal(team.getThread(room.id).worktreeId, '');
  assert.equal(team.getThread(member.id).worktreeId, '');
  assert.deepEqual(fs.readdirSync(root), []);
  assert.throws(() => team.resolveThreadExecutionCwd(member), /远程/);
});

test('deleted host, directory, fingerprint and role edits block stale approvals and rebind starts fresh', async t => {
  const { host, member, state, bot, calls, send, message, detail } = await setup(t);
  send();
  await wait();
  const stale = message('stale');
  for (const changed of [null, { ...host, defaultWorkdir: '' }, { ...host, defaultWorkdir: '/moved' },
    { ...host, hostKeyFingerprint: 'unexpected' }, { ...host, lastStatus: 'fingerprint_mismatch' }]) {
    state.host = changed;
    assert.ok(detail().issue);
    assert.throws(() => send(stale));
  }
  state.host = host;
  team.saveTeamBot({ ...bot, instructions: '新指令' });
  assert.throws(() => send(stale));
  const candidate = detail().candidate;
  host.defaultWorkdir = '/new';
  assert.throws(() => team.rebindRemoteMember(member.id, candidate.version));
  team.rebindRemoteMember(member.id, detail().candidate.version);
  assert.equal(team.getThread(member.id).engineSessionId, '');
  assert.throws(() => send(stale));
  assert.equal(calls.length, 1);
  send(message('fresh'));
  await wait();
  assert.doesNotMatch(calls[1].command, /resume/);
  assert.match(calls[1].command, /新指令/);
  assert.deepEqual(team.listThreadEvents(member.id).filter(e => e.kind === 'agent_turn').map(e => e.payload.remote.workdir),
    ['/srv/remote', '/new']);
});

test('startup reconciles only the reserved attempt and incomplete output can be reread without relaunch', async t => {
  const { root, room, member, calls, state, send, message, detail } = await setup(t);
  state.result = 'start_unknown';
  send();
  await wait();
  assert.equal(detail().pending.state, 'start_unknown');
  assert.throws(() => send(message('duplicate')), /重复/);
  assert.throws(() => team.dispatchThread(member.id), /核实/);
  assert.throws(() => team.removeRoomMember(room.id, member.id), /核实/);
  const pending = pendingAttempt(member.id);
  assert.throws(() => team.deleteThreadRound(member.id, { answerEventId: pending.answerEventId }), /待确认/);
  closeStudioDatabase();
  state.result = 'exited';
  state.truncated = true;
  team.recoverTeamThreadsOnStartup();
  await wait();
  assert.equal(detail().pending.state, 'output_incomplete');
  assert.throws(() => team.removeRoomMember(room.id, member.id), /核实/);
  assert.throws(() => getStudioDatabase().removeWorkspace(root), /远程派发待确认/);
  assert.equal(detail().pending.requestKey, pending.requestKey);
  state.truncated = false;
  team.checkRemoteTurn(member.id, pending.answerEventId);
  team.checkRemoteTurn(member.id, pending.answerEventId);
  await wait();
  assert.equal(calls.length, 1);
  assert.equal(team.getThreadEvent(pending.answerEventId).content, '远端结论');
  assert.equal(detail().pending, undefined);
  assert.throws(() => team.checkRemoteTurn(member.id, pending.answerEventId), /结束/);
});

test('a fresh remote invitation never resumes the removed session or reuses its consent', async t => {
  const { room, member, bot, calls, send, message } = await setup(t);
  const stale = message('stale');
  send();
  await wait();
  const history = team.listThreadEvents(member.id);
  team.removeRoomMember(room.id, member.id);
  assert.throws(() => send(stale), /已从工作空间移除/);
  assert.throws(() => team.checkRemoteTurn(member.id, history.at(-1).id), /已从工作空间移除/);
  const [fresh] = team.addRoomMembers(room.id, [{ botPresetId: bot.id }]);
  assert.notEqual(fresh.id, member.id);
  assert.equal(fresh.engineSessionId, '');
  assert.equal(memberDetail(fresh).confirmed, false);
  assert.throws(() => team.sendThreadMessage(fresh.id, stale), /变化/);
  assert.deepEqual(team.listThreadEvents(member.id), history);
  assert.equal(calls.length, 1);
});

test('discarding output requires the same confirmed exit and never relaunches a remote command', async t => {
  const { member, state, send, message, calls, detail } = await setup(t);
  state.result = 'start_unknown';
  send();
  await wait();
  const { answerEventId, requestKey } = detail().pending;
  assert.throws(() => team.checkRemoteTurn(member.id, answerEventId, true), /确认退出/);
  state.result = 'exited';
  state.truncated = true;
  team.checkRemoteTurn(member.id, answerEventId);
  await wait();
  assert.equal(detail().pending.state, 'output_incomplete');
  const record = hosts.getPlacement(requestKey);
  for (const patch of [{ state: 'running' }, { workdir: '/elsewhere' }, { hostRevision: 2 }]) {
    const original = { ...record };
    Object.assign(record, patch);
    assert.throws(() => team.checkRemoteTurn(member.id, answerEventId, true), /确认退出/);
    Object.assign(record, original);
  }
  team.checkRemoteTurn(member.id, answerEventId, true);
  await wait();
  assert.equal(detail().pending, undefined);
  assert.equal(calls.length, 1);
  const old = team.getThreadEvent(answerEventId);
  assert.equal(old.payload.remote.state, 'failed');
  assert.match(old.content, /已放弃读取/);
  assert.throws(() => team.checkRemoteTurn(member.id, answerEventId, true), /结束/);
  state.truncated = false;
  send(message('next'));
  await wait();
  assert.equal(calls.length, 2);
  assert.doesNotMatch(calls[1].command, /resume/);
});

test('a failed local receipt commit keeps the original request recoverable without relaunch', async t => {
  const { member, calls, send, detail } = await setup(t);
  const { db } = getStudioDatabase();
  db.exec(`CREATE TEMP TRIGGER reject_remote_receipt BEFORE UPDATE OF finished_at ON weave_team_remote_attempts
    BEGIN SELECT RAISE(ABORT, 'fixture: receipt write failed'); END`);
  send();
  await wait();
  db.exec('DROP TRIGGER reject_remote_receipt');
  const original = detail().pending;
  assert.equal(original.state, 'start_unknown');
  assert.equal(team.getThreadEvent(original.answerEventId).payload.streaming, false);
  team.checkRemoteTurn(member.id, original.answerEventId);
  await wait();
  assert.equal(detail().pending, undefined);
  assert.equal(team.getThreadEvent(original.answerEventId).content, '远端结论');
  assert.equal(calls.length, 1);
});

test('an unconfirmed stop targets only the original attempt and an explicit retry uses a new key', async t => {
  const { member, state, send, calls, message, detail } = await setup(t);
  state.result = 'running';
  state.stop = 'stop_unknown';
  send();
  await new Promise(resolve => setImmediate(resolve));
  const pending = detail().pending;
  await assert.rejects(team.stopThread(member.id, { answerEventId: 'wrong' }), /结束/);
  await team.stopThread(member.id, { answerEventId: pending.answerEventId });
  assert.equal(state.stopped, pending.requestKey);
  assert.equal(detail().pending.state, 'stop_unknown');
  assert.throws(() => send(message('second')));
  state.result = 'stopped';
  team.checkRemoteTurn(member.id, pending.answerEventId);
  await wait();
  assert.ok(team.getThreadEvent(pending.answerEventId).payload.stopped);
  state.result = 'not_sent';
  send(message('manual'));
  await wait();
  assert.equal(team.listThreadEvents(member.id).at(-1).payload.remote.state, 'not_sent');
  state.result = 'exited';
  send(message('fixed'));
  await wait();
  assert.equal(calls.length, 3);
  assert.equal(team.listThreadEvents(member.id).at(-1).payload.remote.attempt, 3);
});

test('an unresolved private dispatch leaves the manager and an independent local assignment usable', async t => {
  const { room, member, state, calls, send, detail } = await setup(t);
  state.result = 'start_unknown';
  send();
  await wait();
  const original = detail().pending;
  const localCalls = [];
  team.setThreadExecutorForTest(async ({ thread, prompt }) => {
    localCalls.push({ id: thread.id, prompt });
    return { status: 'completed', summary: '本机结论' };
  });
  team.sendThreadMessage(room.id, { content: '本机进展', launchMode: 'direct' });
  await wait();
  const local = team.saveTeamBot({ name: '独立本机任务', engineId: 'codex', defaultIsolation: 'workspace' });
  const proposal = team.editRoomPlan(room.id);
  team.approveThreadPlan(room.id, proposal.id, { autoAdvance: false,
    nodesOverride: [{ key: 'review', title: '独立检查', writePaths: [], botPresetId: local.id }] });
  await wait();
  assert.equal(localCalls[0].id, room.id);
  assert.equal(localCalls[1].id, board.roomBoard(room.id).tasks[0].memberId);
  for (const { prompt } of localCalls) assert.doesNotMatch(prompt, /PRIVATE_|请调查|只发送此指令/);
  assert.equal(detail().pending.requestKey, original.requestKey);
  state.result = 'exited';
  team.checkRemoteTurn(member.id, original.answerEventId);
  await wait();
  assert.equal(calls.length, 1);
});

test('remote text handoff is opt-in, isolated from private chat and unblocks a local consumer only on confirmed output', async t => {
  const { room, member, bot, calls, state, detail, send, message } = await setup(t);
  send(message('private', 'PRIVATE_DIRECT'));
  await wait();
  const privateAnswer = team.listThreadEvents(member.id).at(-1);
  const session = team.getThread(member.id).engineSessionId;
  const local = team.saveTeamBot({ name: '本机下游', engineId: 'codex', defaultIsolation: 'workspace' });
  const localCalls = [];
  team.setThreadExecutorForTest(async ({ prompt }) => {
    localCalls.push(prompt);
    return { status: 'completed', summary: '本机结论' };
  });
  const proposal = team.editRoomPlan(room.id);
  const target = detail().target;
  const text = '请核对\n\n核对文本\n\n验收条件\n给出结论\n\n请用文字交接结论，文件留在远程主机。';
  const remoteText = { memberId: member.id, version: target.version };
  const task = { key: 'remote', title: '请核对', description: '核对文本', acceptanceCriteria: '给出结论', botPresetId: bot.id, remoteText };
  const consent = { ...remoteText, key: task.key, text };
  const next = { key: 'local', title: '本地整理', botPresetId: local.id, writePaths: [], dependsOnKeys: ['remote'] };
  const approve = (patch = {}, remoteTextConsents = [consent]) => team.approveThreadPlan(room.id, proposal.id,
    { nodesOverride: [{ ...task, ...patch }, next], autoAdvance: false, remoteTextConsents });
  assert.throws(() => approve({}, []), /授权/);
  for (const patch of [{ writePaths: [] }, { writePaths: ['file'] }, { isolation: 'workspace' }, { isolation: 'worktree' },
    { autoMerge: true }, { fileAccess: 'read-only' }, { title: '超出确认范围' }, { inputKeys: ['external'] }]) {
    assert.throws(() => approve(patch), /远程|前置/);
  }
  assert.equal(calls.length, 1);
  state.result = 'start_unknown';
  approve();
  await wait();
  assert.equal(calls.length, 2);
  assert.ok(calls[1].command.includes(text));
  assert.ok(!calls[1].command.includes(session));
  assert.doesNotMatch(calls[1].command, /PRIVATE_/);
  assert.deepEqual(localCalls, []);
  assert.equal(board.roomBoard(room.id).tasks[1].status, 'queued');
  assert.throws(() => send(message('steer')), /分工/);
  state.result = 'exited';
  team.checkRemoteTurn(member.id, detail().pending.answerEventId);
  await wait();
  assert.equal(team.getThread(member.id).engineSessionId, session);
  const results = board.roomPlanResults(room.id, proposal.id);
  assert.equal(results[0].producerThreadId, member.id);
  assert.equal(results[0].summary, '远端结论');
  assert.deepEqual(results[0].artifacts, []);
  const [source, consumer] = board.roomBoard(room.id).tasks;
  assert.deepEqual(results[0].remoteSource, { planId: proposal.id, answerEventId: source.answerId,
    hostName: target.hostName, workdir: target.workdir, attempt: 2 });
  assert.equal(localCalls.length, 1, team.getThread(consumer.memberId).lastError || consumer.status);
  assert.match(localCalls[0], /远端结论/);
  assert.doesNotMatch(localCalls[0], /PRIVATE_DIRECT/);
  assert.equal(calls.length, 2);
  const continued = send(message('continue', '继续私聊'));
  assert.equal(continued.event.payload.parentAnswerEventId, privateAnswer.id);
  await wait();
  assert.ok(calls[2].command.includes(session));
});

test('discarding the output of a remote assignment blocks the card and keeps dependent tasks queued', async t => {
  const { room, member, bot, calls, state, detail } = await setup(t);
  const proposal = team.editRoomPlan(room.id);
  const remoteText = { memberId: member.id, version: detail().target.version };
  const node = { key: 'report', title: '核对结论', botPresetId: bot.id, remoteText };
  const local = team.saveTeamBot({ name: '等待交接', engineId: 'codex', defaultIsolation: 'workspace' });
  const consumer = { key: 'local', title: '本机整理', botPresetId: local.id, writePaths: [], dependsOnKeys: [node.key] };
  let starts = 0;
  team.setThreadExecutorForTest(async () => {
    starts++;
    return { status: 'completed', summary: '不应执行' };
  });
  state.truncated = true;
  team.approveThreadPlan(room.id, proposal.id, { nodesOverride: [node, consumer], autoAdvance: false,
    remoteTextConsents: [{ ...remoteText, key: node.key, text: '核对结论\n\n请用文字交接结论，文件留在远程主机。' }] });
  await wait();
  const { answerEventId } = detail().pending;
  team.checkRemoteTurn(member.id, answerEventId, true);
  await wait();
  assert.equal(detail().pending, undefined);
  assert.equal(team.getThreadEvent(answerEventId).payload.remote.state, 'failed');
  assert.deepEqual(board.roomBoard(room.id).tasks.map(card => card.status), ['blocked', 'queued']);
  assert.equal(starts, 0);
  assert.equal(calls.length, 1);
});

test('retry of a failed text handoff preserves the old answer and only retries the same approved card', async t => {
  const { room, member, bot, calls, state, detail } = await setup(t);
  const proposal = team.editRoomPlan(room.id);
  const remoteText = { memberId: member.id, version: detail().target.version };
  const node = { key: 'report', title: '核对结论', botPresetId: bot.id, remoteText };
  state.result = 'failed';
  team.approveThreadPlan(room.id, proposal.id, { nodesOverride: [node], autoAdvance: false,
    remoteTextConsents: [{ ...remoteText, key: node.key, text: '核对结论\n\n请用文字交接结论，文件留在远程主机。' }] });
  await wait();
  const [card] = board.roomBoard(room.id).tasks;
  assert.equal(card.status, 'blocked');
  assert.throws(() => team.dispatchThread(member.id, { expectedRoomTaskId: 'another' }));
  assert.equal(calls.length, 1);
  state.result = 'exited';
  team.dispatchThread(member.id, { expectedRoomTaskId: card.id });
  await wait();
  assert.equal(calls.length, 2);
  assert.equal(team.getThreadEvent(card.answerId).payload.remote.state, 'failed');
  assert.equal(board.roomPlanResults(room.id, proposal.id)[0].remoteSource.attempt, 2);
});
