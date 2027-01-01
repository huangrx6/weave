import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as documents from '../../web/src/features/team/role-documents.ts';
import * as memory from '../../web/src/features/team/role-memory-view.ts';
import * as display from '../../web/src/features/team/team-display.ts';
import * as engines from '../../web/src/features/team/engine-selection.ts';

const source = new URL('../../web/src/features/team/TeamPresetDrawer.tsx', import.meta.url);
const require = createRequire(source);
const compiled = ts.transpileModule(readFileSync(source, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

function render({ bot, resources, spaces = [], view, engine } = {}) {
  const imports = {
    react: { ...React, useState: initial => React.useState(initial ?? { items: [], spaces, ...view }) },
    '../../shared/ui/SideDrawer': { SideDrawer: ({ children }) => children },
    './TeamBotAvatar': { TeamBotAvatar: () => null }, './TeamEngineBadge': {},
    './role-documents': documents, './role-memory-view': memory,
    './team-display': display, './engine-selection': engines,
  };
  const context = {
    exports: {}, window: { piApi: { teamRoleSpaces() {} } },
    require: id => id.endsWith('.css') ? {} : imports[id] ?? require(id),
  };
  runInNewContext(compiled, context);
  return renderToStaticMarkup(React.createElement(context.exports.TeamBotDetailDrawer, {
    bot: { id: 'role', name: '校对员', ...bot }, resources, spaces, engine,
  }));
}

test('the role drawer keeps every memory shortcut without a row of placeholder text for each empty category', () => {
  const html = render();
  for (const { title, file } of Object.values(documents.ROLE_DOCUMENTS)) {
    assert.ok(html.includes('aria-label="查看' + title + '"'));
    assert.ok(html.includes('title="' + file + '"'));
  }
  assert.doesNotMatch(html, /暂无记录|尚未填写|暂无分配的任务|role-detail-snippet/);
  for (const label of ['编辑 Bot', '另存模板', '删除', '管理记忆']) assert.ok(html.includes(label));
});

test('role details resolve skills by ID and omit source hashes even if the workspace cannot resolve a skill', () => {
  const skills = ['named#' + 'a'.repeat(24), 'offline#' + 'b'.repeat(24)];
  const html = render({ bot: { skills, mcpServers: ['server#1'] }, resources: { skills: [{ id: skills[0], name: '评审' }] } });
  assert.match(html, /评审、offline/);
  assert.match(html, /server#1/);
  assert.doesNotMatch(html, /#[ab]{24}/);
  assert.match(render({ bot: { skills } }), /named、offline/);
});

test('long resource lists span the drawer, retaining all values for overflow hints', () => {
  const skills = ['product-spec', 'diagram-authoring', 'task-board-reporting', 'release-review'];
  const mcpServers = ['documentation', 'browser', 'issue-tracker', 'search'];
  const html = render({ bot: { skills, mcpServers } });
  assert.match(html, /<dl data-overflow-hint="fields"/);
  for (const [label, values] of [['技能', skills], ['MCP 服务', mcpServers]]) {
    assert.ok(html.includes(`<div data-wide="true"><dt>${label}</dt><dd data-hint-text="">${values.join('、')}</dd>`));
  }
});

test('workspace fields stay inline and memory links keep their order when a task appears', () => {
  const task = { id: 'test', title: '验证任务'.repeat(32), state: '处理中' };
  const space = { roomId: 'room', projectKey: 'key', project: '桌面端', title: '界面验收', state: '运行中', tasks: [task] };
  const html = render({ spaces: [space], bot: { title: '文案审核', description: '检查术语是否一致' } });
  assert.match(html, /文案审核<\/small><small>[^<]+<\/small><\/div><p>检查术语是否一致<\/p>/);
  assert.match(html, /<summary data-overflow-hint="fields">.*界面验收<\/strong><small data-hint-text="">桌面端 · 成员<\/small>/);
  assert.ok(html.includes(`<li><span data-hint-text="">${task.title}</span>`));
  assert.ok(html.includes(`data-hint-text="">界面验收 · 处理中 · ${task.title}</span>`));
  const shortcuts = markup => Array.from(markup.matchAll(/aria-label="查看([^"]+)"/g), match => match[1]);
  assert.deepEqual(shortcuts(html), shortcuts(render()));
});

test('masked titles and redacted entries stay private while task status and pending counts are visible', () => {
  const spaces = ['abc123', 'def456'].map(projectKey => ({
    projectKey, roomId: projectKey, title: '工作空间名称已隐藏', project: '项目名称已隐藏', state: '运行中',
    tasks: [{ id: 'task', title: '任务名称已隐藏', state: '待处理' }],
  }));
  const html = render({ spaces, view: { items: [
    { status: 'active', project: '项目名称已隐藏', text: '私有内容', redacted: true },
    { status: 'pending', text: '未经确认的建议' },
  ] } });
  assert.doesNotMatch(html, /abc123|def456|私有内容|未经确认的建议/);
  for (const label of ['工作空间名称已隐藏', '任务名称已隐藏', '内容已隐藏', '待处理', '1 条待确认']) assert.ok(html.includes(label));
});

test('remote role details retain remote access warnings and exclude Weave-only permissions', () => {
  const html = render({ bot: { engineId: 'codex', executionHostId: 'missing' },
    engine: { id: 'codex', name: 'Codex', locationSupport: ['remote_ssh'] } });
  assert.match(html, /原主机已不存在/);
  assert.match(html, /无法保证只读/);
  assert.doesNotMatch(html, /操作审批|权限方案|工具方案|提示词方案|本地工具/);
});
