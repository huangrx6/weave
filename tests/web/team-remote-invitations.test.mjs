import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canSelectBot, executionHostOptions, remoteEngineIssue, remoteHostIssue,
} from '../../web/src/features/team/engine-selection.ts';
import {
  filterRoomChoices, groupInvitation, invitationChoices, roomChoices, roomInvitationRoles, updateInvitation,
} from '../../web/src/features/team/room-choices.ts';

const cli = { id: 'codex', protocol: 'stream-json', supportsChat: true, locationSupport: ['local', 'remote_ssh'], available: false };
const engines = [cli, { id: 'pi-studio', protocol: 'durable', available: true }];
const host = { id: 'ssh1', kind: 'remote_ssh', name: '北区', defaultWorkdir: '/srv/work', trusted: true };
const role = { id: 'worker', name: '核对员', engineId: 'codex', executionHostId: 'ssh1', revision: 1 };
const settings = { engines: { codex: { defaultModel: 'check' } } };
const candidates = (bot = role, hosts = [host]) => roomInvitationRoles([bot], engines, settings, hosts);

test('远端角色可邀请，本机无对应 CLI 也可选，经理与普通分工仍只用本地候选', () => {
  const bots = [{ id: 'lead', name: '项目经理' }, role];
  assert.deepEqual(roomChoices(bots, engines, settings).map(item => item.bot.id), ['lead']);
  const choices = roomInvitationRoles(bots, engines, settings, [host]);
  const [member] = invitationChoices(choices, [], 'lead');
  assert.equal(member.model, 'check');
  assert.deepEqual(member.input, { botPresetId: role.id, engineId: role.engineId });
  assert.deepEqual(member.remote, { hostName: '北区', workdir: host.defaultWorkdir, issue: '' });
  assert.equal(filterRoomChoices(choices, '远程 北区 /srv/work', {})[0].bot.id, role.id);
  assert.equal(invitationChoices(choices, [{ botPresetId: role.id }], 'lead')[0].joined, true);
  assert.equal(invitationChoices(choices, [], 'lead')[0].joined, false);
  assert.deepEqual(roomInvitationRoles([role], engines, { engines: { codex: { enabled: false } } }, [host]), []);
});

test('内置、终端与非流式引擎禁用远程选项，并保留用户选择直到明确改回本机', () => {
  for (const [engine, mode] of [[engines[1]], [cli, 'terminal'], [{ ...cli, protocol: 'pty' }],
    [{ ...cli, supportsChat: false }], [{ ...cli, locationSupport: ['local'] }]]) {
    const reason = remoteEngineIssue(engine, mode);
    assert.ok(reason);
    const options = executionHostOptions([host], host.id, reason);
    assert.equal(options.find(item => item.value === host.id).disabled, true);
    assert.ok(!options.find(item => item.value === 'local').disabled);
    assert.ok(!canSelectBot({ ...role, engineId: engine.id, engineLaunchMode: mode }, [engine]));
  }
  assert.deepEqual(candidates({ ...role, engineLaunchMode: 'terminal' }), []);
  assert.equal(executionHostOptions([], host.id, '')[1].value, host.id);
});

test('无法确认远端目标时，单选和全选均不能加入，角色版本或目录改变后清除旧选择', () => {
  for (const target of [undefined, { ...host, defaultWorkdir: '' }, { ...host, defaultWorkdir: '~/relative' },
    { ...host, trusted: false }, { ...host, status: 'fingerprint_mismatch' }]) {
    const options = candidates(role, target ? [target] : []);
    assert.ok(remoteHostIssue(target));
    assert.equal(options[0].remote.issue, remoteHostIssue(target));
    assert.deepEqual(groupInvitation(options, new Set()).available, []);
    assert.equal(updateInvitation(new Set(), options, true).size, 0);
  }
  assert.ok(candidates({ ...role, defaultIsolation: 'worktree' })[0].remote.issue);
  const checked = updateInvitation(new Set(), candidates(), true);
  for (const [candidate] of [candidates({ ...role, revision: 2 }), candidates(role, [{ ...host, defaultWorkdir: '/other' }]),
    candidates({ ...role, executionHostId: 'ssh2' }, [{ ...host, id: 'ssh2' }])]) {
    assert.ok(!checked.has(candidate.binding));
  }
});
