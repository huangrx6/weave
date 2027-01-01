'use strict';

require('./helpers/isolated-studio-data.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const test = require('node:test');
process.env.HOME = process.env.PI_STUDIO_USER_DATA;

function extension(name, ...names) {
  return { name, tools: names.map(name => ({ name })) };
}

const extensions = [
  extension('coding-tools', 'read', 'write', 'bash'), extension('studio-team', 'team_propose_plan'),
  extension('studio-subagents', 'subagent'), extension('studio-extension:repo', 'repo_skill'),
  extension('studio-mcp:calendar', 'mcp__calendar__get'), extension('studio-mcp:notes', 'mcp__notes__list'),
];
const snapshot = {
  installed: () => extensions,
  tools: () => extensions.flatMap(extension => extension.tools.map(tool => ({ extension, tool }))),
};
const original = Module._load;
let calendarConnected = true;
Module._load = function load(request, parent, main) {
  if (parent?.filename.endsWith('chat-capabilities.cjs') && request === '../mcp/index.cjs') {
    return { mcpSnapshot: () => ({
      servers: [{ name: 'calendar', connected: calendarConnected }, { name: 'notes', connected: true }],
      tools: [{ server: 'calendar', name: 'mcp__calendar__get', readOnlyHint: true },
        { server: 'notes', name: 'mcp__notes__list' }],
    }) };
  }
  if (parent?.filename.endsWith('tool-selection.cjs')) {
    if (request === '../../runtime/durable-runtime.cjs') return { getDurableRuntime: async () => ({ registry: { snapshot: () => snapshot } }) };
    if (request === '../extensions/index.cjs') return {
      runtimeExtensionName: id => 'studio-extension:' + id,
      temporarySafeExtensions: () => [],
      extensionHostSnapshot: () => ({ extensions: extensions.slice(0, 4).map(({ name }) => ({
        id: name === 'studio-extension:repo' ? 'repo' : name,
        scope: name === 'studio-extension:repo' ? 'project' : 'builtin',
        trusted: true, enabled: true, available: true, manifest: { runtimeName: name },
      })) }),
    };
    if (request === '../mcp/index.cjs') return {
      mcpSnapshot: () => ({ tools: extensions.slice(4).map(ext => ({ ...ext.tools[0], enabledOverride: true })) }),
    };
  }
  return original.call(this, request, parent, main);
};
const { profile, selectionFor, restrictPolicy, allowedSkills } = require('../../electron/main/domains/temporary-chat/chat-role.cjs');
const chat = require('../../electron/main/domains/temporary-chat/chat-capabilities.cjs');
Module._load = original;
const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { saveToolProfile, selectToolProfile, deleteToolProfile } = require('../../electron/main/domains/tools/tool-profiles.cjs');
const { savePermissionProfile, getTemporaryHarnessProfile } = require('../../electron/main/core/app-settings.cjs');
const { evaluateTemporaryToolCall, defaultPolicy } = require('../../electron/main/domains/permissions/index.cjs');
const { saveTeamBot } = require('../../electron/main/domains/team/team-store.cjs');
const { saveChatBot } = require('../../electron/main/domains/team/chat-bots.cjs');
const { discoverSkills, skillReferenceId, userSkillsDirectory } = require('../../electron/main/domains/skills/index.cjs');
const { chatDirectory, forgetOwner } = require('../../electron/main/domains/temporary-chat/chat-sessions.cjs');

test.after(closeStudioDatabase);

test('tool selection intersects role and personal profiles, excludes project runtimes, and honors revocation', async () => {
  const names = async bot => (await selectionFor(bot)).tools.map(tool => tool.name);
  const harness = getTemporaryHarnessProfile();
  assert.equal(harness.sections.repositoryDocs, false);
  assert.equal(harness.sections.projectContext, false);
  assert.equal(harness.sections.cwd, false);
  assert.deepEqual(await names(), []);
  const broad = { id: 'personal-test', name: 'Broad', enabled: ['read', 'write', 'subagent', 'team_propose_plan', 'repo_skill'],
    extensionMode: 'all-enabled', mcpMode: 'follow-server' };
  saveToolProfile(broad);
  selectToolProfile({ id: broad.id, cwd: process.env.PI_STUDIO_USER_DATA, scope: 'workspace' });
  assert.deepEqual(await names({ toolProfileId: broad.id }), []);
  selectToolProfile({ id: broad.id, scope: 'temporary' });
  assert.deepEqual(await names(), ['read', 'write', 'mcp__calendar__get', 'mcp__notes__list']);
  const narrow = { id: 'personal-read', name: 'Narrow', enabled: ['read', 'bash'], mcpMode: 'picked', mcpServers: ['calendar'] };
  saveToolProfile(narrow);
  const bot = { toolProfileId: narrow.id };
  assert.deepEqual(await names(bot), ['read', 'mcp__calendar__get']);
  assert.deepEqual(await names({ ...bot, mcpServers: [] }), ['read']);
  const roomNames = async (overrides = {}, recipientIds = ['member'], noTools = false) => {
    const access = chat.accessFor({ recipientIds, noTools, settings: overrides },
      { group: {} }, undefined, new Map([['member', {}]]));
    return (await chat.selectionFor(access)).tools.map(tool => tool.name);
  };
  assert.deepEqual(await roomNames(), ['read']);
  selectToolProfile({ id: broad.id, scope: 'room' });
  assert.deepEqual(await roomNames(), ['read', 'mcp__calendar__get']);
  assert.deepEqual(await roomNames({ mcpDisabled: true }), ['read']);
  assert.deepEqual(await roomNames({ roomReadOnly: false }), []);
  assert.deepEqual(await roomNames({}, ['member', 'another']), []);
  assert.deepEqual(await roomNames({}, ['member'], true), []);
  calendarConnected = false;
  assert.deepEqual(await roomNames(), ['read']);
  calendarConnected = true;
  saveToolProfile({ ...narrow, enabled: [], mcpMode: 'none' });
  assert.deepEqual(await names(bot), []);
  deleteToolProfile({ id: narrow.id });
  await assert.rejects(names(bot), /工具方案已不存在/);
});

test('role permission cannot relax a personal confirmation, even if a role was formerly granted full access', async () => {
  const call = { name: 'read', arguments: { path: 'report.txt' } };
  const base = await evaluateTemporaryToolCall(call, { cwd: chatDirectory(111) });
  assert.deepEqual(base.rememberScopes, ['once']);
  assert.equal(base.decision, 'ask');
  assert.equal((await restrictPolicy(base, call, { permissionProfileId: 'full-access' })).decision, 'ask');
  const allowed = { ...base, decision: 'allow' };
  assert.equal((await restrictPolicy(allowed, call, { permissionProfileId: 'strict-ask' })).decision, 'ask');
  savePermissionProfile({ id: 'role-deny', name: 'Deny', policy: { ...defaultPolicy('full'), tools: { read: 'deny' } } });
  assert.equal((await restrictPolicy(allowed, call, { permissionProfileId: 'role-deny' })).decision, 'deny');
  assert.equal((await restrictPolicy(allowed, call, { permissionProfileId: 'removed' })).decision, 'deny');
  assert.equal((await restrictPolicy({ ...base, decision: 'deny' }, call, { permissionProfileId: 'full-access' })).decision, 'deny');
});

test('shared role uses its identity but never inherits models or notes from a project implicitly', () => {
  const role = saveTeamBot({
    name: '通用助手', avatarId: 'weave-01', description: '只处理写作任务', instructions: '简洁输出',
    model: 'project/example', memory: '旧偏好不应自动出现在个人聊天里',
  });
  const chat = profile(role.id);
  assert.equal(chat.model, '');
  assert.equal(chat.memory, '');
  assert.equal(chat.instructions, role.instructions);
  saveChatBot({ ...chat, model: 'personal/example', usePreferences: true });
  const optedIn = profile(role.id);
  assert.equal(optedIn.memory, role.memory);
  assert.equal(optedIn.model, 'personal/example');
  saveChatBot({ ...optedIn, usePreferences: false });
  assert.equal(profile(role.id).memory, '');
  const updated = require('../../electron/main/domains/team/index.cjs').getTeamBot(role.id);
  assert.equal(updated.memory, role.memory);
  assert.equal(updated.model, 'project/example');
});

test('skill references are limited to enabled personal skills and survive no stale grants', () => {
  const root = process.env.PI_STUDIO_USER_DATA;
  const writeSkill = (directory, name) => {
    const folder = path.join(directory, name);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'SKILL.md'), ['---', 'name: ' + name, 'description: Test skill', '---', 'Use this.'].join('\n'));
  };
  writeSkill(userSkillsDirectory(), 'one');
  writeSkill(userSkillsDirectory(), 'two');
  writeSkill(path.join(root, 'workspace', '.agents', 'skills'), 'project-only');
  const catalog = discoverSkills(path.join(root, 'workspace')).skills;
  const ids = catalog.map(row => skillReferenceId(row));
  assert.equal(ids.length, 3);
  assert.deepEqual(allowedSkills({ skills: ids }).map(row => row.name).sort(), ['one', 'two']);
  const one = skillReferenceId(catalog.find(row => row.name === 'one'));
  assert.deepEqual(allowedSkills({ skills: [one] }).map(row => row.name), ['one']);
  assert.deepEqual(allowedSkills({ skills: [] }), []);
  assert.equal(discoverSkills('').skills.some(row => row.scope === 'project'), false);
});

test('tool work directories are unique, reject symlinks and never recursively delete generated files', () => {
  const first = chatDirectory(222);
  const second = chatDirectory(223);
  assert.notEqual(first, second);
  assert.equal(first.startsWith(fs.realpathSync(process.env.PI_STUDIO_USER_DATA) + path.sep), true);
  fs.writeFileSync(path.join(first, 'report.txt'), 'draft');
  assert.equal(fs.existsSync(path.join(second, 'report.txt')), false);
  forgetOwner('chat-222', 222);
  forgetOwner('chat-223', 223);
  assert.equal(fs.readFileSync(path.join(first, 'report.txt'), 'utf8'), 'draft');
  assert.equal(fs.existsSync(second), false);
  fs.symlinkSync(first, second, 'junction');
  assert.throws(() => chatDirectory(223), /普通目录/);
  assert.throws(() => chatDirectory('../workspace'), /标识无效/);
  assert.equal(getStudioDatabase().listTemporaryChats().length, 0);
});
