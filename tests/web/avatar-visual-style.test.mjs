import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as faces from '../../web/src/features/subagents/porcelain-avatars.ts';

function load(file, portraits) {
  const source = new URL(`../../web/src/features/${file}`, import.meta.url);
  const require = createRequire(source);
  const context = {
    exports: {},
    glob(pattern) {
      const folder = pattern.replace('*.svg', '');
      const files = readdirSync(new URL(folder, source)).filter(file => file.endsWith('.svg'));
      return Object.fromEntries(files.map(file => [folder + file, folder.slice(1) + file]));
    },
    require(id) {
      if (id.endsWith('.css')) return {};
      if (id.endsWith('/role-avatars')) return portraits;
      if (id === './porcelain-avatars') return faces;
      if (id === './porcelain-motion') return {};
      if (id === './TeamEngineBadge') return load('team/TeamEngineBadge.tsx', portraits);
      if (id === './PorcelainAvatar' || id === './porcelain-shapes' || id.endsWith('/SubagentAvatar')) {
        return load('subagents/' + id.split('/').pop() + '.tsx', portraits);
      }
      return require(id);
    },
  };
  const compiled = ts.transpileModule(readFileSync(source, 'utf8'), {
    compilerOptions: { esModuleInterop: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText.replaceAll('import.meta.glob', 'glob');
  runInNewContext(compiled, context, { filename: source.pathname });
  return context.exports;
}

const portraits = load('subagents/role-avatars.ts');

test('a room lead without a preset uses the selected engine icon, while a named role keeps its portrait', () => {
  const { TeamBotAvatar } = load('team/TeamBotAvatar.tsx', portraits);
  const render = id => renderToStaticMarkup(React.createElement(TeamBotAvatar, { id, name: '项目经理', engineId: 'codex' }));
  assert.match(render(''), /tm-engine-icon-glyph/);
  assert.match(render('weave-07'), /avatars\/weave-07.svg/);
});

test('both avatar components render the same 36 portraits with a valid fallback', () => {
  assert.equal(portraits.avatarEntries.length, 36);
  for (const [feature, component] of [['team', 'TeamBotAvatar'], ['subagents', 'SubagentAvatar']]) {
    const Avatar = load(`${feature}/${component}.tsx`, portraits)[component];
    function render(id) {
      const html = renderToStaticMarkup(React.createElement(Avatar, { id }));
      return html.match(/\bsrc="([^"]+)"/)?.[1];
    }
    for (const [id] of portraits.avatarEntries) assert.equal(render(id), `/avatars/${id}.svg`);
    for (const id of [undefined, 'missing', 'constructor', portraits.DEFAULT_AVATAR]) {
      assert.equal(render(id), undefined);
      const markup = renderToStaticMarkup(React.createElement(Avatar, { id, name: '项目经理' }));
      assert.match(markup, /data-shape="pebble" data-eyes="focus" data-color="ink"/);
    }
    assert.match(renderToStaticMarkup(React.createElement(Avatar, { name: '前端开发' })),
      /data-shape="square" data-eyes="calm" data-color="pine"/);
    assert.match(renderToStaticMarkup(React.createElement(Avatar, { name: '前端开发', id: 'porcelain-cloud-smile-rose' })),
      /data-shape="cloud" data-eyes="smile" data-color="rose"/);
    for (const material of Object.keys(faces.materials)) {
      const id = faces.porcelainId({ shape: 'bunny', eyes: 'sparkle', color: 'rose', material });
      const markup = renderToStaticMarkup(React.createElement(Avatar, { id }));
      assert.ok(markup.includes(`data-material="${material}"`));
    }
    assert.match(renderToStaticMarkup(React.createElement(Avatar, { name: '项目经理', id: 'weave-07' })), /avatars\/weave-07.svg/);
  }
});

test('porcelain choices round-trip and reject unknown or malformed parts', () => {
  for (const shape of Object.keys(faces.shapes)) {
    for (const eyes of Object.keys(faces.eyes)) {
      for (const color of Object.keys(faces.colors)) {
        for (const [material, title] of Object.entries(faces.materials)) {
          const face = { shape, eyes, color, material };
          const id = faces.porcelainId(face);
          const base = `porcelain-${shape}-${eyes}-${color}`;
          assert.equal(id, material === 'matte' ? base : base + '-' + material);
          assert.deepEqual(faces.parsePorcelain(id), face);
          assert.equal(portraits.avatarId(id), id);
          assert.ok(portraits.avatarTitle(id).endsWith(title));
        }
      }
    }
  }
  for (const invalid of ['porcelain-unknown-focus-ink', 'porcelain-cat-constructor-iris',
    'porcelain-pebble-smile', 'porcelain-arch-wink-ink-extra', 'porcelain-arch-wink-__proto__',
    'porcelain-arch-wink-ink-', 'porcelain-arch-wink-ink-matte', 'porcelain-arch-wink-ink-constructor',
    'porcelain-arch-wink-ink-pearl-jelly']) {
    assert.equal(portraits.avatarId(invalid), portraits.DEFAULT_AVATAR);
  }
});

test('built-in templates have distinct silhouettes and colours even before joining a team', () => {
  const { TEAM_BOT_TEMPLATES } = load('team/team-bot-templates.ts', portraits);
  const defaults = TEAM_BOT_TEMPLATES.map(role => faces.defaultPorcelain(role.name));
  assert.equal(new Set(defaults.map(face => face.shape)).size, defaults.length);
  assert.equal(new Set(defaults.map(face => face.color)).size, defaults.length);
  assert.equal(faces.defaultPorcelain('Team Leader'), faces.defaultPorcelain('项目经理'));
  assert.equal(faces.defaultPorcelain('主控'), faces.defaultPorcelain('项目经理'));
  assert.notEqual(faces.defaultPorcelain('产品经理'), faces.defaultPorcelain('项目经理'));
  assert.equal(TEAM_BOT_TEMPLATES.find(role => role.id === 'tpl-team-leader').name, '项目经理');
  assert.equal(faces.defaultPorcelain('资料研究 模板'), faces.defaultPorcelain('技术调研员'));
  assert.equal(faces.defaultPorcelain('代码审阅'), faces.defaultPorcelain('独立代码审阅官'));
});

test('roster reserves explicit choices before distributing the remaining default faces', () => {
  const entries = ['项目经理', '前端开发 1', '前端开发 2', '后端开发', '产品经理', '界面设计',
    '资料研究', '架构师', '代码审阅', '自动化测试', '全栈', '验收'].map(name => ({ name, avatarId: 'weave-00' }));
  entries[2].avatarId = 'porcelain-square-calm-pine-jelly';
  const ids = faces.resolveRosterAvatars(entries);
  const defaults = ids.map(faces.parsePorcelain);
  assert.equal(ids[0], 'porcelain-pebble-focus-ink');
  assert.equal(ids[2], entries[2].avatarId);
  assert.equal(new Set(defaults.map(face => face.shape)).size, 12);
  assert.equal(new Set(defaults.map(face => face.color)).size, 12);
});
