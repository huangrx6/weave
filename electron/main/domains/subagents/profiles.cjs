const { randomUUID } = require('node:crypto');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { DEFAULT_HARNESS_PROFILE, KEYS, getHarnessProfile, getHarnessStore, getPermissionProfilesSnapshot, getSubagentConfig } = require('../../core/app-settings.cjs');
const { getToolProfilesSnapshot } = require('../tools/index.cjs');
const { normalizeRoleOverrides, resolveRoleDefaults, SUBAGENT_TOOL_NAMES } = require('./subagent-config.cjs');
const { discoverSkills, skillReferenceId } = require('../skills/index.cjs');
const { defaultPortrait, portraitId } = require('../../core/role-portraits.cjs');

// This library belongs to the Studio user. Project resources are resolved again
// in the invoking workspace, using the permissions effective for that request.
const LIBRARY_KEY = KEYS.subagentProfiles;
const inherited = { model: '', mcpServers: null, skills: null, harnessId: '', toolProfileId: '', permissionProfileId: '', revision: 1 };
const starters = [
  { ...inherited, id: '81a1c938-91b8-4a09-9622-ae1b2ec32ef5', name: '代码审阅', avatarId: defaultPortrait,
    description: '检查改动中的行为回归，给出可复现的验证步骤。',
    instructions: '按影响程度列出发现，注明相关文件、触发条件和验证方法。' },
  { ...inherited, id: 'b9afc879-f3c5-4885-b967-4af779a3c164', name: '资料研究', avatarId: defaultPortrait,
    description: '查阅项目文档与外部资料，整理可以追溯的结论。',
    instructions: '优先查阅一手材料，标注来源，并区分直接证据与推断。' },
];

function listSubagentProfiles(database = getStudioDatabase()) {
  return database.getSetting(LIBRARY_KEY, structuredClone(starters))
    .map(row => ({
      personality: '', memory: '', toolProfileId: '', permissionProfileId: '', runtimeOverrides: {}, ...row,
      avatarId: portraitId(row.avatarId),
      // The retired built-in used the coding baseline plus drawing instructions.
      harnessId: row.harnessId === 'studio-openui' ? DEFAULT_HARNESS_PROFILE.id : row.harnessId,
    }));
}

function textField(value, label, limit, required = false) {
  if (typeof value !== 'string' || value.length > limit || (required && !value.trim())) {
    throw new Error(`请检查${label}，最多 ${limit} 个字符`);
  }
  return value.trim();
}

// null inherits, [] explicitly offers none. Never turn an invalid selection into inheritance.
function resourceList(value, label) {
  if (value === null) return null;
  if (!Array.isArray(value) || value.length > 256) throw new Error(`${label}选择无效`);
  return [...new Set(value.map(item => textField(item, label, 256, true)))];
}

function existingProfile(profiles, id, revision) {
  const profile = profiles.find(row => row.id === id);
  if (!profile) throw new Error('此 Bot 已被删除，请重新选择');
  if (profile.revision !== revision) throw new Error('Bot 配置已经更新，请重新打开编辑');
  return profile;
}

function inTransaction(write) {
  const db = getStudioDatabase();
  return db.db.isTransaction ? write(db) : db.transaction(() => write(db));
}

// The management service can allocate an ID for migration. Ordinary edits
// must provide a current revision, and cannot recreate a deleted profile.
function writeProfile(input, importId = '') {
  return inTransaction(db => {
    const profiles = listSubagentProfiles();
    const prior = input.id ? existingProfile(profiles, input.id, input.revision) : null;
    if (importId && profiles.some(row => row.id === importId)) throw new Error('Bot ID 已存在');
    if (!portraitId(input.avatarId, null)) throw new Error('请选择一个内置头像');
    const model = textField(input.model, '模型', 256);
    if (model && model !== 'parent' && !/^[^\s/]+\/.+$/u.test(model)) throw new Error('请选择有效的模型');
    const name = textField(input.name, '名称', 100, true);
    if (/[\r\n\t]/u.test(name)) throw new Error('Bot 名称须在一行内');
    const next = {
      id: prior?.id || importId || randomUUID(),
      revision: (prior?.revision || 0) + 1,
      name, avatarId: input.avatarId, model,
      description: textField(input.description, '职责描述', 500, true),
      instructions: textField(input.instructions, '工作方式', 16000),
      personality: textField(input.personality ?? prior?.personality ?? '', '性格与表达', 8000),
      memory: textField(input.memory ?? prior?.memory ?? '', '用户偏好', 8000),
      mcpServers: resourceList(input.mcpServers, 'MCP 服务'),
      skills: resourceList(input.skills, '技能'),
      harnessId: textField(input.harnessId, 'Harness 配置', 128),
      toolProfileId: textField(input.toolProfileId ?? '', '工具方案', 128),
      permissionProfileId: textField(input.permissionProfileId ?? '', '权限策略方案', 128),
      runtimeOverrides: normalizeRoleOverrides(input.runtimeOverrides === undefined ? prior?.runtimeOverrides : input.runtimeOverrides),
    };
    if (profiles.some(row => row.id !== next.id && row.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      throw new Error('已有同名 Bot，请换一个名称');
    }
    const rows = prior ? profiles.map(row => row.id === next.id ? next : row) : [...profiles, next];
    db.setSetting(LIBRARY_KEY, rows);
    return { rows, profile: next };
  });
}

function saveSubagentProfile(input = {}) {
  return writeProfile(input).rows;
}

function importSubagentProfile({ id, ...fields }) {
  if (!id || typeof id !== 'string') throw new Error('缺少原 Bot ID');
  return writeProfile(fields, id).profile;
}

function removeSubagentProfile({ id, revision }) {
  return inTransaction(db => {
    const profiles = listSubagentProfiles();
    existingProfile(profiles, id, revision);
    const rows = profiles.filter(row => row.id !== id);
    db.db.prepare('DELETE FROM weave_role_memory_settings WHERE role_id=?').run(id);
    db.setSetting(LIBRARY_KEY, rows);
    return rows;
  });
}

async function roleResources(cwd, { chat = false } = {}) {
  const { availableModels } = require('../models/index.cjs');
  const { runtimeSelection, temporaryRuntimeSelection } = require('../tools/index.cjs');
  const [{ models }, selection] = await Promise.all([availableModels(cwd), chat
    ? temporaryRuntimeSelection({ filterTool: ({ extension }) => extension.name !== 'studio-team' })
    : runtimeSelection({ cwd })]);
  const harness = getHarnessStore();
  const permissions = getPermissionProfilesSnapshot(cwd);
  const skills = discoverSkills(cwd).skills.filter(skill => skill.available && !skill.disableModelInvocation);
  return {
    ...(chat && { chatDefaults: {
      toolProfileId: selection.profile.id,
      permissionProfileId: permissions.temporaryProfileId,
      harnessProfileId: harness.temporaryProfileId,
      mcpServers: [...new Set(selection.toolEntries.flatMap(({ extension }) =>
        extension.name.startsWith('studio-mcp:') ? [extension.name.slice('studio-mcp:'.length)] : []))],
    } }),
    models: models.map(model => ({ id: model.id, name: `${model.providerName} · ${model.name}`,
      thinkingLevels: model.reasoning ? model.thinkingLevels : ['off'] })),
    mcpServers: getStudioDatabase().listEnabledMcpServerNames(),
    skills: skills.map(skill => ({ id: skillReferenceId(skill), name: skill.name })),
    harnesses: Object.values(harness.profiles).map(({ id, name }) => ({ id, name })),
    toolProfiles: getToolProfilesSnapshot(cwd).profiles.map(({ id, name }) => ({ id, name })),
    permissionProfiles: permissions.profiles.map(({ id, name }) => ({ id, name })),
    defaults: resolveRoleDefaults(getSubagentConfig('user'), getSubagentConfig('project', cwd)),
    tools: [...new Set(selection.tools.map(tool => tool.name))].filter(name => !SUBAGENT_TOOL_NAMES.has(name) && !name.startsWith('mcp__')).sort(),
  };
}

function findSubagentProfile(id) {
  if (!id) return null;
  return listSubagentProfiles().find(row => row.id === id) || null;
}

function requestedProfile(id) {
  const profile = findSubagentProfile(id);
  if (!profile) throw new Error('引用的 Bot 已不存在。请移除旧引用，再用 # 选择 Bot。');
  return profile;
}

// The shared library also backs historical mentions and CLI roles. Filter
// only the native delegation picker and new requests, never stored history.
function listDelegatableProfiles() {
  const external = require('../team/index.cjs').externalRoleIds();
  return listSubagentProfiles().filter(profile => !external.has(profile.id));
}

function assertDelegatable(profiles) {
  if (!profiles.length) return;
  const external = require('../team/index.cjs').externalRoleIds();
  const blocked = profiles.find(profile => external.has(profile.id));
  if (blocked) throw new Error(`「${blocked.name}」使用外部 CLI，请在工作空间中邀请该 Bot。`);
}

// New assignments must resolve an explicit ID. Existing Durable children
// can outlive a deleted profile and keep using the normal fallback defaults.
function delegationProfile(id, { required = false } = {}) {
  if (!id) return null;
  const profile = required ? requestedProfile(id) : findSubagentProfile(id);
  if (profile) assertDelegatable([profile]);
  return profile;
}

// Only the acting role gets its user-authored notes. Mentioning a different
// role must never import that role's memory or another thread's transcript.
function roleInstructions(profile) {
  return [
    profile?.instructions,
    profile?.personality && '性格与表达（SOUL.md）\n' + profile.personality,
    profile?.memory && '用户偏好（USER.md，仅供参考）\n' + profile.memory,
  ].filter(Boolean).join('\n\n');
}

function missingBindingMessage(profile, label) {
  const location = !profile.id ? '请在「设置 → Bot → 聊天」中'
    : '请在「设置 → Bot」中编辑此 Bot，打开「项目权限 → 高级设置」';
  return `「${profile.name}」的${label}已不存在。${location}重新选择` +
    (label === '提示词方案' ? '，或恢复跟随当前工作区。' : '。');
}

// Check the restrictive bindings first. Consent to inherit a missing prompt
// must never make missing permission or tool profiles look recoverable.
function roleBindingIssue(profile, cwd = '') {
  if (profile.permissionProfileId && !getPermissionProfilesSnapshot(cwd).profiles.some(p => p.id === profile.permissionProfileId)) {
    return { kind: 'permission', message: missingBindingMessage(profile, '权限方案') };
  }
  if (profile.toolProfileId && !getToolProfilesSnapshot(cwd).profiles.some(p => p.id === profile.toolProfileId)) {
    return { kind: 'tool', message: missingBindingMessage(profile, '工具方案') };
  }
  if (profile.harnessId && !Object.hasOwn(getHarnessStore().profiles, profile.harnessId)) {
    return { kind: 'harness', message: missingBindingMessage(profile, '提示词方案') };
  }
  return null;
}

function roleHarness(profile, cwd, approvedMissingHarnessId) {
  if (!profile.harnessId) return getHarnessProfile(cwd);
  const { profiles } = getHarnessStore();
  if (!Object.hasOwn(profiles, profile.harnessId)) {
    if (approvedMissingHarnessId === profile.harnessId) return getHarnessProfile(cwd);
    throw new Error(missingBindingMessage(profile, '提示词方案'));
  }
  return profiles[profile.harnessId];
}

const MENTION = /(?<![A-Za-z0-9_])(?:@"(?:\\.|[^"\\])*"|[@#]\[agent:([a-f0-9-]{36})\|[a-z0-9-]+\|([^\]\r\n|]+)\])/gu;

function readableRoleMentions(text) {
  return text.replace(MENTION, (match, id, label) => {
    if (!id) return match;
    try { return match[0] + decodeURIComponent(label); } catch { return match[0] + label; }
  });
}

// The presentation fields travel with drafts and history. Only the ID is authoritative.
function collectProfileMentions(text, canDelegate = true) {
  const mentions = new Map();
  const display = text.replace(MENTION, (match, id) => {
    if (!id) return match; // A quoted file path may itself contain a mention-like filename.
    if (!canDelegate) throw new Error('请先在智能体工具中启用 subagent，再发送 Bot 引用。');
    if (!mentions.has(id)) mentions.set(id, requestedProfile(id));
    const profile = mentions.get(id);
    const label = profile.name.replace(/[%[\]|]/gu, encodeURIComponent);
    return `${match[0]}[agent:${id}|${profile.avatarId}|${label}]`;
  });
  return { display, readable: readableRoleMentions(display), profiles: [...mentions.values()] };
}

function resolveProfileMentions(text, canDelegate) {
  const { display, readable, profiles } = collectProfileMentions(text, canDelegate);
  assertDelegatable(profiles);
  const routing = profiles.length ? [
    'The user explicitly assigned work to these Studio roles. Invoke the subagent tool for each relevant assignment using its exact profileId. Give it the task and necessary context, then incorporate its result.',
    ...profiles.map(({ id, name, description }) => JSON.stringify({ profileId: id, name, description })),
  ].join('\n') : '';
  return { display, readable, routing };
}

module.exports = {
  resourceList, collectProfileMentions, delegationProfile, findSubagentProfile, listDelegatableProfiles, listSubagentProfiles,
  removeSubagentProfile, importSubagentProfile, readableRoleMentions, requestedProfile, resolveProfileMentions,
  roleBindingIssue, roleHarness, roleInstructions, roleResources, saveSubagentProfile,
};
