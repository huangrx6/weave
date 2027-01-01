const path = require('node:path');
const { getStudioDatabase } = require('../studio-db.cjs');

const KEYS = Object.freeze({
  theme: 'studio.app.theme',
  windowBounds: 'studio.window.bounds',
  palette: 'studio.app.palette',
  radiusStyle: 'studio.app.radiusStyle',
  visualStyle: 'studio.app.visualStyle',
  menuBarEnabled: 'studio.app.menuBarEnabled',
  permissionMode: 'studio.permissions.mode',
  permissionPolicy: 'studio.permissions.policy',
  permissionProfiles: 'studio.permissions.profiles.v1',
  subagents: 'studio.subagents',
  subagentProfiles: 'studio.subagentProfiles.v1',
  chatBots: 'studio.chatBots.v1',
  harness: 'studio.harness',
  runtimePolicy: 'studio.runtime.policy',
  extensionRegistryUrl: 'studio.extensions.registryUrl',
  conversationExtensionUi: 'studio.extensions.conversationUi',
  conversationTitle: 'studio.conversation.title',
  logging: 'studio.app.logging',
});

const RESERVED_OBJECT_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function readSettingWithRecovery(key, fallback, normalize) {
  return getStudioDatabase().getSettingWithRecovery(key, fallback, normalize);
}

function canonicalWorkspaceKey(value) {
  const workspace = typeof value === 'string' ? value.trim() : '';
  return workspace && path.isAbsolute(workspace) ? path.resolve(workspace) : workspace;
}

function resolveWorkspaceScopeKey(value) {
  const workspace = canonicalWorkspaceKey(value);
  if (!workspace || !path.isAbsolute(workspace)) return workspace;
  try {
    const row = getStudioDatabase().db.prepare(
      'SELECT workspace FROM weave_managed_worktrees WHERE path = ? LIMIT 1',
    ).get(workspace);
    if (row && typeof row.workspace === 'string' && row.workspace.trim()) {
      return canonicalWorkspaceKey(row.workspace);
    }
  } catch { /* fallback to literal cwd */ }
  return workspace;
}

function absoluteScopedEntries(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([cwd, selected]) => (
      !RESERVED_OBJECT_KEYS.has(cwd)
      && typeof cwd === 'string'
      && path.isAbsolute(cwd)
        ? [[canonicalWorkspaceKey(cwd), selected]]
        : []
    )),
  );
}

function normalizeWorkspaceScope(cwd, required = false) {
  const workspace = typeof cwd === 'string' ? cwd.trim() : '';
  if (!workspace) {
    if (required) throw new Error('工作区权限范围需要绝对工作区路径');
    return '';
  }
  if (!path.isAbsolute(workspace)) {
    throw new Error('工作区权限范围需要绝对工作区路径');
  }
  return path.resolve(workspace);
}

function assertWorkspaceScope(cwd) {
  if (!cwd || !path.isAbsolute(cwd)) throw new Error('工作区权限范围需要绝对工作区路径');
  return path.resolve(cwd);
}

// Explicit Bot bindings, including dormant Weave bindings on CLI roles,
// must be removed by editing the Bot. Deleting a default can fall back.
function assertBotProfileUnused(db, id, field, label) {
  const roles = db.getSetting(KEYS.subagentProfiles, []);
  const chat = db.getSetting(KEYS.chatBots, {});
  const usesChat = role => field === 'harnessId' ? chat[role.id]?.harnessProfileId === id : chat[role.id]?.resources?.[field] === id;
  const owners = roles.filter(role => role[field] === id || usesChat(role));
  if (!owners.length) return;
  const names = owners.slice(0, 3).map(role => `「${role.name}」`).join('、');
  const count = owners.length > 3 ? `等 ${owners.length} 个 Bot` : '';
  const steps = [
    owners.some(usesChat) && '在「设置 → Bot → 聊天」中更换方案或选择「跟随所在空间」',
    owners.some(role => role[field] === id) && '在「设置 → Bot → 项目权限」中更换方案或选择「跟随当前工作区」',
  ].filter(Boolean).join('，并');
  throw new Error(`${names}${count}仍在使用此${label}。请先${steps}。`);
}

module.exports = {
  KEYS,
  RESERVED_OBJECT_KEYS,
  assertBotProfileUnused,
  absoluteScopedEntries,
  assertWorkspaceScope,
  canonicalWorkspaceKey,
  clone,
  normalizeWorkspaceScope,
  readSettingWithRecovery,
  resolveWorkspaceScopeKey,
};
