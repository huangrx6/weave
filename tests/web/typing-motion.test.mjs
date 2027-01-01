import test from 'node:test';
import assert from 'node:assert/strict';
import { Frame } from '../../web/src/shared/ui/motion/animation.ts';
import { bindTypingEvents } from '../../web/src/shared/ui/motion/typing-events.ts';

const suites = ['sakura', 'pikachu', 'gojo'];
const create = (suite, rank = 3) => new Frame({ variant: 'corner', suite, focused: true, rank, typing: 0 }, 6);
function advance(m, seconds) {
  for (let i = 0; i < Math.round(60 * seconds); i++) m.advance(1 / 60);
  return m.pose();
}
function type(m, count, interval, kind = 'insert') {
  for (let i = 0; i < count; i++) {
    m.input(kind, m.time * 1000);
    advance(m, interval);
  }
}

test('each companion follows the edit cadence, pauses once, then acknowledges the next key', () => {
  for (const suite of suites) {
    const m = create(suite);
    type(m, 4, .45);
    assert.equal(m.typing.phase, 'steady');
    assert.equal(m.typing.fast, 0);
    type(m, 16, .1);
    assert.equal(m.typing.phase, 'fast');
    assert.ok(m.typing.fast > .98);
    const fast = m.pose();
    assert.equal(m.pos, .5);
    assert.equal(fast.run, 0);
    if (suite === 'pikachu') assert.ok(fast.earLift && fast.pawPress);
    if (suite === 'gojo') assert.equal(fast.fire, 0);
    if (suite === 'sakura') assert.ok(Math.abs(fast.wingFold) > .001);
    advance(m, .4);
    assert.equal(m.typing.pause, 0);
    advance(m, 1);
    assert.equal(m.typing.phase, 'pause');
    assert.ok(m.typing.pause > .95 && m.typing.fast < .01);
    const waiting = m.pose();
    assert.equal(waiting.run, 0);
    assert.equal(m.reply.visible, 0);
    const pause = m.typing.pause;
    m.input('insert', m.time * 1000);
    assert.equal(m.typing.pause, pause, 'resume starts at the existing pose');
    advance(m, .2);
    assert.equal(m.typing.phase, 'resume');
    assert.ok(m.typing.resume > .95 && m.typing.pause < .2);
    type(m, 2, .25);
    advance(m, 6);
    assert.equal(m.typing.visible, 0);
    assert.equal(m.typing.phase, 'idle');
    type(m, 1, .1);
    assert.equal(m.typing.phase, 'steady');
  }
});

test('irregular typing and held keys share a bounded rhythm without shaking or switching poses', () => {
  const patterns = [[110], [33], [100, 120, 160, 250, 140, 100], [100, 100, 100, 280, 120, 280, 120, 280]];
  for (const fps of [30, 60]) for (const gaps of patterns) {
    const frames = suites.map(suite => create(suite));
    let at = 0, index = 0, previous, low = 1, high = 0;
    for (let i = 0; i < fps * 6; i++) {
      while (at <= i * 1000 / fps) {
        for (const frame of frames) frame.input('insert', at);
        at += gaps[index++ % gaps.length];
      }
      for (const frame of frames) frame.advance(1 / fps);
      const [sakura, pika, gojo] = frames.map(frame => frame.pose());
      const { phase, cycle } = frames[0].typing;
      assert.equal(gojo.fire, 0, 'writing never switches to the full-body attack pose');
      if (i >= fps * 2) {
        assert.equal(phase, 'fast');
        assert.ok((cycle - previous.cycle) * fps <= 1.31 * 2 * Math.PI);
        assert.ok(Math.abs(sakura.tilt - previous.tilt) * fps < 1.5, 'head turns slowly');
        assert.ok(Math.abs(pika.earLift[1] - previous.ear) * fps < 0.3, 'ears lag the paws');
        const [left, right] = pika.pawPress;
        assert.ok(Math.abs(left + right - 1) < .01);
        low = Math.min(low, left);
        high = Math.max(high, left);
      }
      previous = { cycle, tilt: sakura.tilt, ear: pika.earLift[1] };
    }
    assert.ok(low < .02 && high > .98, 'the paws keep alternating');
    type(frames[0], 5, .3);
    assert.equal(frames[0].typing.phase, 'steady', 'slowing down releases the burst');
  }
});

test('a restored draft, a paste and repeated deletion cannot imitate a burst of typing', () => {
  const m = create('sakura');
  for (let length = 12; length <= 35; length++) {
    m.update({ ...m.props, typing: length });
    assert.equal(advance(m, .08).run, 0);
    assert.equal(m.pos, .5);
    assert.equal(m.typing.visible, 0);
  }
  m.update({ ...m.props, typing: 4000 });
  type(m, 1, .18, 'paste');
  assert.equal(m.typing.phase, 'paste');
  assert.ok(m.typing.paste > .9);
  assert.equal(m.typing.fast, 0);
  type(m, 12, .05, 'delete');
  assert.equal(m.typing.phase, 'erase');
  const erase = m.typing.erase;
  assert.ok(erase > .95);
  assert.equal(m.typing.fast, 0);
  m.input('insert', m.time * 1000);
  assert.equal(m.typing.erase, erase);
  advance(m, .3);
  assert.ok(m.typing.erase < .03);
  assert.equal(m.typing.phase, 'steady');
});

test('busy, dragging, blur and reduced motion take priority over typing, including at rank zero', () => {
  const m = create('gojo', 0);
  type(m, 8, .1);
  assert.equal(advance(m, 1.4).nap, 0);
  assert.equal(m.typing.phase, 'pause');
  m.update({ ...m.props, busy: true });
  type(m, 12, .1);
  assert.equal(m.typing.visible, 0);
  assert.ok(m.reply.thoughtAmount > .9);
  m.update({ ...m.props, streaming: true });
  type(m, 16, .1);
  assert.equal(m.typing.phase, 'idle');
  assert.ok(m.reply.amount > .95);
  m.update({ ...m.props, busy: false, streaming: false });
  advance(m, 1);
  type(m, 5, .1);
  m.start(.5);
  m.move(.8);
  type(m, 4, .12);
  assert.equal(m.typing.visible, 0);
  assert.ok(m.pos > .7);
  m.end(true);
  type(m, 5, .1);
  m.update({ ...m.props, focused: false });
  advance(m, .3);
  assert.equal(m.typing.phase, 'idle');
  m.update({ ...m.props, focused: true });
  type(m, 6, .1);
  m.active = false;
  type(m, 12, .12);
  assert.equal(m.typing.visible, 0);
  assert.deepEqual(m.pose(), advance(m, 2));
  const rail = new Frame({ variant: 'rail', suite: 'gojo' });
  type(rail, 6, .1);
  assert.equal(rail.typing.phase, 'idle');
});

test('only editor edit metadata is observed, including IME, clipboard and teardown', () => {
  const host = new EventTarget();
  host.matches = selector => selector.includes('.composer-editor');
  const edits = [];
  const stop = bindTypingEvents(host, (kind, at) => edits.push([kind, at]));
  function dispatch(type, at, inputType = '', isComposing = false) {
    const event = Object.defineProperties(new Event(type, { cancelable: true }), {
      timeStamp: { value: at }, inputType: { value: inputType }, isComposing: { value: isComposing },
      data: { get() { assert.fail('should not access the typed text'); } },
      clipboardData: { get() { assert.fail('should not read the clipboard'); } },
    });
    assert.ok(host.dispatchEvent(event));
  }
  dispatch('keydown', 10);
  dispatch('input', 100, 'insertCompositionText', true);
  dispatch('input', 210, 'insertCompositionText', true);
  dispatch('compositionend', 212);
  dispatch('input', 215, 'insertText');
  dispatch('paste', 500);
  dispatch('input', 501, 'insertFromPaste');
  dispatch('cut', 750);
  dispatch('input', 751, 'deleteByCut');
  dispatch('input', 840, 'historyUndo');
  dispatch('input', 915, 'deleteContentBackward');
  dispatch('input', 1080, 'insertText');
  stop();
  dispatch('input', 1200, 'insertText');
  assert.deepEqual(edits, [['insert', 100], ['insert', 210], ['paste', 500], ['delete', 750], ['delete', 915], ['insert', 1080]]);
});
