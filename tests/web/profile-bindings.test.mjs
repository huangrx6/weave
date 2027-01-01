import test from 'node:test';
import assert from 'node:assert/strict';
import { profileBindingLabel, profileBindingNotice, profileBindings } from '../../web/src/shared/settings/profile-bindings.ts';
import { formatSourceKind } from '../../web/src/features/usage/request-events-presentation.ts';

const snapshot = { mainProfileId: 'work', activeMainProfileId: 'work', temporaryProfileId: 'chat', roomProfileId: 'room', workspaceProfileId: '', profiles: [] };
const project = { label: '当前项目', name: 'demo', cwd: '/demo' };

test('space defaults do not imply a separate project selection', () => {
  assert.equal(profileBindingLabel(snapshot, 'work'), '项目默认');
  assert.equal(profileBindingLabel(snapshot, 'chat'), '聊天默认');
  assert.equal(profileBindingLabel(snapshot, 'room'), '房间默认');
  assert.equal(profileBindingLabel(snapshot, 'other'), '');
  const fixed = { ...snapshot, workspaceProfileId: 'work' };
  assert.equal(profileBindingLabel(fixed, 'work'), '项目默认');
  assert.equal(profileBindingLabel({ ...fixed, temporaryProfileId: 'work', roomProfileId: 'work' }, 'work'), '项目默认 · 聊天默认 · 房间默认');
});

test('prompt defaults and project overrides use the same scopes as tools and permissions', () => {
  const harness = { globalProfileId: 'work', activeProfileId: 'local', workspaceProfileId: 'local',
    temporaryProfileId: 'studio-temporary', roomProfileId: 'studio-room', profiles: [] };
  assert.deepEqual(profileBindings(harness), { global: 'work', workspace: 'local', temporary: 'studio-temporary', room: 'studio-room' });
  assert.equal(profileBindingLabel(harness, 'local'), '');
  assert.equal(profileBindingLabel({ ...harness, temporaryProfileId: 'custom' }, 'custom'), '聊天默认');
});

test('binding notices distinguish project-only changes and agree with call history', () => {
  assert.equal(formatSourceKind('conversation'), '项目空间');
  assert.equal(formatSourceKind('temporary'), '聊天空间');
  assert.match(profileBindingNotice('global', project), /项目空间/);
  assert.match(profileBindingNotice('temporary', project), /聊天空间/);
  assert.match(profileBindingNotice('room', project), /房间/);
  assert.match(profileBindingNotice('workspace', project), /当前项目/);
  assert.match(profileBindingNotice('inherit', project), /改用项目空间的默认方案/);
});
