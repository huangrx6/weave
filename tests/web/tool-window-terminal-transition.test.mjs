import assert from 'node:assert/strict';
import test from 'node:test';
import { createToolStateReceiver } from '../../web/src/features/tool-window/tool-content-transition.ts';

function harness(t) {
  const commits = [], transitions = [];
  const { document, window } = globalThis;
  t.after(() => {
    if (document === undefined) delete globalThis.document;
    else globalThis.document = document;
    if (window === undefined) delete globalThis.window;
    else globalThis.window = window;
  });
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  globalThis.document = {
    visibilityState: 'visible',
    documentElement: { dataset: {}, matches: () => false },
    startViewTransition({ update }) {
      const change = {
        update, skipped: false, skipTransition() { this.skipped = true; },
        ready: Promise.resolve(), finished: Promise.resolve(),
      };
      transitions.push(change);
      return change;
    },
  };
  const tabs = [
    { id: 'first', kind: 'browser' }, { id: 'second', kind: 'browser' },
    { id: 'local', kind: 'terminal' }, { id: 'ssh', kind: 'terminal', remoteHostId: 'host' },
  ];
  const { receive } = createToolStateReceiver(state => commits.push(state.groups[0].active));
  const select = active => receive({
    key: 'studio', visible: true, detached: false,
    groups: [{ mountId: 'tools', context: { key: 'studio' }, tabs, active }],
  });
  select('first');
  return { select, commits, transitions };
}

test('切入、切换和离开终端都立即提交，不等待视图快照', t => {
  const { select, commits, transitions } = harness(t);
  select('local');
  select('ssh');
  select('second');
  assert.deepEqual(commits, ['first', 'local', 'ssh', 'second']);
  assert.equal(transitions.length, 0);
});

test('切到终端会打断尚未提交的浏览器过渡，迟到的回调不能覆盖终端或抢先提交下一帧', t => {
  const { select, commits, transitions } = harness(t);
  select('second');
  assert.deepEqual(commits, ['first']);
  const pending = transitions[0];
  select('local');
  assert.equal(pending.skipped, true);
  assert.deepEqual(commits, ['first', 'local']);

  select('first');
  select('second');
  assert.equal(transitions.length, 2);
  // Chromium still calls update after skipTransition(), even if another transition has started.
  pending.update();
  assert.deepEqual(commits, ['first', 'local', 'first']);
  transitions[1].update();
  assert.deepEqual(commits, ['first', 'local', 'first', 'second']);
});
