import assert from 'node:assert/strict';
import test from 'node:test';
import { TEAM_BOT_TEMPLATES, botToTemplateDraft } from '../../web/src/features/team/team-bot-templates.ts';

const role = {
  id: 'agent', name: '校对员', avatarId: 'weave-07', description: '审查拼写',
  instructions: '列出错别字', personality: '委婉', memory: '私人备注',
  model: 'weave/model', engineModel: 'cli/model', engineReasoning: 'medium',
  enginePermissionMode: 'full_auto', defaultIsolation: 'worktree',
  capabilityMode: 'overlay_studio', enableTeamMcp: true, skills: ['local'], mcpServers: ['local'],
};

test('the project manager delegates specialist analysis to actual members and reviews their evidence', () => {
  const manager = TEAM_BOT_TEMPLATES.find(template => template.id === 'tpl-team-leader');
  assert.equal(manager.roleKind, 'lead');
  assert.match(manager.instructions, /已加入的成员.*专长/);
  assert.match(manager.instructions, /分工.*只读分析/);
  assert.match(manager.instructions, /一人完成查证和整理.*沿用原负责人.*缺少必要专长/);
  assert.match(manager.instructions, /进度查询.*直接回答/);
  assert.match(manager.instructions, /用户批准.*批准后再执行/);
  assert.match(manager.instructions, /验收标准.*审查.*证据/);
});

test('a template never copies a role’s private notes or sets task isolation', () => {
  for (const template of [...TEAM_BOT_TEMPLATES, botToTemplateDraft(role)]) {
    assert.equal(template.memory, undefined);
    assert.equal(template.personality, undefined);
    assert.equal(template.defaultIsolation, undefined);
    assert.ok(!template.tags.includes('独立分支副本'));
  }
});

test('templates use the bound model and expose Weave permissions only for Weave roles', () => {
  const native = botToTemplateDraft(role);
  assert.equal(native.engineId, 'pi-studio');
  assert.equal(native.engineModel, role.model);
  assert.equal(native.enginePermissionMode, 'full_auto');
  assert.ok(native.tags.includes('全自动执行'));

  const cli = botToTemplateDraft({ ...role, engineId: 'codex' });
  assert.equal(cli.engineModel, role.engineModel);
  assert.equal(cli.engineReasoning, 'medium');
  assert.equal(cli.avatarId, role.avatarId);
  assert.equal(cli.instructions, role.instructions);
  assert.equal(cli.enginePermissionMode, 'cli_default');
  assert.equal(cli.capabilityMode, 'cli_native');
  assert.equal(cli.enableTeamMcp, false);
  assert.equal(cli.skills, undefined);
  assert.equal(cli.mcpServers, undefined);
  assert.ok(!cli.tags.includes('全自动执行'));
});
