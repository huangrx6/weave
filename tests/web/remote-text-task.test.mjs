import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPlan } from '../../web/src/features/team/plan-editor.ts';
import { remoteTaskOptions, selectTextTask, textTaskConsent } from '../../web/src/features/team/remote-text-task.ts';

test('ordinary assignments stay local, text handoff previews exactly the authorized fields', () => {
  const bot = { id: 'a', name: '检查员', engineId: 'codex', executionHostId: 'host' };
  const target = { hostName: '测试机', version: 'bound', workdir: '/srv', model: 'test', engineId: 'codex', instructions: '逐项说明' };
  const member = { id: 'm', title: '检查员', botPresetId: 'a', remote: { target } };
  const task = { key: 'test', title: '检查', description: '请核对', acceptanceCriteria: '给出结论', botPresetId: 'a' };
  assert.match(checkPlan([task], [bot]).error, /本地成员/);
  const remote = { ...task, ...selectTextTask(member) };
  const plan = checkPlan([remote], [bot]);
  assert.equal(plan.error, '');
  assert.equal(plan.normalized[0].isolation, undefined);
  for (const patch of [{ writePaths: [] }, { writePaths: ['file'] }, { isolation: 'worktree' }, { inputKeys: ['secret'] }]) {
    assert.ok(checkPlan([{ ...remote, ...patch }], [bot]).error);
  }
  const { preview, consent } = textTaskConsent(remote, [member]);
  assert.ok(preview.includes('逐项说明') && preview.includes('测试机') && preview.includes('/srv'));
  assert.equal(consent.text, '检查\n\n请核对\n\n验收条件\n给出结论\n\n请用文字交接结论，文件留在远程主机。');
  assert.ok(preview.includes(consent.text));
  member.remote.pending = {};
  assert.equal(textTaskConsent(remote, [member]), undefined);
  assert.equal(remoteTaskOptions([member])[0].disabled, true);
  delete member.remote.pending;
  target.version = 'new';
  assert.equal(textTaskConsent(remote, [member]), undefined);
});
