'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const hosts = require('../../electron/main/domains/remote-hosts/index.cjs');
const { listExecutionHosts } = require('../../electron/main/domains/team/engines/discovery.cjs');

test('团队主机预览只读取已登记的目录与信任状态，不探测主机或导出认证信息', t => {
  const host = { host: 'qa.invalid', hostKeyFingerprint: 'fingerprint', hostRevision: 1, privateKeyPath: 'sensitive', lastStatus: 'reachable' };
  t.mock.method(hosts, 'listHosts', () => [
    { ...host, id: 'a', defaultWorkdir: '/explicit' }, { ...host, id: 'b' }, { ...host, id: 'c' },
    { ...host, id: 'd', lastStatus: 'fingerprint_mismatch' }, { ...host, id: 'e', hostKeyFingerprint: '' },
    { ...host, id: 'f', jumpHostId: 'd' }, { ...host, id: 'g', jumpHostId: 'a' }, { ...host, id: 'h', hostRevision: 0 },
  ]);
  t.mock.method(hosts, 'listWorkspaces', () => ['a', 'b', 'c', 'c'].map((hostId, i) => ({ hostId, remotePath: '/ws-' + i })));
  const probe = t.mock.method(hosts, 'probeHost', () => assert.fail('unexpected probe'));
  const [local, ...rows] = listExecutionHosts();
  assert.equal(local.id, 'local');
  assert.deepEqual(rows.map(item => [item.id, item.trusted, item.defaultWorkdir]), [
    ['a', true, '/explicit'], ['b', true, '/ws-1'], ['c', true, ''], ['d', false, ''], ['e', false, ''],
    ['f', false, ''], ['g', true, ''], ['h', false, ''],
  ]);
  assert.equal(rows[3].status, 'fingerprint_mismatch');
  assert.ok(rows.every(item => !('hostKeyFingerprint' in item || 'privateKeyPath' in item)));
  assert.equal(probe.mock.callCount(), 0);
});
