'use strict';

const catalog = require('../../../../assets/settings/role-documents.json');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { saveChosenFile } = require('../workspace/index.cjs');
const { teamMemory } = require('./team-memory.cjs');
const { memoryFilter } = require('./team-memory-policy.cjs');

// The SQLite projections stay authoritative. Produce only the document and
// project the person chose, without serializing internal IDs or source events.
function renderRoleDocument({ roleId, threadId, section, projectKey }) {
  if (!Object.hasOwn(catalog, section) || typeof section !== 'string' || !roleId) throw new Error('请选择记忆分类');
  const view = teamMemory(threadId ? { threadId, expectedRoleId: roleId } : { roleId });
  const { title, file, scope } = catalog[section];
  const allowed = memoryFilter(getStudioDatabase().db, 16_000);
  const text = value => {
    if (!allowed(value)) throw new Error('文档中可能含有敏感内容，请检查后重试');
    return value;
  };
  const lines = ['# ' + text(view.roleName) + ' · ' + title, '', scope];
  const add = (name, value) => {
    if (value) lines.push('', '## ' + name, '', text(value));
  };
  if (section === 'soul') {
    add('性格与表达', view.profile?.personality);
    add('工作方式', view.profile?.instructions);
  } else if (section === 'user') {
    if (view.profile?.memory) lines.push('', text(view.profile.memory));
  } else if (section === 'tasks') {
    const spaces = view.spaces.filter(space => space.projectKey === projectKey);
    if (spaces.length) lines.push('', '项目 · ' + text(spaces[0].project));
    for (const space of spaces) {
      lines.push('', '## ' + text(space.title), '', (space.manager ? '项目经理' : '成员') + ' · ' + text(space.state), '');
      for (const task of space.tasks) lines.push('- ' + text(task.state) + ' · ' + text(task.title));
      if (!space.tasks.length) lines.push('暂无分配给此 Bot 的任务');
    }
  } else {
    const rows = view.items.filter(row => row.projectKey === projectKey && row.status === 'active'
      && !row.redacted && row.shared === (section === 'team'));
    if (rows.length) lines.push('', '项目 · ' + text(rows[0].project), '');
    for (const row of rows) lines.push('- ' + text(row.text).replaceAll('\n', '\n  '));
  }
  if (lines.length === 3) throw new Error('当前范围没有可导出的内容');
  return { file, content: lines.join('\n') + '\n' };
}

async function exportRoleDocument(input, choose) {
  const { file, content } = renderRoleDocument(input);
  const result = await choose({
    title: '另存 Bot 记忆', defaultPath: file,
    filters: [{ name: 'Markdown', extensions: ['md'] }],
    properties: ['createDirectory', 'showOverwriteConfirmation'],
  });
  if (result.canceled || !result.filePath) return { canceled: true };
  if (!/\.md$/i.test(result.filePath)) throw new Error('请选择 Markdown 文件');
  if (renderRoleDocument(input).content !== content) throw new Error('记忆已更新，请重新导出');
  try {
    return await saveChosenFile(result.filePath, { bytes: content });
  } catch {
    throw new Error('无法保存文档，请选择可写的普通文件位置');
  }
}

module.exports = { exportRoleDocument, renderRoleDocument };
