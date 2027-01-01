'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { createRemoteHostStore } = require('../../electron/main/domains/remote-hosts/host-store.cjs');
const { createRemoteHostsService } = require('../../electron/main/domains/remote-hosts/index.cjs');
const { execBounded } = require('../../electron/main/domains/remote-hosts/ssh-client.cjs');
const { resolveRemoteTarget, executeRemoteHostTask } = require('../../electron/main/domains/team/engines/adapters/remote-adapter.cjs');

// Exercise the real SQLite placement store and main-process host boundary.
// Every SSH operation terminates in an in-memory fixture, never a real host.
async function setup(t, { withJump = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-remote-member-'));
  const database = createStudioDatabase(path.join(dir, 'studio.db'));
  t.after(() => {
    database.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const store = createRemoteHostStore({ database });
  const jump = withJump && await store.saveHost({ name: '跳板', host: 'jump.invalid', username: 'tester', authMethod: 'agent' });
  if (jump) store.trustFingerprint(jump.id, { algorithm: 'ssh-ed25519', fingerprint: 'jump-trusted' });
  const host = await store.saveHost({
    name: '模拟主机', host: 'host.invalid', username: 'tester', authMethod: 'agent', defaultWorkdir: '/work',
    jumpHostId: jump?.id,
  });
  store.trustFingerprint(host.id, { algorithm: 'ssh-ed25519', fingerprint: 'trusted' });
  const state = { starts: 0, stops: 0, reads: 0, connects: 0, alive: false, owners: new Set() };
  const ok = stdout => ({ stdout, code: 0 });
  const boot = '__PI_BOOT__=boot-id\n';
  const receipt = () => '__PI_META__=' + JSON.stringify(state.meta) + '\n';
  const options = {
    database, store,
    async connectFn() {
      state.connects++;
      if (state.disconnected) throw new Error('internal-auth-failure');
      return { client: {}, dispose() {} };
    },
    async execFn(_client, command, limits) {
      if (command.includes('__PI_OWNER_RESULT__=')) {
        state.owners.add(command.match(/"homeInstanceId":"([^"]+)"/)?.[1]);
        return ok('__PI_OWNER_RESULT__=existing\n__PI_OWNER_GEN__=1\n');
      }
      if (command.includes('__PI_BEHIND__=')) {
        await state.preflight?.();
        return ok(state.noDirectory ? '__PI_WORKDIR_INVALID__=1\n' : '__PI_BEHIND__=0\n');
      }
      if (command.includes('__PI_SLOT_EXISTS__=')) {
        state.starts++;
        // Read the WAL-first reservation at the exact point the wrapper is sent.
        const row = database.db.prepare('SELECT * FROM weave_remote_placements WHERE request_key=?').get(state.requestKey);
        state.beforeCommand = row.state;
        state.meta = {
          requestKey: row.request_key, ownerGeneration: row.owner_generation,
          hostBootId: row.host_boot_id, consumerGeneration: row.consumer_generation,
          launchTokenSha256: row.launch_token_sha256, agentPid: 2401, agentProcStartTime: '312',
        };
        state.afterSend?.();
        if (state.loseStart) throw new Error('private-launch-data ' + command);
        return ok(boot + receipt());
      }
      if (command.includes('__PI_ALIVE_AFTER_TERM__=')) {
        state.stops++;
        state.stopCommand = command;
        if (state.loseStop) throw new Error('private-stop-data ' + command);
        return ok('__PI_ALIVE_AFTER_TERM__=0\n');
      }
      if (command.includes('__PI_AGENT_ALIVE__=')) {
        if (state.offline) return { timedOut: true, stdout: '' };
        return ok(boot + receipt() + (state.alive
          ? '__PI_AGENT_ALIVE__=1\n__PI_AGENT_START__=312\n'
          : '__PI_AGENT_ALIVE__=0\n__PI_STATUS__={"exitCode":0}\n'));
      }
      if (command.includes('cat "$RUN_DIR/stdout.log"')) {
        state.reads++;
        if (state.stream) return execBounded({
          exec(_cmd, _options, callback) {
            const stream = new EventEmitter();
            stream.stderr = new EventEmitter();
            stream.close = () => stream.emit('close', null);
            callback(null, stream);
            state.stream(stream);
          },
        }, command, limits);
        return {
          code: 0, truncated: !!state.partial,
          stdout: [
            state.outputReceipt || state.meta,
            { type: 'thread.started', thread_id: 'same-session' },
            { type: 'item.completed', item: { type: 'agent_message', text: '已完成' } },
          ].map(line => JSON.stringify(line)).join('\n'),
        };
      }
      if (command.includes('__PI_GC__=')) return ok('__PI_GC__=cleaned\n');
      if (command.includes('__PI_BOOT__=')) return ok(boot);
      throw new Error('unexpected fixture request');
    },
  };
  const restart = () => createRemoteHostsService(options);
  let service = restart();
  const bot = { engineId: 'codex', executionHostId: host.id, defaultIsolation: 'workspace' };
  const remote = { ...resolveRemoteTarget(bot, service), requestKey: 'rk_1234abcd1234abcd' };
  const run = (changes = {}, input = {}) => {
    const attempt = { ...remote, ...changes };
    state.requestKey = attempt.requestKey;
    return executeRemoteHostTask({
      task: { seqNo: 1, remote: attempt }, bot, prompt: 'private-message', ...input,
    }, service);
  };
  return {
    service, bot, host, remote, state, run, database, dir, jump,
    reopen() { service = restart(); service.recoverPlacementsOnStartup(); },
  };
}

test('remote target resolves offline, only for an explicit directory, trusted host and streaming CLI', async t => {
  const { service, bot, host, remote, state, run } = await setup(t);
  assert.equal(state.connects, 0);
  assert.equal(remote.hostName, '模拟主机');
  assert.equal(remote.hostRevision, 2);
  assert.equal(remote.workdir, '/work');
  for (const override of [
    { engineId: 'pi-studio' }, { engineId: 'aider' }, { engineLaunchMode: 'terminal' },
    { customEngine: { args: ['--resume', 'other'] } }, { defaultIsolation: 'worktree' },
  ]) {
    assert.throws(() => resolveRemoteTarget({ ...bot, ...override }, service), { remoteState: 'not_sent' });
  }
  for (const input of [
    { userImages: ['hidden'] }, { userFiles: ['hidden'] }, { task: { remote, fileAccess: 'read-only' } },
  ]) await assert.rejects(run({}, input), { remoteState: 'not_sent' });
  await service.saveHost({ ...host, defaultWorkdir: '' });
  assert.throws(() => resolveRemoteTarget(bot, service), /默认工作目录/);
  const ws = service.saveWorkspace({ hostId: host.id, name: '唯一', remotePath: '/solo' });
  assert.equal(resolveRemoteTarget(bot, service).workspaceId, ws.id);
  service.saveWorkspace({ hostId: host.id, name: '其他', remotePath: '/other' });
  assert.throws(() => resolveRemoteTarget(bot, service), /默认工作目录/);
  service.deleteHost(host.id);
  await assert.rejects(run(), /不存在/);
  assert.equal(state.connects, 0);
});

test('authorization and target changes during preflight block execution without a reservation', async t => {
  const { service, state, host, bot, run } = await setup(t);
  await assert.rejects(run({ beforeDispatch() { throw new Error('role revoked'); } }), { remoteState: 'not_sent' });
  state.noDirectory = true;
  await assert.rejects(run(), /目录不存在/);
  state.noDirectory = false;
  state.preflight = () => service.saveHost({ ...host, defaultWorkdir: '/elsewhere' });
  await assert.rejects(run(), { remoteState: 'not_sent' });
  await service.saveHost(host);
  state.preflight = () => service.trustFingerprint(host.id, { algorithm: 'ssh-ed25519', fingerprint: 'changed' });
  await assert.rejects(run(), { remoteState: 'not_sent' });
  assert.equal(state.starts, 0);
  assert.deepEqual(service.listPlacements(), []);
  await assert.rejects(run({ ...resolveRemoteTarget(bot, service), recover: true, requestKey: 'rk_11111111' }),
    { remoteState: 'not_sent' });
});

test('lost startup receipt, restart, duplicate submission and incomplete reread never relaunch the CLI', async t => {
  const { service, host, state, remote, run, reopen } = await setup(t);
  state.loseStart = state.offline = true;
  const duplicate = await Promise.allSettled([run(), run()]);
  assert.deepEqual(duplicate.map(x => x.reason?.remoteState), ['start_unknown', 'start_unknown']);
  assert.equal(state.beforeCommand, 'dispatching');
  assert.equal(state.starts, 1);
  assert.equal(service.getPlacement(remote.requestKey).state, 'start_unknown');
  assert.throws(() => service.deleteHost(host.id), /待确认/);
  assert.doesNotMatch(JSON.stringify(service.listPlacements()), /private-|exec |launchToken/);
  reopen();
  state.offline = false;
  const original = state.meta;
  state.meta = { ...original, launchTokenSha256: 'wrong-receipt' };
  await assert.rejects(run({ recover: true }), { remoteState: 'start_unknown' });
  assert.equal(state.reads, 0);
  state.meta = original;
  state.partial = true;
  await assert.rejects(run({ recover: true }), { remoteState: 'output_incomplete' });
  state.partial = false;
  state.outputReceipt = { ...original, requestKey: 'rk_22222222' };
  await assert.rejects(run({ recover: true }), { remoteState: 'output_incomplete' });
  state.outputReceipt = null;
  const result = await run({ recover: true });
  assert.equal(result.summary, '已完成');
  assert.equal(result.engineSessionId, 'same-session');
  assert.equal((await run()).summary, '已完成');
  assert.equal(state.starts, 1);
  state.loseStart = false;
  await run({ requestKey: 'rk_22222222' });
  assert.equal(state.starts, 2);
  assert.equal(state.owners.size, 1);
});

test('large remote logs stream across split UTF-8 and retain no provisional answer after a disconnect', async t => {
  const { state, run } = await setup(t);
  state.stream = stream => {
    const start = JSON.stringify(state.meta) + '\n' + JSON.stringify({ type: 'thread.started', thread_id: 'session-1' }) + '\r\n';
    const bytes = Buffer.from(start);
    stream.emit('data', bytes.subarray(0, 11));
    stream.emit('data', bytes.subarray(11));
    const row = Buffer.from(JSON.stringify({ type: 'progress', padding: 'x'.repeat(64 * 1024) }) + '\n');
    for (let n = 0; n < 70; n++) stream.emit('data', row);
    const last = Buffer.from(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '最后的结果' } }));
    const offset = last.indexOf('最') + 1;
    stream.emit('data', last.subarray(0, offset));
    stream.emit('data', last.subarray(offset));
    if (state.partial) {
      stream.emit('data', Buffer.from('\n'));
      stream.emit('error', new Error('fixture disconnected'));
    } else stream.emit('close', 0);
  };
  state.partial = true;
  await assert.rejects(run(), { remoteState: 'output_incomplete' });
  state.partial = false;
  const result = await run({ recover: true });
  assert.equal(result.summary, '最后的结果');
  assert.equal(result.engineSessionId, 'session-1');
  assert.equal(state.starts, 1);
  assert.equal(state.reads, 2);
});

test('an oversized single CLI record stays recoverable and does not expose any part of the log', async t => {
  const { state, run } = await setup(t);
  state.stream = stream => {
    stream.emit('data', Buffer.from(JSON.stringify(state.meta) + '\n' + '{"private":"'));
    const data = Buffer.alloc(1024 * 1024, 'x');
    for (let n = 0; n < 16; n++) stream.emit('data', data);
    stream.emit('close', 0);
  };
  await assert.rejects(run(), error => {
    assert.equal(error.remoteState, 'output_incomplete');
    assert.match(error.message, /读取上限/);
    assert.doesNotMatch(error.message, /private/);
    return true;
  });
  state.stream = null;
  assert.equal((await run({ recover: true })).summary, '已完成');
  assert.equal(state.starts, 1);
});

test('an exited placement retains its host and output until the member has read the answer', async t => {
  const { service, host, remote, state, run, database, dir } = await setup(t);
  const { db } = database;
  const previous = 'rk_77777777';
  await run({ requestKey: previous });
  database.upsertWorkspace({ cwd: dir });
  db.prepare(`INSERT INTO weave_team_threads(id, seq_no, workspace, title, created_at, updated_at, execution_host_id)
    VALUES ('room', 1, ?, 'room', 1, 1, 'local'), ('member', 2, ?, 'member', 1, 1, ?)`).run(dir, dir, host.id);
  db.exec(`
    INSERT INTO weave_team_collaboration_rooms(root_thread_id, created_at) VALUES ('room', 1);
    INSERT INTO weave_team_remote_members(member_thread_id, root_thread_id, target_json) VALUES ('member', 'room', '{}');
    INSERT INTO weave_team_thread_events(id, thread_id, kind, created_at)
      VALUES ('question', 'member', 'user_message', 1), ('answer', 'member', 'agent_turn', 2);
  `);
  db.prepare(`INSERT INTO weave_team_remote_attempts(answer_event_id, member_thread_id, user_event_id, request_key, attempt)
    VALUES ('answer', 'member', 'question', ?, 1)`).run(remote.requestKey);
  state.partial = true;
  await assert.rejects(run(), { remoteState: 'output_incomplete' });
  assert.equal(service.getPlacement(remote.requestKey).state, 'exited');
  const connects = state.connects;
  assert.throws(() => service.deleteHost(host.id), /待确认/);
  await assert.rejects(service.saveHost({ ...host, riskTier: 'prod' }), /待确认/);
  assert.match((await service.cleanupPlacementRemoteDir(remote.requestKey)).message, /待确认/);
  assert.equal(state.connects, connects);
  assert.ok((await service.cleanupPlacementRemoteDir(previous)).ok);
  state.partial = false;
  assert.equal((await run({ recover: true })).summary, '已完成');
  db.prepare('UPDATE weave_team_remote_attempts SET finished_at = 3 WHERE request_key = ?').run(remote.requestKey);
  assert.ok((await service.cleanupPlacementRemoteDir(remote.requestKey)).ok);
  assert.equal((await service.saveHost({ ...host, riskTier: 'prod' })).riskTier, 'prod');
  service.deleteHost(host.id);
  assert.equal(service.getHost(host.id), null);
});

test('detach and lost stop receipt keep the original process pending until positive confirmation', async t => {
  const { service, state, remote, run, reopen } = await setup(t);
  const controller = new AbortController();
  state.alive = true;
  state.afterSend = () => controller.abort('detach');
  await assert.rejects(run({}, { signal: controller.signal }), { remoteState: 'start_unknown' });
  assert.equal(state.stops, 0);
  reopen();
  state.loseStop = true;
  await assert.rejects(run({ recover: true, stop: true }), { remoteState: 'stop_unknown' });
  assert.equal(service.getPlacement(remote.requestKey).state, 'stop_unknown');
  assert.doesNotMatch(JSON.stringify(service.listPlacements()), /private-/);
  assert.match(state.stopCommand, /boot-id/);
  assert.match(state.stopCommand, /pi_proc_start 2401.*312/);
  assert.match(state.stopCommand, /kill -TERM 2401/);
  reopen();
  state.offline = true;
  await assert.rejects(run({ recover: true, state: 'stop_unknown' }), { remoteState: 'stop_unknown' });
  state.offline = state.alive = false;
  await assert.rejects(run({ recover: true, state: 'stop_unknown' }), { remoteState: 'stopped' });
  assert.equal(service.getPlacement(remote.requestKey).state, 'stopped');
  assert.equal(state.starts, 1);
  assert.equal(state.stops, 1);
  assert.equal(state.reads, 0);
});

test('in-flight receipts protect the host and its jump host until reconciliation', async t => {
  const { service, state, host, jump, remote, run } = await setup(t, { withJump: true });
  state.offline = true;
  await assert.rejects(run(), { remoteState: 'start_unknown' });
  const connects = state.connects;
  for (const item of [host, jump]) {
    const original = service.getHost(item.id);
    for (const patch of [{ host: 'new.invalid' }, { riskTier: 'prod' }, { username: 'other' }, { password: '' }]) {
      await assert.rejects(service.saveHost({ ...item, ...patch }), /待确认/);
    }
    assert.throws(() => service.trustFingerprint(item.id, { reset: true }), /待确认/);
    assert.throws(() => service.trustFingerprint(item.id, { algorithm: 'ssh-ed25519', fingerprint: 'changed' }), /待确认/);
    const saved = await service.saveHost({ ...item, groupName: '可编辑分组' });
    assert.equal(saved.hostRevision, original.hostRevision);
    assert.equal(saved.hostKeyFingerprint, original.hostKeyFingerprint);
  }
  assert.equal(state.connects, connects);
  state.offline = false;
  assert.equal((await run({ recover: true })).summary, '已完成');
  assert.equal(state.starts, 1);
  assert.equal(service.getPlacement(remote.requestKey).state, 'exited');
  assert.equal((await service.saveHost({ ...jump, riskTier: 'prod' })).riskTier, 'prod');
});

test('unexpected host drift stays pending, without connecting to the new endpoint', async t => {
  const { service, state, host, remote, run, database } = await setup(t);
  state.offline = true;
  await assert.rejects(run(), { remoteState: 'start_unknown' });
  const connects = state.connects;
  database.db.prepare("UPDATE weave_remote_hosts SET host='new.invalid', host_revision=host_revision+1 WHERE id=?").run(host.id);
  await assert.rejects(run({ recover: true }), { remoteState: 'start_unknown' });
  assert.equal((await service.stopPlacement(remote.requestKey)).ok, false);
  assert.equal((await service.reconcilePlacement(remote.requestKey)).ok, false);
  assert.equal(state.connects, connects);
  assert.equal(state.starts, 1);
});

test('an explicit terminal ruling on an old host record settles without connecting to the replacement', async t => {
  const { service, state, host, remote, run, database } = await setup(t);
  state.offline = state.loseStart = true;
  await assert.rejects(run(), { remoteState: 'start_unknown' });
  const connects = state.connects;
  database.db.prepare('UPDATE weave_remote_hosts SET host_revision=host_revision+1 WHERE id=?').run(host.id);
  assert.ok(service.adjudicatePlacement({ requestKey: remote.requestKey, decision: 'confirm_never_started' }).ok);
  await assert.rejects(run({ recover: true }), { remoteState: 'failed' });
  assert.equal(state.connects, connects);
  assert.equal(state.starts, 1);
});

test('a changed fingerprint invalidates the binding even if a provider reuses the revision', async t => {
  const { service, state, run } = await setup(t);
  const lookup = service.getHost;
  service.getHost = id => ({ ...lookup(id), hostKeyFingerprint: 'other-fingerprint' });
  await assert.rejects(run(), { remoteState: 'not_sent' });
  assert.equal(state.connects, 0);
  service.getHost = lookup;
  state.offline = true;
  await assert.rejects(run(), { remoteState: 'start_unknown' });
  service.getHost = id => ({ ...lookup(id), username: 'other-user' });
  const connects = state.connects;
  await assert.rejects(run({ recover: true }), { remoteState: 'start_unknown' });
  assert.equal(state.connects, connects);
});

test('a recovered running process can be stopped through its attached turn', async t => {
  const { state, run, reopen } = await setup(t);
  state.offline = state.alive = state.loseStart = true;
  await assert.rejects(run(), { remoteState: 'start_unknown' });
  reopen();
  state.offline = false;
  let attached = 0;
  const controller = new AbortController();
  await assert.rejects(run({ recover: true, onRunning() { attached++; controller.abort(); } },
    { signal: controller.signal }), { remoteState: 'stopped' });
  assert.equal(attached, 1);
  assert.equal(state.starts, 1);
  assert.equal(state.stops, 1);
});
