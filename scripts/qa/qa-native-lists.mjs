/**
 * NODE_ENV=production node --expose-gc scripts/qa/qa-native-lists.mjs
 * JS first render with the installed RN VirtualizedList and inert host views.
 * No native layout, bridge, frames or device memory are measured here.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const app = createRequire(new URL('../../remote/app/package.json', import.meta.url));
const native = createRequire(app.resolve('react-native/package.json'));
const babel = app('@babel/core');
const preset = native.resolve('babel-preset-expo');
const listRoot = path.dirname(native.resolve('@react-native/virtualized-lists'));
const view = ({ children }) => children;
const primitives = {
  ScrollView: view, View: view, Text: view, RefreshControl: view, TextInput: view,
  ActivityIndicator: view, Pressable: view, TouchableOpacity: view, KeyboardAvoidingView: view,
  Platform: { OS: 'ios', select: value => value.ios ?? value.default }, I18nManager: { isRTL: false },
  StyleSheet: { create: value => value, flatten: value => value, compose: (a, b) => [a, b] }, Animated: { Value: class {}, View: view },
};
const modules = {
  react: React, 'react/jsx-runtime': require('react/jsx-runtime'), 'react-native': primitives,
  'react-native/react-private-interface': { ReactNativeFeatureFlags: { deferFlatListFocusChangeRenderUpdate: () => false } },
  'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
  'lucide-react-native': new Proxy({}, { get: () => () => null }),
  '../useReducedMotion': { useReducedMotion: () => true },
  '../theme': { ThemeArt: view, ThemeBackdrop: view, cardShadowStyle: () => ({}) },
  'expo-clipboard': {}, 'expo-haptics': { selectionAsync() {} },
};

const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const local = createRequire(file);
  const source = readFileSync(file, 'utf8');
  const code = /\.tsx?$/.test(file)
    ? ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
    : babel.transformSync(source, { filename: file, configFile: false, babelrc: false,
      presets: [[preset, { disableImportExportTransform: false }]] }).code;
  const exports = {};
  cache.set(file, exports);
  const resolve = id => {
    if (id in modules) return modules[id];
    if (id.startsWith('.')) {
      // Metro resolves extensionless TypeScript imports from remote/client-ui.
      const base = path.resolve(path.dirname(file), id);
      return load([base + '.ts', base + '.tsx'].find(existsSync) ?? local.resolve(id));
    }
    return local(id);
  };
  new Function('require', 'exports', '__DEV__', code)(resolve, exports, false);
  return exports;
}

const VirtualizedList = load(path.join(listRoot, 'Lists/VirtualizedList.js')).default;
let lastList;
primitives.FlatList = props => {
  lastList = props;
  return React.createElement(VirtualizedList, { ...props, getItem: (data, i) => data[i], getItemCount: data => data.length });
};
const component = name => load(app.resolve('./src/components/' + name + '.tsx'))[name];
modules['./MarkdownText'] = { MarkdownText: component('MarkdownText') };
const common = { theme: {}, phase: 'online', host: { hostName: 'demo' }, conversation: { id: 'demo' },
  scopes: ['write'], models: [], streamingThinking: '', streamingText: 'STREAM', streamingTools: [], running: true,
  todoCount: 0, diffFileCount: 0, selectedThinking: 'auto', pendingApprovalCount: 0 };
for (const name of ['ConversationListScreen', 'ConversationScreen']) {
  const Screen = component(name);
  for (const count of [50, 200, 500]) {
    const items = Array.from({ length: count }, (_, i) => ({
      id: String(i), workspaceName: 'Demo', title: 'ROW_' + i + '_', updatedAt: 1,
    }));
    const messages = items.map(({ id, title }, i) => ({ id, role: i % 2 ? 'assistant' : 'user', content: title }));
    const render = () => renderToStaticMarkup(React.createElement(Screen, { ...common, items, messages }));
    const first = render();
    assert.equal(lastList.data.length, count);
    assert.equal(new Set(lastList.data.map(lastList.keyExtractor)).size, count);
    const ids = first.match(/ROW_\d+_/g);
    assert.equal(ids.length, 10);
    const chat = name === 'ConversationScreen';
    assert.deepEqual(ids, (chat ? items.slice(-10).reverse() : items.slice(0, 10)).map(item => item.title));
    if (chat) {
      assert.equal(lastList.inverted, true);
      assert.equal(lastList.maintainVisibleContentPosition.minIndexForVisible, 0);
      for (let i = 1; i <= 20; i++) {
        const token = 'STREAM_' + i + '_';
        const html = renderToStaticMarkup(React.createElement(Screen, { ...common, messages, streamingText: token }));
        assert.equal(html.split(token).length, 2);
        assert.equal(lastList.data.length, count);
      }
    }
    const times = [], heap = [];
    for (let run = 0; run < 5; run++) {
      global.gc?.();
      const start = process.memoryUsage().heapUsed, t = performance.now();
      const output = render();
      times.push(performance.now() - t);
      heap.push((process.memoryUsage().heapUsed - start) / 1024);
      if (!run) console.log(name, count, 'initial rows', output.match(/ROW_\d+_/g)?.length);
    }
    const median = values => values.sort((a, b) => a - b)[2].toFixed(1);
    console.log('median JS ms', median(times), 'heap delta KiB', median(heap));
  }
}

// Workspace groups keep input order even when one workspace is interleaved.
const items = ['A', 'B', 'A'].map((workspaceName, i) => ({ id: String(i), workspaceName }));
renderToStaticMarkup(React.createElement(component('ConversationListScreen'), { ...common, items }));
assert.deepEqual(lastList.data.map(row => [row.conv.id, row.index, row.count]), [['0', 0, 2], ['2', 1, 2], ['1', 0, 1]]);

const Chat = component('ConversationScreen');
const messages = [{ id: 'live', role: 'user', content: 'QUESTION' }];
const first = renderToStaticMarkup(React.createElement(Chat, { ...common, messages }));
assert.ok(first.includes('QUESTION') && first.includes('STREAM'));
assert.equal(new Set(lastList.data.map(lastList.keyExtractor)).size, 2);

// Recreate a single offscreen cell using the same screen's renderItem.
messages.push({ id: 'answer', role: 'assistant', content: [
  { type: 'thinking', thinking: 'THOUGHT' },
  { type: 'toolCall', id: 'call', name: 'read' },
] }, { id: 'result', role: 'toolResult', toolCallId: 'call', content: 'RESULT' });
renderToStaticMarkup(React.createElement(Chat, { ...common, messages, running: false, streamingText: '' }));
const controls = [];
primitives.Pressable = props => {
  if (!props.accessibilityRole && !props.disabled) controls.push(props.onPress);
  return props.children;
};
const cell = () => renderToStaticMarkup(lastList.renderItem({ item: lastList.data[0], index: 0 }));
assert.doesNotMatch(cell(), /THOUGHT|RESULT/);
assert.equal(controls.length, 2);
for (const press of controls) press();
const reopened = cell();
assert.ok(reopened.includes('THOUGHT') && reopened.includes('RESULT'));
console.log('Group order, live turn, stream updates, tool pairing and disclosure remount passed.');
