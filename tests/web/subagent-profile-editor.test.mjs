import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { ROLE_DOCUMENTS } from '../../web/src/features/team/role-documents.ts';
import * as modelTypes from '../../web/src/types/model-types.ts';
import * as icons from '../../web/src/shared/ui/studio-icons.ts';

function renderModule(path, imports) {
  const source = new URL('../../web/src/' + path, import.meta.url);
  const require = createRequire(source);
  const context = {
    exports: {},
    require: id => id.endsWith('.css') ? {} : imports[id] ?? require(id),
  };
  runInNewContext(ts.transpileModule(readFileSync(source, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  return context.exports;
}

const select = { Select: ({ label, value, options }) => label + ' ' + options.find(option => option.value === value)?.label };
const editorImports = {
  react: { ...React, useLayoutEffect: React.useEffect },
  '../models/ModelField': { ModelField: ({ value, alternatives }) => alternatives.find(item => item.value === value)?.label || value },
  './role-avatars': { avatars: {}, avatarTitle: () => '头像' },
  './SubagentAvatar': { SubagentAvatar: () => null },
  './AgentAvatarGrid': {},
  './RoleResourceField': renderModule('features/subagents/RoleResourceField.tsx', {
    '../../shared/ui/Select': select,
  }),
  '../team/role-documents': { ROLE_DOCUMENTS },
  '../../shared/ui/studio-icons': icons,
  '../../shared/settings/SettingsDialog': { SettingsDialog: ({ children, footerHint }) => createElement('dialog', null, children, footerHint) },
  '../../shared/ui/ChoiceGroup': renderModule('shared/ui/ChoiceGroup.tsx', {
    react: { ...React, useLayoutEffect: React.useEffect }, '../lib/keyboard-navigation': {},
  }),
  '../../shared/lib/motion': {},
  '../../shared/lib/keyboard-navigation': {},
  '../../shared/lib/error-text': {},
  '../../shared/ui/Select': select,
  '../../shared/ui/ConfirmDialog': { useActionConfirmation: () => ({}) },
  '../../shared/settings/SettingsDraftGuard': { useSettingsDraftGuard() {} },
  '../../shared/settings/SettingsToast': { useSettingsToast() {} },
  './RoleRuntimeFields': renderModule('features/subagents/RoleRuntimeFields.tsx', {
    '../../shared/ui/Accordion': { Accordion: ({ summary, children }) => createElement('section', null, summary, children) },
    '../../shared/ui/Select': select,
    '../../shared/settings/SettingsToast': { useSettingsToast() {} },
    '../../shared/lib/error-text': {},
    '../../types/model-types': modelTypes,
  }),
};
const { SubagentProfileEditor } = renderModule('features/subagents/SubagentProfileEditor.tsx', {
  ...editorImports,
  './RoleProfileDialog': renderModule('features/subagents/RoleProfileDialog.tsx', editorImports),
});

const profile = {
  id: 'one', model: '', name: '设计师', description: '设计交互', avatarId: 'weave-01',
  personality: '简洁坦率', instructions: '先画原型', memory: '使用中文',
  runtimeOverrides: {}, mcpServers: null, skills: null,
};

const render = props => renderToStaticMarkup(createElement(SubagentProfileEditor, {
  initial: profile, isBuiltinEngine: true,
  resources: { defaults: {}, models: [], tools: [], mcpServers: [], skills: [], harnesses: [] },
  permissionSection: name => '操作审批 ' + (name || '项目规则'), externalModelSection: 'CLI 模型', ...props,
}));

test('both engines open saved preferences and work instructions together without merging their fields', () => {
  for (const isBuiltinEngine of [true, false]) {
    const html = render({ isBuiltinEngine, initialSection: 'soul' });
    assert.match(html, /aria-selected="true"[^>]+-character"/);
    assert.match(html, /SOUL\.md[\s\S]*name="personality"[^>]*>简洁坦率[\s\S]*name="instructions"[^>]*>先画原型/);
    assert.match(html, /USER\.md[\s\S]*name="memory"[^>]*>使用中文/);
    assert.doesNotMatch(html, /(?:角色|Bot )指令|长期记忆/);
  }
});

test('unmanaged external roles have no Weave resource or permission controls, including hidden fields', () => {
  const builtin = render();
  const cli = render({ isBuiltinEngine: false });
  assert.match(builtin, /aria-selected="true"[^>]+-identity"/);
  for (const html of [builtin, cli]) {
    assert.match(html, /role="tab"[^>]+-avatar"[^>]*>.*Bot 头像<\/button>/);
    assert.match(html, /<label[^>]*>名称<input[^>]*name="roleName"/);
    assert.doesNotMatch(html, /角色名称|角色资料|机器人/);
  }
  assert.match(cli, /CLI 模型/);
  for (const label of ['权限与能力', '操作审批', '本地工具', 'MCP 服务范围', '技能范围', '高级设置']) {
    assert.ok(builtin.includes(label), label);
    assert.ok(!cli.includes(label), label);
  }
});

test('saved roles open memory in the same editor and route personal documents to their fields', () => {
  for (const isBuiltinEngine of [true, false]) {
    const roleMemory = 'inline-project-memory';
    const memory = render({ isBuiltinEngine, roleMemory, initialSection: 'tasks' });
    assert.match(memory, /aria-selected="true"[^>]+-memory"/);
    assert.match(memory, /data-editor-tab="memory">inline-project-memory/);
    assert.doesNotMatch(render({ isBuiltinEngine }), /data-editor-tab="memory"|>Bot 记忆<\/button>/);
    const profile = render({ isBuiltinEngine, roleMemory, initialSection: 'user' });
    assert.match(profile, /aria-selected="true"[^>]+-character"/);
    assert.doesNotMatch(profile, /inline-project-memory/);
  }
});

test('project settings distinguish explicit # assignments and do not apply child defaults to the Bot', () => {
  const resources = { defaults: { defaultModel: 'child', allowedTools: ['read'], defaultThinking: 'high' },
    models: [], tools: [], mcpServers: [], skills: [], harnesses: [] };
  for (const explicit of [false, true]) {
    const initial = explicit ? { ...profile, model: 'parent', runtimeOverrides: { allowedTools: 'parent', defaultThinking: '' } } : profile;
    const html = render({ resources, initial });
    assert.doesNotMatch(html, /父智能体|运行默认值|继承|系统权限/);
    for (const label of ['使用项目默认模型', '使用模型默认强度', '按工具方案', '使用方案允许的服务', '使用项目可用的技能']) {
      assert.ok(html.includes(label), label);
    }
    assert.match(html, /通过 # 指定此 Bot 协助时/);
    assert.ok(html.includes(explicit ? '协助时的模型 使用发起对话的模型' : '协助时的模型 按子智能体设置'));
    assert.ok(html.includes(explicit ? '协助时的工具 使用发起对话的工具' : '协助时的工具 按子智能体设置'));
  }
  const limited = render({ resources, initial: { ...profile, runtimeOverrides: { allowedTools: 'read-only' } } });
  assert.match(limited, /已关闭（仅文件工具）/);
  assert.doesNotMatch(limited, /协助时的工具/);
});

test('project overrides identify the selected policies and effective thinking cap', () => {
  const html = render({
    initial: { ...profile, permissionProfileId: 'p', toolProfileId: 't', runtimeOverrides: { maxThinking: 'high' } },
    resources: { defaults: {}, models: [], tools: [], mcpServers: [], skills: [], harnesses: [],
      permissionProfiles: [{ id: 'p', name: '逐次确认' }], toolProfiles: [{ id: 't', name: '文档检索' }] },
  });
  assert.match(html, /操作审批 逐次确认/);
  assert.match(html, /使用「文档检索」中启用的工具/);
  assert.match(html, /使用上限 · 高/);
});

test('managed CLI project tools do not expose native approval presets or # assignments', () => {
  const html = render({ isBuiltinEngine: false, weaveAccess: true,
    resources: { defaults: {}, models: [], tools: [], mcpServers: [], skills: [], harnesses: [],
      permissionProfiles: [{ id: 'p', name: '逐次确认' }] } });
  assert.match(html, /本地工具/);
  assert.match(html, /Bot 权限方案/);
  assert.doesNotMatch(html, /操作审批|指定此 Bot 协助|协助时的模型|Bot 思考强度上限/);
});
