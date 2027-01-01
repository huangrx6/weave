import assert from 'node:assert/strict';
import test from 'node:test';
import { conversationTime, groupConversations } from '../../remote/client-ui/conversations.ts';

const reports = Object.freeze({ id: 'reports', workspaceName: 'Alpha', title: '周报' });
const project = Object.freeze({ id: 'project', workspaceName: '', cwd: '/project', title: 'Release notes' });
const release = Object.freeze({ id: 'release', workspaceName: 'Alpha', title: 'Release checklist' });
const untitled = Object.freeze({ id: 'untitled', workspaceName: '', cwd: '', title: '' });
const conversations = Object.freeze([reports, project, release, untitled]);

test('remote lists preserve desktop order within workspaces and use folder or default labels when unnamed', () => {
  const grouped = groupConversations(conversations, '   ');
  assert.deepEqual(grouped, [
    ['Alpha', [reports, release]],
    ['/project', [project]],
    ['默认工作区', [untitled]],
  ]);
  assert.equal(grouped[0][1][1], release);
  assert.deepEqual(groupConversations([], ''), []);
});

test('remote search filters by title or workspace name before determining group order', () => {
  assert.deepEqual(groupConversations(conversations, '  RELEASE '), [
    ['/project', [project]],
    ['Alpha', [release]],
  ]);
  assert.deepEqual(groupConversations(conversations, 'alpHa'), [['Alpha', [reports, release]]]);
  assert.deepEqual(groupConversations(conversations, '周报'), [['Alpha', [reports]]]);
  assert.deepEqual(groupConversations(conversations, 'missing'), []);
});

test('remote timestamps delegate to the platform date format only at seven days', t => {
  const now = Date.UTC(2026, 8, 15);
  t.mock.method(Date, 'now', () => now);
  const minute = 60_000;
  const day = 24 * 60 * minute;
  assert.equal(conversationTime(0, assert.fail), '');
  for (const [age, label] of [
    [-minute, '刚刚'], [minute - 1, '刚刚'], [minute, '1m'], [60 * minute - 1, '59m'],
    [60 * minute, '1h'], [day - 1, '23h'], [day, '1d'], [7 * day - 1, '6d'],
  ]) {
    assert.equal(conversationTime(now - age, assert.fail), label);
  }
  const old = now - 7 * day;
  assert.equal(conversationTime(old, date => date.toISOString()), new Date(old).toISOString());
});
