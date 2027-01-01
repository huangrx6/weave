'use strict';

// v73. Keep identity, revision, bindings, chat history and memory keys in place.
// The migration runner owns the transaction and the pre-upgrade backup.
function unifyBots(db) {
  const read = db.prepare('SELECT value FROM weave_settings WHERE key=?');
  const library = 'studio.subagentProfiles.v1';
  const preferences = 'studio.chatBots.v1';
  // Leave an unreadable library untouched for recovery, as in the portrait migration.
  const raw = read.get(library)?.value;
  if (!raw || !db.prepare('SELECT json_valid(?) AS valid').get(raw).valid) return;
  const profiles = JSON.parse(raw);
  if (!Array.isArray(profiles)) return;
  if (!profiles.length) return;
  const chat = JSON.parse(read.get(preferences)?.value ?? '{}');
  if (!chat || typeof chat !== 'object' || Array.isArray(chat)) throw new Error('Bot 聊天配置格式无效，已停止升级');
  for (const role of profiles) {
    if (!role || typeof role.id !== 'string') continue;
    const { id, skills = null, mcpServers = null, toolProfileId = '', permissionProfileId = '' } = role;
    // Previously these limits also applied in chat. Preserve them once, then
    // edit independently so future project changes cannot widen chat access.
    const prefs = chat[id] ?? {};
    prefs.resources ??= { skills, mcpServers, toolProfileId, permissionProfileId };
    if (role.runtimeOverrides?.allowedTools != null) prefs.resources.allowedTools ??= role.runtimeOverrides.allowedTools;
    if (role.chatOnly) {
      // Previously the project projection inherited every project setting.
      Object.assign(role, { skills: null, mcpServers: null, permissionProfileId: '', toolProfileId: '',
        model: '', harnessId: '', memory: '', runtimeOverrides: {} });
    }
    delete role.chatOnly;
    chat[id] = prefs;
  }
  const write = db.prepare('INSERT OR REPLACE INTO weave_settings(key,value,updated_at) VALUES (?,?,?)');
  write.run(preferences, JSON.stringify(chat), Date.now());
  write.run(library, JSON.stringify(profiles), Date.now());
}

module.exports = { unifyBots };
