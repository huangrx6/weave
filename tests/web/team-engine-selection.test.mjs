import assert from 'node:assert/strict';
import test from 'node:test';
import {
  filterRoomChoices, groupInvitation, invitationChoices, roomChoices, updateInvitation,
} from '../../web/src/features/team/room-choices.ts';
import {
  canSelectBot, preferredEngineId, readyTeamEngines,
} from '../../web/src/features/team/engine-selection.ts';

const engines = [
  { id: 'pi-studio', group: 'builtin', available: true },
  { id: 'custom-cli', group: 'custom', available: true, locationSupport: ['local'] },
  { id: 'gemini-cli', available: false, locationSupport: ['local', 'remote_ssh'] },
  { id: 'opencode', available: true },
  { id: 'claude-code', available: true },
  { id: 'codex', available: true },
];
const disabled = { engines: { 'claude-code': { enabled: false } } };

test('automatic selection prefers a ready local CLI and limits planning to read-only leads', () => {
  const ready = readyTeamEngines(engines, disabled);
  assert.deepEqual(ready.map(engine => engine.id), ['pi-studio', 'opencode', 'codex']);
  assert.equal(preferredEngineId(ready), 'opencode');
  assert.equal(preferredEngineId(ready, '', true), 'codex');
  assert.equal(preferredEngineId(ready, 'pi-studio'), 'pi-studio');
  assert.equal(preferredEngineId(ready, 'codex'), 'codex');
  assert.equal(preferredEngineId(ready.slice(0, 2), '', true), 'pi-studio');
  assert.equal(preferredEngineId([]), '');
});

test('missing, disabled or incompatible explicit defaults require a new choice', () => {
  const ready = readyTeamEngines(engines, disabled);
  for (const id of ['custom-acp', 'claude-code', 'gemini-cli', 'custom-cli']) {
    assert.equal(preferredEngineId(ready, id), '');
  }
  assert.equal(preferredEngineId(ready, 'opencode', true), '');
});

test('local custom roles require a command and remote roles use remote capability, not local presence', () => {
  assert.equal(canSelectBot({ engineId: 'custom-acp', executionHostId: 'host' }, engines), false);
  assert.equal(canSelectBot({ engineId: 'custom-cli' }, engines), false);
  assert.equal(canSelectBot({ engineId: 'custom-cli', customEngine: { binaryPath: '   ' } }, engines), false);
  assert.equal(canSelectBot({ engineId: 'pi-studio', executionHostId: 'host' }, engines), false);
  assert.equal(canSelectBot({ engineId: 'custom-cli', customEngine: { binaryPath: 'worker' } }, engines), true);
  assert.equal(canSelectBot({ engineId: 'gemini-cli' }, engines), false);
  assert.equal(canSelectBot({ engineId: 'gemini-cli', executionHostId: 'host' }, engines), true);
  assert.equal(canSelectBot({ engineId: 'claude-code' }, engines, disabled), false);
});

test('a workspace offers only local configured roles, never forwarding custom command data', () => {
  const options = roomChoices([
    { id: 'worker', name: '研发', engineId: 'custom-cli', customEngine: { binaryPath: 'worker', args: ['--worker'] } },
    { id: 'unset', name: '未绑定', engineId: 'custom-cli' },
    { id: 'remote', name: '远端', engineId: 'gemini-cli', executionHostId: 'other' },
    { id: 'disabled', name: '禁用', engineId: 'claude-code' },
  ], engines, disabled);
  assert.deepEqual(options.map(o => o.input), [
    { botPresetId: 'worker', engineId: 'custom-cli' },
  ]);
});

test('inviting a member and picking one for a task agree on shared worktree, role and inherited model', () => {
  const leader = { engineId: 'codex', model: 'fast', botPresetId: '', isolation: 'workspace' };
  const bots = [{ id: 'dev', name: '研发', engineId: 'codex' }, { id: 'test', name: '测试', engineId: 'codex', engineModel: 'fast' }];
  const options = members => roomChoices(bots, engines, disabled, leader, members)
    .filter(o => o.joined).map(o => o.value);
  assert.deepEqual(options([]), []);
  assert.deepEqual(options([{ ...leader, model: '' }, { ...leader, isolation: 'worktree' }]), []);
  assert.deepEqual(options([{ ...leader, botPresetId: 'dev' }, { ...leader, botPresetId: 'test' }]), ['bot:test']);
  assert.deepEqual(options([{ ...leader, botPresetId: 'dev', model: '' }, { ...leader }]), ['bot:dev']);
});

test('assignment only promises to reuse a member with the selected working tree mode', () => {
  const member = { botPresetId: 'dev', model: '', engineId: 'codex', isolation: 'worktree' };
  const options = mode => roomChoices([{ id: 'dev', engineId: 'codex' }], engines, disabled, undefined, [member], mode)[0];
  assert.equal(options('workspace').joined, false);
  assert.equal(options('worktree').joined, true);
});

test('picker removes repeated entries but preserves different agents using the same engine and name', () => {
  const bot = { id: 'dev', name: '研发', engineId: 'codex', engineModel: 'fast' };
  const options = roomChoices([bot, bot, { ...bot, id: 'dev2' }, { ...bot, id: '' }],
    [...engines, ...engines], disabled);
  assert.deepEqual(options.map(o => o.value), ['bot:dev', 'bot:dev2']);
  const members = [{ botPresetId: 'dev2', engineId: 'opencode', isolation: 'worktree' }];
  assert.deepEqual(invitationChoices(options, members, 'dev').map(o => [o.value, o.joined]), [['bot:dev2', true]]);
});

test('filtered bulk invitations preserve other selections, skip joined roles and never include the lead', () => {
  const lead = { botPresetId: 'lead', engineId: 'codex', model: 'fast' };
  const bots = ['lead', 'joined', 'ui', 'ui2', 'qa'].map(id => ({
    id, engineId: 'codex', name: id, title: id.startsWith('ui') ? '界面检查' : '计划', engineModel: 'fast',
  }));
  const choices = invitationChoices(roomChoices(bots, engines, disabled, lead),
    [{ ...lead, botPresetId: 'joined', isolation: 'workspace' }], lead.botPresetId);
  const metadata = { codex: { shortName: 'Codex' } };
  const filtered = filterRoomChoices(choices, '  Ｃｏｄｅｘ 界面 FAST ', metadata);
  assert.deepEqual(filtered.map(item => item.bot.id), ['ui', 'ui2']);
  assert.deepEqual(filterRoomChoices(choices, '不匹配', metadata), []);
  const initial = updateInvitation(new Set(), [choices[0], choices[3]], true);
  assert.deepEqual([...initial], [choices[3].binding]);
  const group = groupInvitation(filtered, initial);
  assert.equal(group.all, false);
  const next = updateInvitation(initial, group.available, true);
  assert.equal(initial.size, 1);
  assert.equal(next.size, 3);
  const everyone = groupInvitation(choices, next);
  assert.equal(everyone.all, true);
  assert.deepEqual(everyone.available.map(item => item.bot.id), ['ui', 'ui2', 'qa']);
  assert.deepEqual(updateInvitation(next, filtered, false), initial);
  assert.deepEqual(updateInvitation(next, everyone.available, false), new Set());
});

test('picked invitations do not silently switch models when the preset or lead changes', () => {
  const options = model => roomChoices([{ id: 'dev', name: '研发', engineId: 'codex', engineModel: model }],
    engines, disabled, { engineId: 'codex', model }).filter(o => o.engineId === 'codex');
  const initial = options('fast');
  const checked = updateInvitation(new Set(), initial, true);
  assert.equal(checked.size, 1);
  assert.deepEqual(options('large').filter(o => checked.has(o.binding)), []);
});

test('explicitly signed out local engines are skipped without affecting remote accounts or unknown status', () => {
  const list = [{ id: 'codex', available: true, authStatus: 'unconfigured', locationSupport: ['remote_ssh'] },
    { id: 'opencode', available: true, authStatus: 'unknown' }];
  assert.equal(preferredEngineId(readyTeamEngines(list)), 'opencode');
  assert.equal(preferredEngineId(readyTeamEngines(list), 'codex'), '');
  assert.equal(canSelectBot({ engineId: 'codex' }, list), false);
  assert.equal(canSelectBot({ engineId: 'codex', executionHostId: 'server' }, list), true);
});
