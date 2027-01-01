/**
 * 主题 / 设计令牌的静态检查。
 *
 * 目标：确保颜色只有一个来源（web/src/styles/palette.css），所有 var() 都能
 * 解析，亮色与暗色都有中性背景和达标的语义色对比度，并且 Electron 原生窗口
 * 与渲染进程读取的是同一份调色板。
 *
 * 运行方式：
 *   pnpm test                            # 跑 tests/ 下全部单测
 *   node --test tests/web/theme.test.mjs # 只跑本文件
 *
 * 注意：用例里用的是相对仓库根目录的路径（web/src/...），必须在仓库根目录执行。
 *
 * 依赖：
 * - vite（直接依赖）提供的 postcss：项目没有直接声明 postcss，而是通过
 *   createRequire(import.meta.resolve('vite')) 从 Vite 的依赖树里加载，
 *   这样在 pnpm 的严格 node_modules 布局下也能找到；
 * - web/src 下的 CSS / TSX 源码；
 * - electron/main/domains/appearance/theme.cjs（原生窗口背景色）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { normalizePreferences, WEAVE_PALETTE, RADIUS_PRESETS } from '../../web/src/shared/lib/preferences.ts';
import { applyStudioTheme, studioViewTokens } from '../../sdk/extensions/view-theme.mjs';
const require = createRequire(import.meta.resolve('vite'));
const postcss = require('postcss');
const palette = postcss.parse(fs.readFileSync('web/src/styles/palette.css', 'utf8'));
// Retired preferences must render exactly like a fresh install, including at first paint.
const paletteIds = [WEAVE_PALETTE, 'ocean', 'teal', 'jade', 'gold', 'amber', 'rose', 'berry', 'slate'];
const sourceFiles = fs.readdirSync('web/src', { recursive: true })
  .filter((file) => /\.(css|tsx|ts)$/.test(file))
  .map((file) => path.join('web/src', file));

test('desktop gaps, including nested and conditional rules, use the shared spacing scale', () => {
  const issues = [];
  const files = sourceFiles.filter(f => f.endsWith('.css')).concat(
    fs.readdirSync('web/menubar/styles').filter(f => f.endsWith('.css')).map(f => 'web/menubar/styles/' + f));
  // Alignment with native chrome, artwork, anchored controls, scroll targets
  // and the visually-hidden accessibility pattern are geometry, not a new step.
  const geometry = new Map([
    ['.app-strip[data-traffic-lights=true]', 'padding-left'],
    ['.brand', 'padding'],
    ['.spatial-brand-tail', 'margin-inline-start'],
    ['.caret', 'margin-left'],
    ['.sr-only', 'margin'],
    ['.extension-content li', 'padding-left'],
    ['.agent-card-head', 'padding-right'],
    ['.spatial-drawer.command-palette', 'margin'],
    ['.spatial-drawer', 'margin'],
    ['.rw-start', 'padding'],
    ['.dev-welcome-body', 'margin'],
    ['.plugin-package-card', 'scroll-margin-top'],
    ['.plg-workspace .resource-item', 'scroll-margin-block-start'],
  ]);
  for (const file of files) {
    postcss.parse(fs.readFileSync(file, 'utf8')).walkDecls(d => {
      const { prop, value } = d;
      const gap = /^(?:grid-)?(?:column-|row-)?gap$/.test(prop);
      const alias = prop.startsWith('--') && prop.endsWith('-gap') && !file.endsWith('/tokens.css');
      const inset = /^(?:scroll-)?(?:margin|padding)(?:-|$)/.test(prop);
      if (!gap && !alias && !inset) return;
      if (inset && geometry.get(d.parent.selector) === prop) return;
      // A zero length inside calc() must sometimes retain its unit.
      const literal = /(?:[1-9]\d*|\d*\.\d+)px\b/.test(value);
      if (literal || ((gap || alias) && !/^(?:0(?:px)?|inherit)$/.test(value) && !value.includes('var(--'))) {
        issues.push(`${file}:${d.source.start.line} ${prop}: ${value}`);
      }
    });
  }
  // React style objects and numeric component options can bypass stylesheets.
  // Exclude JSX props such as React Flow's dot-grid pitch (gap={18}).
  for (const file of sourceFiles.filter(file => /\.tsx?$/.test(file))) {
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(/[{,]\s*['"]?(?:gap|rowGap|columnGap)['"]?\s*:\s*(?:[1-9]\d*(?:\.\d+)?\b|['"`][1-9]\d*(?:\.\d+)?px\b)/g)) {
      issues.push(`${file}:${source.slice(0, match.index).split('\n').length} ${match[0].trim()}`);
    }
  }
  assert.deepEqual(issues, []);
});

test('the native overlays and numeric positioning APIs resolve the renderer spacing steps', () => {
  const { scopedSpacing } = require(process.cwd() + '/electron/main/domains/appearance/theme.cjs');
  const native = new Map();
  postcss.parse(scopedSpacing('.test')).walkDecls(d => native.set(d.prop, d.value));
  const tokens = new Map();
  postcss.parse(fs.readFileSync('web/src/styles/tokens.css', 'utf8')).walkDecls(d => tokens.set(d.prop, d.value));
  for (const [key, value] of tokens) {
    if (key.startsWith('--space-')) assert.equal(native.get(key), value, key);
  }
  const reader = fs.readFileSync('web/src/shared/ui/spacing.ts', 'utf8');
  for (const [, key] of reader.matchAll(/px\('(--[\w-]+)'\)/g)) {
    const value = tokens.get(key);
    const step = value?.match(/^var\((--[\w-]+)\)$/)?.[1] ?? key;
    assert.match(native.get(step) ?? '', /^\d+px$/, key);
  }
});

test('the sandbox theme SDK follows the host palette, scopes exports and clears missing roles', () => {
  const definitions = new Set();
  for (const file of ['palette', 'tokens', 'typography', 'icon-sizes']) {
    postcss.parse(fs.readFileSync('web/src/styles/' + file + '.css', 'utf8'))
      .walkDecls(decl => definitions.add(decl.prop));
  }
  for (const role of studioViewTokens) assert.ok(definitions.has(role), 'missing Studio role ' + role);
  const applied = new Map();
  const root = { dataset: {}, style: {
    setProperty: (name, value) => applied.set(name, value),
    removeProperty: name => applied.delete(name),
  } };
  for (const theme of ['dark', 'light']) {
    const values = tokens(theme, 'berry');
    applyStudioTheme({ theme, tokens: { ...values, '--private': 'never exported' } }, root);
    assert.equal(root.dataset.theme, theme);
    assert.equal(root.style.colorScheme, theme);
    for (const role of ['--surface-canvas', '--surface-chrome', '--surface-raised', '--surface-floating', '--accent', '--scrim']) {
      assert.equal(applied.get(role), values[role]);
    }
    assert.equal(applied.has('--private'), false);
  }
  applyStudioTheme({ theme: 'light', tokens: { '--surface': 'ButtonFace' } }, root);
  assert.deepEqual([...applied], [['--surface', 'ButtonFace']]);
});

/**
 * 收集某个主题下所有 `--token` 的最终值。
 *
 * - light：只读 `:root`；
 * - dark：先读 `:root`，再用 `:root[data-theme="dark"]` 覆盖同名 token。
 * var() 引用会递归展开（例如 --accent → --color-accent），并用 seen 检测循环，
 * 任何缺失或循环都会让断言失败。
 */
function tokens(mode, paletteName = '') {
  const result = {};
  palette.walkRules((rule) => {
    const isBase = rule.selectors.includes(':root');
    const isDarkOverride = mode === 'dark' && rule.selectors.includes(':root[data-theme="dark"]');
    const isPaletteOverride = rule.selector === `:root[data-palette="${paletteName}"]`;
    const isDarkPaletteOverride = mode === 'dark' && rule.selector === `:root[data-theme="dark"][data-palette="${paletteName}"]`;
    if (!isBase && !isDarkOverride && !isPaletteOverride && !isDarkPaletteOverride) return;
    rule.walkDecls((decl) => {
      if (decl.prop.startsWith('--')) result[decl.prop] = decl.value;
    });
  });
  const resolve = (key, seen = new Set()) => {
    assert.ok(!seen.has(key), `circular palette token ${key}`);
    seen.add(key);
    assert.ok(result[key], `missing palette token ${key}`);
    return result[key].replace(
      /var\((--[\w-]+)\)/g,
      (_, name) => resolve(name, new Set(seen)),
    );
  };
  return Object.fromEntries(Object.keys(result).map((key) => [key, resolve(key)]));
}

/**
 * 计算 WCAG 相对亮度，支持不透明颜色和不透明 sRGB 混合结果。
 * 透明色需有实际背景才可计算，不在这里隐式假设背景。
 */
function colorChannels(value) {
  const hex = value.match(/^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i);
  if (hex) return hex.slice(1).map(channel => parseInt(channel, 16) / 255);
  // Shared tints are an opaque sRGB blend, just as rendered by Chromium.
  const mix = value.match(/^color-mix\(in srgb, (#[a-f\d]{6}) ([\d.]+)%, (#[a-f\d]{6})\)$/i);
  assert.ok(mix, `contrast requires an opaque color or sRGB blend: ${value}`);
  const weight = Number(mix[2]) / 100;
  const first = colorChannels(mix[1]), second = colorChannels(mix[3]);
  return first.map((channel, i) => channel * weight + second[i] * (1 - weight));
}

function luminance(value) {
  const [r, g, b] = colorChannels(value)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

// 圆角只有 tokens.css 里那一套阶梯与语义角色：
// 基础阶梯：4 tag / 6 inner / 8 control / 12 card / 16 panel / 999 round；
// 语义角色：--radius-field / --radius-button / --radius-chip / --radius-popover / --radius-dialog。
// 组件各自写独立像素值时，同一屏会出现不协调的半径。
test('all CSS border radii come from the shared scale', () => {
  // 确保全局语义圆角角色都在 tokens.css 中集中声明，且 --radius-inner 跟随 --radius-control 动态缩放。
  const tokenDefs = new Map();
  postcss.parse(fs.readFileSync('web/src/styles/tokens.css', 'utf8'))
    .walkDecls((decl) => { if (decl.prop.startsWith('--radius-')) tokenDefs.set(decl.prop, decl.value.trim()); });
  for (const required of [
    '--radius-tag', '--radius-inner', '--radius-control', '--radius-card', '--radius-panel', '--radius-round',
    '--radius-field', '--radius-button', '--radius-chip', '--radius-popover', '--radius-dialog',
  ]) {
    assert.ok(tokenDefs.has(required), `web/src/styles/tokens.css missing ${required}`);
  }
  assert.match(
    tokenDefs.get('--radius-inner') || '',
    /var\(--radius-control\)/,
    '--radius-inner must derive from --radius-control so square/compact/soft presets stay in sync',
  );
  // 派生圆角只允许在同一条阶梯上做小幅加减（控件内更小的同心圆角），
  // 或按图标尺寸取比例；不允许出现与阶梯无关的独立数值。
  const derived = /^calc\(var\(--(?:radius-[a-z-]+|provider-icon-size)\) .+\)$/;
  const unit = /^(?:0|50%|inherit|var\(--radius-[a-z-]+\))$/;
  for (const file of sourceFiles.filter((item) => item.endsWith('.css') && !item.endsWith('/tokens.css'))) {
    postcss.parse(fs.readFileSync(file, 'utf8')).walkDecls((decl) => {
      if (decl.prop !== 'border-radius') return;
      const value = decl.value.trim();
      if (derived.test(value)) return;
      for (const part of value.split(/\s+/)) {
        assert.match(part, unit, `${file}: ${decl.prop}: ${decl.value}`);
      }
    });
  }
});

// 颜色必须集中在 palette.css：其它 CSS 声明里不能出现十六进制、rgb()/hsl()、
// color-mix() 或 white/black 等颜色字面量（先去掉 var() 再匹配）。transparent
// 只表达“无可见颜色”，不会在不同主题间泄漏色值，因此保留为布局关键字。
// TSX/TS 里也不能写内联的 color/background/fill/stroke 颜色值。
// 否则切换主题时会出现漏改的硬编码颜色。
test('all CSS color literals and color calculations live in palette.css', () => {
  const literal = /#[\da-f]{3,8}\b|rgba?\(|hsla?\(|\b(?:white|black)\b(?![\w-])/;
  for (const file of sourceFiles.filter((item) => item.endsWith('.css') && !item.endsWith('/palette.css'))) {
    postcss.parse(fs.readFileSync(file, 'utf8')).walkDecls((decl) => {
      // Inspect the full declaration, including fallbacks and nested functions.
      assert.doesNotMatch(decl.value, /(?:color-mix|contrast-color|light-dark)\(/i, `${file}: ${decl.prop}`);
      assert.ok(!literal.test(decl.value.replace(/var\(--[\w-]+/g, '')), `${file}: ${decl.prop}: ${decl.value}`);
    });
  }
  for (const file of sourceFiles.filter((item) => /\.tsx?$/.test(item))) {
    assert.ok(
      !/(?:color|background|fill|stroke)\s*:\s*['"](?:#|rgba?\(|white|black)/.test(
        fs.readFileSync(file, 'utf8'),
      ),
      file,
    );
  }
});

// 所有被 var(--x) 引用的 token 都必须在某个 CSS 文件里声明，防止拼写错误导致
// 样式静默失效。以下两个变量由对应组件的内联样式注入。
test('all referenced design tokens resolve', () => {
  const declared = new Set(['--provider-icon-size', '--terminal-fg']);
  const used = new Set();
  for (const file of sourceFiles.filter((item) => item.endsWith('.css'))) {
    postcss.parse(fs.readFileSync(file, 'utf8')).walkDecls((decl) => {
      if (decl.prop.startsWith('--')) declared.add(decl.prop);
      for (const [, name] of decl.value.matchAll(/var\((--[\w-]+)/g)) {
        used.add(name);
      }
    });
  }
  assert.deepEqual([...used].filter((key) => !declared.has(key)), []);
});

// 同一套字号和字重也适用于独立窗口和内置扩展界面。
test('all page typography consumes shared size and weight tokens', () => {
  const styles = sourceFiles.filter(item => item.endsWith('.css')).concat(
    'web/menubar/styles/popover.css',
  );
  for (const file of styles) {
    postcss.parse(fs.readFileSync(file, 'utf8')).walkDecls((decl) => {
      // @font-face descriptors define a font resource and its variable weight
      // range; they are not page typography declarations.
      if (decl.parent?.type === 'atrule' && decl.parent.name === 'font-face') return;
      if (decl.prop === 'font-size') {
        assert.doesNotMatch(decl.value, /\d+(?:\.\d+)?(?:px|rem)\b/, `${file}: ${decl.prop}: ${decl.value}`);
      }
      if (decl.prop === 'font-weight') {
        assert.match(decl.value, /^var\(--weight-(?:regular|medium|semibold|bold)\)$/, `${file}: ${decl.prop}: ${decl.value}`);
      }
      if (decl.prop === 'font') {
        // The optional line-height may still use a control-specific px value;
        // only the font-size position must come from a shared token.
        const withoutPixelLineHeight = decl.value.replace(/\/\s*\d+(?:\.\d+)?px\b/g, '/');
        assert.doesNotMatch(withoutPixelLineHeight, /\b(?:400|450|500|550|600|620|650|700)\b|\b\d+(?:\.5)?px(?:\/|\s)/, `${file}: ${decl.prop}: ${decl.value}`);
      }
    });
  }
});

// 两种主题分别检查：
// 1. 页面级背景（--bg / --surface / --sidebar-bg）只能带极小的冷色偏移
//    （四级表面规范是 #17191D 这类冷灰），不能跟着品牌色被染色；
// 2. 前景/背景组合的 WCAG 对比度至少 4.5:1，覆盖正文、弱化文字、按钮、
//    错误/警告/成功状态、代码语法色与选区文字。
for (const paletteName of paletteIds) {
  for (const mode of ['light', 'dark']) {
    test(`${mode} ${paletteName} has neutral surfaces and readable semantic color pairs`, () => {
      const t = tokens(mode, paletteName);
      assert.equal(t['--accent'], t['--theme-accent']);
      for (const key of ['--badge-teal', '--badge-violet']) assert.ok(t[key], 'missing badge token ' + key);
      for (const key of ['--bg', '--surface', '--sidebar-bg']) {
        const color = t[key].slice(1).match(/../g).map((value) => parseInt(value, 16));
        // 允许中性灰的各通道相差最多 12/255。
        assert.ok(Math.max(...color) - Math.min(...color) <= 12, `${mode} ${key} must stay near-neutral`);
      }
      const pairs = [
        ['--text', '--bg'],
        ['--navigation-text', '--sidebar-bg'],
        ['--muted', '--sidebar-bg'],
        ['--muted', '--surface-canvas'],
        ['--chat-activity-text', '--surface-canvas'],
        ['--chat-activity-text', '--surface-raised'],
        ['--live', '--surface-canvas'],
        ['--live', '--surface-raised'],
        ['--live', '--surface-hover'],
        ['--warning', '--surface-canvas'],
        ['--warning', '--surface-raised'],
        ['--on-button', '--control-fill'],
        ['--muted', '--surface'],
        ['--faint', '--surface-soft'],
        ['--settings-title', '--settings-page-bg'],
        ['--settings-muted', '--settings-nav-bg'],
        ['--settings-muted', '--settings-card-bg'],
        ['--settings-muted', '--settings-art-surface'],
        ['--accent-foreground', '--accent-soft'],
        ['--accent', '--surface-canvas'],
        ['--accent', '--surface-raised'],
        ['--accent', '--surface-floating'],
        ['--accent', '--surface-popover'],
        ['--muted', '--surface-popover'],
        ['--text', '--surface-popover'],
        ['--error', '--surface-popover'],
        ['--accent', '--surface-hover'],
        ['--accent', '--surface-active'],
        ['--accent', '--composer-surface'],
        ['--accent', '--field-bg'],
        ['--on-accent', '--accent'],
        ['--text', '--accent-soft'],
        ['--on-button', '--button-bg'],
        ['--on-button', '--button-hover'],
        ['--on-button', '--button-pressed'],
        ['--accent', '--button-tint'],
        ['--accent', '--button-tint-hover'],
        ['--accent', '--button-tint-pressed'],
        ['--button-secondary-text', '--control-bg'],
        ['--text', '--control-pressed-bg'],
        ['--error', '--error-soft'],
        ['--error', '--error-pressed-bg'],
        ['--error-button-text', '--error-button-bg'],
        ['--error-button-text', '--error-button-hover'],
        ['--error-button-text', '--error-button-active'],
        ['--warning', '--warning-soft'],
        ['--text', '--warning-soft'],
        ['--muted', '--warning-soft'],
        ['--success', '--success-soft'],
        ['--syntax-keyword', '--code-bg'],
        ['--syntax-string', '--code-bg'],
        ['--syntax-number', '--code-bg'],
        ['--syntax-function', '--code-bg'],
        ['--selection-text', '--selection'],
      ];
      // 选区还必须和它所在的页面底有明显差别：只满足文字对比度不够，
      // 背景本身看不出来时选中范围就辨认不出来。
      const selectionVsSurface = (() => {
        const values = [luminance(t['--selection']), luminance(t['--surface'])].sort((a, b) => b - a);
        return (values[0] + 0.05) / (values[1] + 0.05);
      })();
      assert.ok(
        selectionVsSurface >= 1.3,
        `${mode} ${paletteName} selection/surface contrast ${selectionVsSurface.toFixed(2)}`,
      );
      for (const [fg, bg] of pairs) {
        const values = [luminance(t[fg]), luminance(t[bg])].sort((a, b) => b - a);
        const ratio = (values[0] + 0.05) / (values[1] + 0.05);
        assert.ok(ratio >= 4.5, `${mode} ${paletteName} ${fg}/${bg} contrast ${ratio.toFixed(2)}`);
      }
    });
  }
}

test('buttons and switches use contrasting foregrounds and distinct interaction states', () => {
  for (const name of paletteIds) {
    for (const mode of ['light', 'dark']) {
      const t = tokens(mode, name);
      assert.equal(t['--switch-on-thumb'], t['--on-button']);
      assert.equal(t['--on-button'], mode === 'light' ? t['--paper-white'] : '#1c1c1c');
      assert.notEqual(t['--button-bg'], t['--button-hover']);
      assert.notEqual(t['--button-hover'], t['--button-pressed']);
      assert.notEqual(t['--control-hover-bg'], t['--control-pressed-bg']);
      const tints = ['--button-tint', '--button-tint-hover', '--button-tint-pressed'];
      const distance = tints.map(key => Math.abs(luminance(t[key]) - luminance(t['--surface-raised'])));
      assert.ok(distance[0] > 0 && distance[0] < distance[1] && distance[1] < distance[2],
        `${mode} ${name} card actions should gain emphasis on hover and press`);
      // Graphical controls share --control-accent directly without whitewash mixing, with inverse emphasis in dark mode.
      assert.equal(t['--control-fill'], t['--control-accent'], `${mode} ${name} --control-fill should stay unified with --control-accent`);
      assert.equal(luminance(t['--control-fill']) > luminance(t['--button-bg']), mode === 'light');
      for (const surface of ['--switch-on-thumb', '--surface-raised', '--surface-canvas', '--surface-floating']) {
        const [hi, lo] = [luminance(t['--control-fill']), luminance(t[surface])].sort((a, b) => b - a);
        assert.ok((hi + .05) / (lo + .05) >= 3, `${mode} ${name} --control-fill on ${surface}`);
      }
      assert.equal(t['--accent-border'], mode === 'light' ? t['--control-accent'] : t['--accent-dark']);
      assert.notEqual(t['--focus-color'], t['--accent-border'], 'keyboard focus should not draw a solid accent frame');
      assert.equal(t['--selected-border'], t['--border-hover']);
      assert.notEqual(t['--selected-border'], t['--focus-color']);
      for (const role of ['--button-bg', '--button-hover', '--button-border', '--control-accent', '--focus-color', '--accent-border']) {
        // On dark elevated surfaces the brighter border defines the edge, even on hover.
        const surfaces = ['--surface-canvas', '--surface-raised'];
        if (mode === 'light' || !['--button-bg', '--button-hover'].includes(role)) surfaces.push('--surface-floating', '--surface-active');
        for (const surface of surfaces) {
          const [hi, lo] = [luminance(t[role]), luminance(t[surface])].sort((a, b) => b - a);
          assert.ok((hi + .05) / (lo + .05) >= 3, `${mode} ${name} ${role} on ${surface}`);
        }
      }
    }
  }
});

test('palette presets keep semantic status colors stable', () => {
  for (const mode of ['light', 'dark']) {
    const base = tokens(mode);
    assert.equal(base['--theme-swatch'], base['--theme-accent']);
    for (const paletteName of paletteIds) {
      const current = tokens(mode, paletteName);
      for (const token of ['--button-bg', '--theme-accent', '--control-fill', '--live', '--success', '--success-soft', '--error', '--error-soft', '--warning', '--warning-soft', '--info', '--info-soft']) {
        assert.equal(current[token], base[token], `${mode} ${paletteName} must not change ${token}`);
      }
    }
  }
});

test('workbench chrome, content and control colors stay neutral in both modes', () => {
  for (const mode of ['light', 'dark']) {
    const t = tokens(mode);
    const neutral = [
      '--surface-chrome', '--surface-canvas', '--surface-inspector', '--surface-raised',
      '--surface-floating', '--surface-section', '--surface-inset', '--surface-active', '--surface-hover',
      '--field-bg', '--field-hover-bg', '--field-focus-border',
      '--thread-prompt', '--composer-surface', '--segment-track-bg', '--segment-active-bg', '--control-bg', '--control-hover-bg',
      '--button-bg', '--button-hover', '--button-pressed', '--on-button', '--accent', '--control-accent',
      '--switch-off', '--switch-thumb', '--switch-on-thumb', '--settings-control-bg', '--settings-card-bg',
      '--text', '--muted', '--disabled-text', '--navigation-text', '--link-decoration', '--focus-color',
    ];
    for (const key of neutral) {
      assert.equal(new Set(colorChannels(t[key])).size, 1, `${mode} ${key} has a tint: ${t[key]}`);
    }
    for (const key of ['--shell-material', '--surface-subtle', '--border', '--divider', '--nav-hover-bg', '--nav-selected-bg']) {
      const match = t[key].match(/^rgb\((\d+) (\d+) (\d+) \/ [\d.]+%\)$/);
      assert.ok(match && new Set(match.slice(1)).size === 1, mode + ' ' + key);
    }
    assert.notEqual(t['--live'], t['--accent']);
    const [canvas, bubble] = [luminance(t['--surface-canvas']), luminance(t['--thread-prompt'])];
    const separation = (Math.max(canvas, bubble) + .05) / (Math.min(canvas, bubble) + .05);
    assert.ok(separation >= 1.15, mode + ' user bubble should be distinguishable from the reading surface');
    assert.notEqual(t['--live'], t['--success']);
    assert.notEqual(t['--live'], t['--warning']);
    for (const [label, wash] of [['--live', '--live-soft'], ['--warning', '--warning-soft'], ['--muted', '--thread-prompt']]) {
      const [a, b] = [luminance(t[label]), luminance(t[wash])].sort((x, y) => x - y);
      assert.ok((b + .05) / (a + .05) >= 4.5, mode + ' ' + label + ' on ' + wash);
    }
  }
});

test('fields share one neutral surface and distinguish the focus edge from its halo', () => {
  for (const mode of ['light', 'dark']) {
    const t = tokens(mode);
    assert.equal(t['--field-focus-bg'], t['--field-bg']);
    assert.notEqual(t['--field-hover-bg'], t['--field-bg']);
    const fieldGray = colorChannels(t['--field-bg'])[0];
    const panelGray = colorChannels(t['--dialog-surface'])[0];
    assert.ok(Math.abs(fieldGray - panelGray) * 255 >= 8, mode + ' fields must stand apart from the dialog at rest');
    assert.match(t['--focus-halo'], / [1-9]%, transparent\)$/);
    assert.equal(t['--field-focus-shadow'], `0 0 0 1px ${t['--focus-halo']}`);
    const distance = key => Math.abs(luminance(t[key]) - luminance(t['--field-bg']));
    assert.ok(distance('--field-hover-bg') < distance('--field-focus-border'));
    assert.ok(distance('--field-focus-border') < distance('--focus-color'));
    for (const bg of ['--surface-floating', '--surface-raised', '--field-bg']) {
      const [hi, lo] = [luminance(t['--focus-color']), luminance(t[bg])].sort((a, b) => b - a);
      assert.ok((hi + .05) / (lo + .05) >= 3, mode + ' keyboard focus on ' + bg);
    }
  }
  for (const name of sourceFiles.filter(name => name.endsWith('.css') && !name.endsWith('palette.css'))) {
    const css = fs.readFileSync(name, 'utf8');
    assert.doesNotMatch(css, /border-color:\s*var\(--focus-color\)/, name + ' must use the field focus edge');
    for (const [, fill] of css.matchAll(/--field-(?:hover-)?bg:\s*([^;]+);/g)) {
      assert.equal(fill, 'var(--transparent)', name + ' may only clear the fill of a nested input');
    }
  }
});

test('the workbench maintains ordered surface elevation tiers across both themes', () => {
  for (const mode of ['light', 'dark']) {
    for (const paletteName of paletteIds) {
      const t = tokens(mode, paletteName);
      for (const key of [
        '--bg',
        '--sidebar-bg',
        '--surface-canvas',
        '--surface-chrome',
        '--surface-inspector',
        '--surface-raised',
        '--surface-floating',
        '--surface-popover',
        '--surface-section',
        '--composer-surface',
        '--field-bg',
        '--field-hover-bg',
        '--field-focus-bg',
      ]) {
        assert.match(t[key], /^#[\da-f]{6}$/i, `${mode} ${paletteName} ${key} must be opaque`);
      }
      assert.equal(t['--bg'], t['--surface-canvas']);
      assert.equal(t['--sidebar-bg'], t['--surface-chrome']);
      assert.notEqual(t['--bg'], t['--surface-chrome']);
      assert.notEqual(t['--composer-surface'], t['--surface-canvas']);
      for (const key of ['--surface', '--surface-soft']) {
        assert.equal(t[key], t['--surface-raised'], `${mode} ${paletteName} ${key} must use --surface-raised`);
      }
      for (const key of ['--overlay-surface', '--dialog-surface']) {
        assert.equal(t[key], t['--surface-floating'], `${mode} ${paletteName} ${key} must use --surface-floating`);
      }
      assert.equal(t['--surface-popover'], t['--surface-floating']);
      for (const key of ['--settings-control-bg', '--inline-code-bg']) assert.equal(t[key], t['--field-bg']);
      assert.equal(t['--surface-canvas'], mode === 'dark' ? '#171717' : '#fafafa');
      assert.equal(t['--settings-card-bg'], t['--studio-surface']);
      assert.equal(t['--settings-nav-bg'], t['--studio-chrome']);
      assert.equal(t['--settings-page-bg'], t['--studio-background']);
      assert.notEqual(t['--settings-page-bg'], t['--settings-card-bg']);
      assert.notEqual(t['--surface-hover'], t['--surface-raised'], `${mode} hover must be visible on a card`);
      const chromeLum = luminance(t['--surface-chrome']);
      const inspectorLum = luminance(t['--surface-inspector']);
      const canvasLum = luminance(t['--surface-canvas']);
      const raisedLum = luminance(t['--surface-raised']);
      const floatingLum = luminance(t['--surface-floating']);
      const sectionLum = luminance(t['--surface-section']);
      const controlLum = luminance(t['--control-bg']);
      const fieldLum = luminance(t['--field-bg']);
      if (mode === 'light') {
        assert.equal(t['--surface-raised'], '#ffffff', 'light content cards use paper white');
        assert.ok(raisedLum > canvasLum);
        assert.equal(t['--surface-floating'], '#ffffff', 'light dialogs must stay pure white');
        assert.ok(chromeLum < inspectorLum && inspectorLum < canvasLum, 'light surfaces must step cleanly from sidebar -> inspector -> canvas');
        assert.ok(sectionLum < floatingLum && sectionLum < controlLum && fieldLum < sectionLum, 'light dialog sections must recess gently beneath pure white dialog, controls, and inputs');
      } else {
        assert.equal(t['--surface-inspector'], t['--surface-canvas'], 'dark inspector must share the deep canvas fill');
        assert.ok(floatingLum > raisedLum, 'dark dialogs must stand clear of raised content');
        assert.ok(raisedLum < sectionLum && sectionLum < floatingLum, 'dark sections should sit between cards and dialogs');
        assert.ok(
          canvasLum < chromeLum && canvasLum < raisedLum && sectionLum < fieldLum && sectionLum < controlLum,
          'dark surfaces must step cleanly: canvas/dialog/inspector -> sidebar & cards/sections -> interactive fields & controls',
        );
      }
    }
  }
});

// 原生窗口的 backgroundColor 必须在启动瞬间就和页面一致（否则会闪一下）。
// Electron 侧从同一份 palette.css 读取外框的 --surface-chrome：窗口四角、边缘
// 与首帧都属于外框，不能是中间那块内容画布的 --bg。
test('Electron reads the shell frame colour from the same palette', () => {
  const { themeBackground } = createRequire(import.meta.url)('../../electron/main/domains/appearance/theme.cjs');
  assert.equal(themeBackground('light', true), tokens('light')['--surface-chrome']);
  assert.equal(themeBackground('dark', false), tokens('dark')['--surface-chrome']);
  assert.equal(themeBackground('system', true), tokens('dark')['--surface-chrome']);
  assert.equal(themeBackground('system', false), tokens('light')['--surface-chrome']);
});

test('the first paint uses the same saved appearance as the application', () => {
  const bootstrap = fs.readFileSync('web/public/launch-appearance.js', 'utf8');
  const preferences = paletteIds.flatMap(palette =>
    ['light', 'dark', 'system'].flatMap(theme =>
      ['sculpture', 'pop3d'].map(visualStyle => JSON.stringify({ theme, palette, visualStyle }))));
  for (const [radiusStyle, preset] of Object.entries(RADIUS_PRESETS)) {
    const values = {};
    runInNewContext(bootstrap, {
      document: { documentElement: { dataset: {}, style: { setProperty: (key, value) => { values[key] = value; } } } },
      localStorage: { getItem: () => JSON.stringify({ radiusStyle }) },
      matchMedia: () => ({ matches: false }),
    });
    for (const [role, value] of Object.entries(preset)) assert.equal(values['--radius-' + role], value + 'px');
  }
  for (const raw of [null, '{', '{"reducedMotion":true}', '{"theme":"invalid","palette":"unknown","visualStyle":"anime"}', ...preferences]) {
    let saved;
    try { saved = JSON.parse(raw); } catch { /* Corrupt storage uses defaults. */ }
    const expected = normalizePreferences(saved);
    for (const systemDark of [false, true]) {
      const dataset = {};
      runInNewContext(bootstrap, {
        document: { documentElement: { dataset } },
        localStorage: { getItem: key => key === 'pi-studio:preferences' ? raw : null },
        matchMedia: () => ({ matches: systemDark }),
      });
      const theme = expected.theme === 'system' ? (systemDark ? 'dark' : 'light') : expected.theme;
      assert.deepEqual(dataset, { theme, palette: expected.palette, visualStyle: expected.visualStyle,
        reducedMotion: String(expected.reducedMotion) });
    }
  }
});


test('one accent follows the active mode in previews, text, outlines and controls', () => {
  for (const name of paletteIds) {
    for (const mode of ['light', 'dark']) {
      const t = tokens(mode, name);
      assert.equal(t['--theme-swatch'], t['--theme-accent']);
      assert.equal(t['--button-bg'], t['--action-fill']);
      for (const role of ['--accent', '--accent-foreground', '--data-model-fill']) {
        assert.equal(t[role], t[`--accent-${mode}`], `${mode} ${name} ${role}`);
      }
      assert.notEqual(t['--accent-soft'], t['--surface-soft'], `${mode} ${name} --accent-soft must stay visible on cards`);
      assert.notEqual(t['--accent-soft'], t['--surface-canvas'], `${mode} ${name} --accent-soft must stay visible on canvas`);
      assert.equal(t['--settings-accent-soft'], t['--accent-soft'], `${mode} ${name} settings and app share --accent-soft`);
      const values = [luminance(t['--accent']), luminance(t['--accent-soft'])].sort((a, b) => b - a);
      assert.ok((values[0] + .05) / (values[1] + .05) >= 3, 'graphical accent contrast');
    }
  }
});

test('wallpaper slider tracks remain distinguishable at rest and on hover', () => {
  for (const mode of ['light', 'dark']) {
    const t = tokens(mode);
    for (const surface of ['--settings-card-bg', '--settings-hover-bg']) {
      const values = [luminance(t['--settings-range-track']), luminance(t[surface])].sort((a, b) => b - a);
      assert.ok((values[0] + .05) / (values[1] + .05) >= 3, `${mode} slider track on ${surface}`);
    }
  }
});

test('neutral interaction, control and segmented tokens stay ordered and unified in both themes', () => {
  for (const mode of ['light', 'dark']) {
    const t = tokens(mode);
    for (const key of [
      '--surface-subtle',
      '--surface-hover',
      '--surface-active',
      '--nav-hover-bg',
      '--nav-selected-bg',
      '--nav-selected-hover-bg',
      '--control-bg',
      '--control-hover-bg',
      '--segment-track-bg',
      '--segment-active-bg',
      '--segment-active-shadow',
    ]) {
      assert.ok(t[key], `${mode} missing global neutral role ${key}`);
    }
    assert.equal(t['--tint-neutral'], t['--surface-subtle'], `${mode} --tint-neutral must alias --surface-subtle`);
    assert.notEqual(t['--control-bg'], t['--control-hover-bg'], `${mode} control hover must differ from rest`);
    assert.notEqual(t['--segment-track-bg'], t['--segment-active-bg'], `${mode} segment active pill must differ from track`);
    assert.notEqual(t['--surface-hover'], t['--surface-active'], `${mode} active neutral fill must step beyond hover`);
    const hoverLum = luminance(t['--surface-hover']);
    const activeLum = luminance(t['--surface-active']);
    if (mode === 'light') {
      assert.ok(activeLum < hoverLum, 'light active surface should step slightly darker than hover');
      assert.ok(activeLum > 0.8, `light active surface must stay airy rather than muddy (luminance=${activeLum.toFixed(3)})`);
    } else {
      assert.ok(activeLum > hoverLum, 'dark active surface should lift slightly brighter than hover');
    }
  }
});

test('row highlights remain visible against the actual panel in both themes', () => {
  for (const mode of ['light', 'dark']) {
    const t = tokens(mode);
    const direction = mode === 'dark' ? 1 : -1;
    // Neutral colors have identical channels. Compare rendered gray levels, not CSS strings.
    const gray = key => colorChannels(t[key])[0] * 255;
    const overlay = (key, base) => {
      const match = t[key].match(/^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)%\)$/);
      assert.ok(match && new Set(match.slice(1, 4)).size === 1, key);
      return base + (Number(match[1]) - base) * Number(match[4]) / 100;
    };
    for (const surface of ['--surface-canvas', '--surface-raised', '--surface-chrome', '--dialog-surface', '--surface-popover', '--surface-inset']) {
      const base = gray(surface);
      const hover = overlay('--nav-hover-bg', base);
      const selected = overlay('--selected-bg', base);
      assert.ok(direction * (hover - base) >= 15, mode + ' hover on ' + surface);
      assert.ok(direction * (selected - hover) >= 7, mode + ' selected vs hover on ' + surface);
    }
    for (const surface of ['--surface-raised', '--dialog-surface', '--surface-popover']) {
      assert.ok(direction * (gray('--surface-hover') - gray(surface)) >= 14, mode + ' solid hover on ' + surface);
    }
  }
});

test('all floating popovers, dropdowns, menus, and dialogs share the single --dialog-surface token', () => {
  const checked = [
    ['web/src/styles/app/09-theme-surfaces.css', '.popover-surface'],
    ['web/src/styles/app/05-shell-refinements.css', '.pi-select-menu'],
    ['web/src/shared/styles/dialog-frame.css', '[data-dialog-size]'],
    ['web/src/shared/styles/inline-rename.css', '.inline-rename > [role=alert]'],
    ['web/src/shared/styles/file-preview.css', '.file-preview-find'],
    ['web/src/shared/styles/dialog-frame.css', 'dialog.settings-dialog[data-layout="sheet"]'],
    ['web/src/styles/app/07-transcript.css', '.composer-picker'],
    ['web/src/shell/styles/spatial.css', '.pi-select-menu.spatial-picker'],
    ['web/src/shell/styles/spatial.css', '.spatial-drawer'],
    ['web/src/shell/styles/spatial.css', '.studio-sidebar-space-menu'],
    ['web/src/features/team/styles/team-threads.css', '.t2-popover'],
    ['web/src/features/team/styles/team-merge-conflict.css', 'dialog.tmc-modal'],
    ['web/src/features/mobile/styles/mobile-canvas.css', '.rc-perm-popover'],
  ];
  for (const [file, selector] of checked) {
    let found = '';
    postcss.parse(fs.readFileSync(file, 'utf8')).walkRules((rule) => {
      if (!rule.selectors.includes(selector)) return;
      rule.walkDecls((decl) => {
        if (decl.prop === 'background' || decl.prop === 'background-color') {
          found = decl.value.trim();
        }
      });
    });
    assert.equal(found, 'var(--dialog-surface)', `${file} (${selector}) must use var(--dialog-surface)`);
  }
});

test('centered dialogs use one frame and five responsive size tiers', () => {
  const frame = postcss.parse(fs.readFileSync('web/src/shared/styles/dialog-frame.css', 'utf8'));
  const rules = new Map();
  frame.walkRules(rule => {
    for (const selector of rule.selectors) {
      const properties = rules.get(selector) || {};
      rule.walkDecls(decl => { properties[decl.prop] = decl.value; });
      rules.set(selector, properties);
    }
  });
  const surface = rules.get('[data-dialog-size]');
  assert.equal(surface['border-radius'], 'var(--radius-dialog)');
  assert.equal(surface['box-shadow'], 'var(--shadow-dialog)');
  assert.equal(surface['max-height'], 'var(--dialog-room-height)');
  for (const [size, role] of Object.entries({ xs: 'confirm', sm: 'form', md: 'picker', lg: 'editor', xl: 'work' })) {
    const tier = rules.get(`[data-dialog-size="${size}"]`);
    assert.equal(tier.width, `var(--dialog-${role}-width)`);
    assert.equal(tier.height, size === 'xs' || size === 'sm' ? undefined : `var(--dialog-${role}-height)`);
  }
});

test('modal lists, inline actions and footer groups share a single line and control sizes', () => {
  const frame = postcss.parse(fs.readFileSync('web/src/shared/styles/dialog-frame.css', 'utf8'));
  const styles = selector => {
    const rule = frame.nodes.find(node => node.type === 'rule' && node.selectors.includes(selector));
    assert.ok(rule, selector);
    return Object.fromEntries(rule.nodes.filter(node => node.type === 'decl').map(node => [node.prop, node.value]));
  };
  const row = styles('.dialog-list-row');
  assert.equal(row['min-height'], 'var(--header-height)');
  assert.equal(row['align-items'], 'center');
  assert.equal(row['white-space'], 'nowrap');
  for (const cell of ['.dialog-row-title', '.dialog-row-meta']) {
    assert.equal(styles(cell)['text-overflow'], 'ellipsis');
    assert.equal(styles(cell)['min-width'], '0');
  }
  const action = styles('.dialog-text-action');
  assert.equal(action.height, 'var(--icon-button)');
  assert.deepEqual(action, styles('.dialog-row-actions > button'));
  const footer = styles('.dialog-frame-footer');
  for (const group of ['.dialog-footer', ':where([data-dialog-size]) > .detail-footer', '.confirm-actions', '.confirm-desktop-actions']) {
    assert.deepEqual(styles(group), footer, group);
  }
  assert.equal(footer['align-items'], 'center');
  assert.equal(footer['white-space'], 'nowrap');
  assert.equal(footer.padding, 'var(--space-2) var(--dialog-gutter)');
});
