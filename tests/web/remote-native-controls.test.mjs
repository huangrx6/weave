import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as modelPicker from '../../remote/client-ui/model-picker.ts';

// Exercise the actual screen branches and inspect the props handed to native
// primitives. OS focus order and speech still require a device.
function renderControls(file, name, props) {
  const controls = new Map();
  const childrenOnly = ({ children }) => children;
  function control(props) {
    if (props.accessibilityLabel) controls.set(props.accessibilityLabel, props);
    return props.children;
  }
  const require = createRequire(import.meta.url);
  const modules = {
    react: React,
    '../../../client-ui/model-picker': modelPicker,
    '../useReducedMotion': { useReducedMotion: () => true },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-native': {
      FlatList: ({ ListEmptyComponent }) => ListEmptyComponent,
      View: childrenOnly, Text: childrenOnly, ScrollView: childrenOnly, Modal: childrenOnly,
      ActivityIndicator: childrenOnly, KeyboardAvoidingView: childrenOnly,
      Pressable: control, TouchableOpacity: control, TextInput: control,
      StyleSheet: { create: value => value }, Platform: { OS: 'ios' },
      Animated: { Value: class {}, View: childrenOnly },
    },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    'lucide-react-native': new Proxy({}, { get: () => () => null }),
    'expo-camera': { useCameraPermissions: () => [null, () => {}] },
    '../theme': { ThemeBackdrop: childrenOnly, ThemeArt: childrenOnly, cardShadowStyle: () => ({}), THEME_PACK_CATALOG: [] },
  };
  const source = readFileSync(new URL('../../remote/app/src/components/' + file + '.tsx', import.meta.url), 'utf8');
  const exports = {};
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } });
  runInNewContext(outputText, { exports, require: id => modules[id] ?? {} }, { filename: file });
  renderToStaticMarkup(React.createElement(exports[name], { theme: {}, visible: true, ...props }));
  return label => {
    const button = controls.get(label);
    assert.equal(button?.accessibilityRole, 'button', label);
    return button;
  };
}

test('native composer distinguishes idle, sending and interrupt actions', () => {
  const screen = props => renderControls('ConversationScreen', 'ConversationScreen', {
    conversation: { id: 'chat', title: 'QA' }, phase: 'online', scopes: ['write'], loading: true,
    messages: [], streamingText: '', streamingThinking: '', streamingTools: [], models: [],
    selectedThinking: 'auto', todoCount: 0, diffFileCount: 0, ...props,
  });
  const idle = screen({});
  idle('返回会话列表');
  idle('切换思考强度');
  const models = [{ ref: 'demo/one', name: 'A', provider: 'demo', reasoning: true, thinkingLevels: ['high'] }];
  assert.equal(screen({ models, phase: 'reconnecting' })('切换模型').disabled, true);
  assert.equal(idle('发送消息').accessibilityState.disabled, true);
  const pending = screen({ submission: { status: 'sending', text: 'draft' } })('发送消息');
  assert.equal(pending.accessibilityState.busy, true);
  assert.equal(pending.disabled, true);
  screen({ running: true })('中断生成');
});

test('native model sheet opens on the acknowledged choice without applying it', () => {
  const sheet = renderControls('BottomSheets', 'ModelPickerSheet', {
    mode: 'model', current: { modelRef: 'demo/one', thinkingLevel: 'high' },
    models: [{ ref: 'demo/one', name: 'A', provider: 'demo', reasoning: true, thinkingLevels: ['high'] }],
    onApply: assert.fail,
  });
  assert.equal(sheet('A · demo/one').accessibilityState.selected, true);
  assert.equal(sheet('高').accessibilityState.selected, true);
  assert.equal(sheet('确定').disabled, true);
  sheet('取消');
  sheet('关闭切换模型');
});

test('native sheets name close controls and associate each decision with its request', () => {
  renderControls('QrScannerModal', 'QrScannerModal')('关闭扫码配对');
  renderControls('ThemeGallerySheet', 'ThemeGallerySheet')('关闭主题选择');
  const approvals = renderControls('BottomSheets', 'ApprovalSheet', {
    items: [{ requestId: 'one', title: '查看文件', remoteApprovable: true, category: 'read_only' }],
  });
  approvals('关闭待审批请求（1）');
  for (const label of ['拒绝 · 查看文件', '允许一次 · 查看文件']) {
    assert.equal(approvals(label).accessibilityState.disabled, false);
  }
});

test('a live native motion setting wins over the delayed initial preference and unsubscribes', async () => {
  const source = readFileSync(new URL('../../remote/app/src/useReducedMotion.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } });
  const exports = {};
  const initial = Promise.withResolvers();
  const values = [];
  let notify, cleanup, removed = false;
  const AccessibilityInfo = {
    addEventListener(event, listener) {
      assert.equal(event, 'reduceMotionChanged');
      notify = listener;
      return { remove() { removed = true; } };
    },
    isReduceMotionEnabled: () => initial.promise,
  };
  runInNewContext(outputText, { exports, require: id => id === 'react-native' ? { AccessibilityInfo } : {
    useState: start => [start, next => values.push(next)],
    useEffect: effect => { cleanup = effect(); },
  } });
  assert.equal(exports.useReducedMotion(), true);
  notify(false);
  notify(true);
  initial.resolve(false);
  await initial.promise;
  assert.deepEqual(values, [false, true]);
  cleanup();
  assert.equal(removed, true);
});
